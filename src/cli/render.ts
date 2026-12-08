/**
 * The output grammar every command's text follows (`pal-cli docs workflow/reading`): one layout for a terminal and a
 * pipe, the meaning carried by the words and their devices, colour only repeating what the text already says.
 *
 *   title       `<command>: <scope>` on the first line, at column 0
 *   heading     a column-0 line after a blank line (or an upper-case label with its value beside it); what belongs to
 *               it is indented under it
 *   intent      `[slug]` is an intent's name; its agreed words are quoted “…”
 *   note        a person's note: `[tag]` and their words in ‘…’
 *   location    `path:line` or `path:line-line`
 *   instruction a line that starts `Next:`, `Then:`, `Run:`, `Wait:` or `Once the human answers:`; a command is
 *               `pal-cli …` and is never broken across lines
 *   owner       "for the human" / "for you" in the heading or sentence that lists the items
 *   width       100 columns: a longer prose line wraps at a space, its continuation under the line's last column
 *               (or two more than its indent); code, PAL source and diffs are printed as they are
 */
import { KINDS } from "@pal-lang/sdk";
import { IDENTIFIER } from "@pal-lang/sdk/lang";

/** The fixed width a prose line wraps at. */
export const WIDTH = 100;

// ---------------------------------------------------------------------------------------------------------------
// One spelling per file: a location is the repository path as Git has it. The commands name a file by its source
// (`@app/services/x.py`) in many places; the text says it once, as `src/services/x.py`. A symbol id
// (`@app/services/x::name`) keeps its source: it is an argument PAL takes, not a place.

let sourcePaths: { alias: string; path: string }[] = [];
let workspaceRoot: string | null = null;

/**
 * The workspace's sources (pal.toml), read when a command loads it: their aliases name repository folders; and its
 * root, so an absolute path inside it is printed relative to it.
 */
export function useSourcePaths(sources: readonly { alias: string; path: string }[], root?: string): void {
  sourcePaths = sources.map(({ alias, path }) => ({ alias, path }));
  if (root !== undefined) workspaceRoot = root.replace(/\/+$/, "");
}

// `@alias/` then a file with an extension; not a module id (no extension) and not a symbol id's file (`…::name`).
const ALIASED = /(?<![\w/@.-])@([a-z][a-z0-9_]*)\/((?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.[A-Za-z]\w*)(?![\w.]|::)/g;

let httpSources: ReadonlySet<string> | null = null;

/** The sources with a framework that serves HTTP (`httpOf`), read when a command loads the workspace. */
export function useHttpSources(aliases: Iterable<string>): void {
  httpSources = new Set(aliases);
}

/**
 * Whether a source (`null`: any source) has a framework that serves HTTP: the words of routes, paths and requests are
 * its. Before a command loads a workspace, true.
 */
export function servesHttp(alias: string | null): boolean {
  if (httpSources === null) return true;
  return alias === null ? httpSources.size > 0 : httpSources.has(alias);
}

let webWords: boolean | null = null;

/** Whether the workspace has a source with a framework that serves HTTP, or a template engine on. */
export function useWebWorkspace(on: boolean): void {
  webWords = on;
}

/** Whether the views of the web (the journey, a request's flow) are said: before a command loads a workspace, true. */
export function webWorkspace(): boolean {
  return webWords ?? true;
}

let storyWords: boolean | null = null;

/** Whether the workspace's PAL has a `^^` line: the storyboard has something to show. */
export function useStoryboardWorkspace(on: boolean): void {
  storyWords = on;
}

/** Whether the storyboard is listed among the views: before a command loads a workspace, true. */
export function storyboardWorkspace(): boolean {
  return storyWords ?? true;
}

/** The repository folder of a source, `src/` for `@app`; `null` for an alias no source has. */
export function sourceFolder(alias: string): string | null {
  const source = sourcePaths.find((one) => one.alias === alias);
  return source ? (source.path === "." ? "./" : `${source.path}/`) : null;
}

/** `@app/services/x.py:12` is `src/services/x.py:12`: every location of a line in its repository spelling. */
// A folder by its source: `@app/services/` (with its closing slash).
const ALIASED_DIR = /(?<![\w/@.-])@([a-z][a-z0-9_]*)\/((?:[\w.-]+\/)+)(?=[\s,;)]|$)/g;

