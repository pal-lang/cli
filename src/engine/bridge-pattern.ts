/**
 * How a side spells an address in `pal-bridges.toml`: text with placeholders in braces. Parsing gives a neutral
 * structure (a base or none, then segments); matching a site and putting carried values in place are not here.
 *
 *   from  an optional base, a first part in braces before any `/` (the text between the braces is the base as
 *         written, kept whole, spaces removed); then segments between `/`: literal text, `{name}` (one whole segment)
 *         or `{name...}` (one or more, last only)
 *   to    a path from `/`, with literal segments and the names `from` carries
 *
 * A query or a fragment is not part of a pattern. Nothing here knows a language, a framework or a protocol: a base is
 * text, compared as text by whoever matches it.
 */

/** One segment between two `/`: literal text, one whole segment carried by name, or the rest carried by name. */
export type PatternSegment = { kind: "text"; text: string } | { kind: "one"; name: string } | { kind: "rest"; name: string };

export interface AddressPattern {
  /** The base as written at the site, spaces removed; `null` when the pattern starts with `/`. */
  base: string | null;
  /** The segments after the base, in order; a trailing `/` is a last empty text segment, `/` alone one empty segment. */
  segments: PatternSegment[];
}

export type Parsed = { pattern: AddressPattern } | { fault: string };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The index of the `}` that closes the `{` at `open`, braces nested; -1 when none does. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  return -1;
}

/** The segments of a path that starts with `/` (or is empty, after a base). */
function segmentsOf(path: string, written: string): { segments: PatternSegment[] } | { fault: string } {
  if (!path) return { segments: [] };
  if (/[?#]/.test(path)) return { fault: `\`${written}\` holds a query or a fragment (? or #): a pattern is the address up to them` };
  const parts = path.split("/").slice(1);
  const segments: PatternSegment[] = [];
  const names = new Set<string>();
  for (const [index, part] of parts.entries()) {
    if (part === "" && index < parts.length - 1) return { fault: `\`${written}\` has an empty segment between two /` };
    if (!part.includes("{") && !part.includes("}")) {
      segments.push({ kind: "text", text: part });
      continue;
    }
    const placeholder = /^\{([^{}]*)\}$/.exec(part);
    if (!placeholder) {
      const opened = (part.match(/\{/g) ?? []).length;
      const closed = (part.match(/\}/g) ?? []).length;
      return { fault: opened !== closed ? `\`${written}\` has a brace that is not closed` : `\`${written}\` has \`${part}\`: a placeholder in braces takes a whole segment` };
    }
    const inner = placeholder[1]!.replaceAll(" ", "");
    const rest = inner.endsWith("...");
    const name = rest ? inner.slice(0, -3) : inner;
    if (!NAME.test(name)) return { fault: `\`${written}\` has \`{${placeholder[1]}}\`: a placeholder's name is letters, digits and _` };
    if (names.has(name)) return { fault: `\`${written}\` uses the name \`${name}\` twice` };
    if (rest && index < parts.length - 1) return { fault: `\`${written}\` has \`{${name}...}\` before its last segment: a rest name comes last` };
    names.add(name);
    segments.push(rest ? { kind: "rest", name } : { kind: "one", name });
  }
  return { segments };
}

/** A link's `from`: the address as the calling side writes it. */
export function parseFrom(written: string): Parsed {
  const text = written.trim();
  if (!text) return { fault: "`from` is empty: write the address as the calling side writes it" };
  let base: string | null = null;
  let path = text;
  if (text.startsWith("{")) {
    const end = closing(text, 0);
    if (end < 0) return { fault: `\`${written}\` has a brace that is not closed` };
    base = text.slice(1, end).replaceAll(/\s+/g, "");
    if (!base) return { fault: `\`${written}\` starts with an empty base {}: write the value the address starts with, as written at the site` };
    path = text.slice(end + 1);
    if (path && !path.startsWith("/")) return { fault: `\`${written}\`: after the base in braces comes / and the rest of the address, or nothing` };
  } else if (!text.startsWith("/")) {
    return { fault: `\`${written}\` starts with neither / nor a base in braces` };
  }
  const read = segmentsOf(path, written);
  return "fault" in read ? read : { pattern: { base, segments: read.segments } };
}

/** A link's `to`: the address as the far side spells it, with only the names `from` carries. */
export function parseTo(written: string, from: AddressPattern | null): Parsed {
  const text = written.trim();
  if (!text.startsWith("/")) return { fault: `\`to = "${written}"\` does not start with /: it is the address as the far side spells it, from /` };
  const read = segmentsOf(text, written);
  if ("fault" in read) return read;
  if (from) {
    const carried = new Set(carriedNames(from));
    const unknown = read.segments.find((segment) => segment.kind !== "text" && !carried.has(segment.name));
    if (unknown && unknown.kind !== "text") return { fault: `\`to = "${written}"\` uses \`{${unknown.name}}\`, which \`from\` does not carry` };
  }
  return { pattern: { base: null, segments: read.segments } };
}

/** The names a pattern carries, in order. */
export function carriedNames(pattern: AddressPattern): string[] {
  return pattern.segments.flatMap((segment) => segment.kind === "text" ? [] : [segment.name]);
}

/** The pattern as written back, spaces removed from its base: `{settings.base}/items/{id}`. */
export function patternText(pattern: AddressPattern): string {
  const path = pattern.segments.map((segment) => `/${segment.kind === "text" ? segment.text : segment.kind === "one" ? `{${segment.name}}` : `{${segment.name}...}`}`).join("");
  return `${pattern.base === null ? "" : `{${pattern.base}}`}${path}`;
}
