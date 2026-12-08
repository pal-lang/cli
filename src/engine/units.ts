import type { Declaration, Intent, Item, LineLayout, ParseResult } from "../parser/ast.js";
import { renderLine } from "../parser/format.js";

/** A line of a unit's text: its file line number and its normal form. */
export interface UnitLine {
  line: number;
  text: string;
}

/**
 * What one PAL change is: a block declaration's own lines, with the
 * intents attached before it and without the block declarations nested in
 * it, or a file's top-level lines outside every declaration.
 */
export interface Unit {
  /** The qualified name; `""` for the file's own lines. */
  name: string;
  /** The declaration's line; `1` for the file. */
  line: number;
  /** Blank and comment lines are not meaning and are left out. */
  lines: UnitLine[];
}

const BLOCKS = new Set<Item["type"]>(["routine", "class", "data", "enum", "protocol"]);

/** A PAL file's units, the file first, then declarations in written order. A repeated name adds to its first unit. */
export function units(parse: ParseResult): Unit[] {
  const owners = new Array<string>(parse.layout.length).fill("");
  const found: Unit[] = [{ name: "", line: 1, lines: [] }];
  const visit = (items: readonly Item[], prefix: string, end: number): void => {
    items.forEach((item, index) => {
      if (!BLOCKS.has(item.type)) return;
      const declaration = item as Declaration;
      const name = prefix ? `${prefix}.${declaration.name}` : declaration.name;
      const attached = items.filter((other): other is Intent => other.type === "intent" && other.attachment.kind === "item" && other.attachment.index === index);
      const first = Math.min(declaration.pos.line, ...attached.map((intent) => intent.pos.line));
      const last = items[index + 1] ? items[index + 1]!.pos.line - 1 : end;
      for (let line = first; line <= last; line++) owners[line - 1] = name;
      found.push({ name, line: declaration.pos.line, lines: [] });
      if (declaration.body) visit(declaration.body, name, last);
    });
  };
  visit(parse.file.items, "", parse.layout.length);

  const byName = new Map<string, Unit>();
  for (const unit of found) if (!byName.has(unit.name)) byName.set(unit.name, unit);
  parse.layout.forEach((layout, index) => {
    const text = normal(layout);
    if (text !== null) byName.get(owners[index]!)!.lines.push({ line: index + 1, text });
  });
  return [...byName.values()];
}

/** A line in the standard layout without its trailing comment; `null` for blank and comment lines. */
function normal(layout: LineLayout): string | null {
  if (layout.role === "blank" || layout.role === "comment") return null;
  return renderLine({ ...layout, comment: null });
}

/**
 * A unified diff of two units' lines without context or file headers; each
 * hunk starts with `@@ -<line>[,<n>] +<line>[,<n>] @@` in file line numbers.
 * `null` when the texts are the same.
 */
export function unitDiff(before: readonly UnitLine[], after: readonly UnitLine[]): string | null {
  const n = before.length;
  const m = after.length;
  const common: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      common[i]![j] = before[i]!.text === after[j]!.text ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }

  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i]!.text === after[j]!.text) {
      i++;
      j++;
      continue;
    }
    const removed: UnitLine[] = [];
    const added: UnitLine[] = [];
    while ((i < n || j < m) && !(i < n && j < m && before[i]!.text === after[j]!.text)) {
      if (j >= m || (i < n && common[i + 1]![j]! >= common[i]![j + 1]!)) removed.push(before[i++]!);
      else added.push(after[j++]!);
    }
    const range = (lines: UnitLine[], previous: UnitLine | undefined) => {
      const start = lines[0]?.line ?? previous?.line ?? 0;
      return lines.length === 1 ? `${start}` : `${start},${lines.length}`;
    };
    out.push(`@@ -${range(removed, before[i - removed.length - 1])} +${range(added, after[j - added.length - 1])} @@`);
    for (const line of removed) out.push(`-${line.text}`);
    for (const line of added) out.push(`+${line.text}`);
  }
  return out.length > 0 ? out.join("\n") : null;
}
