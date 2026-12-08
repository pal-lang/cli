import type { Mapping } from "./mapping.js";

/** Top-level calls of one name, some of them marked, the rest not: `allow(...)` declarations of a policy file. */
export interface UnmarkedSiblings {
  file: string;
  /** The called name, as the code writes it. */
  name: string;
  marked: number;
  lines: number[];
}

/**
 * A hard fact, not a guess at meaning: in a file where marked top-level statements call a name (a policy file's
 * `allow(User, "read", Document, ...)`), the other unindented statements calling that same name carry no marker.
 * Each may declare a rule of the same kind; whether it does is the agent's to read.
 */
export function unmarkedSiblings(mapping: Mapping, files?: readonly string[]): UnmarkedSiblings[] {
  const spans = new Map<string, { start: number; end: number }[]>();
  for (const { spans: all } of mapping.intents.intents) for (const span of all) {
    if (span.from !== "marker") continue;
    spans.set(span.file, [...spans.get(span.file) ?? [], span]);
  }
  const out: UnmarkedSiblings[] = [];
  for (const [file, marked] of spans) {
    if (files && !files.some((path) => file === path || file.startsWith(`${path.replace(/\/$/, "")}/`))) continue;
    const scan = mapping.catalog.get(file);
    if (!scan || scan.test) continue;
    const top = scan.scan.referenceSites.filter((site) => site.call && site.in === null && site.position.col === 1);
    const inSpan = (line: number) => marked.some((span) => span.start <= line && line <= span.end);
    const byName = new Map<string, { marked: number; lines: number[] }>();
    for (const site of top) {
      const entry = byName.get(site.text) ?? { marked: 0, lines: [] };
      if (inSpan(site.position.line)) entry.marked++;
      else entry.lines.push(site.position.line);
      byName.set(site.text, entry);
    }
    for (const [name, { marked: count, lines }] of byName) if (count > 0 && lines.length) out.push({ file, name, marked: count, lines });
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** One line per file: "server/policies/collection.ts: 6 top-level allow(...) calls carry no marker (lines 80, 102, …); 15 are marked". */
export function unmarkedSiblingLines(found: readonly UnmarkedSiblings[], limit = 5): string[] {
  const lines = found.slice(0, limit).map(({ file, name, marked, lines: at }) =>
    `${file}: ${at.length} top-level ${name}(...) ${at.length === 1 ? "call carries" : "calls carry"} no marker (line${at.length === 1 ? "" : "s"} ${at.join(", ")}) beside ${marked} marked: each may declare an intent to map`);
  return found.length > limit ? [...lines, `… ${found.length - limit} more files`] : lines;
}
