/**
 * Markers that miss the code they name: a rule's marker just above a refusal it does not govern. Facts only, from
 * what the language plugins report (refusal sites with their routine, marker spans): no language pattern here.
 */
import { lastLine } from "./intents.js";
import type { Mapping } from "./mapping.js";
import { refusalsOf } from "./refusals.js";

/** The most lines between a marker's span and the refusal below it for the two to be said together. */
export const MISS_GAP = 4;

export interface MissedRefusal {
  file: string;
  /** The refusal no rule's marker governs, as the plugin cut it. */
  line: number;
  text: string;
  /** The span of the nearest markers above it in the same routine, and the rules they name. */
  span: [number, number];
  slugs: string[];
  /** The file's line-comment token, from its language plugin: the closing marker is printed as it is written. */
  comment: string;
}

/**
 * Each refusal (the plugin's `raises` and `refusals`) that no rule's marker governs, with a rule's marker ending at most
 * `MISS_GAP` lines above it in the same routine, whose span holds no refusal of its own and with no other marker
 * between: two true facts (a marked rule, an unmarked refusal) PAL says together.
 */
export function missedRefusals(mapping: Mapping, files: readonly string[] | null = null): MissedRefusal[] {
  const out: MissedRefusal[] = [];
  const inScope = (path: string) => !files || files.some((one) => one === "." || path === one || path.startsWith(`${one}/`));
  for (const file of mapping.catalog.values()) {
    const refusals = refusalsOf(file.scan);
    if (file.test || !inScope(file.path) || !refusals.length) continue;
    // Refusals are a scan's, so the file has a language plugin: its line comment is how the marker is written.
    const comment = mapping.index.adapterFor(file.path)?.lineComment;
    if (comment === undefined) continue;
    // The markers as written: a rule not captured yet is read the same as one in PAL.
    const spans = file.scan.markers.filter((marker) => marker.kind === "intent" && marker.span)
      .map((marker) => ({ slug: marker.name, in: marker.in, start: marker.span!.start.line, end: lastLine(marker.span!) }));
    if (!spans.length) continue;
    const governed = (line: number) => spans.some((span) => span.start <= line && line <= span.end);
    const markerLines = file.scan.markers.map(({ line }) => line);
    for (const refusal of refusals) {
      if (refusal.in === null || governed(refusal.line)) continue;
      const above = spans.filter((span) => span.end < refusal.line && refusal.line - span.end <= MISS_GAP && span.in === refusal.in);
      if (!above.length) continue;
      const end = Math.max(...above.map((span) => span.end));
      const nearest = above.filter((span) => span.end === end);
      const start = Math.min(...nearest.map((span) => span.start));
      // A span that refuses already is a refusal rule of its own; a marker between is another rule's.
      if (refusals.some(({ line }) => start <= line && line <= end)) continue;
      if (markerLines.some((line) => line > end && line < refusal.line)) continue;
      out.push({ file: file.path, line: refusal.line, text: refusal.text.replace(/\s+/g, " ").trim().slice(0, 100), span: [start, end], slugs: [...new Set(nearest.map(({ slug }) => slug))].sort(),
        comment });
    }
  }
  return out;
}

/** One plain line: where the rules are marked, where the refusal is, and the fix. */
export function missedRefusalLine({ file, line, span, slugs, comment }: MissedRefusal): string {
  // Three or more stacked rules: the first and a count, so the line stays readable.
  const names = slugs.length > 2 ? `[${slugs[0]}] and ${slugs.length - 1} more` : slugs.map((slug) => `[${slug}]`).join(", ");
  const at = span[0] === span[1] ? `${file}:${span[0]}` : `${file}:${span[0]}-${span[1]}`;
  const one = slugs.length === 1;
  return `${names} ${one ? "is" : "are"} marked at ${at}; the refusal at line ${line}, just below, is outside ${one ? "it" : "them"} and no intent's marker governs it: `
    + `a marker alone covers the next statement only. If the refusal belongs to ${one ? "that intent" : "one of them"}, write ${comment} /pal-intent: ${one ? slugs[0] : `${slugs[0]} (or the slug of the intent it belongs to)`} after that check, `
    + `at the marker's own indentation, or move ${one ? "the" : "that"} marker onto the check. How: pal-cli docs writing/markers`;
}
