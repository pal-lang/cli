/** The JSON envelope, diagnostic lines and exit codes the commands share. */
import { timed } from "../engine/timing.js";
import type { Diagnostic } from "../model/codes.js";
import { colourOn, layout, paint } from "./render.js";
import { takeRereadNotice } from "../workflows/project-record.js";

export type ExitCode = 0 | 1 | 2;

/** The envelope's `base`: what changes are compared against; `null` for a command that compares nothing. */
export type EnvelopeBase = { ref: string; commit: string | null } | null;

/** `{schema, command, base, …fields, errors, warnings}` as text for `--json`. */
export function envelopeText(command: string, fields: Record<string, unknown>, errors: readonly unknown[], warnings: readonly unknown[] = [], base: EnvelopeBase = null, compact = false): string {
  return JSON.stringify({ schema: "pal/1", command, base, ...fields, errors, warnings }, null, compact ? undefined : 2);
}

export function printJson(command: string, fields: Record<string, unknown>, errors: readonly unknown[], warnings: readonly unknown[] = [], base: EnvelopeBase = null): void {
  process.stdout.write(`${envelopeText(command, fields, errors, warnings, base)}\n`);
}

/** What a command computed, for its JSON envelope or its text. */
export interface CommandResult {
  command: string;
  base: EnvelopeBase;
  compactJson?: boolean;
  /** Terminal sections, rendered into `text`; never part of the JSON. */
  sections?: { title: string; lines: string[] }[];
  /** The command's own JSON fields. */
  fields: Record<string, unknown>;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  /** The text output. */
  text: string;
  /** The text is a document printed as it is (an HTML page): not laid out, never painted. */
  raw?: boolean;
  /** Usage problems and errors that stopped the command, printed to stderr in both formats. */
  stderr: string[];
  exitCode: ExitCode;
  /**
   * `status` only: its open items, the counts its open-items sentence prints (for the human; for you, those blocked by
   * map problems included), and the implementation steps of its worklist. Never part of the JSON; `survey --view
   * health` reads it.
   */
  open?: { human: number; yours: number; steps: number };
  /** Summary views project diagnostics to code groups; detailed results keep the original diagnostics. */
  jsonErrors?: readonly unknown[];
  jsonWarnings?: readonly unknown[];
}

export function resultJson(result: CommandResult): string {
  return envelopeText(result.command, result.fields, result.jsonErrors ?? result.errors, result.jsonWarnings ?? result.warnings, result.base, result.compactJson);
}

export function emit(result: CommandResult, json: boolean): void {
  timed("render", () => {
    // The same text for a terminal and a pipe (cli/render.ts); a terminal also gets colour that repeats it.
    const toErr = colourOn(process.stderr);
    // The text form of an error (error:, then the command); with --json the problems are the JSON's, as written.
    for (const line of result.exitCode === 2 && !json ? errorForm(result.stderr, process.argv.slice(2)) : result.stderr) process.stderr.write(`${paint(layout(line), toErr)}\n`);
    // A write that re-read a record's older facts says so once, after what the command says.
    const reread = takeRereadNotice();
    const text = reread && !json && !result.raw ? `${result.text}${result.text && !result.text.endsWith("\n") ? "\n" : ""}${reread}\n` : result.text;
    if (json) process.stdout.write(`${resultJson(result)}\n`);
    else if (result.raw) process.stdout.write(text);
    else process.stdout.write(paint(layout(text), colourOn(process.stdout)));
  });
  process.exitCode = result.exitCode;
}

/** The labels an instruction starts with (docs workflow/reading): `Next:`, `See (its words):`, then a command. */
export const INSTRUCTION_LABELS = ["Next", "Then", "Run", "Wait", "List", "See", "Open", "How", "More", "For you", "For the human"] as const;

/**
 * The one form of an error (docs workflow/reading): `error:` before the reason, then the labelled command. A reason that
 * names a close target (`Did you mean '!x'?`) is followed by the command as typed, with that target in its place.
 */
export function errorForm(lines: readonly string[], argv: readonly string[]): string[] {
  const formed = lines.flatMap((line) => typoForm(line, argv));
  // An error always ends in a labelled command (G27): one with none of its own points to the command's help.
  const labelled = new RegExp(`^\\s*(?:${INSTRUCTION_LABELS.join("|")})(?: \\([^)]*\\))?:`, "m");
  if (!formed.length || formed.some((line) => labelled.test(line))) return formed;
  // A finding in a file (a PAL file that does not parse, a slug used twice): its place and what its code means, not the
  // command's arguments, which were right.
  const places = formed.flatMap((line) => { const found = /^(?:error: )?([^\s:]+):(\d+)(?::\d+)?: [EW]\d{3}\b/.exec(line); return found ? [`${found[1]}:${found[2]}`] : []; });
  if (places.length) {
    return [...formed, places.length === 1 ? `  Fix it at ${places[0]}, then run the command again.` : `  Fix each at its place above (the first at ${places[0]}), then run the command again.`,
      "  More (what each code means and its repair): pal-cli docs workflow/errors"];
  }
  return [...formed, `  More (its arguments and an example): pal-cli ${[...commandWords(argv), "--help"].join(" ")}`];
}

