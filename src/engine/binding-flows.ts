import { contentHash } from "./acceptance.js";
import { locate } from "./binding-intents.js";
import type { Candidate, Site } from "./bindings.js";
import { stageSite, enclosingSymbol } from "./intents.js";
import type { Mapping } from "./mapping.js";
import type { ResolvedReference } from "./resolve.js";

const callables = new Set(["function", "method"]);

export function flowBindings(mapping: Mapping): Candidate[] {
  const flows = new Map<string, ResolvedReference[]>();
  for (const ref of mapping.references) {
    if (ref.role !== "stage" && ref.role !== "input") continue;
    const key = ref.key.slice(0, ref.key.lastIndexOf("."));
    const refs = flows.get(key);
    if (refs) refs.push(ref);
    else flows.set(key, [ref]);
  }
  return [...flows].map(([key, refs]) => {
    const first = refs[0]!;
    const fields = refs.map(({ role, kind, text }) => contentHash([role, kind, text]));
    const source = mapping.workspace.files.find(({ path }) => path === first.file)?.source ?? null;
    const contract = { stages: JSON.stringify(refs.map(({ kind, text }) => [kind, text])) };
    const sites = refs.flatMap((ref, index): Site[] => {
      const site = stageSite(mapping.index, ref);
      const location = site?.ranges[0]?.start;
      const file = site && mapping.catalog.get(site.file);
      if (!location || !file) return [];
      const owner = enclosingSymbol(file.scan.symbols, location.line, callables)?.id ?? "";
      const left = fields[index - 1] ?? "start";
      const right = fields[index + 1] ?? "end";
      return [{
        role: "stage-site", label: ref.text,
        locator: { ...locate(file.path, file.source, owner, contentHash([fields[index], left, right]), location.line, location.col, fields[index]!), left, right },
        facts: {},
      }];
    });
    // Existing conformance owns pending and out-of-order verdicts.
    const aligned = refs.every((ref) => !ref.call || ref.implementation?.state === "implemented");
    return { kind: "flow", label: first.owner, pal: locate(first.file, source, first.owner, key, first.pos.line, first.pos.col, contentHash(fields)),
      contract: { ...contract, aligned }, sites };
  });
}
