import { contentHash } from "./acceptance.js";
import type { Candidate, Locator, Site } from "./bindings.js";
import type { Mapping } from "./mapping.js";

export function locate(file: string, source: string | null, owner: string, slot: string, line: number, column = 1, fingerprint: string | null = null): Locator {
  return { file, source, owner, slot, line, column, fingerprint, left: null, right: null };
}

export function intentBindings(mapping: Mapping): { candidates: Candidate[]; sites: Site[] } {
  const intents = mapping.intents.intents;
  const candidates: Candidate[] = intents.map(({ slug, intent, file, block, candidate }) => {
    const fields = {
      wording: intent.text,
      attachment: JSON.stringify(intent.attachment),
      target: intent.target?.text ?? null,
      prove: intent.prove,
      count: JSON.stringify(intent.count),
      cases: JSON.stringify(intent.cases.map(({ name, text }) => [name, text])),
    };
    const source = mapping.workspace.files.find(({ path }) => path === file)?.source ?? null;
    const contract: Candidate["contract"] = { slug, ...fields };
    for (const { name, text } of intent.cases) contract[`proof:${name}`] = text;
    return {
      kind: "intent", label: slug, pal: locate(file, source, block, slug, intent.pos.line, intent.pos.col, contentHash(fields)), contract, sites: [],
      home: candidate ? { file: candidate.file, lines: candidate.range } : null,
    };
  });
  const sites: Site[] = [];
  for (const file of mapping.catalog.values()) for (const marker of file.scan.markers) {
    if (marker.kind === "intent" && marker.span) {
      const span = marker.span;
      const hash = contentHash(file.scan.lineHashes.slice(span.start.line - 1, span.end.col === 1 ? span.end.line - 1 : span.end.line));
      const site: Site = {
        role: "enforcement", locator: locate(file.path, file.source, marker.in ?? "", marker.id, marker.line, 1, hash),
        facts: { slug: marker.name, wording: marker.text, prove: marker.prove, count: JSON.stringify(marker.count), target: marker.target },
      };
      sites.push(site);
      const index = intents.findIndex(({ points }) => points.some((point) => point.file === file.path && point.marker === marker));
      if (index >= 0) candidates[index]!.sites.push(site);
    } else if (marker.kind === "proof") for (const entry of marker.cases) {
      const index = intents.findIndex(({ slug, cases }) => slug === entry.slug && cases.some(({ name, tests }) => name === entry.case &&
        tests.some((test) => test.file === file.path && test.line === marker.line)));
      const testOwner = file.scan.testUnits.find(({ range }) => range.start.line >= marker.line)?.id ?? marker.in ?? "";
      const site: Site = {
        role: "proof", label: `${entry.slug}/${entry.case}`, locator: locate(file.path, file.source, testOwner, entry.case, marker.line, 1, contentHash([testOwner, entry.case])),
        facts: { slug: entry.slug, ...(marker.text === null ? {} : { [`proof:${entry.case}`]: marker.text }) },
      };
      sites.push(site);
      if (index >= 0) candidates[index]!.sites.push(site);
    }
  }
  return { candidates, sites };
}
