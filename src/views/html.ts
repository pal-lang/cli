/**
 * A view as one self-contained HTML page: the third renderer. It reads only views (the target's level and, for the
 * page to drill down offline, the levels below it) and writes them into the page as JSON beside the page's own CSS
 * and JavaScript (`templates/view/`, hand-written, no library). Nothing is fetched: no script, style, font or image
 * from anywhere, and the page's content security policy forbids every request. The same views give the same bytes:
 * no timestamp, no random id.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COLOURS, VIEW_SCHEMA, type View } from "./model.js";

/** The two line terminators JavaScript reads inside a string and JSON does not: written as escapes. */
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

const TEMPLATES = fileURLToPath(new URL("../../../templates/view/", import.meta.url));

/** The page's three parts, read once a run. */
let parts: { html: string; css: string; js: string } | null = null;
function templates(): { html: string; css: string; js: string } {
  parts ??= { html: readFileSync(`${TEMPLATES}view.html`, "utf8"), css: readFileSync(`${TEMPLATES}view.css`, "utf8"), js: readFileSync(`${TEMPLATES}view.js`, "utf8") };
  return parts;
}

/** The largest page this renderer writes, in bytes: a page past it leaves levels out and says which (`fitted`). */
export const PAGE_CAP = 3_000_000;

export interface PageOptions {
  /** The workspace root, for links that open a place in the editor (`vscode://file/…`); null: places as text only. */
  root: string | null;
  /** Sentences the page shows under LIMITS: what it does not hold, each with the command that prints it. */
  notes: readonly string[];
}

/** What the page's script reads: the schema, the root, the notes, each state's colour, and the levels, packed. */
export interface PageData {
  schema: typeof VIEW_SCHEMA;
  root: string | null;
  notes: string[];
  colours: Record<string, string>;
  table: unknown[];
  levels: unknown;
}

/** The page: the template with its title, style, script and data filled in. */
export function viewHtml(levels: readonly View[], options: PageOptions): string {
  const first = levels[0]!;
  const { html, css, js } = templates();
  const data = pageData(levels, options);
  // JSON inside a script element: `<` is written as its escape, so no `</script>` or `<!--` can end it early.
  const json = JSON.stringify(data).replace(/</g, "\\u003c").split(LS).join("\\u2028").split(PS).join("\\u2029");
  const fill: Record<string, string> = { TITLE: escapeHtml(first.title), COMMAND: escapeHtml(first.command), STYLE: css.trimEnd(), SCRIPT: js.trimEnd(), DATA: json };
  return html.replace(/<!--PAL:([A-Z]+)-->/g, (whole, name: string) => fill[name] ?? whole);
}

export function pageData(levels: readonly View[], options: PageOptions): PageData {
  const packed = pack(levels);
  return { schema: VIEW_SCHEMA, root: options.root, notes: [...options.notes], colours: { ...COLOURS[levels[0]!.name] }, table: packed.table, levels: packed.value };
}

/** The bytes of a page, as UTF-8. */
export const pageSize = (page: string): number => Buffer.byteLength(page, "utf8");

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Shared values written once: every object, array or string of at least `MIN` characters (as JSON) that occurs twice
 * or more in the levels is kept in `table` and written in its place as `{"$": index}`, in the order first met. The
 * levels repeat most of what they hold (a file's node on its part, its folder and its own level; an intent's node in
 * the forest and beside each intent it serves), so this is most of the page's size. Equal values are found by a key
 * made of their parts' numbers (hash-consing), so no value's JSON is built to compare it. `unpack` in the page's
 * script reverses it; the model has no key named `$`.
 */
const MIN = 24;

export function pack(value: unknown): { table: unknown[]; value: unknown } {
  const strings = new Map<string, number>();
  const keys = new Map<string, number>();
  const objects = new WeakMap<object, number>();
  const sizes: number[] = [];
  const counts: number[] = [];
  const made = (size: number) => { sizes.push(size); counts.push(0); return sizes.length - 1; };
  // The number of a value: equal values, equal numbers. A value met again by identity is counted again without its
  // parts: they are written inside it, once, when it is shared, and when it is too small to share so are they.
  const number = (one: unknown): number => {
    if (typeof one === "string") {
      let id = strings.get(one);
      if (id === undefined) { id = made(one.length + 2); strings.set(one, id); }
      counts[id]! += 1;
      return id;
    }
    if (one === null || typeof one !== "object") return -1;
    const known = objects.get(one);
    if (known !== undefined) { counts[known]! += 1; return known; }
    let size = 2;
    let key: string;
    if (Array.isArray(one)) {
      const parts: number[] = [];
      for (const item of one) { const id = number(item); parts.push(id); size += (id < 0 ? String(JSON.stringify(item)).length : sizes[id]!) + 1; }
      key = `a${parts.join(",")}|${parts.map((id, index) => (id < 0 ? JSON.stringify(one[index]) : "")).join(",")}`;
    } else {
      const parts: string[] = [];
      for (const [name, item] of Object.entries(one)) {
        if (item === undefined) continue;
        const id = number(item);
        parts.push(`${name}\u0001${id < 0 ? `p${JSON.stringify(item)}` : id}`);
        size += name.length + 3 + (id < 0 ? String(JSON.stringify(item)).length : sizes[id]!) + 1;
      }
      key = `o${parts.join("\u0002")}`;
    }
    let id = keys.get(key);
    if (id === undefined) { id = made(size); keys.set(key, id); }
    counts[id]! += 1;
    objects.set(one, id);
    return id;
  };
  number(value);
  const table: unknown[] = [];
  const index = new Map<number, number>();
  const write = (one: unknown): unknown => {
    if (one === null || (typeof one !== "object" && typeof one !== "string")) return one;
    const id = typeof one === "string" ? strings.get(one)! : objects.get(one)!;
    if (counts[id]! > 1 && sizes[id]! >= MIN) {
      let at = index.get(id);
      if (at === undefined) {
        at = table.length;
        index.set(id, at);
        table.push(null);
        table[at] = typeof one === "string" ? one : shallow(one, write);
      }
      return { $: at };
    }
    return typeof one === "string" ? one : shallow(one, write);
  };
  return { table, value: write(value) };
}

function shallow(one: object, write: (value: unknown) => unknown): unknown {
  if (Array.isArray(one)) return one.map(write);
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(one)) if (item !== undefined) out[name] = write(item);
  return out;
}

/** `pack` reversed: the values as they were (the page's script does the same). */
export function unpack(table: readonly unknown[], value: unknown): unknown {
  const made: unknown[] = new Array(table.length);
  const done: boolean[] = new Array(table.length).fill(false);
  const read = (one: unknown): unknown => {
    if (Array.isArray(one)) return one.map(read);
    if (one && typeof one === "object") {
      const keys = Object.keys(one);
      if (keys.length === 1 && keys[0] === "$") {
        const at = (one as { $: number }).$;
        if (!done[at]) { made[at] = read(table[at]); done[at] = true; }
        return made[at];
      }
      const out: Record<string, unknown> = {};
      for (const name of keys) out[name] = read((one as Record<string, unknown>)[name]);
      return out;
    }
    return one;
  };
  return read(value);
}
