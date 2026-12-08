/**
 * The record on disk: plain sorted lines in small machine-written files named `.pal-record`, one per PAL folder,
 * beside the PAL files they speak about. One line per thing agreed or checked: a rule's wording, a rule's code, a
 * function, a test. Never a `.pal` file, so the PAL parser, formatter and editor views do not read it.
 *
 * A line is `<kind> <key> <fingerprint> <field>=<value> ...`, ASCII, space separated; a helper is the short
 * `fn <file> <name> <fingerprint> conds=[...] values=[...]` (per condition its shape's hash and 4 hex characters of
 * its text's, `<8 hex>.<4 hex>`, `[]` for none, and the hashes of the values a rule states, only when it has some; a
 * line from before they were kept has neither, and one from before the text was kept lists shapes alone, or before the
 * list one fingerprint, `conds=#<8 hex>`: each read as it is until the next write). Two branches that each add or
 * change different lines merge with Git's union
 * merge (the `.gitattributes` beside the files). One key written twice with different lines (both branches checked
 * the same thing differently) is dropped on read: that item opens again.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

import { loadConfig } from "../config/config.js";
import { writeLocalText } from "../engine/local-state.js";

export const RECORD_NAME = ".pal-record";
export const RECORD_HEADER = "# Written by pal-cli: commit it, do not edit. Deleting a line reopens what it records.";
/**
 * The record's version, written as a line of its own (`version 5`) under each file's header: version 5 holds code facts
 * read through the lang plugins' facts. A file without the line is version 4, its facts read by core's own readers
 * (re-read once, `rebaseRecord`); a pal-cli older than version 5 cannot read the line and refuses the file, and a newer
 * version is refused here.
 */
export const RECORD_VERSION = 5;
const VERSION_LINE = /^version (\d+)$/;
const ATTRIBUTES = `${RECORD_NAME} merge=union`;

/** One stored entry, as the record module keeps it in memory. */
export interface LineEntry {
  key: string;
  wording: string;
  digest: string;
  against?: string;
}
export type Section = "agreements" | "evidence" | "wordingAssessments" | "changeAssessments";
const TAG: Record<Section, string> = { agreements: "rule", evidence: "code", wordingAssessments: "wording", changeAssessments: "change" };
const SECTION = new Map(Object.entries(TAG).map(([section, tag]) => [tag, section as Section]));
/** Agreements are kept as indented JSON in memory (the reduced wording), the rest compact. */
const indentOf = (section: Section): 2 | undefined => section === "agreements" ? 2 : undefined;

/**
 * Paths in a line are written from the folder's own code where they fall under it (`./x.py` for `app/x.py` in the
 * record file of `pal/app`): a file's lines then do not repeat its folder.
 */
export interface LineContext { rel(path: string): string; abs(token: string): string }
const NO_CONTEXT: LineContext = { rel: (path) => path, abs: (token) => token };
export function folderContext(dir: string | null): LineContext {
  if (dir === null) return NO_CONTEXT;
  const prefix = dir ? `${dir}/` : "";
  return {
    rel: (path) => path.startsWith(prefix) && path.length > prefix.length ? `./${path.slice(prefix.length)}` : path,
    abs: (token) => token.startsWith("./") ? `${prefix}${token.slice(2)}` : token,
  };
}

// --- tokens ---------------------------------------------------------------------------------------------------