// A symbol id by its source: `@app/services/x::name` (the module, then `::`).
const ALIASED_SYMBOL = /(?<![\w/@.-])(@[a-z][a-z0-9_]*\/(?:[\w.-]+\/)*[\w.-]+)::/g;
// A source by its alias alone: `@app` (in a command, a heading).
const ALIAS = /(?<![\w/@.-])@([a-z][a-z0-9_]*)(?![\w/@(-]|\.\w)/g;

let modulePaths: (() => ReadonlyMap<string, string>) | null = null;
let modules: ReadonlyMap<string, string> | null = null;

/**
 * Module id to repository path (`@app/services/x` is `src/services/x.py`), asked for only when a line holds a symbol
 * id: the text prints a symbol in path form, `app/services/x.py::name`, which every command takes as well.
 */
export function useModulePaths(table: () => ReadonlyMap<string, string>, tests?: () => ReadonlyMap<string, string>): void {
  modulePaths = table;
  modules = null;
  testFiles = tests ?? null;
  tested = null;
}

// A test is printed in its runner's form (`Class::name`: its language plugin's `testId`), also inside a symbol id:
// `tests/x.py::Class::name`. The test files, each with what joins its names.
let testFiles: (() => ReadonlyMap<string, string>) | null = null;
let tested: ReadonlyMap<string, string> | null = null;
// A file and a dotted symbol id after PAL's `::`, its names as core's default reads names.
const TEST_SYMBOL = new RegExp(String.raw`(?<![\w/@.-])((?:[\w.-]+\/)*[\w.-]+\.[A-Za-z]\w*)::(${IDENTIFIER}(?:\.${IDENTIFIER})+)`, "gu");

// A symbol id whose module no source alias names (a test file's): `tests/test_x::name`.
const BARE_SYMBOL = /(?<![\w/@.:-])((?:[\w.-]+\/)+[\w-]+)::/g;

function testNames(line: string): string {
  if (!testFiles || !line.includes("::")) return line;
  return line.replace(TEST_SYMBOL, (whole, file: string, id: string) => {
    tested ??= testFiles!();
    const separator = tested.get(file);
    return separator !== undefined ? `${file}::${id.replaceAll(".", separator)}` : whole;
  });
}

/**
 * Marks a span the text prints as its file writes it: no location in it is respelled (a glossary file's
 * `@backend/todos::Nope`, which the reader finds in that file only as written). The marks never reach the output.
 */
const AS_WRITTEN = "\u0003"; // \u0001 and \u0002 are other commands' marks (status sections, context's non-breaking space).

export function asWritten(text: string): string {
  return `${AS_WRITTEN}${text}${AS_WRITTEN}`;
}

export function repoLocations(line: string): string {
  if (line.includes(AS_WRITTEN)) return line.split(AS_WRITTEN).map((part, at) => at % 2 ? part : respelled(part)).join("");
  return respelled(line);
}

function respelled(line: string): string {
  if (workspaceRoot && line.includes(`${workspaceRoot}/`)) line = line.split(`${workspaceRoot}/`).join("");
  if (line.includes("::") && modulePaths) {
    line = line.replace(BARE_SYMBOL, (whole, module: string) => {
      modules ??= modulePaths!();
      const path = modules.get(module);
      return path ? `${path}::` : whole;
    });
  }
  if (!sourcePaths.length || !line.includes("@")) return testNames(line);
  const swap = (whole: string, alias: string, rest: string) => {
    const source = sourcePaths.find((one) => one.alias === alias);
    if (!source) return whole;
    return source.path === "." ? rest : `${source.path}/${rest}`;
  };
  if (line.includes("::") && modulePaths) {
    line = line.replace(ALIASED_SYMBOL, (whole, module: string) => {
      modules ??= modulePaths!();
      const path = modules.get(module);
      if (path) return `${path}::`;
      // A module that is its file (`@app/x.py::name`): its source's folder for the alias.
      const file = /^@([a-z][a-z0-9_]*)\/(.*\.[A-Za-z]\w*)$/.exec(module);
      const source = file ? sourcePaths.find((one) => one.alias === file[1]) : undefined;
      return source ? `${source.path === "." ? file![2] : `${source.path}/${file![2]}`}::` : whole;
    });
  }
  line = line.replace(ALIASED, swap).replace(ALIASED_DIR, swap);
  line = testNames(line);
  if (!line.includes("@")) return line;
  return line.replace(ALIAS, (whole, alias: string) => {
    const source = sourcePaths.find((one) => one.alias === alias);
    return source ? source.path : whole;
  });
}

/** A line that starts with it is printed as it is (code, PAL source, a diff): never wrapped. Stripped by `layout`. */
export const VERBATIM = "\u0000";

/** `text` as one verbatim line per line. */
export function verbatim(text: string): string {
  return text.split("\n").map((line) => `${VERBATIM}${line}`).join("\n");
}

/** An intent's (or a case's) agreed words, quoted. */
export function words(text: string): string {
  return `“${text}”`;
}

/** A person's note, quoted. */
export function noteWords(text: string): string {
  return `‘${text}’`;
}

// ---------------------------------------------------------------------------------------------------------------
// Commands: `pal-cli` and the words that are its arguments, so a command is never split and is painted as one.

const SUBCOMMANDS: Record<string, readonly string[] | "one"> = {
  review: ["resolve"], approve: ["preview", "record"], internal: ["refs", "calls"], refs: ["h", "v"], calls: [], lsp: ["serve"],
  plugin: ["list", "show", "add", "trust", "remove"], docs: "one", sdp: "one", note: "one", status: ["changed"], glossary: "one",
  hub: ["status", "push", "connect", "tasks", "task"],
};
const VALUED = new Set(["--part", "--section", "--code", "--base", "--select", "--disposition", "--kind", "--match", "--depth", "--limit",
  "--offset", "--category", "--scope", "--snapshot", "--root", "--source", "--package", "--up", "--down", "--symbol",
  "--instruction-file", "--impact-offset", "--rationale", "--reason", "--view", "--format", "--domain", "--entity", "--out",
  "--reject", "--amend", "--ask", "--needs", "--brief", "--done", "--note"]);
const ARG = /^(?:[.@'"<{\-/~*!]|\d|[^\s]*[/.:=@_][^\s]*$|HEAD|changed$|h$|v$|[a-z]+=)/;

/** The end (exclusive) of the command that starts at `start` (at `pal-cli`), within `line`. */
export function commandEnd(line: string, start: number): number {
  let at = start + "pal-cli".length;
  let index = 0;
  let sub: string | null = null;
  let valued = false;
  // `--section areas` takes an area by its name as an argument: a bare word (`account`) is the command's.
  let areas = false;
  // `plugin <verb> <kind> <id>`: the kind and the id are the command's (`pal-cli plugin trust framework mine`).
  let plugin = 0;
  // `hub task <name>`: the word after `task` names the task.
  let hubTask = false;
  let quote: string | null = null;
  let end = at;
  while (at < line.length) {
    if (line[at] !== " ") break;
    const from = at + 1;
    let to = from;
    // A quoted word runs to its closing quote, spaces included.
    if (line[from] === "'" || line[from] === '"') {
      quote = line[from]!;
      const close = line.indexOf(quote, from + 1);
      if (close < 0) break;
      to = close + 1;
      while (to < line.length && line[to] !== " ") to++;
    } else {
      while (to < line.length && line[to] !== " ") to++;
    }
    let token = line.slice(from, to);
    if (!token) break;
    // Punctuation that closes a sentence or an aside ends the command after this word.
    const trail = /[,;)]+$|(?<=[^.])\.$|:$/.exec(token);
    const bare = trail && token !== "." && !token.startsWith("'") ? token.slice(0, trail.index) : token;
    let accept = false;
    if (index === 0) accept = /^[a-z][a-z-]*$/.test(bare) || bare === "--help" || bare === "--version";
    else if (valued || areas) accept = true;
    else if (index === 1 && sub !== null && SUBCOMMANDS[sub] === "one" && /^[\w/.-]+$/.test(bare) && !/^(lists?|shows?|prints?|then|and|or|to|for|with|is|are|re-checks|closes|records|writes)$/.test(bare)) accept = true;
    else if (index === 1 && sub !== null && Array.isArray(SUBCOMMANDS[sub]) && (SUBCOMMANDS[sub] as readonly string[]).includes(bare)) accept = true;
    else if (sub === "plugin" && index === 2 && (KINDS as readonly string[]).includes(bare)) accept = true;
    else if (sub === "plugin" && index === 3 && plugin === 2 && /^[a-z0-9][\w.-]*(?:@\S+)?$/.test(bare)) accept = true;
    // `hub task <number or id>`: the task's name is the command's (`pal-cli hub task T-12 --accept`).
    else if (sub === "hub" && index === 2 && hubTask && /^[\w.-]+$/.test(bare)) accept = true;
    // A source's folder by its bare name (`pal-cli survey app`), as the text names a source.
    else accept = (ARG.test(bare) && !/^-\s|^—/.test(bare)) || sourcePaths.some((source) => source.path === bare);
    if (!accept) break;
    if (index === 0) sub = bare;
    if (sub === "plugin" && index === 2 && (KINDS as readonly string[]).includes(bare)) plugin = 2;
    if (sub === "hub" && index === 1) hubTask = bare === "task";
    areas = sub === "survey" && valued && bare === "areas";
    valued = VALUED.has(bare);
    index++;
    end = from + bare.length;
    if (bare !== token) break;
    at = to;
  }
  void quote;
  return end;
}

/** Each command span in a line: [start, end). */
export function commandSpans(line: string): [number, number][] {
  const spans: [number, number][] = [];
  const pattern = /(?<![\w/-])pal-cli(?![\w-])/g;
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    const end = commandEnd(line, match.index);
    spans.push([match.index, end]);
    pattern.lastIndex = Math.max(end, match.index + 7);
  }
  return spans;
}

// ---------------------------------------------------------------------------------------------------------------
// Layout: wrapping at WIDTH with a hanging indent.

const LOCATION = /(?:@[\w.-]+\/)?(?:[\w.-]+\/)*[\w.-]+\.[A-Za-z]\w*(?::\d+(?:-\d+)?(?::\d+)?|::[\w.[\]:-]+)/g;

/** Where a wrapped line's continuation starts: under its last column when that starts early, else two more. */
export function continuationIndent(line: string): number {
  return Math.min(hanging(line), 60);
}

/**
 * A table row (two or more gaps of three spaces between cells): only its last cell wraps, under that cell's start,
 * when the cell starts early enough; else the row is printed whole (-1), so its columns stay columns.
 */
function tableHang(line: string): number | null {
  const gaps = [...line.matchAll(/(?<=\S) {3,}(?=\S)/g)];
  if (gaps.length < 2) return null;
  const last = gaps.at(-1)!;
  const start = last.index + last[0].length;
  return start <= WIDTH - 40 ? start : -1;
}

function hanging(line: string): number {
  const table = tableHang(line);
  if (table !== null) return table;
  const indent = /^ */.exec(line)![0].length;
  const bullet = /^( *)(- |• |\d+\. |\+ )/.exec(line);
  if (bullet) return bullet[0].length;
  // An upper-case label at column 0 (context's TARGET, SERVES, RELIES ON): under its value.
  const label = /^[A-Z][A-Z ]*[A-Z] +(?=\S)/.exec(line);
  if (label && label[0].length <= 12) return label[0].length;
  let column = -1;
  const gap = / {2,}(?=\S)/g;
  for (let match = gap.exec(line); match; match = gap.exec(line)) {
    const at = match.index + match[0].length;
    if (match.index > indent && at <= 56) column = at;
  }
  // A last column that starts late leaves too little room: two more than the indent instead.
  if (column > indent && WIDTH - column >= 48) return column;
  // A short label ("Next: ", "Open items: ", "Proof [case] · "): under the text after it.
  // A label with its qualifier ("For you (outside it): ") hangs under its text too.
  const named = /^( *)((?:[A-Z][A-Za-z ]{0,18}(?: \([^()]{1,30}\))?|Proof \[\w+\]|Once the human answers): )/.exec(line);
  if (named && named[0].length <= 40) return named[0].length;
  return indent + 2;
}

/** Spans that a break may not fall inside: commands and locations. */
function unbreakable(line: string): [number, number][] {
  const spans = commandSpans(line);
  for (const match of line.matchAll(LOCATION)) spans.push([match.index, match.index + match[0].length]);
  return spans;
}

/** One prose line wrapped at WIDTH. */
export function wrapLine(line: string, width = WIDTH): string[] {
  if (line.length <= width) return [line];
  if (/^ *pal-cli /.test(line)) return [line];
  // A label whose command does not fit beside it: the command alone on the next line, two in, whole (a command is
  // never broken, and a line past the width holds nothing but it).
  const labelled = /^( *)(\S(?:[^:;.]|\.(?! ))*: )(pal-cli .*)$/.exec(line);
  if (labelled && commandEnd(labelled[3]!, 0) === labelled[3]!.length && labelled[1]!.length + labelled[2]!.length + labelled[3]!.length > width) {
    const [, indent, label, command] = labelled;
    // Under the value of a label column (context's NEXT), else two in from the line's indent.
    const column = /^[A-Z][A-Z ]*[A-Z] +(?=\S)/.exec(line);
    const base = column && column[0].length <= 12 ? column[0].length : indent!.length;
    return [`${indent}${label!.trimEnd()}`, `${" ".repeat(base + 2)}${command}`];
  }
  const hang = continuationIndent(line);
  if (hang < 0) return [line];
  const locked = unbreakable(line);
  const breakable = (at: number) => !locked.some(([start, end]) => at > start && at < end);
  const out: string[] = [];
  let rest = line;
  let first = true;
  let offset = 0;
  while (rest.length > width) {
    const lead = first ? 0 : hang;
    // The last space at or before the width that is not inside a command or a location, past the indent.
    let cut = -1;
    // The first line keeps at least one word (or whole command or location) after its label or first column, so a
    // label is never left alone above its value.
    const unitEnd = (from: number) => {
      const span = locked.find(([start, end]) => start <= from + offset && end > from + offset);
      const word = rest.indexOf(" ", from);
      return Math.max(span ? span[1] - offset : 0, word < 0 ? rest.length : word);
    };
    const min = first ? Math.max(/^ */.exec(rest)![0].length + 1, hang < rest.length ? unitEnd(hang) : 0) : hang + 1;
    for (let at = Math.min(width, rest.length - 1); at >= min; at--) {
      if (rest[at] === " " && rest[at - 1] !== " " && rest[at + 1] !== " " && breakable(offset + at - lead)) { cut = at; break; }
    }
    // No single space fits: the start of a wider gap between two parts of the line (`place  code   (why)`).
    if (cut < 0) for (let at = Math.min(width, rest.length - 1); at >= min; at--) {
      if (rest[at] === " " && rest[at - 1] !== " " && rest[at + 1] === " " && breakable(offset + at - lead)) { cut = at; break; }
    }
    if (cut < 0) {
      // Nothing fits: break at the first allowed space after the width, or keep the line whole.
      for (let at = width + 1; at < rest.length; at++) {
        if (rest[at] === " " && rest[at - 1] !== " " && rest[at + 1] !== " " && breakable(offset + at - lead)) { cut = at; break; }
      }
      if (cut < 0) break;
    }
    out.push(rest.slice(0, cut).trimEnd());
    let next = cut;
    while (rest[next] === " ") next++;
    offset += next - lead;
    rest = " ".repeat(hang) + rest.slice(next);
    first = false;
  }
  out.push(rest);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// One set of instruction labels (docs workflow/reading): a line whose label leads to a command at its end says one of
// these, capitalised, a short description in brackets after it when the old label said more than the word.

export const LABELS = ["Next", "Then", "Run", "Wait", "List", "See", "Open", "How", "More", "For you", "For the human"] as const;
const CANONICAL = new RegExp(`^(?:${LABELS.join("|")})(?: \\([^)]*\\))?$`);

/** The label a line's own label stands for, by what it says and the command it leads to. */
export function canonicalLabel(label: string, command: string): string {
  const text = label.trim();
  if (CANONICAL.test(text) || /^(?:For you|For the human)\b/.test(text)) return text;
  const lower = text.charAt(0).toLowerCase() + text.slice(1);
  const said = (word: string, description: string) => (description ? `${word} (${description})` : word);
  // A label that starts with one of the words: that word, the rest its description (`see it` is See).
  const head = /^(next|then|run|wait|list|see|open|how|more)\b[ ,:]*(.*)$/i.exec(text);
  if (head) {
    const rest = head[2]!.replace(/^(?:it|them|they|one)$/i, "").trim();
    return said(head[1]!.charAt(0).toUpperCase() + head[1]!.slice(1).toLowerCase(), rest);
  }
  // A tag with its count (`doubt (43)`): the list of its notes.
  const tag = /^([\w-]+) \((\d+)\)$/.exec(text);
  if (tag) return `List (${tag[1]}, ${tag[2]})`;
  if (/^(?:and|each|every one|all of them|the list|every field)$/i.test(text)) return /field/.test(text) ? "List (every field)" : "List";
  if (/^near$/i.test(text)) return "See (near)";
  const help = /^pal-cli (?:docs|sdp)\b|--help\b/.test(command);
  if (/^(?:back|another|open)\b/i.test(text)) return said("Open", lower);
  if (/^(?:every|each|all\b|the files|the list|its files|its entry points|rules under|intents that serve|the ids|the installed|list)/i.test(text)) return said("List", lower);
  if (/^(?:if)\b/i.test(text)) return said("Run", lower);
  if (/^(?:check|verify)\b|\bclose\b/i.test(text)) return said("Run", lower);
  if (/^(?:then|after|once|when|the human agrees|make|keep|change)\b/i.test(text)) return said("Then", lower);
  if (/^pal-cli context\b/.test(command) && !help) return said("Open", lower);
  if (help) return said(/^how\b/i.test(text) ? "How" : "More", lower);
  return said("See", lower);
}

/** `label: pal-cli …` with the command to the end of the line: the label made one of LABELS. */
export function instructionLabels(line: string): string[] {
  if (!line.includes("pal-cli")) return [line];
  const at = line.lastIndexOf(": pal-cli");
  if (at < 0) return [line];
  const start = at + 2;
  const end = commandEnd(line, start);
  // The command is the line's last thing (docs workflow/reading): a few bare words after what the command reader
  // takes (`tests --files`, `lang python`) are its arguments still.
  const rest = line.slice(end).trim();
  if (rest && !/^[\w./@'-]+(?: [\w./@'-]+){0,3}$/.test(rest)) return [line];
  const command = line.slice(start);
  const before = line.slice(0, at);
  // Already one of the labels (with its description in brackets): as it is.
  if (new RegExp(`^\\s*(?:[A-Z]{2,}(?: [A-Z]{2,})* +)?(?:${LABELS.join("|")})(?: \\(.*\\))?$`).test(before)) return [line];
  // The whole line is the instruction: its indent, an upper-case column label (NEXT, YOURS), then the label.
  const whole = /^(\s*(?:[A-Z]{2,}(?: [A-Z]{2,})* +)?)((?:[^:;.]|\.(?! |$)){1,70})$/.exec(before);
  if (whole && !/^\s*[A-Z][A-Z ]*[A-Z]\s*$/.test(before)) {
    const label = canonicalLabel(whole[2]!, command);
    return [`${whole[1]}${label}: ${command}`];
  }
  // After a sentence on the same line (`…; the files: pal-cli survey`): the sentence ends there and the instruction
  // takes its own line, two columns in.
  const tail = /^(.*\S)(?:; |\. )((?:[^:;.]|\.(?! |$)){1,50})$/.exec(before);
  // Not inside a table row (cells apart by three spaces) or a line naming another command first.
  const labelled = new RegExp(`^\\s*(?:${LABELS.join("|")})(?: \\([^)]*\\))?: `).test(line);
  if (tail && !labelled && !/[“‘`]/.test(tail[2]!) && !/\S {3,}\S.*\S {3,}\S/.test(tail[1]!.trimStart()) && !tail[1]!.includes("pal-cli")) {
    // Under the value of a label column (a context label's), else two columns in.
    const column = /^[A-Z][A-Z ]*[A-Z] +(?=\S)/.exec(line);
    const indent = column && column[0].length <= 12 ? column[0].length - 2 : /^ */.exec(line)![0].length;
    return [`${tail[1]}.`, `${" ".repeat(indent + 2)}${canonicalLabel(tail[2]!, command)}: ${command}`];
  }
  return [line];
}

/** The text with every prose line wrapped at WIDTH; verbatim lines lose their mark and stay as they are. */
export function layout(text: string, width = WIDTH): string {
  if (!text) return text;
  return text.split("\n").flatMap((line) => line.startsWith(VERBATIM) ? [line.slice(VERBATIM.length).replaceAll(AS_WRITTEN, "")]
    : instructionLabels(repoLocations(line)).flatMap((one) => wrapLine(one, width))).join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Colour: one meaning per colour, read from the text's own devices. Escape codes only; with them removed the output
// is the text, byte for byte.

export type Role = "heading" | "slug" | "words" | "note" | "alarm" | "location" | "instruction" | "human" | "agent" | "problem" | "ok" | "dim";

const SGR: Record<Role, string> = {
  // A note filed as a security matter or a vulnerability is not dimmed: italic at normal weight.
  heading: "1", slug: "36", words: "3", note: "2;3", alarm: "3", location: "4", instruction: "33", human: "35", agent: "94",
  problem: "31", ok: "32", dim: "2",
};
const ROLES = Object.keys(SGR) as Role[];

let disabled = false;
/** `--no-color`: no escape codes, whatever the stream. */
export function disableColour(): void {
  disabled = true;
}

/** Whether a stream gets colour: never with NO_COLOR or --no-color, always with FORCE_COLOR, else when it is a terminal. */
export function colourOn(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (disabled) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && !["", "0", "false"].includes(env.FORCE_COLOR)) return true;
  return stream.isTTY === true && env.TERM !== "dumb";
}

const HUMAN = /\b(?:[Ff]or the human|the human's(?: to judge)?|Needs human decision|human decision|Then, for the human|Open questions for the human|waits? for the human|Wait for the human)\b/g;
const AGENT = /\b(?:[Ff]or you|Closes on verify|of yours|your own items?|Your work for it first|Yours)\b|^YOURS\b/g;
// A note's categories as the source writes them, `{categories: security, sign_in}`, when one is an alarm category.
const CATEGORY = /\{categories: (?:[\w, ]*, )?(?:security|vulnerability)(?:, [\w, ]*)?\}/g;
/** A note's slots before its words: `{categories: …}` and `{entities: …}`, each followed by a space. */
const NOTE_SLOTS = String.raw`(?:\{(?:categories|entities): [\w, ]*\} )*`;
const ALARM = /\{categories: (?:[\w, ]*, )?(?:security|vulnerability)(?:, [\w, ]*)?\}/;
const PROBLEM = /\b(?:failed|failing|not passed|missing|stale|unverified|has problems|not agreed yet|no test tagged yet|not run yet|E\d{3})\b/g;
// A state in a state position only: after an intent's name (`[x]  agreed`), a count (`120 passed`), `last run `, a
// label (`Map: `), an opening bracket, or at a line's start; never the word inside a sentence ("Changed agreed cases").
const OK = /(?<=(?:\]|\)) {1,2}|, |· |last run |\d |\(|^ *|: )(?:agreed|passed|tested|clean|Closed)\b(?! (?:cases?|rules?|intents?|words|earlier|wording|decision))|\b(?:Map and code agree|agrees with the code|already formatted)\b/g;
// An intent's name; a case's name is introduced by `case`, `cases` or `Proof` and is no intent (G4): not painted as one.
const SLUG = /(?<!\b(?:[Cc]ases?|Proof) )\[[a-z][a-z0-9_]*(?:\/[a-z0-9_]+)?\]|'![a-z][a-z0-9_/]*'/g;
const INSTRUCTION = /^ *(?:Next|Then|Run|Wait|List|See|Open|How|More|Once the human answers|Verify)(?: \([^)]*\))?(?=:)/;

/** The roles of each character of `line` (one line, no newline). */
function lineRoles(line: string, index: number, previous: string | undefined): (Role | null)[] {
  const roles: (Role | null)[] = new Array(line.length).fill(null);
  const mark = (start: number, end: number, role: Role) => { for (let at = start; at < end; at++) roles[at] = role; };
  const each = (pattern: RegExp, role: Role) => { for (const match of line.matchAll(pattern)) mark(match.index, match.index + match[0].length, role); };
  const trimmed = line.trimStart();
  // An aside: a line of its own in brackets, or one that counts what is left out (`… 3 more`, `… the rest:`).
  if (trimmed.startsWith("… ") || (trimmed.startsWith("(") && trimmed.endsWith(")"))) mark(0, line.length, "dim");
  each(/ · /g, "dim");
  each(OK, "ok");
  each(PROBLEM, "problem");
  each(HUMAN, "human");
  each(AGENT, "agent");
  each(LOCATION, "location");
  each(SLUG, "slug");
  // A note's tag, then the person's words.
  for (const match of line.matchAll(new RegExp(String.raw`(\[[\w-]+\] )?${NOTE_SLOTS}‘[^’]*’?`, "g"))) mark(match.index, match.index + match[0].length, ALARM.test(match[0]) ? "alarm" : "note");
  each(CATEGORY, "problem");
  const instruction = INSTRUCTION.exec(line);
  if (instruction) mark(instruction[0].length - instruction[0].trimStart().length, instruction[0].length + 1, "instruction");
  for (const [start, end] of commandSpans(line)) mark(start, end, "instruction");
  // A heading: the title, a column-0 line after a blank line, or an upper-case label at column 0.
  if (line && line[0] !== " ") {
    // An upper-case label (context's TARGET, SERVES, IN FLOW, RELIES ON …), followed by its value after a space.
    const label = /^[A-Z][A-Z0-9]*(?: [A-Z][A-Z0-9]*)*(?= |$)/.exec(line);
    if (label && label[0].length >= 2) mark(0, label[0].length, "heading");
    else if (index === 0 || previous === "") {
      const head = /^[^ ].*?(?= {2}|$)/.exec(line)![0];
      if (head.length <= 72) mark(0, head.length, "heading");
    }
  }
  return roles;
}

/** `text` with escape codes for its roles; `text` itself when `on` is false. */
export function paint(text: string, on: boolean): string {
  if (!on || !text) return text;
  const lines = text.split("\n");
  // Quoted intent words may run over several lines: their lines are marked first, then each line's own roles.
  // So may a person's note in ‘…’: dim italic on every line it runs over.
  let open = false;
  let note = false;
  let alarm = false;
  return lines.map((line, index) => {
    const roles = lineRoles(line, index, lines[index - 1]);
    for (let at = 0; at < line.length; at++) {
      const char = line[at];
      if (char === "“") open = true;
      if (char === "‘") { note = true; alarm = new RegExp(String.raw`${ALARM.source} ${NOTE_SLOTS}$`).test(line.slice(0, at)); }
      if (open && roles[at] !== "instruction") roles[at] = "words";
      else if (note) roles[at] = alarm ? (roles[at] === "problem" ? "problem" : "alarm") : "note";
      if (char === "”") open = false;
      if (char === "’") note = false;
    }
    let out = "";
    let current: Role | null = null;
    for (let at = 0; at < line.length; at++) {
      const role: Role | null = line[at] === " " && current === null ? null : roles[at] ?? null;
      if (role !== current) {
        if (current !== null) out += "\x1b[0m";
        if (role !== null) out += `\x1b[${SGR[role]}m`;
        current = role;
      }
      out += line[at];
    }
    if (current !== null) out += "\x1b[0m";
    return out;
  }).join("\n");
}

/** Escape codes removed: what a pipe receives. */
export function unpaint(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}

void ROLES;
