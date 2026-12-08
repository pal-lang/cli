/**
 * Grammar declarations of plugin manifests: `"<package>@<version>"` (a `lang` plugin's `grammar`) and
 * `"<package>@<range>"` (the `grammars` of a plugin whose queries are written against a language's grammar), with
 * the subset of npm's range syntax a manifest needs: `1.2.3`, `1.2`, `1`, `x`, `*`, `^`, `~`, `>=`, `>`, `<=`, `<`,
 * `=`, comparators joined by spaces and sets by `||`. Nothing else is read: a range outside it is refused.
 */

type Version = readonly [number, number, number];

/** A bound: the version and whether it is included. */
type Comparator = { op: ">=" | "<" | "="; version: Version };

const EXACT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PARTIAL = /^(?:(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*]))?)?)?$/;

/** `tree-sitter-python@0.25.0` (or `@scope/name@^1`) split at the `@` that ends the package name. */
export function splitGrammar(text: string): { package: string; spec: string } | null {
  const at = text.lastIndexOf("@");
  if (at <= 0) return null;
  const name = text.slice(0, at);
  const spec = text.slice(at + 1).trim();
  if (!/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(name) || !spec) return null;
  return { package: name, spec };
}

/** An exact version, `0.25.0`; `null` for anything else. */
export function exactVersion(text: string): Version | null {
  const found = EXACT.exec(text.trim());
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** A partial version's given parts: `1.2` is `[1, 2]`; a wildcard ends it. `null` when it is no version. */
function partial(text: string): number[] | null {
  const found = PARTIAL.exec(text);
  if (!found) return null;
  const parts: number[] = [];
  for (const part of found.slice(1)) {
    if (part === undefined || /^[xX*]$/.test(part)) break;
    parts.push(Number(part));
  }
  return parts;
}

const full = (parts: readonly number[]): Version => [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];

/** The version just above every version that starts with `parts` (`1.2` gives `1.3.0`). */
function above(parts: readonly number[]): Version | null {
  if (!parts.length) return null;
  const next = [...parts];
  next[next.length - 1]! += 1;
  return full(next);
}

/** One comparator, as bounds: `null` when it is not one this reader knows. */
function comparator(text: string): Comparator[] | null {
  const found = /^(\^|~|>=|<=|>|<|=)?\s*(.*)$/.exec(text);
  if (!found) return null;
  const op = found[1] ?? "";
  const parts = partial(found[2]!);
  if (parts === null) return null;
  const low = full(parts);
  if (op === "" || op === "=") {
    if (parts.length === 3) return [{ op: "=", version: low }];
    const high = above(parts);
    return high ? [{ op: ">=", version: low }, { op: "<", version: high }] : [];
  }
  if (op === "^") {
    // The left-most non-zero part is held: ^1.2.3 is <2.0.0, ^0.25.0 is <0.26.0, ^0.0.3 is <0.0.4.
    const first = parts.findIndex((part) => part !== 0);
    const held = first < 0 ? parts : parts.slice(0, first + 1);
    const high = above(held);
    return high ? [{ op: ">=", version: low }, { op: "<", version: high }] : [];
  }
  if (op === "~") {
    const high = above(parts.length >= 2 ? parts.slice(0, 2) : parts);
    return high ? [{ op: ">=", version: low }, { op: "<", version: high }] : [];
  }
  if (!parts.length) return op === "<" || op === ">" ? [{ op: "<", version: [0, 0, 0] }] : [];
  if (op === ">=") return [{ op: ">=", version: low }];
  if (op === "<") return [{ op: "<", version: low }];
  const high = parts.length === 3 ? ([low[0], low[1], low[2] + 1] as Version) : above(parts)!;
  return op === ">" ? [{ op: ">=", version: high }] : [{ op: "<", version: high }];
}

/** A range as sets of bounds (any set may hold); `null` when it is not one this reader knows. */
export function parseRange(text: string): Comparator[][] | null {
  const sets: Comparator[][] = [];
  for (const set of text.split("||")) {
    const words = set.trim().replace(/(\^|~|>=|<=|>|<|=)\s+/g, "$1").split(/\s+/).filter(Boolean);
    const bounds: Comparator[] = [];
    for (const word of words.length ? words : ["*"]) {
      const made = comparator(word);
      if (made === null) return null;
      bounds.push(...made);
    }
    sets.push(bounds);
  }
  return sets;
}

/** Whether an exact version is in a range. */
export function inRange(version: Version, range: readonly Comparator[][]): boolean {
  return range.some((set) => set.every(({ op, version: bound }) => {
    const order = compare(version, bound);
    return op === "=" ? order === 0 : op === ">=" ? order >= 0 : order < 0;
  }));
}

/**
 * Whether a language plugin's grammar (`<package>@<version>`) is outside a range a plugin's queries name
 * (`<package>@<range>`): another package, or a version outside the range. `false` when either cannot be read (the
 * manifest reader refuses those).
 */
export function grammarMismatch(wanted: string, actual: string): boolean {
  const range = splitGrammar(wanted);
  const used = splitGrammar(actual);
  if (!range || !used) return false;
  const version = exactVersion(used.spec);
  const sets = parseRange(range.spec);
  if (!version || !sets) return false;
  return range.package !== used.package || !inRange(version, sets);
}