/** A token holds no space, no `%` and nothing outside printable ASCII: those are percent-encoded. */
const enc = (text: string, extra = ""): string => [...text].map((char) => {
  const code = char.codePointAt(0)!;
  return char === "%" || code <= 0x20 || code >= 0x7f || extra.includes(char) ? encodeURIComponent(char).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`) : char;
}).join("");
const dec = (token: string): string => decodeURIComponent(token);

const looksJson = (token: string): boolean =>
  /^["[{(~^]/.test(token) || token.startsWith("./") || /^(true|false|null)$/.test(token) || /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(token) || token === "";
/** Printable ASCII with none of these characters: written as it is inside a list. */
const safe = (value: unknown, forbidden: RegExp): value is string =>
  typeof value === "string" && /^[\x21-\x7e]+$/.test(value) && !/%/.test(value) && !forbidden.test(value);
const isPlain = (value: unknown, forbidden: RegExp): value is string =>
  typeof value === "string" && !looksJson(value) && !forbidden.test(value) && !/[\s%]/.test(value) && /^[\x21-\x7e]+$/.test(value);

/** A list of plain strings, `[a,b*2,c]`: a run of one value is written once with its count. */
function bareList(list: readonly unknown[]): string | null {
  if (!list.length || !list.every((item) => typeof item === "string" && /^[\x21-\x7e]+$/.test(item) && !/[,[\]*:%]/.test(item))) return null;
  const out: string[] = [];
  for (let at = 0; at < list.length;) {
    let end = at + 1;
    while (end < list.length && list[end] === list[at]) end++;
    out.push(end - at > 1 ? `${list[at]}*${end - at}` : String(list[at]));
    at = end;
  }
  return `[${out.join(",")}]`;
}
/** A list of objects with the same two string fields, `a:b(x:y,:z)`: an empty first value repeats the one before. */
function pairList(list: readonly unknown[]): string | null {
  const first = list[0];
  if (!list.length || !first || typeof first !== "object" || Array.isArray(first)) return null;
  const names = Object.keys(first);
  if (names.length !== 2 || !names.every((name) => /^[A-Za-z_]\w*$/.test(name))) return null;
  const [a, b] = names as [string, string];
  let previous: string | undefined;
  const items: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).join() !== names.join()) return null;
    const [x, y] = [(item as Record<string, unknown>)[a], (item as Record<string, unknown>)[b]];
    if (!safe(x, /[,():]/) || !safe(y, /[,()]/)) return null;
    items.push(`${x === previous ? "" : x}:${y}`);
    previous = x;
  }
  return `${a}:${b}(${items.join(",")})`;
}

/**
 * A value as one token: a plain string as it is; a list of plain strings `[a,b*2]`; a list of two-field objects
 * `a:b(x:y,:z)`; a list of anything else `~` and its JSON; any other value its JSON. A path under the folder's code
 * (a `file` field) is written from there.
 */
function encodeValue(name: string, value: unknown, ctx: LineContext): string {
  const file = name === "file" && typeof value === "string" ? ctx.rel(value) : value;
  if ((isPlain(file, /^$/) || (typeof file === "string" && file.startsWith("./") && safe(file, /^$/))) && decodeValue(name, file, ctx) === value) return file;
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    const short = bareList(value) ?? pairList(value.map((item) => item && typeof item === "object" && typeof (item as { file?: unknown }).file === "string"
      ? { ...item, file: ctx.rel((item as { file: string }).file) } : item));
    if (short !== null && JSON.stringify(decodeValue(name, short, ctx)) === JSON.stringify(value)) return short;
    return `~${enc(JSON.stringify(value))}`;
  }
  return enc(JSON.stringify(value));
}

function decodeValue(name: string, token: string, ctx: LineContext): unknown {
  const pair = /^([A-Za-z_]\w*):([A-Za-z_]\w*)\((.*)\)$/.exec(token);
  if (pair) {
    const [, a, b, body] = pair as unknown as [string, string, string, string];
    let previous = "";
    return body.split(",").map((item) => {
      const cut = item.indexOf(":");
      const x = item.slice(0, cut) || previous;
      previous = x;
      return { [a]: a === "file" ? ctx.abs(x) : x, [b]: item.slice(cut + 1) };
    });
  }
  if (token.startsWith("~")) return JSON.parse(dec(token.slice(1)));
  if (token.startsWith("[")) {
    if (token === "[]") return [];
    return token.slice(1, -1).split(",").flatMap((item) => {
      const run = /^(.*)\*(\d+)$/.exec(item);
      return run ? Array.from({ length: Number(run[2]) }, () => run[1]!) : [item];
    });
  }
  if (name === "file" && token.startsWith("./")) return ctx.abs(token);
  const text = dec(token);
  return looksJson(text) ? JSON.parse(text) : text;
}

/**
 * A key as one token: a JSON list of names is written `a|b|c` (`~` for none), any other key as it is. A rule's
 * routine reference that repeats its PAL file (`@app/x.pal::f` beside `pal/app/x.pal`) is written `^::f`; a code
 * key's file under the folder's code is written from there.
 */
const palRef = (file: string) => `@${file.slice(file.indexOf("/") + 1)}`;
function encodeKey(key: string, ctx: LineContext): string {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && parts.length > 1 && parts.every((part) => part === null || typeof part === "string") && JSON.stringify(parts) === key) {
      return parts.map((part, index) => {
        if (part === null) return "~";
        if (part === "") return "%00";
        const file = parts[1];
        if (index === 2 && typeof file === "string" && (part === palRef(file) || part.startsWith(`${palRef(file)}::`))) return `^${part.slice(palRef(file).length)}`;
        return enc(index === 1 && parts[0] === "impact" ? ctx.rel(part) : part, "|~^");
      }).join("|");
    }
  } catch { /* a plain key */ }
  const code = /^(stage|routines):(.*)$/.exec(key);
  return enc(code ? `${code[1]}:${ctx.rel(code[2]!)}` : key, "|~^");
}
function decodeKey(token: string, ctx: LineContext): string {
  if (!token.includes("|")) {
    const key = dec(token);
    const code = /^(stage|routines):(\.\/.*)$/.exec(key);
    return code ? `${code[1]}:${ctx.abs(code[2]!)}` : key;
  }
  const raw = token.split("|");
  const parts = raw.map((part) => part === "~" ? null : part === "%00" ? "" : part.startsWith("^") ? part : dec(part));
  if (parts[0] === "impact" && typeof parts[1] === "string") parts[1] = ctx.abs(parts[1]);
  if (typeof parts[2] === "string" && parts[2].startsWith("^") && typeof parts[1] === "string") parts[2] = `${palRef(parts[1])}${dec(parts[2].slice(1))}`;
  return JSON.stringify(parts);
}

// --- lines ----------------------------------------------------------------------------------------------------

const FIELD = /^[A-Za-z_]\w*$/;

/** One entry as one line; `decodeLine` gives the same entry back (checked: otherwise its wording is written whole). */
export function encodeLine(section: Section, entry: LineEntry, short: (text: string) => string, ctx: LineContext = NO_CONTEXT): string {
  const same = (line: string) => {
    const back = decodeLine(line, short, ctx);
    return back !== null && back.section === section && back.entry.key === entry.key && back.entry.wording === entry.wording &&
      back.entry.digest === entry.digest && back.entry.against === entry.against;
  };
  const helper = section === "evidence" && !entry.against ? helperLine(entry, short, ctx) : null;
  if (helper && same(helper)) return helper;
  const head = `${TAG[section]} ${encodeKey(entry.key, ctx)} ${entry.digest}${entry.against ? ` @against=${entry.against}` : ""}`;
  let value: unknown;
  try { value = JSON.parse(entry.wording); } catch { value = undefined; }
  if (value && typeof value === "object" && !Array.isArray(value) && JSON.stringify(value, null, indentOf(section)) === entry.wording &&
      Object.keys(value).every((name) => FIELD.test(name))) {
    const fields = Object.entries(value as Record<string, unknown>).map(([name, item]) => `${name}=${encodeValue(name, item, ctx)}`);
    const line = fields.length ? `${head} ${fields.join(" ")}` : `${head} {}`;
    if (same(line)) return line;
  }
  const raw = `${TAG[section]} ${encodeKey(entry.key, NO_CONTEXT)} ${entry.digest}${entry.against ? ` @against=${entry.against}` : ""} :${enc(entry.wording)}`;
  if (!same(raw) && !decodeLine(raw, short, NO_CONTEXT)) throw new Error(`Cannot write record entry ${entry.key}`);
  return raw;
}

function helperLine(entry: LineEntry, short: (text: string) => string, ctx: LineContext): string | null {
  try {
    const [kind, file, id, ...rest] = JSON.parse(entry.key) as unknown[];
    const data = JSON.parse(entry.wording) as { code?: unknown; conds?: unknown; values?: unknown };
    if (kind !== "impact" || rest.length || typeof file !== "string" || typeof id !== "string" || typeof data.code !== "string" ||
        !/^#[0-9a-f]{16}$/.test(data.code) || entry.digest !== short(entry.wording)) return null;
    // The condition and value hashes, when kept: `conds=[]` says there are none (a line without it is from before).
    const hashes = (list: unknown, form = /^[0-9a-f]{8}$/) => Array.isArray(list) && list.every((item) => typeof item === "string" && form.test(item)) ? bareList(list) ?? "[]" : null;
    // The older single fingerprint (`#` and 8 hex) is written back as read; the list is what a write keeps now.
    const conds = data.conds === undefined ? undefined : typeof data.conds === "string" && /^#[0-9a-f]{8}$/.test(data.conds) ? data.conds : hashes(data.conds, /^[0-9a-f]{8}(?:\.[0-9a-f]{4})?$/);
    if (conds === null) return null;
    const facts = conds === undefined ? "" : ` conds=${conds}${data.values === undefined ? "" : ` values=${hashes(data.values)}`}`;
    if (facts.includes("null")) return null;
    return `fn ${enc(ctx.rel(file), "|")} ${enc(id, "|")} ${data.code.slice(1)}${facts}`;
  } catch { return null; }
}

