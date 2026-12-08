/**
 * Error and warning codes: the single owner of each code's meaning. Every
 * module that reports a code takes its meaning from here, and adds only the
 * detail of the case at hand.
 */

export const CODES = {
  E001: "`pal.toml` is missing or invalid.",
  E002: "A source `path` or `pal` root does not exist.",
  E003: "No usable plugin: none is local, pinned under `[plugins.<kind>]`, global or preinstalled, or it cannot be installed or loaded, or it implements another contract version than this `pal-cli`, or it does not work with the source's languages.",
  E004: "`bootstrap` file does not exist.",
  E005: "The base ref cannot be resolved.",
  E006: "A plugin is not trusted for this project on this machine, or changed since it was trusted.",
  E007: "Two maps in one PAL folder: `_map.pal` and one under the map's older name.",
  E101: "Tabs in indentation, or items of one block at different indentations. (Any width is accepted; `pal-cli fmt` normalises to two spaces.)",
  E102: "Unparseable line or unknown keyword.",
  E103: "Forbidden expression (operator, comparison, subscript, nested call, lambda, interpolation).",
  E104: "Intent without a slug or text, or proof case without a name or text.",
  E105: "Invalid slug or case name format.",
  E106: "`??` or `^^` line outside an intent block.",
  E107: "Invalid case count `{…}`: lower bound 0, lower bound above upper bound, or upper bound below the number of written cases.",
  E108: "Duplicate case name within an intent.",
  E109: "Unclosed parenthesis at end of file.",
  E110: "A malformed `{categories: …}` or `{entities: …}` slot: an unknown key, no `:`, no name or a bad one, a name or key written twice, or a slot on a `??` or `^^` line.",
  E111: "A method receiver (`self`, `this`, `cls`) written as a parameter.",
  E112: "A line ends with `|`. Continue a flow by starting the next line with `|`.",
  E113: "`return` at file level.",
  E114: "A stage line (starting with `|`) that follows no flow.",
  E115: "The runtime type `?` outside a parameter (a field, return type, or alternative).",
  E116: "A directed intent whose target is not a flow input, stage, or parameter of its block, or that stands between stage lines.",
  E117: "A colon after a declaration header (`routine f(x):`). Remove it: indentation opens the block.",
  E118: "A kind mark (`&`, a leading `::`) is misplaced: outside a flow input, stage or directed target, mixed with `::` or `.`, or spaced from its name.",
  E119: "A `^^` line that is not `^^ [slug, slug]`, names a slug twice, or follows the intent's `??` cases.",
  E201: "Duplicate slug in the workspace.",
  E202: "Unresolved reference.",
  E203: "PAL file covers no existing file.",
  E204: "Declaration has no matching symbol.",
  E205: "Ambiguous reference: a shared stage or plain reference with several equally good matches. Write a scoped name.",
  E206: "A scoped stage whose scope is a routine, written outside that routine's block.",
  E207: "Wrong separator: `.` after a module, class, or routine (write `::`), or `::` after a value (write `.`).",
  E208: "PAL module mirror is ambiguous.",
  E209: "A `^^` line names no intent of the workspace, names its own intent, or closes a cycle.",
  E210: "A glossary file's line is not a head, a description, an item or a comment, or breaks a rule of its file.",
  E211: "A name written twice in one glossary file, or a category listed twice under one domain.",
  E212: "A domain lists a category that is neither declared nor built in.",
  E213: "An entity's code symbol does not resolve to exactly one symbol.",
  E301: "Stage pending: missing.",
  E302: "Stage pending: out of order.",
  E303: "Stage pending: an anchored stage's anchor is in another function.",
  E304: "Signature mismatch (parameters, order, count, defaults, `async`).",
  E305: "Members mismatch (fields, enum members, bases).",
  E306: "Public surface exceeds PAL (no `...`).",
  E307: "Value mismatch: a constant's literal differs from the code's.",
  E401: "Intent has no enforcement point.",
  E402: "`pal-intent:` names an unknown slug. Add the intent to PAL, or preview it by running capture on its file (each place below gives the command).",
  E403: "`pal-intent:` placed outside the intent's scope.",
  E404: "A marker or proof tag differs from PAL in text, `:prove` count, owner or target, or lacks the text.",
  E405: "An intent marker's owner or target names nothing PAL can hold there, or its span holds non-consecutive stages.",
  E406: "A category in a slot is neither declared in `pal/_categories.pal` nor built in.",
  E407: "An entity in a slot is not declared in `pal/_entities.pal`.",
  E501: "Proof case has no proof test.",
  E502: "`pal-proof:` names an unknown slug, a plain intent, or a case PAL does not write.",
  E503: "`pal-proof:` outside a test file.",
  E505: "`pal-proof:` in a test file of a source the intent does not govern.",
  E601: "Explicit span not closed, closed without opening, or closed in a different block.",
  E602: "The same anchor name in two functions of one module, or in a function and the top-level code.",
  E603: "A comment starts like a marker (`pal-intent`, `pal-anchor`, `pal-proof`) but does not follow the marker grammar.",
  E604: "Marker is not followed by a statement, clause, block, or declaration.",
  E605: "A `pal-note:` whose `{categories: …}` or `{entities: …}` slot does not follow the slot grammar.",
  W001: "No Git repository or Git executable was available for the audit comparison.",
  W002: "A plugin's queries were written for a range of a language's grammar, and the language plugin parses with a grammar outside it.",
  W003: "A source names a framework plugin that states no entries: the line gives the source none.",
  W004: "A plugin the source uses needs a plugin that is not there.",
  W201: "Unresolved reference (a promise, before coding).",
  W202: "A declared category is under no domain.",
  W203: "A domain groups no category.",
  W601: "Anchor not referenced by any anchored stage.",
  W602: "A note writes its category in the older form `{category:x}`; the form is `{categories: x}`.",
} as const;

