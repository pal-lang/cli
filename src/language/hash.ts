import { createHash } from "node:crypto";
import { readMarker } from "./markers.js";

/**
 * The normalised `sha256` of source lines: line endings and trailing
 * whitespace, blank lines, and comment lines that are not markers do not
 * count, continuation lines included. A marker counts by its kind and name
 * only, so rewording its text, count, owner or target changes no hash.
 */
export function hashLines(lines: readonly string[], lineComment: string): string {
  const kept = lines.map((line) => normaliseLine(line, lineComment)).filter((line): line is string => line !== null);
  return createHash("sha256").update(kept.join("\n")).digest("hex");
}

/** Each line's hash by the normalisation of `hashLines`: 16 hex digits of its `sha256`, or `""` for a line the normalisation drops. */
export function hashEachLine(lines: readonly string[], lineComment: string): string[] {
  return lines.map((raw) => {
    const line = normaliseLine(raw, lineComment);
    return line === null ? "" : createHash("sha256").update(line).digest("hex").slice(0, 16);
  });
}

/** The hash of lines `start` to `end` (1-based) from their line hashes: lines the normalisation drops do not count. */
export function hashRange(lineHashes: readonly string[], start: number, end: number): string {
  return createHash("sha256")
    .update(lineHashes.slice(start - 1, end).filter((hash) => hash !== "").join("\n"))
    .digest("hex");
}

/** A line as it counts for a hash; `null` when it does not count. */
export function normaliseLine(raw: string, lineComment: string): string | null {
  const line = raw.replace(/\r$/, "").trimEnd();
  if (line === "") return null;
  if (!line.trimStart().startsWith(lineComment)) return line;
  const marker = readMarker(line, lineComment);
  if (marker === null) return null;
  const indent = line.slice(0, line.length - line.trimStart().length);
  if ("problem" in marker) return line;
  if (marker.kind === "proof") return `${indent}pal-proof: ${marker.cases.map((item) => `${item.slug}/${item.case}`).join(", ")}`;
  return `${indent}${marker.close ? "/" : ""}pal-${marker.kind}: ${marker.name}`;
}