/** The command words of what was typed: the command, and its subcommand when it has one (`plugin add`). */
function commandWords(argv: readonly string[]): string[] {
  const COMMANDS = new Set(["status", "context", "init", "version", "docs", "sdp", "plugin", "lsp", "audit", "internal", "survey", "note", "outline",
    "fmt", "decisions", "review", "verify", "approve", "capture", "refs", "calls", "glossary", "hub", "log"]);
  const all = argv.filter((word) => !word.startsWith("-"));
  const words = all.slice(Math.max(0, all.findIndex((word) => COMMANDS.has(word))));
  const SUB: Record<string, readonly string[]> = { internal: ["refs", "calls"], plugin: ["list", "show", "add", "trust", "remove"], review: ["resolve", "reopen"],
    approve: ["preview", "record"], lsp: ["serve"], hub: ["status", "push", "connect", "tasks", "task"], log: ["show", "export", "off", "on"] };
  const [first, second] = words;
  if (!first || !COMMANDS.has(first)) return [];
  // The older `internal` forms of refs and calls are named as the top-level commands they are (one spelling).
  if (first === "internal" && second && SUB.internal!.includes(second)) return [second];
  return second && SUB[first]?.includes(second) ? [first, second] : [first];
}

function typoForm(line: string, typed: readonly string[]): string[] {
  // The older `internal` forms of refs and calls are printed as the top-level commands they are (one spelling).
  const older = typed.findIndex((word, index) => word === "internal" && (typed[index + 1] === "refs" || typed[index + 1] === "calls"));
  const argv = older >= 0 ? [...typed.slice(0, older), ...typed.slice(older + 1)] : typed;
  return [line].flatMap((line) => {
    const said = /^(error:|init: )/.test(line) ? line : `error: ${line}`;
    const typo = /^(\S+?): [\s\S]*?Did you mean ([^?]*)\?/.exec(line);
    const given = typo ? argv.indexOf(typo[1]!) : -1;
    const meant = typo ? [...typo[2]!.matchAll(/'([^'\s]+)'|`([^`\s]+)`/g)].map((match) => match[1] ?? match[2]!) : [];
    if (!typo || given < 0 || !meant.length || /\n\s*Run\b/.test(line)) return [said];
    const quote = (word: string) => (/^[\w./@:=-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);
    const runs = meant.map((target) => `  Run${meant.length > 1 ? ` (if you meant ${target})` : ""}: pal-cli ${argv.map((word, index) => quote(index === given ? target : word)).join(" ")}`);
    // The command just after the reason, before any other way the reason gives.
    const lines = said.split("\n");
    const end = lines.findIndex((one) => one.includes("Did you mean"));
    return [[...lines.slice(0, end + 1), ...runs, ...lines.slice(end + 1)].join("\n")];
  });
}

/** A result for a command that could not compute: usage problems or blocking errors, exit `2`. */
export function stopped(command: string, problems: readonly string[], errors: readonly Diagnostic[] = []): CommandResult {
  return { command, base: null, fields: problems.length ? { problems } : {}, errors: [...errors], warnings: [], text: "", stderr: [...problems, ...errors.map(diagnosticLine)], exitCode: 2 };
}

/** `file:line:col: CODE message`, or `CODE message` for a diagnostic without a file. */
export function diagnosticLine(diagnostic: Diagnostic): string {
  const at = diagnostic.file ? `${diagnostic.file}:${diagnostic.line}:${diagnostic.col}: ` : "";
  return `${at}${diagnostic.code} ${diagnostic.message}`;
}

/** Whether a code stops a command from computing its result: configuration (`E0xx`) and PAL syntax (`E1xx`). */
export function isBlocking(code: string): boolean {
  return /^E[01]\d\d$/.test(code);
}

/** `2` for a blocking diagnostic, `1` for any other error, else `0`. */
export function exitCodeOf(diagnostics: readonly Diagnostic[]): ExitCode {
  if (diagnostics.some((item) => isBlocking(item.code))) return 2;
  return diagnostics.some((item) => item.code.startsWith("E")) ? 1 : 0;
}

/** `n thing` or `n things`. */
/**
 * The clause beside every count of intents with no proof case: proofs are representative, so an intent without one is
 * a count, not a defect, and adding one is the project's choice (docs writing/proofs, PROOFS ARE REPRESENTATIVE).
 */
export const REPRESENTATIVE = "(optional: proofs are representative)";

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Rows of cells padded to their column's width, the last cell unpadded; each row indented by `indent`. */
export function columns(rows: readonly (readonly string[])[], indent = "", gap = "   "): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, cell.length)));
  return rows.map((row) => `${indent}${row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index]!))).join(gap)}`.trimEnd());
}

/** Omit empty terminal sections and leave a visual break between the rest. */
export function outputSection(title: string, lines: readonly string[]): string[] {
  return lines.length ? ["", title, ...lines] : [];
}

/** A yes/no answer at a prompt: Enter takes the default the question shows, `[Y/n]` yes and `[y/N]` no. */
export function answersYes(question: string, answer: string): boolean {
  const said = answer.trim();
  return /^(y|yes)$/i.test(said) || (said === "" && /\[Y\/n\]\s*$/.test(question));
}