export function decodeLine(line: string, short: (text: string) => string, ctx: LineContext = NO_CONTEXT): { section: Section; entry: LineEntry } | null {
  const tokens = line.split(" ");
  const facts = tokens.slice(4).map((token) => /^(conds)=(#[0-9a-f]{8}|\[[0-9a-f,*.]*\])$/.exec(token) ?? /^(values)=(\[[0-9a-f,*]*\])$/.exec(token));
  if (tokens[0] === "fn" && tokens.length >= 4 && tokens.length <= 6 && /^[0-9a-f]{16}$/.test(tokens[3]!) && facts.every(Boolean) &&
      facts.map((match) => match![1]).join() === ["conds", "values"].slice(0, facts.length).join()) {
    const [conds, values] = facts.map((match, index) => index === 0 && match![2]!.startsWith("#") ? match![2] : decodeValue(match![1]!, match![2]!, ctx));
    const wording = JSON.stringify({ code: `#${tokens[3]}`, ...(conds ? { conds, ...(values ? { values } : {}) } : {}) });
    return { section: "evidence", entry: { key: JSON.stringify(["impact", ctx.abs(dec(tokens[1]!)), dec(tokens[2]!)]), wording, digest: short(wording) } };
  }
  const section = SECTION.get(tokens[0] ?? "");
  if (!section || tokens.length < 4 || !/^[0-9a-f]{16}$/.test(tokens[2]!)) return null;
  const raw = tokens.length >= 4 && tokens[tokens.length - 1]!.startsWith(":") && !tokens[tokens.length - 1]!.includes("=");
  const entry: LineEntry = { key: decodeKey(tokens[1]!, raw ? NO_CONTEXT : ctx), wording: "", digest: tokens[2]! };
  let rest = tokens.slice(3);
  if (rest[0]?.startsWith("@against=")) { entry.against = rest[0].slice("@against=".length); rest = rest.slice(1); }
  if (rest.length === 1 && rest[0]!.startsWith(":")) return { section, entry: { ...entry, wording: dec(rest[0]!.slice(1)) } };
  const value: Record<string, unknown> = {};
  if (!(rest.length === 1 && rest[0] === "{}")) {
    for (const field of rest) {
      const cut = field.indexOf("=");
      if (cut < 1 || !FIELD.test(field.slice(0, cut))) return null;
      value[field.slice(0, cut)] = decodeValue(field.slice(0, cut), field.slice(cut + 1), ctx);
    }
  }
  return { section, entry: { ...entry, wording: JSON.stringify(value, null, indentOf(section)) } };
}

// --- files ----------------------------------------------------------------------------------------------------

/** Where the record's files live: one per PAL folder, under each source's PAL folder (or `pal/`). */
export interface RecordLayout {
  /** The folders searched for record files, and given a `.gitattributes`. */
  roots: string[];
  /** The PAL folder of a source file, or `null` when no source holds it. */
  folderOfSource(file: string): string | null;
  /** The folder for entries that belong to no rule's PAL file and no source. */
  home: string;
  /** The code folder a PAL folder speaks about, or `null`: paths under it are written from there. */
  sourceDirOf(folder: string): string | null;
}

export function recordLayout(root: string): RecordLayout {
  let sources: { pal: string; path: string }[] = [];
  try { sources = loadConfig(root).config?.sources ?? []; } catch { sources = []; }
  const clean = (path: string) => posix.normalize(path.replace(/\\/g, "/")).replace(/^\.\/?|\/$/g, "");
  const pals = sources.map(({ pal }) => clean(pal)).filter(Boolean);
  const under = (path: string, folder: string) => folder === "" || path === folder || path.startsWith(`${folder}/`);
  const home = pals.length && !pals.some((pal) => under(pal, "pal")) ? [...pals].sort((a, b) => a.length - b.length)[0]! : "pal";
  const roots = [home, ...pals].filter((folder, index, all) => !all.some((other, at) => at !== index && other !== folder && under(folder, other)) &&
    all.indexOf(folder) === index);
  const owned = sources.map(({ pal, path }) => ({ pal: clean(pal), path: clean(path) })).sort((a, b) => b.path.length - a.path.length);
  return {
    roots, home,
    sourceDirOf(folder) {
      const source = [...owned].sort((a, b) => b.pal.length - a.pal.length).find(({ pal }) => under(folder, pal));
      if (!source) return null;
      const rest = folder.slice(source.pal.length).replace(/^\//, "");
      return [source.path, rest].filter(Boolean).join("/");
    },
    folderOfSource(file) {
      const source = owned.find(({ path }) => under(file, path));
      if (!source) return null;
      const rest = source.path ? file.slice(source.path.length + 1) : file;
      const folder = posix.dirname(rest);
      return folder === "." ? source.pal : `${source.pal}/${folder}`;
    },
  };
}

/** Every record file under the layout's folders, as repository paths, sorted. */
export function recordFiles(root: string, layout: RecordLayout): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    let names: import("node:fs").Dirent[];
    try { names = readdirSync(join(root, folder), { withFileTypes: true }); } catch { return; }
    for (const item of names) {
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory()) walk(path);
      else if (item.name === RECORD_NAME && item.isFile()) found.push(path);
    }
  };
  for (const folder of layout.roots) walk(folder);
  return [...new Set(found)].sort();
}

