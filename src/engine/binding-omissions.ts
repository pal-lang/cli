import { contentHash } from "./acceptance.js";
import { locate } from "./binding-intents.js";
import type { Candidate, Site } from "./bindings.js";
import { blockFlows } from "./context.js";
import { palFileId, type Mapping } from "./mapping.js";

export function omissionBindings(mapping: Mapping): Candidate[] {
  const result: Candidate[] = [];
  const add = (file: string, source: string | null, owner: string, slot: string, line: number, left: string, right: string,
    code: { file: string; line: number; owner: string } | null) => {
    const fingerprint = contentHash([slot.split(":")[0], left, right]);
    const catalog = code && mapping.catalog.get(code.file);
    const sites: Site[] = code && catalog ? [{
      role: "boundary",
      locator: { ...locate(code.file, catalog.source, code.owner, slot, code.line, 1, fingerprint), left, right },
      facts: {},
    }] : [];
    result.push({ kind: "omission", label: owner, pal: { ...locate(file, source, owner, slot, line, 1, fingerprint), left, right },
      contract: { left, right, aligned: sites.length > 0 }, sites });
  };
  for (const file of mapping.workspace.files) {
    const source = mapping.workspace.config?.sources.find(({ alias }) => alias === file.source) ?? null;
    const id = palFileId(file, source);
    const declarations = mapping.declarations.filter((item) => item.file === file.path);
    for (const owner of [id, ...declarations.map((item) => item.id)]) {
      const block = blockFlows(mapping, owner);
      if (!block) continue;
      const declaration = declarations.find((item) => item.id === owner);
      const node = declaration?.node;
      const items = node ? ("body" in node ? node.body ?? [] : []) : file.parse.file.items;
      const code = block.realPath && block.bounds ? { file: block.realPath, line: declaration?.symbol ?
        mapping.index.symbol(declaration.symbol)?.symbol.range.start.line ?? block.bounds[0] : block.bounds[0], owner: declaration?.symbol?.id ?? "" } : null;
      for (const [index, item] of items.entries()) {
        if (item.type !== "omission") continue;
        const left = items[index - 1]?.type ?? "start";
        const right = items[index + 1]?.type ?? "end";
        add(file.path, file.source, owner, `slot:${index}`, item.pos.line, left, right, code);
      }
      if (node?.type === "routine" && !node.body?.length) add(file.path, file.source, owner, "body", node.pos.line, "start", "end", code);
      for (const [index, { flow, sites }] of block.flows.entries()) for (const [at, position] of flow.stages.entries()) {
        if (position.type !== "omission") continue;
        const previous = sites.slice(0, at + 1).filter(({ reference }) => reference?.call).at(-1);
        const following = sites.slice(at + 2).find(({ reference }) => reference?.call);
        const left = previous?.reference?.text ?? "start";
        const right = following?.reference?.text ?? "end";
        const resolved = code && [previous, following].every((site) => !site || site.file === code.file && site.range);
        add(file.path, file.source, owner, `gap:${index}:${at}`, position.pos.line, left, right, resolved ? { ...code, line: previous?.range?.[1] ?? following?.range?.[0] ?? code.line } : null);
      }
    }
  }
  return result;
}