export type Code = keyof typeof CODES;

/** The glossary files' codes (`pal/_categories.pal`, `_domains.pal`, `_entities.pal`), explained in `docs writing/glossary`. */
export const GLOSSARY_CODES: ReadonlySet<Code> = new Set<Code>(["E210", "E211", "E212", "E213", "W202", "W203"]);
export const GLOSSARY_WARNINGS: ReadonlySet<Code> = new Set<Code>(["W202", "W203"]);
/** The codes of the `{categories: …}` and `{entities: …}` slots, explained in `docs writing/glossary` beside the glossary's. */
export const SLOT_CODES: ReadonlySet<Code> = new Set<Code>(["E110", "E406", "E407", "E605", "W602"]);

/** The codes `verify --design` does not report while implementation is pending; every other code is always reported. */
const COMPLETE_ONLY = new Set<Code>(["E202", "E203", "E204", "E301", "E302", "E303", "E304", "E305", "E306", "E307", "E401", "E404", "E501"]);

/**
 * A diagnostic as a mode reports it: unchanged with `complete`;
 * otherwise, as `verify --design` reports it: `null` for a code that needs
 * the implementation, except `E202`, which it reports as the promise `W201`.
 */
export function inMode(item: Diagnostic, complete: boolean): Diagnostic | null {
  if (complete || !COMPLETE_ONLY.has(item.code)) return item;
  if (item.code !== "E202") return null;
  const detail = item.message.slice(CODES.E202.length);
  return { ...item, code: "W201", message: `${CODES.W201}${detail}` };
}

export interface Diagnostic {
  code: Code;
  /** The code's meaning, then what was found here. */
  message: string;
  file?: string;
  line: number;
  col: number;
}

export function diagnostic(code: Code, line: number, col: number, detail?: string): Diagnostic {
  return { code, message: detail ? `${CODES[code]} ${detail}` : CODES[code], line, col };
}

/** A diagnostic of one file, `file` relative to the repository root. */
export function fileDiagnostic(code: Code, file: string, line: number, col: number, detail?: string): Diagnostic {
  return { ...diagnostic(code, line, col, detail), file };
}