/** The entries of these files, by section. A key written twice the same way counts once; differently, not at all. */
/** The code folder a file's `./` paths are under, as its header states it (`# ./ = app/x`, `.` for the root). */
const DIR_LINE = /^# \.\/ = (.+)$/m;
export function readLines(texts: readonly string[], short: (text: string) => string): Record<Section, LineEntry[]> & { older: Set<string> } {
  const out: Record<Section, Map<string, LineEntry | null>> = { agreements: new Map(), evidence: new Map(), wordingAssessments: new Map(), changeAssessments: new Map() };
  const seen = new Set<string>();
  // The code entries of a file written before version 5: their facts were read by core's own readers.
  const older = new Set<string>();
  for (const text of texts) {
    const dir = DIR_LINE.exec(text)?.[1];
    const ctx = folderContext(dir === undefined ? null : dir === "." ? "" : dec(dir));
    const versions = text.split("\n").flatMap((raw) => { const found = VERSION_LINE.exec(raw.trim()); return found ? [Number(found[1])] : []; });
    if (versions.some((version) => version > RECORD_VERSION)) throw new Error("Unsupported project record version.");
    const old = !versions.length || Math.min(...versions) < RECORD_VERSION;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || VERSION_LINE.test(line)) continue;
      const decoded = decodeLine(line, short, ctx);
      if (!decoded) throw new Error(`Unreadable record line: ${line.slice(0, 80)}`);
      if (old && decoded.section === "evidence") older.add(decoded.entry.key);
      const id = `${decoded.section}\0${decoded.entry.key}`;
      const map = out[decoded.section];
      const before = map.get(decoded.entry.key);
      if (before === undefined && !seen.has(id)) map.set(decoded.entry.key, decoded.entry);
      else if (before && JSON.stringify(before) !== JSON.stringify(decoded.entry)) map.set(decoded.entry.key, null);
      seen.add(id);
    }
  }
  const list = (map: Map<string, LineEntry | null>) => [...map.values()].filter((entry): entry is LineEntry => entry !== null);
  return { agreements: list(out.agreements), evidence: list(out.evidence), wordingAssessments: list(out.wordingAssessments), changeAssessments: list(out.changeAssessments), older };
}

/**
 * Each file's text: a header (with the code folder its `./` paths are under), the record's version when given (a record
 * whose older facts are not all re-read yet is written without it, so it is re-read later), then its lines sorted.
 */
export function fileTexts(lines: ReadonlyMap<string, string[]>, dirs: ReadonlyMap<string, string | null>, version?: number): Map<string, string> {
  return new Map([...lines].filter(([, list]) => list.length).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, list]) => {
      const dir = dirs.get(path);
      const where = dir === null || dir === undefined ? "" : `# ./ = ${dir === "" ? "." : enc(dir)}\n`;
      return [path, `${RECORD_HEADER}\n${where}${version === undefined ? "" : `version ${version}\n`}${[...new Set(list)].sort().join("\n")}\n`];
    }));
}

/**
 * Writes the files that changed, removes those no longer needed and keeps the union merge rule beside them. Every new
 * text is written to a temporary file first, so a failed write changes no record file; then each is moved in place.
 */
export function writeFiles(root: string, layout: RecordLayout, texts: ReadonlyMap<string, string>, existing: readonly string[]): void {
  const changed = [...texts].filter(([path, text]) => { try { return readFileSync(join(root, path), "utf8") !== text; } catch { return true; } });
  const staged: [string, string][] = [];
  try {
    for (const [path, text] of changed) {
      const at = join(root, path);
      mkdirSync(dirname(at), { recursive: true });
      const temporary = `${at}.${process.pid}.tmp`;
      writeFileSync(temporary, text, { flag: "wx" });
      staged.push([temporary, at]);
    }
    for (const [temporary, at] of staged) renameSync(temporary, at);
  } finally {
    for (const [temporary] of staged) { try { unlinkSync(temporary); } catch { /* moved in place */ } }
  }
  for (const path of existing) if (!texts.has(path)) { try { unlinkSync(join(root, path)); } catch { /* gone already */ } }
  if (!texts.size) return;
  for (const folder of layout.roots) {
    if (![...texts.keys()].some((path) => folder === "" || path.startsWith(`${folder}/`))) continue;
    const at = join(root, folder, ".gitattributes");
    let current = "";
    try { current = readFileSync(at, "utf8"); } catch { current = ""; }
    if (current.split("\n").some((line) => line.trim() === ATTRIBUTES)) continue;
    mkdirSync(dirname(at), { recursive: true });
    writeLocalText(at, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${ATTRIBUTES}\n`);
  }
}

export const hasFile = (root: string, path: string): boolean => existsSync(join(root, path));
