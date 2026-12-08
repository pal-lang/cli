import { changeLines, mappedChanges } from "../workflows/change-groups.js";
/**
 * `pal-cli context <target> [--brief] [--depth <n>]`: the context
 * bundle of 14 Part B for a real-code file, `file:line`, symbol, PAL file or
 * `!<slug>`.
 */
import { type ContextBundle, contextBundle, type ContextFlow, type ContextIntent } from "../engine/context.js";
import { resolveTarget, type Target, targetKey } from "../engine/targets.js";
import { implementationWorklist } from "../engine/worklist.js";
import { type CommandOptions, lineRange, loadMapping, targetText } from "./load.js";
import { resolveBatch } from "./batch.js";
import { columns, type CommandResult, stopped } from "./output.js";
import { shellWord } from "./reporting.js";
import { cutWords } from "../model/cut.js";
import type { RefusalKind } from "../language/contract.js";
import { REFUSAL_KIND_WORDS } from "./survey-words.js";
import { impactLines } from "./impact-view.js";
import { noteLocation } from "./note.js";
import { AUDIT_KINDS, span } from "./status.js";
import { enclosingSymbol, lastLine } from "../engine/intents.js";
import { impactSpans } from "../engine/dependency-impact.js";
import type { Mapping } from "../engine/mapping.js";
import { sdpTopicIds } from "./sdp.js";
import { rulesReading } from "../workflows/portable-evidence.js";
import { noteWords, repoLocations, servesHttp, sourceFolder, VERBATIM, WIDTH, words, wrapLine } from "./render.js";
import { placeLines, placeSplits, type Split, testPlace } from "../workflows/test-place.js";
import { waitingParts, type WaitingPart, waitingWords } from "../workflows/agreement.js";
import { stageSymbol } from "../workflows/doubts.js";
import { repoFile, symbolId } from "../engine/ids.js";
import { TEST_ID } from "@pal-lang/sdk/lang";
import { entryPoints } from "../engine/entry-points.js";
import { surveySummary } from "../engine/survey.js";
import { routineLinkLines, templateBriefing, templateFields, templateInput } from "./template-context.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { filingOf } from "../engine/filing.js";
import { palNotes } from "../engine/pal-notes.js";

export async function context(target: string | readonly string[], options: CommandOptions & { brief: boolean; depth?: number; details?: boolean }): Promise<CommandResult> {
  if (options.depth !== undefined && options.depth !== 0 && options.depth !== 1) return stopped("context", [`--depth: 0 (ranges only) or 1 (short snippets), got \`${options.depth}\`.`]);
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("context", [], loaded.errors);
  const mapping = loaded.mapping;
  const asked = typeof target === "string" ? [target] : target;
  if (!asked.length) return stopped("context", ["Give at least one context target."]);
  // A template (or a line of one) is briefed on by what renders it, what it pulls in and the entries its requests reach.
  const templateTargets = asked.map((input) => ({ input, found: templateInput(mapping, repoFile(mapping, targetText(input, options))) }));
  const templateText = templateTargets.filter(({ found }) => found).map(({ found }) => templateBriefing(mapping, found!.path, found!.line, options.brief));
  const inputs = templateTargets.filter(({ found }) => !found).map(({ input }) => input);
  if (!inputs.length) {
    const fields = templateTargets.map(({ found }) => templateFields(mapping, found!.path));
    return { command: "context", base: null, fields: fields.length === 1 ? fields[0]! : { results: fields }, errors: [], warnings: [],
      text: `context: ${asked.join(" ")}${options.brief ? " --brief" : ""}\n\n${templateText.join("\n")}`, stderr: [], exitCode: 0 };
  }
  // The input each target was given as: a range (`file:274-282`) is read as its first line, and the TARGET row says so.
  const given = new Map<string, string>();
  const resolved = resolveBatch(inputs, (input) => {
    const found = resolveTarget(mapping, targetText(input, options));
    if ("dir" in found && found.dir) return { problem: `a directory, so no spot to brief on: give a real-code file, file:line, symbol, PAL file or '!slug'.\n  List (the folder's intents): pal-cli decisions ${input}\n  List (its files): pal-cli survey ${input}` };
    if (!("problem" in found) && !given.has(targetKey(found))) given.set(targetKey(found), input);
    return found;
  }, targetKey);
  if ("problem" in resolved) return stopped("context", [resolved.problem]);
  const worklist = { implement: implementationWorklist(mapping), review: [], pal_changes: [] };

  const depth = options.depth ?? (options.brief ? 0 : 1);
  const { changes: mapped } = mappedChanges(mapping);
  const recipes = sdpTopicIds(options.root);
  const extras = new Map<object, TextExtras>();
  const waiting = waitingParts(mapping, options.root);
  // What a routine renders and where it redirects, in its body or within a few certain calls.
  const linkLines = new Map<string, string[]>();
  for (const target of resolved) {
    if (target.kind !== "symbol" && target.kind !== "line") continue;
    const file = mapping.catalog.get(target.path);
    const routine = target.kind === "symbol" ? (["function", "method"].includes(target.symbol.kind) ? target.symbol : null)
      : enclosingSymbol(file?.scan.symbols ?? [], target.line, new Set(["function", "method"]));
    if (!file || file.test || !routine) continue;
    linkLines.set(targetKey(target), [...routineLinkLines(mapping, { file: target.path, id: routine.id }, file.source), ...testOnlyLines(mapping, file.path, routine.id, file.source)]);
  }
  const bundles = resolved.map((target) => {
    const asked = lineRange(given.get(targetKey(target)) ?? inputs[0]!);
    const bundle = contextBundle(mapping, worklist, target, { depth, ...(asked ? { window: asked } : {}) });
    const groups = mapped.filter(({ group, slugs }) => target.kind === "intent" ? slugs.includes(target.slug) :
      [group.current.pal, group.current.code, group.previous.pal, group.previous.code].some((location) => location?.path === target.path));
    const practices = practicesAt(mapping, bundle.code?.file ?? bundle.target.file, recipes);
    // The note on a line no marker governs: only for one line asked for, on a line of code (not a range, not a comment).
    const shown = { ...bundle, changeGroups: groups.map(({ group }) => group), ...(target.kind === "line" && !asked && !commentLine(mapping, target.path, target.line) ? { ungoverned: ungoverned(mapping, target.path, target.line) } : {}),
      ...(practices.length ? { practices } : {}) };
    // The entities a code symbol of the target is: one ENTITY block each.
    const bound = boundEntities(mapping, target, bundle);
    const withEntities = bound.length ? { ...shown, bound_entities: bound } : shown;
    extras.set(withEntities, { ...textExtras(mapping, target, given.get(targetKey(target)) ?? inputs[0]!, waiting), links: linkLines.get(targetKey(target)) ?? [] });
    return withEntities;
  });
  return {
    command: "context",
    base: null,
    fields: inputs.length === 1 ? { ...bundles[0]! } : { results: bundles },
    errors: [],
    warnings: mapping.diagnostics.filter(({ code }) => code.startsWith("W")),
    // The title first (G15): what was asked about and the flags, then each target's bundle.
    text: `context: ${asked.join(" ")}${options.brief ? " --brief" : ""}${options.details ? " --details" : ""}\n\n`
      + templateText.map((text) => `${text}\n`).join("")
      + bundles.map((bundle) => withWorkStep(withBriefStep(contextText(bundle, options.brief, options.details === true, extras.get(bundle)) + (bundle.changeGroups.length ? changeLines(bundle.changeGroups, false).join("\n") + "\n" : ""), options.brief || options.details === true ? null : extras.get(bundle)?.input ?? null))).join("\n"),
    stderr: [],
    exitCode: 0,
  };
}

/** A briefing longer than this many lines says in its first block how to get one line per item. */
export const BRIEF_OVER = 120;

/** A long briefing: under its TARGET line, its length and the same with `--brief`, so a reader can ask for less first. */
export function withBriefStep(text: string, input: string | null): string {
  const lines = text.split("\n");
  const at = lines.findIndex((row) => row.startsWith("TARGET"));
  if (input === null || at < 0 || lines.length <= BRIEF_OVER) return text;
  lines.splice(at + 1, 0, `        See (one line per item, as this briefing runs past ${BRIEF_OVER} lines): pal-cli context ${shellWord(input)} --brief`);
  return lines.join("\n");
}

/** A briefing whose WORK starts past this line names its first work item under TARGET. */
export const WORK_OVER = 40;

/** A long briefing with work to do: under its TARGET line (and the --brief step), the first WORK item, so the next
 * action is not learned only at the end. The item's how stays under WORK. */
export function withWorkStep(text: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((row) => row.startsWith("TARGET"));
  const work = lines.findIndex((row) => row.startsWith("WORK "));
  if (at < 0 || work <= WORK_OVER) return text;
  const first = lines[work]!.slice(LABEL).trim();
  // Only the agent's own work: an item for the human is the human's step, and none is none.
  if (first === "none" || first.startsWith("for you: none") || first.startsWith("for the human")) return text;
  const after = lines[at + 1]?.startsWith("        See (one line per item") ? at + 2 : at + 1;
  lines.splice(after, 0, `        Next (WORK below says how): ${first}`);
  return lines.join("\n");
}

const LABEL = 8;
// A level label's column: as wide as this output's labels need (`around this line`, `source app/`), 12 at least.
let LEVEL = 12;

/** What the text says beyond the bundle (the JSON): facts read from the mapping, for complete commands and places. */
interface TextExtras {
  /** The target as given. */
  input: string;
  /** `274-282` when the target was a range, read as its first line. */
  range: string | null;
  /** A proof test as every command prints it: `tests/x.py:139  TestX::test_y`. */
  test: (file: string, id: string) => string;
  /** A test target's cases: one PROVES row each. */
  proves: { slug: string; name: string }[];
  /** A rule target's marked lines. */
  marked: string[];
  /** The symbol a rule target is marked in, or a routine of a file target: the argument of `pal-cli refs`. */
  refs: string | null;
  /** The rule whose marked lines hold a note's line, or `null`. */
  noteRule: (file: string, line: number) => string | null;
  /** What of a rule waits for the human's yes (the rule, or only some cases). */
  waiting: ReadonlyMap<string, WaitingPart>;
  /** The symbol id of the code a stage resolves to (`app/x.py::name`). */
  stageSymbol: (block: string, text: string) => string | null;
  /** How many notes a code file holds. */
  notesIn: (file: string) => number;
  /** Whether any note is written in a PAL file: then a PAL target with none does not say notes are written in code only. */
  palNotes: boolean;
  /**
   * A file's line comment token: its language plugin's, else (a file no plugin reads: a PAL file, code not written yet)
   * the first language's of the source that holds it (its code or PAL folder); `null` when no source or language does.
   */
  commentOf: (file: string) => string | null;
  /** A test file's runner form of its symbols: the language plugin's `testId`; `null` for a file that is no test. */
  testIdOf: (file: string) => { separator: string } | null;
  /** Where a rule is written in PAL, `pal/x.pal:3`, and how many files mark it. */
  written: (slug: string) => { at: string; files: number } | null;
  /** Every intent an intent serves, its `^^` line's and theirs, nearest first. */
  serves: (slug: string) => string[];
  /** The code file a PAL file covers, or `null`. */
  covers: (palFile: string) => string | null;
  /** An intent with no proof case (and no `:prove`, and nothing serving it): only its marker is checked. */
  unproven: (slug: string) => boolean;
  /** Whether `pal-cli survey <file>` describes the file: a product file of a source (not a test, not PAL). */
  surveyed: (file: string) => boolean;
  /** Where a symbol (`app/x.py::name`) is defined, `app/x.py:12`; `null` when no symbol has that id. */
  defined: (symbol: string) => string | null;
  /** RENDERS and REDIRECT lines of a routine: the templates it renders and where it redirects. */
  links?: string[];
  /** A domain as the glossary shows it, `[finance] Finance`, and its place in the glossary's order. */
  domain: (name: string) => { shown: string; rank: number };
}

/**
 * The entities whose code symbol the target is or holds: a file holds every symbol in it, a symbol its own members,
 * a line the symbol around it and those of its routine. With the intents that involve each (written or by their code).
 */
function boundEntities(mapping: Mapping, target: Target, bundle: ContextBundle): NonNullable<ContextBundle["bound_entities"]> {
  if (!mapping.glossary.entities.size || !("path" in target) || ("dir" in target && target.dir)) return [];
  const range = bundle.code?.range ?? null;
  const out: NonNullable<ContextBundle["bound_entities"]> = [];
  for (const entity of mapping.glossary.entities.values()) {
    const symbol = entity.symbols.find((one) => {
      if (one.file !== target.path) return false;
      if (target.kind === "symbol") return one.symbol === target.symbol.id || one.symbol.startsWith(`${target.symbol.id}.`);
      if (target.kind === "line") {
        const code = mapping.index.symbol({ file: one.file, id: one.symbol })?.symbol;
        return (!!code && code.range.start.line <= target.line && target.line <= code.range.end.line) || (!!range && range[0] <= one.line && one.line <= range[1]);
      }
      return true;
    });
    if (!symbol) continue;
    const used = filingOf(mapping).byEntity(entity.name);
    out.push({ name: entity.name, description: entity.description, symbol: `${symbol.file}::${symbol.symbol}`, place: `${symbol.file}:${symbol.line}`, intents: used.stated.length + used.code.length });
  }
  return out;
}

function textExtras(mapping: Mapping, target: Target, input: string, waiting: ReadonlyMap<string, WaitingPart> = new Map()): TextExtras {
  const range = lineRange(input);
  const unitId = (id: string) => id.slice(id.indexOf("::") + 2);
  const proves: TextExtras["proves"] = [];
  if ("path" in target && (target.kind === "symbol" || target.kind === "line") && mapping.catalog.get(target.path)?.test) {
    const scan = mapping.catalog.get(target.path)!.scan;
    const [from, to] = target.kind === "symbol" ? [target.symbol.range.start.line, target.symbol.range.end.line] : [target.line, target.line];
    const units = scan.testUnits.filter((unit) => target.kind === "symbol" ? unit.range.start.line >= from && unit.range.start.line <= to
      : unit.range.start.line <= from && from <= unit.range.end.line).map(({ id }) => id);
    for (const intent of mapping.intents.intents) for (const one of intent.cases) {
      if (one.tests.some((test) => test.file === target.path && units.includes(test.test))) proves.push({ slug: intent.slug, name: one.name });
    }
  }
  const intent = target.kind === "intent" ? mapping.intents.intents.find(({ slug }) => slug === target.slug) : undefined;
  const marked = [...new Set((intent?.spans ?? []).filter(({ from }) => from === "marker").map(({ file, start, end }) => `${file}${span([start, end])}`))];
  const routines = new Set(["function", "method"]);
  const firstPoint = intent?.points[0];
  const holder = firstPoint ? enclosingSymbol(mapping.catalog.get(firstPoint.file)?.scan.symbols ?? [], firstPoint.marker.line, routines) : null;
  const fileRoutine = target.kind === "path" && !target.dir ? mapping.catalog.get(target.path)?.scan.symbols.find((symbol) => routines.has(symbol.kind) && symbol.parent === null) : undefined;
  const refs = holder && firstPoint ? symbolId(mapping, firstPoint.file, holder.id) : fileRoutine && "path" in target ? symbolId(mapping, target.path, fileRoutine.id) : null;
  const spans = mapping.intents.intents.flatMap(({ slug, spans: all }) => all.filter(({ from }) => from === "marker").map((one) => ({ slug, ...one })));
  return {
    input, range: range ? `${range[0]}-${range[1]}` : null, proves, marked, refs, waiting,
    notesIn: (file) => mapping.catalog.get(file)?.scan.notes?.length ?? 0,
    palNotes: palNotes(mapping.workspace).length > 0,
    commentOf: (file) => {
      const path = repoFile(mapping, file);
      const own = mapping.index.adapterFor(path)?.lineComment;
      if (own !== undefined) return own;
      const holds = (dir: string) => dir === "." || path === dir || path.startsWith(`${dir}/`);
      const sources = mapping.workspace.config?.sources ?? [];
      const source = sources.find((one) => holds(one.pal)) ?? sources.find((one) => holds(one.path));
      return source ? (mapping.index.adaptersOf(source.alias)[0]?.lineComment ?? null) : null;
    },
    testIdOf: (file) => {
      const path = repoFile(mapping, file);
      return mapping.catalog.get(path)?.test ? (mapping.index.adapterFor(path)?.testId ?? TEST_ID) : null;
    },
    stageSymbol: (block, text) => stageSymbol(mapping, block, text),
    written: (slug) => {
      const one = mapping.intents.intents.find((intent) => intent.slug === slug);
      return one ? { at: `${one.file}:${one.intent.pos.line}`, files: new Set(one.spans.filter(({ from }) => from === "marker").map(({ file }) => file)).size } : null;
    },
    test: (file, id) => testPlace(mapping, file, unitId(id)),
    serves: (slug) => {
      const found: string[] = [];
      const visit = (one: string) => { for (const next of mapping.intents.intents.find((intent) => intent.slug === one)?.reasons ?? []) if (!found.includes(next)) { found.push(next); visit(next); } };
      visit(slug);
      return found;
    },
    covers: (palFile) => mapping.workspace.files.find(({ path }) => path === palFile)?.covers ?? null,
    unproven: (slug) => { const one = mapping.intents.intents.find((intent) => intent.slug === slug); return !!one && !one.cases.length && !one.intent.prove && !one.under.length; },
    surveyed: (file) => { const one = mapping.catalog.get(repoFile(mapping, file)); return !!one && !one.test; },
    defined: (symbol) => {
      const at = symbol.lastIndexOf("::");
      const file = repoFile(mapping, symbol.slice(0, at));
      const found = at > 0 ? mapping.index.symbol({ file, id: symbol.slice(at + 2) }) : null;
      return found ? `${file}:${found.symbol.range.start.line}` : null;
    },
    domain: (name) => {
      const found = mapping.glossary.domains.get(name);
      return { shown: found ? `[${name}] ${found.shown}` : `[${name}]`, rank: [...mapping.glossary.domains.keys()].indexOf(name) };
    },
    noteRule: (file, line) => {
      const path = repoFile(mapping, file);
      return spans.filter((one) => one.file === path && one.start <= line && line <= one.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.slug ?? null;
    },
  };
}

/** One line per item with `--brief`; otherwise also the PAL text, intent texts and snippets. */
export function contextText(bundle: ContextBundle, brief: boolean, details = false, extras?: TextExtras): string {
  const out: string[] = [];
  const input = extras?.input ?? bundle.target.id;
  const testAt = extras?.test ?? ((file: string, id: string) => `${file}  ${id.slice(id.indexOf("::") + 2)}`);
  // An INTENTS row wraps under its level's text (`workspace   12 intents …`), as the rows under it do.
  const line = (label: string, text: string) => label === "INTENTS"
    ? wrapLine(repoLocations(`${" ".repeat(LABEL)}${text}`)).forEach((row, at) => out.push(at === 0 ? `${label.padEnd(LABEL)}${row.slice(LABEL)}` : row))
    : out.push(`${label.padEnd(LABEL)}${text}`);
  const more = (text: string) => out.push(`${" ".repeat(LABEL)}${text}`);
  // PAL source and code, as they are: never wrapped (cli/render.ts).
  const block = (text: string, indent: number) => {
    for (const row of text.split("\n")) out.push(`${VERBATIM}${" ".repeat(indent)}${row}`.trimEnd());
  };

  const { target } = bundle;
  // Whether a See line already names survey for this file (PAL none), so CALLERS none does not repeat it.
  let surveyed = false;
  const where = targetWhere(bundle, extras);
  // A range: the whole range is the target; the routine facts (FLOW, CALLS, CALLERS, the indirect intents) are those of the
  // routine its first line is in.
  line("TARGET", extras?.range ? `${target.file}:${extras.range}   the range${where ? `; it starts ${where}, whose flow, calls, callers and indirect intents are below` : ""}`
    : `${target.file}${target.line !== null ? `:${target.line}` : ""}${where ? `   ${where}` : ""}`);
  const gap = (bundle as { ungoverned?: string | null }).ungoverned;
  // A long note wraps at its sentences, so no line runs past the screen.
  if (gap) gap.split(/(?<=[.:;]) (?=[A-Z(])/).forEach((part, index) => index === 0 ? line("NOTE", part) : more(part));
  // The business entity the target's code is (pal/_entities.pal), its words cut to the line, and its intents.
  for (const entity of bundle.bound_entities ?? []) {
    const tail = ` · ${entity.intents === 1 ? "in 1 intent" : `in ${entity.intents} intents`}`;
    const head = `[${entity.name}] `;
    line("ENTITY", `${head}${entity.description ? words(cutWords(entity.description, WIDTH - LABEL - head.length - tail.length - 2)) : ""}${tail}`);
    if (entity.intents) more(`List (its intents): pal-cli decisions --entity ${entity.name}`);
  }

  if (bundle.pal) {
    const head = bundle.pal.text.split("\n").find((row) => !/^\s*(!!|\?\?)/.test(row) && row.trim() !== "")?.trim() ?? "";
    // A whole PAL file names each of its declarations, so no one of them reads as the whole file's.
    const isFile = bundle.pal.decl === null;
    const listed = isFile ? (bundle.pal.declarations ?? []).map(({ text }) => text).join(" · ") : head;
    // A routine of the code with no PAL routine of its own: the file's declarations are not its PAL.
    const symbol = /::([^#]+)/.exec(target.id)?.[1];
    // The file's other declarations by kind and name only, so none reads as a description of the routine asked about.
    const others = (bundle.pal.declarations ?? []).map(({ text }) => /^(\S+)\s+([^\s(:]+)/.exec(text)).filter((match): match is RegExpExecArray => !!match);
    const kind = others.length && others.every((match) => match[1] === others[0]![1]) ? others[0]![1]! : "declaration";
    const otherWords = others.length ? ` (PAL describes ${others.length} other ${kind}${others.length === 1 ? "" : "s"} of this file: ${others.map((match) => (kind === "declaration" ? `${match[1]} ${match[2]}` : match[2])).join(", ")})` : "";
    const heads = isFile && symbol && !target.file.endsWith(".pal") ? `no PAL routine for ${symbol}${otherWords}; its calls, callers and tests are below`
      // A line of a file whose PAL is the file's (a policy's top-level declarations): its routines are not this line's.
      : isFile && target.line !== null && listed ? `this file's PAL declares ${listed}` : listed;
    // A code routine with no PAL routine of its own: the file's PAL is not its PAL, so it is not printed.
    // A line in a long file-level PAL (a policy file's 18 rules): the rules at this line follow under RULES, so the
    // whole file is named, not printed ahead of them.
    const rows = bundle.pal.text.split("\n").length;
    // The PAL printed below starts with the routine's own line: it is said there once, not twice.
    const printed = !brief && !(isFile && target.line !== null && rows > 12) && !heads.startsWith("no PAL routine for ") && bundle.pal.text.trimStart().startsWith(heads);
    // A whole file's PAL, printed below: its declarations counted here, not listed twice.
    const declared = bundle.pal.declarations ?? [];
    const whole = !brief && isFile && target.line === null && !heads.startsWith("no PAL routine for ") && declared.length > 1;
    const kinds = new Map<string, number>();
    for (const { text } of declared) { const kind = /^\S+/.exec(text)?.[0] ?? "declaration"; kinds.set(kind, (kinds.get(kind) ?? 0) + 1); }
    const counted = `${[...kinds].map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(", ")} (PAL as written, below)`;
    line("PAL", [`${bundle.pal.file}:${bundle.pal.line}`, whole ? counted : printed ? "" : heads].filter(Boolean).join("   "));
    if (bundle.pal.rung && details) more(`${bundle.pal.rung}: how much of its shape PAL fixes, from 1 (every stage in order) to 6 (only that it exists); more: pal-cli docs writing/rungs`);
    if (!brief && isFile && target.line !== null && rows > 12) {
      more(`(${rows} lines; INTENTS below names the intents marked at this line)`);
      more(`all of them: pal-cli decisions ${bundle.pal.file}`);
    }
    else if (!brief && !heads.startsWith("no PAL routine for ")) {
      // What PAL's own marks mean, once, beside the PAL they mark.
      more("(PAL as written, wrapped to this width: !! an intent, ?? a case of it, ^^ the intents it serves, | a stage, ... code left open)");
      block(palWrapped(bundle.pal.text, LABEL + 2), LABEL + 2);
    }
    // How to add a rule at this spot, in this project's own syntax: where no rule is marked yet, or with --details.
    if (!brief && !isFile && head && (details || bundle.intents.length === 0)) {
      // The comment syntax of the code the rule lives in: for '!slug' or a PAL file, its enforcing or mirrored code file.
      const codeFile = bundle.intents.flatMap(({ enforcement_points }) => enforcement_points.map(({ file }) => file))[0] ?? bundle.code?.file ?? target.file.replace(/\.pal$/, "");
      // The code's own comment token, from its language plugin: the target's, else the code file's the rule lives in
      // (else its source's first language's); none known, the line names the marker alone.
      const known = bundle.comment ?? extras?.commentOf(codeFile) ?? null;
      const c = known === null ? "" : `${known} `;
      line("ADD", `an intent to ${head} in ${bundle.pal.file}, indented under it:`);
      more("  !! [slug] the intent in plain words");
      more("     ?? [case] one checkable example; one test proves each case");
      more(`code: ${c}pal-intent: slug the intent's words   test: ${c}pal-proof: slug/case the case's words`);
      more("how: pal-cli docs workflow/feature");
      // A rule declared elsewhere already governs this code: extending it is a rewording, not a new rule.
      const range = bundle.code?.range;
      const wider = bundle.intents.filter(({ level, enforcement_points }) => level !== "local" && level !== "span" && !!range &&
        enforcement_points.some((point) => point.file === bundle.code!.file && point.range[0] <= range[1] && range[0] <= point.range[1])).map(({ slug }) => `[${slug}]`);
      if (wider.length) more(`or, if the change extends ${wider.slice(0, 3).join(", ")} (declared outside ${head.split("(")[0]!.trim()}), reword that intent instead`);
    }
  } else {
    line("PAL", "none: no PAL file covers this code");
    if (extras?.surveyed(target.file)) {
      more(`See (this file's place, users and tests): pal-cli survey ${shellWord(repoOfFile(target.file))}`);
      surveyed = true;
    }
  }
  // A rule asked for by name: where its marker puts it in the code.
  if (extras?.marked.length) extras.marked.forEach((place, index) => (index === 0 ? (text: string) => line("MARKED", text) : more)(place));
  // A test: the rule and case each of its tags names.
  extras?.proves.forEach(({ slug, name }, index) => {
    const part = extras.waiting.get(slug);
    const open = part && (part.rule || part.cases.includes(name)) ? ` (${part.rule ? "its intent: not agreed yet" : "new: not agreed yet"})` : "";
    (index === 0 ? (text: string) => line("PROVES", text) : more)(`intent [${slug}], case [${name}]${open}`);
  });
  const waitingProof = extras?.proves.find(({ slug }) => extras.waiting.has(slug));
  if (waitingProof) more(`See: pal-cli review ${shellWord(`!${waitingProof.slug}`)}`);

  // A route module: the rule each handler decides with, through its own call (plumbing every handler shares left out).
  if (bundle.routine_rules?.length) {
    line("DECIDES", "per routine, the intents its own calls reach (those every routine here reaches are left out):");
    // The routine on its line; under it the rules each call reaches, then that call's code whole on its own line.
    for (const { routine, line: at, rules } of bundle.routine_rules) {
      more(`  ${routine} (${repoOfFile(bundle.code?.file ?? bundle.target.file)}:${at})`);
      const byCall = new Map<string, string[]>();
      for (const { slug, call } of rules) byCall.set(call?.replace(/;+$/, "") ?? "", [...(byCall.get(call?.replace(/;+$/, "") ?? "") ?? []), slug]);
      for (const [call, slugs] of byCall) {
        more(`    ${slugs.map((slug) => `[${slug}]`).join(", ")}${call ? " through the call" : ""}`);
        if (call) out.push(`${VERBATIM}${" ".repeat(LABEL)}      ${call}`);
      }
    }
  }
  // Rules marked where this file's code is used elsewhere (a router mounted only in development): they decide here too.
  // Printed here unless the routine's own users are listed below: then it follows them, under the same label.
  const markedWhereUsed = (head: (label: string, text: string) => void) => {
    if (!bundle.marked_where_used?.length) return;
    head("USED BY", `intents marked around a use of this file's code in another file (they may decide when it runs):`);
    for (const one of bundle.marked_where_used) {
      more(`  [${one.slug}] ${words(one.text)}`);
      more(`    at ${one.places.map(({ file, line, uses }) => `${file}:${line} (${uses})`).join(", ")}`);
    }
  };
  markedWhereUsed(line);
  // No rule here, but a PAL flow uses this code as a stage: the rules of that routine rely on it.
  if (bundle.intents.length === 0) line("INTENTS", bundle.used_by.length ? "none marked here, but it is a stage of a PAL flow (IN FLOW below): the intents of that routine rely on it" : "none");
  // How to add one, as the help promises: the marker, then capture (unless the ADD lines above said it).
  if (bundle.intents.length === 0 && !brief && !out.some((row) => row.startsWith("ADD "))) {
    // The target's comment token, else its source's first language's (a PAL file whose code is not written yet); none
    // known, the marker alone.
    const token = bundle.comment ?? extras?.commentOf(bundle.target.file) ?? null;
    more(`  to add an intent: write ${token === null ? "" : `${token} `}pal-intent: a_slug the intent in words, above the line that enforces it, then capture`);
    more("  how: pal-cli docs writing/markers");
  }
  // When the bundle spans several declarations, each local intent and each flow names the one it belongs to.
  const owners = new Set([...bundle.flows.map(({ owner }) => owner), ...bundle.intents.filter(({ level }) => level === "local").map(({ owner }) => owner)]);
  const named = owners.size > 1 || (bundle.pal?.declarations?.length ?? 0) > 1;
  // The rules whose marked lines hold the target line (or overlap a range target) come first, `at this line`; then
  // the routine's others, the module's, the source's (only for a target in that source) and the workspace's.
  // Files as the repository names them: `@app/x.py` is `src/x.py`.
  const repoOf = (file: string) => { const aliased = /^@([^/]+)\/(.*)$/.exec(file); const folder = aliased ? sourceFolder(aliased[1]!) : null; return aliased && folder ? (folder === "./" ? aliased[2]! : `${folder}${aliased[2]}`) : file; };
  const targetPath = repoOf(bundle.target.file);
  const bounds = extras?.range ? extras.range.split("-").map(Number) as [number, number] : bundle.target.line !== null ? [bundle.target.line, bundle.target.line] as [number, number] : null;
  // In a PAL file, the `!!` line of an intent is that intent's line.
  const palHead = (intent: ContextIntent) => !!bounds && targetPath.endsWith(".pal") && !!extras
    && [...Array(bounds[1] - bounds[0] + 1).keys()].some((at) => extras.written(intent.slug)?.at === `${targetPath}:${bounds[0] + at}`);
  const atLine = (intent: ContextIntent) => palHead(intent) || (!!bounds && intent.enforcement_points.some((point) => repoOf(point.file) === targetPath
    && point.range[0] <= bounds[1] && bounds[0] <= (point.range[1] ?? point.range[0])));
  const underSource = (intent: ContextIntent) => {
    if (intent.level !== "source") return true;
    const alias = sourceAlias(intent, bundle);
    const folder = alias ? sourceFolder(alias) : null;
    return !folder || folder === "./" || bundle.target.id.startsWith("!") || targetPath.endsWith(".pal") || targetPath.startsWith(folder);
  };
  const AT = extras?.range ? "at these lines" : "at this line";
  const keyOf = (intent: ContextIntent) => atLine(intent) ? AT : named && intent.level === "local" && intent.owner ? `in ${intent.owner}` : levelLabel(intent, bundle).replace(/^at this line$/, AT);
  const RANK = (key: string) => key === AT ? 0 : key === "same routine" || key.startsWith("in ") ? 1 : key === "module" ? 2 : key.startsWith("source") ? 3 : key === "package" ? 4 : 5;
  const levels = new Map([...groupBy(bundle.intents.filter(underSource), keyOf)].sort(([a], [b]) => RANK(a) - RANK(b)));
  // REASONS speaks of the rules RULES shows: a source-wide rule left out at a test is not explained there either.
  const shownSlugs = new Set(bundle.intents.filter(underSource).map(({ slug }) => slug));
  const reasons = (bundle.reasons ?? []).filter(({ slug }) => shownSlugs.has(slug));
  LEVEL = Math.min(24, Math.max(12, ...[...levels.keys()].filter((level) => !level.startsWith("in ")).map((level) => level.length + 2)));
  [...levels].forEach(([level, intents], index) => {
    const near = level === AT || intents[0]!.level === "local" || intents[0]!.level === "span";
    // Module-wide rules marked elsewhere in the file: one line, so the rules at this spot stand out.
    // Source-wide rules marked in other files: one line too (decisions lists them).
    const range = bundle.target.line !== null ? bundle.code?.range : null;
    const wide = level !== AT && (intents[0]!.level === "source" || intents[0]!.level === "package" || intents[0]!.level === "workspace");
    const inFile = (point: (typeof intents)[number]["enforcement_points"][number]) => point.file === bundle.target.file.replace(/^@[^/]+\//, "") || point.file.endsWith(bundle.target.file.replace(/^@[^/]+/, ""));
    // A rule asked for by name ('!slug'): every place it is marked, wherever.
    // A routine or line target: a wide rule marked only in this file's other routines is background too (a
    // controller's create, update and delete rules beside its move), named on one line.
    // A marked range that overlaps the target (line 330 of a rule marked over 329-337), not only one starting in it.
    const inRange = (point: (typeof intents)[number]["enforcement_points"][number]) => inFile(point) && (!range || (point.range[0] <= range[1] && (point.range[1] ?? point.range[0]) >= range[0]));
    // A line no marker governs (the NOTE says so): every rule here is background, named on one line.
    const here = (intent: (typeof intents)[number]) => level === AT || bundle.target.id.startsWith("!") ? true : gap?.includes("outside every named routine") ? false : wide ? intent.enforcement_points.length === 0 || intent.enforcement_points.some(inRange)
      : !range || intents[0]!.level !== "module" || intent.enforcement_points.some(inRange);
    // Decisions marked nowhere that other rules name as their reason: background at any code, one line (REASONS below
    // gives this code's chain, decisions '!<slug>' --details the rules under one).
    // One description of a source-wide rule, wherever it is named: where it is written, where it applies, how many
    // files mark it.
    const wideRule = (intent: (typeof intents)[number]) => {
      const written = extras?.written(intent.slug);
      const folder = sourceAlias(intent, bundle) ? sourceFolder(sourceAlias(intent, bundle)!) : null;
      const kind = intent.level === "source" ? "source" : intent.level;
      const part = extras?.waiting.get(intent.slug);
      const open = !part ? "" : part.rule ? "; not agreed yet" : `; ${part.cases.length} ${part.cases.length === 1 ? "case" : "cases"} not agreed yet`;
      return `${kind}-wide intent [${intent.slug}] (${[written?.at, kind === "workspace" ? "applies in every file" : `applies in every file under ${folder ?? "the source"}`, written ? `marked in ${written.files} ${written.files === 1 ? "file" : "files"}` : null].filter(Boolean).join("; ")})${open}`;
    };
    const reasonsOnly = wide ? intents.filter((intent) => !intent.enforcement_points.length && intent.under) : [];
    const kept = intents.filter((intent) => !reasonsOnly.includes(intent));
    const elsewhere = kept.filter((intent) => !here(intent));
    const shownIntents = kept.filter(here);
    // The decisions marked nowhere that other rules name as their reason, counted: those behind the rules here are
    // under REASONS (a workspace of a dozen reasons is not listed rule by rule at every line).
    const behind = reasons.length > 0;
    // At a test: the intents it proves are what is here; those they serve are named.
    const proved = [...new Set(extras?.proves.map(({ slug }) => slug) ?? [])];
    const servedByProved = !behind && proved.length ? reasonsOnly.filter((intent) => proved.some((slug) => extras!.serves(slug).includes(intent.slug))).map(({ slug }) => `[${slug}]`) : [];
    const reasonLine = reasonsOnly.length ? `${reasonsOnly.length} ${reasonsOnly.length === 1 ? "intent" : "intents"} served by others, no marker needed; ${behind ? "those the intents here serve are under SERVES"
      : servedByProved.length ? `${proved.map((slug) => `[${slug}]`).join(", ")}, proved here, ${proved.length === 1 ? "serves" : "serve"} ${servedByProved.join(", ")}` : "no intent here serves them"}` : "";
    // One rule a row, its cases under it; the parent decisions counted on their own row.
    if (brief) {
      kept.forEach((intent, at) => {
        // Where each intent near the spot is marked in this file, as the full view gives it.
        const marked = near ? intent.enforcement_points.filter((point) => repoOf(point.file) === targetPath).map((point) => `${repoOf(point.file)}${span(point.range)}`).join(", ") || undefined : undefined;
        const text = `${padLevel(at === 0 ? level : "")}${wide && !here(intent) ? wideRule(intent) : intentText(intent, near, extras?.waiting.get(intent.slug))}`;
        if (index === 0 && at === 0) line("INTENTS", text);
        else more(text);
        // A rule at the spot keeps one line of its words, cut as the decisions glance cuts them.
        if (near) more(`${" ".repeat(LEVEL + 2)}${words(cutWords(intent.text, WIDTH - LABEL - LEVEL - 2 - 2))}`);
        if (marked) more(`${" ".repeat(LEVEL + 2)}marked at ${marked}`);
        if (near) casesOf(intent, more, testAt, extras?.waiting.get(intent.slug));
      });
      if (reasonLine) {
        const text = `${padLevel(kept.length ? "" : level)}${reasonLine}`;
        if (index === 0 && !kept.length) line("INTENTS", text);
        else more(text);
      }
      return;
    }
    if (!kept.length) {
      if (index === 0) line("INTENTS", `${padLevel(level)}${reasonLine}`);
      else more(`${padLevel(level)}${reasonLine}`);
      return;
    }
    // `decisions @alias` lists a source's rules; a package or workspace has no such target, so name a rule of it.
    const alias = sourceAlias(intents[0]!, bundle);
    const listing = alias ? `pal-cli decisions @${alias}` : `pal-cli decisions '!${(elsewhere[0] ?? intents[0]!).slug}'`;
    const scope = intents[0]!.level === "source" ? "source" : intents[0]!.level;
    const written = level === "package" ? "for the whole folder, so they apply in every file of it" : level === "workspace" ? "for the whole workspace" : "for the whole source, so they apply in every file of it";
    const fileHere = bundle.code?.file ?? bundle.target.file;
    // The words of what a row names, and no more: one intent by its slug; several, the list that holds them all.
    const one = elsewhere.length === 1 ? `pal-cli decisions ${shellWord(`!${elsewhere[0]!.slug}`)}` : null;
    const where = wide ? `${scope}-wide intents, written ${written}, marked ${elsewhere.every((intent) => intent.enforcement_points.some(inFile)) ? "elsewhere in this file" : "in other files"}; ${one ? `its words: ${one}` : `their words: ${listing}`}`
      : `marked elsewhere in this file; ${one ? `its words: ${one}` : `their words, with this file's other intents: pal-cli decisions ${fileHere}`}`;
    if (elsewhere.length && shownIntents.length === 0) {
      if (wide) {
        // A source-wide rule from other files is background here: one line each, where it is written, where it
        // applies and how many files mark it, then the command for their words.
        elsewhere.forEach((intent, at) => {
          const text = `${padLevel(at === 0 ? level : "")}${wideRule(intent)}`;
          if (index === 0 && at === 0) line("INTENTS", text);
          else more(text);
        });
        if (one) more(`${" ".repeat(LEVEL)}See (its words): ${one}`);
        else more(`${" ".repeat(LEVEL)}List (their words, with every intent of the source): ${listing}`);
        if (reasonLine) more(`${" ".repeat(LEVEL)}${reasonLine}`);
        return;
      }
      const names = elsewhere.map((intent) => `[${intent.slug}]`).join(", ");
      const text = `${padLevel(level)}${names} · ${where}`;
      if (index === 0) line("INTENTS", text);
      else more(text);
      if (reasonLine) more(`${" ".repeat(LEVEL)}${reasonLine}`);
      return;
    }
    shownIntents.forEach((intent, at) => {
      // The rule's name and state, then its agreed words on their own lines under it.
      const text = `${padLevel(at === 0 ? level : "")}${intentText(intent, true, extras?.waiting.get(intent.slug))}`;
      if (index === 0 && at === 0) line("INTENTS", text);
      else more(text);
      more(`${" ".repeat(LEVEL + 2)}${words(intent.text)}`);
      // A rule marked at many places (a gate at 80 routes): this file's places, the rest counted.
      const points = intent.enforcement_points.length > 4 ? intent.enforcement_points.filter(inFile) : intent.enforcement_points;
      // "marked at", as --brief says it: one name for the place in both views.
      for (const point of points.slice(0, 6)) more(`${" ".repeat(LEVEL + 2)}marked at ${point.file}${span(point.range)}`);
      if (intent.enforcement_points.length > Math.min(points.length, 6)) more(`${" ".repeat(LEVEL + 2)}and ${intent.enforcement_points.length - Math.min(points.length, 6)} more places: pal-cli decisions '!${intent.slug}'`);
      casesOf(intent, more, testAt, extras?.waiting.get(intent.slug));
    });
    if (wide) {
      // This file's other routines first, by name (the rules a sibling edit touches), then the other files, counted.
      const thisFile = elsewhere.filter((intent) => intent.enforcement_points.some(inFile));
      const others = elsewhere.filter((intent) => !thisFile.includes(intent));
      if (thisFile.length) more(`${" ".repeat(LEVEL)}also ${scope}-wide, marked elsewhere in this file: ${thisFile.map((intent) => `[${intent.slug}]`).join(", ")}`);
      const listed = others.length > 3 ? `${others.slice(0, 2).map((intent) => `[${intent.slug}]`).join(", ")} and ${others.length - 2} more; all of them: ${listing}` : others.map((intent) => `[${intent.slug}]`).join(", ");
      if (others.length) more(`${" ".repeat(LEVEL)}also ${scope}-wide, marked in other files: ${listed}`);
    } else if (elsewhere.length) more(`${" ".repeat(LEVEL)}also module-wide, marked elsewhere in this file: ${elsewhere.map((intent) => `[${intent.slug}]`).join(", ")}`);
    if (reasonLine) more(`${" ".repeat(LEVEL)}${reasonLine}`);
  });

  // The domains the intents above are filed under, once per screen: each with its intents, those filed only through
  // what they serve said so (engine/filing.ts). --brief keeps each intent's slots and leaves this line out.
  if (!brief && extras) {
    const byDomain = new Map<string, { own: string[]; through: string[] }>();
    for (const intent of bundle.intents.filter(underSource)) {
      for (const { domain, how } of intent.domains ?? []) {
        const entry = byDomain.get(domain) ?? { own: [], through: [] };
        if (!entry.own.includes(intent.slug) && !entry.through.includes(intent.slug)) entry[how === "own" ? "own" : "through"].push(intent.slug);
        byDomain.set(domain, entry);
      }
    }
    [...byDomain].sort(([a], [b]) => extras.domain(a).rank - extras.domain(b).rank).forEach(([domain, { own, through }], index) => {
      const text = `${extras.domain(domain).shown}: ${[...own.map((slug) => `[${slug}]`), ...through.map((slug) => `[${slug}] (via an intent it serves)`)].join(", ")}`;
      out.push(index === 0 ? `FILED UNDER ${text}` : `${" ".repeat("FILED UNDER ".length)}${text}`);
    });
  }

  // What an intent marked over this line (in no routine) or over this file holds: its routines in line order, each
  // with the entry it handles and the guards that run first, as written; the rest behind the commands that list them.
  if (bundle.covers?.length) {
    const COVER_ROWS = 12;
    bundle.covers.forEach((cover, index) => {
      const where = `${cover.file}:${cover.start}${cover.end > cover.start ? `-${cover.end}` : ""}`;
      const head = `[${cover.slug}] marked over ${where}: ${cover.routines.length} ${cover.routines.length === 1 ? "routine" : "routines"} and ${cover.entries} ${cover.entries === 1 ? "entry" : "entries"} in lines ${cover.start}-${cover.end}`;
      (index === 0 ? (text: string) => line("COVERS", text) : more)(head);
      const shown = brief ? [] : cover.routines.slice(0, COVER_ROWS);
      for (const routine of shown) {
        more(`  ${cover.file}:${routine.line}  ${routine.name}`);
        if (routine.entry) more(`    entry ${routine.entry.label} · ${routine.entry.guards.length ? `runs first: ${routine.entry.guards.join(", ")}` : "no guard runs first"}`);
      }
      const shownEntries = shown.filter((routine) => routine.entry).length;
      if (cover.entries > shownEntries) more(`List (every entry of this file, with what runs first): pal-cli survey ${shellWord(cover.file)} --section entry-points`);
      if (cover.routines.length > shown.length) more(`List (every routine of this file): pal-cli outline ${shellWord(cover.file)} --code`);
    });
    const withEntries = bundle.covers.find((cover) => cover.entries > 0);
    if (withEntries) more(`See (which guard and intents stand before these entries): pal-cli survey --view access ${shellWord(withEntries.file)}`);
  }

  // Why a rule here exists: the decisions its ^^ line names, then theirs, one line each, nearest first; each with the
  // rules under it, counted, and the command that lists them (the rules a change of that decision asks about).
  const underIt = (link: { slug: string; under?: number }) =>
    link.under ? ` · served by ${link.under === 1 ? "1 intent" : `${link.under} intents`}` : "";
  // Rules whose chains are the same (two rules at the spot under one decision): the chain once, naming each rule.
  const chains = new Map<string, { slugs: string[]; chain: NonNullable<ContextBundle["reasons"]>[number]["chain"] }>();
  for (const { slug, chain } of reasons) {
    const key = JSON.stringify(chain.map(({ slug: one, depth, of }) => [one, depth, depth > 1 ? of : null]));
    const known = chains.get(key);
    if (known) known.slugs.push(slug);
    else chains.set(key, { slugs: [slug], chain });
  }
  // The chains of the rules nearest the spot first (at this line, then the routine's, then wider).
  const rankOf = new Map(bundle.intents.filter(underSource).map((intent) => [intent.slug, RANK(keyOf(intent))]));
  const nearest = (slugs: readonly string[]) => Math.min(...slugs.map((slug) => rankOf.get(slug) ?? 9));
  const ordered = [...chains.values()].sort((a, b) => nearest(a.slugs) - nearest(b.slugs));
  // The rules at the spot that name no parent decision, said so (not left out).
  const parentless = [...levels].filter(([level, intents]) => level === AT || level === "same routine" || level.startsWith("in ") || intents[0]!.level === "local")
    .flatMap(([, intents]) => intents).filter((intent) => !intent.reasons?.length && !intent.under).map(({ slug }) => slug);
  let reasonRows = 0;
  const reasonRow = (text: string) => { (reasonRows++ === 0 ? (one: string) => line("SERVES", one) : more)(text); };
  if (brief) {
    // One line per chain, no quoted words: who exists because of whom; the words are one command away.
    for (const { slugs, chain } of ordered) {
      const named = slugs.map((slug) => `[${slug}]`);
      const parents = chain.filter(({ depth }) => depth === 1).map(({ slug }) => `[${slug}]`);
      const further = chain.filter(({ depth }) => depth > 1).map(({ slug }) => `[${slug}]`);
      const who = `${named.join(", ")} ${named.length > 1 ? "serve" : "serves"}`;
      const why = `${parents.join(", ")}${further.length ? `, which ${parents.length > 1 ? "serve" : "serves"} ${further.join(", ")}` : ""}`;
      // Too long for one line: the parents on the next line, two in, so it does not read as another chain.
      if (LABEL + who.length + 1 + why.length > WIDTH) { reasonRow(who); more(`  ${why}`); }
      else reasonRow(`${who} ${why}`);
    }
    for (const slug of parentless) reasonRow(`[${slug}] serves no other intent`);
    // The words of every intent named above, in one command (decisions takes several '!slug' targets).
    const served = [...new Set(ordered.flatMap(({ chain }) => chain.map(({ slug }) => slug)))];
    if (served.length) more(`See (${served.length === 1 ? "its" : "their"} words): pal-cli decisions ${served.map((slug) => shellWord(`!${slug}`)).join(" ")}`);
  }
  if (!brief) ordered.forEach(({ slugs, chain }, index) => {
    const named = slugs.map((slug) => `[${slug}]`);
    reasonRows++;
    (index === 0 ? (text: string) => line("SERVES", text) : more)(`${named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)} serve` : `${named[0]} serves`}, nearest first:`);
    for (const link of chain.slice(0, 8)) {
      more(`  [${link.slug}] ${words(link.text)} at ${link.file}:${link.line}${link.depth > 1 ? ` (what [${link.of}] serves)` : ""}${underIt(link)}`);
      if (link.under) more(`    List (the intents that serve it): pal-cli decisions '!${link.slug}' --details`);
    }
    if (chain.length > 8) more(`  and ${chain.length - 8} more: pal-cli decisions '!${slugs[0]}' --details`);
  });
  if (!brief) for (const slug of parentless) reasonRow(`[${slug}] serves no other intent`);
  // Markers written here that capture has not turned into PAL yet: "RULES none" would hide them.
  if (bundle.uncaptured?.length) {
    line("MARKERS", `${bundle.uncaptured.map((slug) => `[${slug}]`).join(", ")} written here, not in PAL yet; capture drafts them: pal-cli capture ${bundle.code?.file ?? target.file}`);
    more("how capture works: pal-cli docs capture");
  }
  // No PAL flow: the calls the code writes are under CALLS, when the routine has any.
  if (bundle.flows.length === 0) line("FLOW", bundle.calls && "rows" in bundle.calls && bundle.calls.total ? "none: no PAL flow here; the written calls are under CALLS" : "none");
  for (const flow of bundle.flows) flowLines(flow, line, more, brief, named, (text) => out.push(text), extras?.stageSymbol, extras?.defined);

  // PAL flows that call it as a stage; code callers are under CALLERS.
  if (bundle.used_by.length === 0) line("IN FLOW", bundle.callers ? "none (code callers: CALLERS)" : "none");
  bundle.used_by.forEach((ref, index) => (index === 0 ? line : (_: string, text: string) => more(text))("IN FLOW", `${ref.file}:${ref.line}   ${ref.decl}   stage ${ref.stage_index}`));
  // The structure around the symbol, mapped or not: its calls, users, entries, tests and typed uses.
  structureLines(bundle, brief, details, line, more, (text) => out.push(text), extras?.links ?? []);

  // Rules of the code it calls: this code inherits them, and a change to them can break it.
  bundle.relies_on?.forEach((rule, index) => {
    out.push(`${index === 0 ? "RELIES ON " : " ".repeat(10)}[${rule.slug}] ${words(rule.text)}`);
    // Where the code it relies on is defined and where the intent is marked in it: both, when they differ.
    if (rule.defined && rule.defined.line !== rule.line) {
      out.push(`${" ".repeat(12)}via ${rule.via.join(" -> ")}`);
      const both = `${" ".repeat(12)}defined ${rule.defined.file}:${rule.defined.line} · marked ${rule.file}:${rule.line}`;
      if ([...repoLocations(both)].length <= WIDTH) out.push(both);
      else out.push(`${" ".repeat(12)}defined ${rule.defined.file}:${rule.defined.line}`, `${" ".repeat(12)}marked ${rule.file}:${rule.line}`);
    } else out.push(`${" ".repeat(12)}via ${rule.via.join(" -> ")} (${rule.file}:${rule.line})`);
    if (rule.call?.text) out.push(`${" ".repeat(12)}called at ${rule.call.file}:${rule.call.line}  ${rule.call.text}`);
  });
  if (bundle.relies_on_omitted) {
    // Further down the calls: context on the callee lists them (no instruction points at JSON).
    out.push(`${" ".repeat(10)}… ${bundle.relies_on_omitted} more intents further down the calls; context on each callee above lists them`);
  }
  // What the framework runs before this handler, and the rules marked there: they hold here too.
  if (bundle.runs_first) {
    bundle.runs_first.guards.forEach((guard, index) => out.push(`${index === 0 ? "RUNS FIRST" : " ".repeat(10)} ${guard.symbol.split("::").at(-1)} (${guard.file}:${guard.line})${guard.rules.length ? `  ${guard.rules.map((slug) => `[${slug}]`).join(", ")}` : "  no intent marked in it"}`));
    out.push(`${" ".repeat(11)}(the framework runs these before ${bundle.runs_first.entry}: their intents hold here too)`);
  }
  // Refusals no marked rule governs: the code decides here, PAL does not say so yet.
  const raised = bundle.unmarked_refusals;
  if (raised) {
    // Its kind on each row only where the source refuses in more than one way.
    const kindOf = (kind: RefusalKind) => (raised.kinds.length > 1 ? [`(${REFUSAL_KIND_WORDS[kind]})`] : []);
    out.push(`REFUSES ${raised.total} ${raised.total === 1 ? "place" : "places"} here no intent's marker governs (an intent to map, or a check of no business weight):`);
    const behind = (gate: { name: string; slugs: string[] }) => `behind ${gate.name}, which code marked with ${gate.slugs.slice(0, 3).map((slug) => `[${slug}]`).join(", ")}${gate.slugs.length > 3 ? ` and ${gate.slugs.length - 3} more` : ""} calls: those intents refuse here`;
    // The same reason on every row (a class's raises, all behind one gate): said once, above the rows.
    const reasons = new Set(raised.items.map(({ gate }) => (gate ? behind(gate) : "")));
    const shared = raised.items.length > 1 && reasons.size === 1 && !reasons.has("") ? [...reasons][0]! : null;
    if (shared) out.push(`${" ".repeat(10)}(every one ${shared})`);
    for (const { line: at, text, guard, reads, gate, near, kind } of raised.items) {
      // What is said of the refusal, each in brackets after one wide gap: one gap only, so the row wraps under its code.
      const asides = [...kindOf(kind), ...guard ? [`(when ${guard})`] : [],
        ...near ? [`(just below ${near.slugs.slice(0, 3).map((slug) => `[${slug}]`).join(", ")}${near.slugs.length > 3 ? ` and ${near.slugs.length - 3} more` : ""}, marked at ${raised.file}:${near.span[0] === near.span[1] ? near.span[0] : `${near.span[0]}-${near.span[1]}`}: if ${near.slugs.length === 1 ? "it is that intent's" : "it is one of theirs"}, close a region after it or move the marker onto the check)`] : [],
        ...reads ? [`(reads ${reads.name}, set under [${reads.slug}] at ${raised.file}:${reads.line}: move the marker above the check, or widen it, if the intent decides here)`] : [],
        ...gate && !shared ? [`(${behind(gate)})`] : []];
      out.push(`${" ".repeat(10)}${raised.file}:${at}  ${text}${asides.length ? `   ${asides.join(" ")}` : ""}`);
    }
    const declared = [...new Set(raised.items.flatMap(({ declared: name }) => name ? [name] : []))];
    if (declared.length) out.push(`${" ".repeat(10)}(${declared.join(", ")}: ${declared.length === 1 ? "a refusal" : "refusals"} [survey] declares; a name the framework dispatches at run time is not followed: an intent marked where it lands may govern it)`);
  }
  // Calls into code that refuses (a role gate, a limit helper) on lines no marker governs: who may, how many.
  const checked = bundle.unmarked_checks;
  if (checked) {
    out.push(`CHECKS  ${checked.total} ${checked.total === 1 ? "call" : "calls"} here into code that refuses, on lines no intent's marker governs:`);
    // Each call: its place and code, then what refuses and where (path:line), then that line's code whole.
    for (const { line: at, text, callee, raises, kind, kinds } of checked.items) {
      const where = /^(?:through (\S+), )?at (\S+:\d+): (.*)$/.exec(raises);
      // Its kind only where its source refuses in more than one way, as every row naming a refusal says it.
      const how = kind && (kinds ?? []).length > 1 ? ` (${REFUSAL_KIND_WORDS[kind]})` : "";
      out.push(`${VERBATIM}${" ".repeat(10)}${repoLocations(`${checked.file}:${at}`)}  ${text}`);
      if (where) {
        out.push(`${" ".repeat(12)}${callee.split("::").at(-1)} refuses${how} at ${where[2]}${where[1] ? ` (through ${where[1]})` : ""}:`);
        out.push(`${VERBATIM}${" ".repeat(14)}${where[3]}`);
      } else out.push(`${" ".repeat(12)}${callee.split("::").at(-1)} refuses${how}: ${raises}`);
    }
    // What PAL cannot see: a call the framework makes by a name dispatched at run time may reach a marked rule.
    out.push(`${" ".repeat(10)}(calls PAL resolves only: a name the framework dispatches at run time may reach an intent too; search)`);
  }
  // Top-level calls like the marked ones, with no marker: a policy file's declarations not mapped yet.
  if (bundle.unmarked_siblings?.length) {
    out.push(`UNMARKED top-level calls like the marked ones, with no marker (each may declare an intent to map):`);
    for (const { name, marked, lines } of bundle.unmarked_siblings) out.push(`${" ".repeat(10)}${name}(...) at line${lines.length === 1 ? "" : "s"} ${lines.join(", ")} (${marked} marked)`);
  }
  // The list follows calls and passed names: a rule a framework applies (a validator on a typed body) is not in it.
  if (!brief && bundle.relies_on?.length) out.push(`${" ".repeat(10)}(calls and passed names only: a check a framework applies, such as a validator on a typed parameter, is not listed)`);

  if (!bundle.callers) {
    // A rule's or a file's references: the routine it is marked in, or one routine of the file, by its symbol.
    const routine = extras?.refs ? extras.refs.slice(extras.refs.indexOf("::") + 2) : null;
    line("CALLERS", extras?.refs ? `List (${target.id.startsWith("!") ? `who calls ${routine}, the routine it is marked in, and what that routine calls` : `one routine's users and dependencies, ${routine} for example`}): pal-cli refs ${extras.refs}`
      : target.line !== null ? "none: this line is in no routine (callers are a routine's users)" : "none: no routine here (callers are a routine's users)");
    // What survey says of the file instead: its place, its users and its tests (said once, under PAL or here).
    if (!extras?.refs && !surveyed && extras?.surveyed(target.file)) more(`See (this file's place, users and tests): pal-cli survey ${shellWord(repoOfFile(target.file))}`);
    if (extras?.refs) more("(code that asks for a declaration by a name string, such as can(user, \"update\", doc), is not followed: search for that name)");
  }
  if (!brief && bundle.code?.snippet) {
    // A window of the routine (the line marked `>`): its own lines, then where they sit in the routine.
    const numbers = bundle.code.snippet.split("\n").flatMap((row) => { const at = /^[> ] (\d+)  /.exec(row); return at ? [Number(at[1])] : []; });
    // A range that runs past its first routine: the routine it starts in, not one it is all in.
    const past = !!bundle.code.range && numbers.length > 0 && numbers.at(-1)! > bundle.code.range[1];
    // The window and its routine: said once when they are the same lines ("all of delete_role").
    const whole = !!bundle.code.range && numbers[0] === bundle.code.range[0] && numbers.at(-1) === bundle.code.range[1] && !past;
    const window = numbers.length && /^[> ] \d+  /.test(bundle.code.snippet) && bundle.code.range ? ` (${whole && where ? where.replace(/^in /, "all of ") : [past ? where.replace(/^in /, "starts in ") : where, `lines ${bundle.code.range[0]}-${bundle.code.range[1]}`].filter(Boolean).join(", ")})` : "";
    line("CODE", window ? `${bundle.code.file}:${numbers[0]}-${numbers.at(-1)}${window}` : `${bundle.code.file}${span(bundle.code.range)}`);
    // The code as it is; a step under it (the rest of the routine) is an instruction, laid out as every one is.
    for (const row of bundle.code.snippet.split("\n")) {
      if (/^See \(/.test(row)) out.push(`${" ".repeat(LABEL + 2)}${row}`);
      else out.push(`${VERBATIM}${" ".repeat(LABEL + 2)}${row}`.trimEnd());
    }
  }

  // No note here: said, with how many the file holds and the command that lists them.
  if (!bundle.notes?.items.length && extras && !target.file.endsWith(".pal") && !target.id.startsWith("!")) {
    const file = repoOfFile(target.file);
    const inFile = extras.notesIn(file);
    if (target.line !== null && inFile) {
      line("NOTES", `none at this line; ${inFile} elsewhere in this file`);
      more(`List: pal-cli note --scope ${shellWord(file)}`);
    } else line("NOTES", inFile ? `none here; ${inFile} in this file` : "none in this file");
    if (target.line === null && inFile) more(`List: pal-cli note --scope ${shellWord(file)}`);
  }
  if (bundle.notes) {
    // A person's note: its tag, their words, where it is.
    for (const [index, note] of bundle.notes.items.entries()) {
      const [at, tags] = /^(\S+) (.*)$/.exec(noteLocation(note))!.slice(1) as [string, string];
      // A note inside a rule's marked lines names that rule.
      // A note written in a PAL file names the intent whose block holds it, by its level, or none.
      const rule = note.on !== undefined ? null : extras?.noteRule(note.file, note.line);
      const pin = note.on === undefined ? "" : note.on ? ` on the ${note.on.level} [${note.on.slug}]` : " (in a PAL file, on no intent)";
      // Each note starts at the value column and wraps two columns in, so a second note never reads as the
      // first one's continuation.
      // "at" stays with its location (a joiner the wrap reads as part of a word, taken out after).
      const rows = wrapLine(repoLocations(`${" ".repeat(LABEL)}${tags} ${noteWords(note.text)} at\u0002${at}${rule ? ` in [${rule}]` : pin}`)).map((row) => row.replace("\u0002", " "));
      rows.forEach((row, at) => out.push(index === 0 && at === 0 ? `${"NOTES".padEnd(LABEL)}${row.slice(LABEL)}` : row));
    }
  }

  // Every bundle has a NOTES row: a PAL file or an intent holds no note itself (notes are written in the code).
  if (!out.some((row) => row.startsWith("NOTES "))) {
    const covered = target.file.endsWith(".pal") ? extras?.covers(repoOfFile(target.file)) ?? null : null;
    line("NOTES", extras?.palNotes && (covered || target.file.endsWith(".pal") || target.id.startsWith("!")) ? "none written here (a note on an intent is written in its block of a PAL file or in its marked code)"
      : covered ? "none in a PAL file: notes are written in the code" : target.id.startsWith("!") ? "none: notes are written in the code (NOTES of a code target lists them)" : "none");
    if (covered && extras?.notesIn(covered)) more(`List (the notes of ${covered}, the code it covers): pal-cli note --scope ${shellWord(covered)}`);
  }
  if (bundle.indirect_impacts) {
    out.push("INDIRECTLY AFFECTED INTENTS", ...impactLines(bundle.indirect_impacts.items, { place: (file, test) => testAt(file, `${file}::${test}`), ...(extras ? { unproven: extras.unproven } : {}) }));
    if (bundle.indirect_impacts.omitted) out.push(`  ${bundle.indirect_impacts.omitted} more intents; every one: pal-cli decisions ${shellWord(input)} --details`);
  }

  const work = bundle.indirect_impacts ? bundle.work.filter((item) => item.kind !== "dependency_impact") : bundle.work;
  // What waits for the human on the intents here (a case not agreed yet): WORK names it, so "none" is never said
  // while review lists an item for the human on this very intent.
  const nearHere = [...levels].filter(([level, intents]) => level === AT || level === "same routine" || level.startsWith("in ") || intents[0]!.level === "local").flatMap(([, intents]) => intents);
  const humanHere = extras ? [...new Set(nearHere.map(({ slug }) => slug))].flatMap((slug) => { const part = extras.waiting.get(slug); const said = part ? waitingWords(part) : null; return said ? [{ slug, said }] : []; }) : [];
  if (work.length === 0 && !bundle.indirect_impacts) line("WORK", humanHere.length ? "for you: none" : "none");
  work.forEach((item, index) => {
    const at = item.pal ? `${item.pal.file}:${item.pal.line ?? "?"}` : item.code ? `${item.code.file}${span(item.code.range)}` : "";
    // What is to do in plain words and where (the kind's code is in JSON), then its Next step on its own line.
    (index === 0 ? line : (_: string, text: string) => more(text))("WORK", `${AUDIT_KINDS[item.kind] ?? item.kind.replace(/_/g, " ")}${at ? ` at ${at}` : ""}`);
    more(`  Next: ${item.action}`);
  });
  humanHere.forEach(({ slug, said }, index) => {
    (index === 0 && !out.some((row) => row.startsWith("WORK ")) ? (text: string) => line("WORK", text) : more)(`for the human: [${slug}] ${said === "proposed" ? "proposed (its words not agreed yet)" : said}`);
    more(`  See: pal-cli review ${shellWord(`!${slug}`)}`);
  });
  // A practice recipe for a framework this code's source names: where a change goes in it (pal-cli sdp lists them all).
  const practices = (bundle as { practices?: string[] }).practices;
  practices?.forEach((id, index) => (index === 0 ? (text: string) => line("PLACING", text) : more)(`See (a recipe for a change here, after the project's own instructions): pal-cli sdp ${id}`));
  // The next step for what the bundle lists (G13): the first rule in full, the first proof test's place.
  const firstRule = [...levels].flatMap(([, intents]) => intents).find((intent) => !intent.under || intent.enforcement_points.length);
  // A test of that same intent, or no such step: never another intent's test.
  const firstTest = extras?.proves.length || !firstRule ? undefined : firstRule.proof_cases.flatMap((item) => item.tests).map((test) => testAt(test.file, test.id)).find(Boolean);
  // A test: the rule it proves, in full (the test itself is the target).
  if (extras?.proves.length) line("NEXT", `See (the intent it proves): pal-cli decisions ${shellWord(`!${extras.proves[0]!.slug}`)}`);
  else if (firstRule && !target.id.startsWith("!")) line("NEXT", `See (an intent here in full): pal-cli decisions ${shellWord(`!${firstRule.slug}`)}`);
  if (firstTest && firstRule) (!target.id.startsWith("!") ? more : (text: string) => line("NEXT", text))(`Open (a proof test of [${firstRule.slug}]): pal-cli context ${firstTest.split("  ")[0]}`);
  // A routine, class or module value with a caller in code: the view of what a change to it reaches, last.
  if (bundle.callers?.code.total) {
    const impact = `See (what a change to it reaches, up to the entries): pal-cli survey --view impact ${shellWord(bundle.callers.ref)}`;
    if (out.some((row) => row.startsWith("NEXT "))) more(impact);
    else line("NEXT", impact);
  }
  // Once, where the briefing ends: what the lists above are, and what is left to the reader.
  if (!brief) {
    line("YOURS", "the facts PAL can trace, not the whole picture: read the code, search where a line says none");
    more("More (what PAL does not see): pal-cli docs workflow/boundaries");
  }
  return `${out.join("\n")}\n`;
}

/**
 * The recipes (`pal-cli sdp <id>`) named like a framework the file's source turns on: the match is by id,
 * so the recipe catalog and the plugins decide which frameworks have one, not the core.
 */
function practicesAt(mapping: Mapping, file: string, recipes: ReadonlySet<string>): string[] {
  const sources = mapping.workspace.config?.sources ?? [];
  const alias = /^@([^/]+)\//.exec(file)?.[1];
  const source = alias ? sources.find((one) => one.alias === alias)
    : sources.find((one) => one.path === "." || file.startsWith(`${one.path}/`) || file.startsWith(`${one.pal}/`));
  return (source?.frameworks ?? []).filter((id) => recipes.has(id));
}

/** The most rows each structure block lists; --details lists up to 30 in each. */
const ROWS = { calls: 12, users: 8, entries: 8, tests: 8, files: 6, classRows: 5 } as const;
const DETAILED = 30;

/**
 * A block's rows as columns, each cell as the repository names it, printed as they are. A row that would pass the
 * width breaks after cell `split`: its other cells go on the next line, two columns in, so every place stays whole.
 * The columns are as wide as the rows that fit on one line need; a broken row does not widen them.
 */
/**
 * On an entry's handler: the routines of the files its file imports that only tests call (survey's TEST ONLY lens, read
 * from its summary), a line per file and the command that lists their callers.
 */
function testOnlyLines(mapping: Mapping, path: string, routine: string, alias: string): string[] {
  let entries: ReturnType<typeof entryPoints>["entries"] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  if (!entries.some((entry) => entry.handler?.file === path && entry.handler.id === routine)) return [];
  const summary = surveySummary(mapping, alias);
  const uses = new Set(summary?.files.find((file) => repoFile(mapping, file.file) === path)?.uses.map((one) => repoFile(mapping, one)) ?? []);
  const rows = (summary?.test_only ?? []).filter((item) => uses.has(repoFile(mapping, item.file)));
  if (!rows.length) return [];
  const files = [...new Set(rows.map((item) => repoFile(mapping, item.file)))];
  const name = (symbol: string) => symbol.slice(symbol.indexOf("::") + 2);
  return [...files.map((file, index) => {
    const names = rows.filter((item) => repoFile(mapping, item.file) === file).map((item) => name(item.symbol));
    return `${index === 0 ? "TEST ONLY" : "         "} ${file} (its file imports it): ${names.join(", ")} ${names.length === 1 ? "is" : "are"} called only by tests`;
  }), `          See (their callers, ${name(rows[0]!.symbol)} for example): pal-cli refs ${repoFile(mapping, rows[0]!.file)}::${name(rows[0]!.symbol)} --up`];
}

function tableRows(rows: readonly string[][], indent: number, split: number): string[] {
  if (!rows.length) return [];
  const cells = rows.map((row) => row.map((cell) => repoLocations(cell)));
  const length = (text: string) => [...text].length;
  const widthsOf = (some: readonly string[][]) => some.reduce<number[]>((widths, row) => row.map((cell, at) => Math.max(widths[at] ?? 0, length(cell))), []);
  const lineOf = (row: readonly string[], widths: readonly number[]) => `${" ".repeat(indent)}${row.map((cell, at) => (at === row.length - 1 ? cell : cell.padEnd(widths[at]!))).join("  ")}`.trimEnd();
  // The rows that fit, by the columns they need: one row at a time leaves the set, the one whose leaving lets the most
  // of the others fit (the longest of those that do as well), until every row left fits.
  const fitting = new Set(cells.map((_, at) => at));
  const overOf = (set: ReadonlySet<number>) => {
    const widths = widthsOf([...set].map((at) => cells[at]!));
    return [...set].filter((at) => length(lineOf(cells[at]!, widths)) > WIDTH);
  };
  for (let over = overOf(fitting); over.length; over = overOf(fitting)) {
    const left = over.map((at) => {
      const without = new Set(fitting);
      without.delete(at);
      return { at, still: overOf(without).length, natural: length(cells[at]!.join("  ")) };
    }).sort((a, b) => a.still - b.still || b.natural - a.natural)[0]!;
    fitting.delete(left.at);
  }
  const widths = widthsOf([...fitting].map((at) => cells[at]!));
  // A row that does not fit: its first cells on their line, the others two columns in on the next.
  return cells.flatMap((row, at) => {
    if (fitting.has(at)) return [`${VERBATIM}${lineOf(row, widths)}`];
    // Still too wide two in: a cell that does not fit beside the one before goes on its own line, two deeper, so each
    // reads as the one above's (a long place alone on its line, at its own place in the hierarchy).
    const lines: string[] = [];
    let depth = indent + 2;
    for (const cell of row.slice(split).filter(Boolean)) {
      if (lines.length && length(`${lines.at(-1)!}  ${cell}`) <= WIDTH) lines[lines.length - 1] = `${lines.at(-1)!}  ${cell}`;
      else { lines.push(`${" ".repeat(depth)}${cell}`); depth += 2; }
    }
    // A cell too wide alone (a long sentence of what PAL knows) is laid out as prose: wrapped at a space, never inside a
    // place or a command.
    return [`${VERBATIM}${" ".repeat(indent)}${row.slice(0, split).join("  ")}`, ...lines.map((one) => (length(one) > WIDTH ? one : `${VERBATIM}${one}`))];
  });
}

/** CALLS, CALLERS, ENTRIES, TESTS and TYPED USES: the structure around a symbol, mapped or not (engine/structure.ts). */
function structureLines(bundle: ContextBundle, brief: boolean, details: boolean, line: (label: string, text: string) => void, more: (text: string) => void, out: (text: string) => void, links: readonly string[] = []): void {
  // A class's users, entries and tests run to many rows of one kind: 5 each, the List steps open the rest.
  const cap = (n: number) => (details ? DETAILED : n);
  const classCap = (n: number) => (details ? DETAILED : bundle.callers?.whole ? Math.min(n, ROWS.classRows) : n);
  const indent = LABEL + 2;
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const { calls, callers, entries, tests, typed, fields } = bundle;
  // The steps already printed in these blocks: one command is named once.
  const listed = new Set<string>();
  if (calls && "rows" in calls) {
    if (!calls.total) line("CALLS", "none: this routine calls nothing");
    else {
      // Every call site in one of five kinds that add up to the total; the certain and name-only ones are rows, in
      // written order, the others counted by name.
      const parts = [`${calls.certain} certain`, ...(calls.name_only ? [`${calls.name_only} name-only`] : []), ...(calls.builtin.total ? [`${calls.builtin.total} on a name built-in types also have`] : []),
        ...(calls.outside.total ? [`${calls.outside.total} outside the project`] : []), ...(calls.unresolved.total ? [`${calls.unresolved.total} not resolved`] : [])];
      const listedRows = calls.rows.filter((row) => !row.builtin_name);
      line("CALLS", `${plural(calls.total, "call")}: ${parts.join(", ")}${listedRows.length ? "; the certain and name-only ones in written order (certain: the code says which symbol; name-only: only the name matches)" : ""}`);
      const shown = brief ? [] : listedRows.slice(0, cap(ROWS.calls));
      for (const row of tableRows(shown.map((call) => [`${repoOfFile(bundle.code?.file ?? bundle.target.file)}:${call.line}`, call.text, call.target ? `${call.target.file}:${call.target.line}` : "-",
        call.match === "name-only" ? `name-only (${call.known ?? plural(call.candidates ?? 0, "candidate")})` : call.candidates ? `certain (${call.candidates} symbols)` : "certain"]), indent, 1)) out(row);
      if (!brief && listedRows.length > shown.length) more(`… ${listedRows.length - shown.length} more certain or name-only`);
      // By name, most frequent first: whole up to 8 names, else the first 8 and how many more (calls lists every one).
      const byName = (names: { name: string; count: number }[]) => `${names.slice(0, 8).map(({ name, count: n }) => `${name} ${n}`).join(", ")}${names.length > 8 ? `, … ${names.length - 8} more` : ""}`;
      if (calls.builtin.total) {
        more(`on a name built-in types also have: ${plural(calls.builtin.total, "call")} (${byName(calls.builtin.names)}): only the name matches, through an object no written type describes, which may be a built-in one`);
        more(`List (those calls, with their candidates by name): pal-cli calls ${shellWord(calls.ref)} --with-name-only`);
      }
      // A name the language itself provides (`str`, `print`) is counted, not named: it says nothing of where code is.
      if (calls.outside.total) more(`outside the project: ${plural(calls.outside.total, "call")} (${[...(calls.outside.own ? [`${calls.outside.own} of the language's own names, not listed`] : []), ...(calls.outside.names.some((one) => !one.own) ? [byName(calls.outside.names.filter((one) => !one.own))] : [])].join("; ")})`);
      if (calls.unresolved.total) {
        more(`not resolved: ${plural(calls.unresolved.total, "call")} (${byName(calls.unresolved.names)})`);
        // What PAL knows of each, so the next read is one step: up to 8, the rest in the List step's output.
        for (const { name, known } of calls.unresolved.names.slice(0, brief ? 0 : 8)) if (known) more(`  ${name}: ${known}`);
      }
      if (calls.signature.total) more(`in its signature, not counted (a parameter's default runs where the routine is defined or called): ${plural(calls.signature.total, "call")} (${byName(calls.signature.names)})`);
      more(`List (every call, with its PAL stages): pal-cli calls ${shellWord(calls.ref)}`);
    }
  } else if (calls) {
    line("CALLS", `through its methods: ${plural(calls.dependencies, "dependency", "dependencies")} (what its ${plural(calls.methods, "method")} call or name)`);
    if (calls.dependencies) more(`List (what its methods use): pal-cli refs ${shellWord(calls.ref)} --down all`);
  }
  // The templates it renders and where it redirects: printed as made, each line already labelled or indented.
  for (const text of links) out(text);
  if (callers) {
    const total = callers.code.total + callers.tests.total;
    const typedNote = typed?.total ? `; ${plural(typed.total, "typed use")} (TYPED USES below)` : "";
    const of = callers.whole ? " of the class and its methods" : "";
    // Users matched only by a name built-in types also have: counted, one command away (refs --with-name-only).
    const builtinNote = callers.builtin_hidden ? `; ${plural(callers.builtin_hidden, "more user")} only by a name built-in types also have, left out` : "";
    const builtinStep = () => { if (callers.builtin_hidden) more(`List (with those on a name built-in types also have): pal-cli refs ${shellWord(callers.ref)} --up all --with-name-only`); };
    if (!total) {
      line("CALLERS", `none found${of}: no call, passed name or entry names it (search before treating it as unused)${builtinNote}${typedNote}`);
      builtinStep();
    }
    else {
      const part = (side: { total: number; files: number }, where: string) => `${side.total} in ${where}${side.total ? ` (${plural(side.files, "file")})` : ""}`;
      line("CALLERS", `${plural(total, "user")}${of}: ${[part(callers.code, "code"), part(callers.tests, "tests")].join(", ")}${builtinNote}${typedNote}`);
      more("(static references: calls, passed names, entries; a name dispatched at run time is not seen)");
      // Code first; tests are counted, and listed only when no code uses it.
      const side = callers.code.total ? callers.code : callers.tests;
      // Top-level code inside an entry's own lines (its decorator names it) is that entry's row: counted, not listed.
      const shown = brief ? [] : side.rows.filter((user) => !user.in_entry).slice(0, classCap(ROWS.users));
      for (const row of tableRows(shown.map((user) => [`${user.file}:${user.line}`, `${user.name}${user.guard ? " runs it first" : ""}`,
        [user.match, ...user.intents.slice(0, 3).map((slug) => `[${slug}]`), ...(user.intents.length > 3 ? [`and ${user.intents.length - 3} more`] : [])].join(" ")]), indent, 1)) out(row);
      if (callers.code.total > (side === callers.code ? shown.length : 0)) {
        const step = `pal-cli refs ${shellWord(callers.ref)} --up all --code`;
        listed.add(step);
        more(`List (every user in code): ${step}`);
      }
      if (callers.tests.total > (side === callers.tests ? shown.length : 0)) more(`List (every user in tests): pal-cli refs ${shellWord(callers.ref)} --up all --tests`);
      builtinStep();
    }
  }
  if (entries) {
    const depth = entries.depth;
    if (!entries.total) line("ENTRIES", `none within ${depth} calls up: nothing a framework calls reaches it by certain calls`);
    else {
      line("ENTRIES", `reached from ${plural(entries.total, "entry", "entries")}, at most ${depth} calls away`);
      const shown = brief ? [] : entries.rows.slice(0, classCap(ROWS.entries));
      for (const row of tableRows(shown.map((entry) => [entry.method ?? entry.kind, entry.path ?? entry.label, `${entry.file}:${entry.line}`, plural(entry.hops, "call"),
        entry.guard ? "guard" : entry.handler ?? "-"]), indent, 2)) out(row);
      // How a request travels from the nearest entry to here, as the flow view draws it; a call, when its source has no
      // framework that serves HTTP.
      const nearest = entries.rows[0]!;
      more(`See (${servesHttp(/^@([^/]+)\//.exec(nearest.file)?.[1] ?? null) ? "how the request travels" : "how it travels from its entry"}): pal-cli survey --view flow ${shellWord(`${repoOfFile(nearest.file)}:${nearest.line}`)}`);
    }
    if (entries.stopped) more(`(a walk stops ${depth} calls up: an entry further away is not listed)`);
    if (entries.total > (brief ? 0 : Math.min(entries.total, classCap(ROWS.entries))) || entries.stopped) {
      const step = `pal-cli refs ${shellWord(callers?.ref ?? bundle.target.id)} --up all --code`;
      // The same command CALLERS names for every user in code is said once: here it points there.
      if (listed.has(step)) more("(the users one level up at a time: the List step for every user in code, under CALLERS)");
      else more(`List (the users one level up at a time): ${step}`);
    }
  }
  if (tests) {
    const { direct, further, depth } = tests;
    if (!direct.total && !further.total) line("TESTS", `none reach it within ${depth} certain calls (survey counts a file as untested on the same measure)`);
    else {
      const head = direct.total ? `${plural(direct.total, "test function")} ${direct.total === 1 ? "calls" : "call"} it directly` : "no test function calls it directly";
      const rest = further.total ? `; ${further.total}${direct.total ? " more" : ""} test ${further.total === 1 ? "file reaches" : "files reach"} it within ${depth} calls` : "";
      line("TESTS", `${head}${rest}`);
      if (tests.tagged) more(`tagged as proof: ${tests.tagged} (of ${tests.intents.map((slug) => `[${slug}]`).join(", ")})`);
      const shown = brief ? [] : direct.rows.slice(0, classCap(ROWS.tests));
      const lead = " ".repeat(indent);
      // Each test as every test place is printed (its file, its own line, its runner's name), on one line when it fits,
      // else its name under its place, and so every test of the block (docs workflow/reading); the proof cases tagged
      // on it after it, or on their own line under its name.
      const split = Math.max(0, ...shown.map((test) => placeSplits(lead, repoLocations(`${test.file}:${test.line}  ${test.unit}`)))) as Split;
      for (const test of shown) {
        const place = repoLocations(`${test.file}:${test.line}  ${test.unit}`);
        const proof = test.proof.length ? `proof of ${test.proof.map(({ slug, case: name }) => `[${slug}] case [${name}]`).join(", ")}` : "";
        const rows = placeLines(lead, place, "", 0, split);
        if (proof && [...`${rows.at(-1)!}   ${proof}`].length <= WIDTH) rows[rows.length - 1] = `${rows.at(-1)!}   ${proof}`;
        else if (proof) rows.push(`${" ".repeat(indent + 4)}${proof}`);
        for (const row of rows) out(row);
      }
      if (direct.total > shown.length && !brief) {
        more(`… ${direct.total - shown.length} more test functions`);
        if (!details) more(`List (up to ${DETAILED} of them): pal-cli context ${shellWord(tests.ref)} --details`);
      }
      if (further.total) {
        const files = further.files.map((file) => repoOfFile(file));
        const listed = brief ? [] : files.slice(0, details ? DETAILED : ROWS.files);
        if (listed.length) more(`further away: ${listed.join(", ")}${files.length > listed.length ? `, … ${files.length - listed.length} more` : ""}`);
        if (files.length > listed.length || direct.total > shown.length) more(`List (every test file that reaches its file): pal-cli survey ${shellWord(repoOfFile(bundle.code?.file ?? bundle.target.file))}`);
      }
      more("(a test that names it only inside a string, such as a patch target, is not seen)");
    }
  }
  if (typed?.total) {
    out(`TYPED USES ${plural(typed.total, "place")} name it as a type (an annotation or a caught exception), in ${plural(typed.files.length, "file")}`);
    if (!brief) {
      const parts = typed.files.map(({ file, count: n }) => `${repoOfFile(file)}: ${n}`);
      const room = WIDTH - indent - 2 - 22;
      const shown: string[] = [];
      for (const part of parts) {
        if (!details && shown.length && [...[...shown, part].join(" · ")].length > room) break;
        shown.push(part);
      }
      more(`  ${shown.join(" · ")}${parts.length > shown.length ? ` · … ${parts.length - shown.length} more files` : ""}`);
    }
    more(`List (every one): pal-cli refs ${shellWord(typed.ref)} --typed`);
  }
  // Who reads a field is a refs question: one step, where a field has a user to show.
  if (fields) more(`See (who reads one of its ${plural(fields.total, "field")}, ${fields.first} for example): pal-cli refs ${shellWord(fields.ref)} --up`);
}

/** `in register, anchor create_user`. */
function targetWhere(bundle: ContextBundle, extras?: TextExtras): string {
  const id = bundle.target.id;
  if (id.startsWith("!")) return "";
  const at = id.indexOf("::");
  const hash = id.indexOf("#");
  const symbol = at >= 0 ? id.slice(at + 2, hash >= 0 ? hash : undefined) : null;
  const anchor = hash >= 0 ? id.slice(hash + 1) : null;
  // A test by its runner's name, `Class::name` (docs workflow/reading): a test file's (the catalog's), spelt by its
  // language plugin's `testId`.
  const test = extras?.testIdOf(bundle.target.file) ?? null;
  return [symbol && `in ${test ? symbol.replaceAll(".", test.separator) : symbol}`, anchor && `anchor ${anchor}`].filter(Boolean).join(", ");
}

/** The alias of the source a source-wide rule is written for: the target's, else its PAL file's, else its markers'. */
function sourceAlias(intent: ContextIntent, bundle: ContextBundle): string | null {
  if (intent.level !== "source") return null;
  const own = /^@([^/]+)\//.exec(bundle.code?.file ?? bundle.target.file)?.[1] ?? /^pal\/([^/]+)\//.exec(bundle.pal?.file ?? "")?.[1];
  if (own) return own;
  for (const { file } of intent.enforcement_points) {
    const marked = /^@([^/]+)\//.exec(file)?.[1];
    if (marked) return marked;
  }
  return null;
}

/**
 * A level as the reader names it: a source-wide rule by its source's folder (`source app/`), the same in a code file
 * and a test file; a rule whose marked lines hold this line, `around this line`.
 */
function levelLabel(intent: ContextIntent, bundle: ContextBundle): string {
  if (intent.level === "span") return "at this line";
  if (intent.level === "local") return "same routine";
  if (intent.level !== "source") return intent.level;
  const alias = sourceAlias(intent, bundle);
  const folder = alias ? sourceFolder(alias) : null;
  return folder ? `source ${folder}` : "source";
}

/** `[slug] state`, with `:prove` as written, and the proof state when `covered` is asked for (docs workflow/reading). */
function intentText(intent: ContextIntent, covered: boolean, waiting?: WaitingPart): string {
  // The cases with a proof test, out of its cases; a rule with none says so.
  const proof = !covered ? "" : intent.coverage ? `, ${intent.coverage} cases tested` : intent.prove || intent.under ? "" : ", no proof case";
  // A decision other rules exist because of is held by them: no marker or test of its own is missing.
  const state = intent.state === "placed" ? "marked" : intent.under ? `served by ${intent.under === 1 ? "1 intent" : `${intent.under} intents`}` : "not marked";
  // Plain words for the JSON state: "placed" is a rule with a marker in code.
  // What waits for the human's yes, at the level it applies (docs workflow/reading).
  const open = !waiting ? "" : waiting.rule ? "; not agreed yet" : `; ${waiting.cases.length} ${waiting.cases.length === 1 ? "case" : "cases"} not agreed yet`;
  // Its slots as its PAL writes them (stated entities only), after its bracket.
  const entities = (intent.entities ?? []).filter(({ how }) => how === "stated").map(({ name }) => name);
  const slots = [intent.categories?.length ? ` {categories: ${intent.categories.join(", ")}}` : "", entities.length ? ` {entities: ${entities.join(", ")}}` : ""].join("");
  return `[${intent.slug}${intent.prove ? ":prove" : ""}]${slots} ${state}${proof}${open}`;
}

/** Each proof case with its proof tests: `case  path:line  Class::name`, or that no test is tagged yet. */
function casesOf(intent: ContextIntent, more: (text: string) => void, testAt: (file: string, id: string) => string, waiting?: WaitingPart): void {
  const width = Math.max(0, ...intent.proof_cases.map((item) => item.id.length));
  const rows = intent.proof_cases.flatMap((item) => {
    const tests = item.tests.length ? item.tests.map((test) => testAt(test.file, test.id)) : ["no test tagged yet"];
    const open = waiting && !waiting.rule && waiting.cases.includes(item.id) ? " (new: not agreed yet)" : "";
    return tests.map((test, index) => ({ lead: `${" ".repeat(LEVEL + 2)}${(index ? "" : item.id).padEnd(width)}  `, test, tail: index ? "" : open }));
  });
  // One form for the intent's tests: when one name goes under its place, every name does.
  const split = Math.max(0, ...rows.map(({ lead, test, tail }) => placeSplits(lead, test, tail, LABEL))) as Split;
  for (const { lead, test, tail } of rows) placeLines(lead, test, tail, LABEL, split).forEach(more);
}

function flowLines(flow: ContextFlow, line: (label: string, text: string) => void, more: (text: string) => void, brief: boolean, named: boolean, out: (text: string) => void,
  stageSymbol?: (block: string, text: string) => string | null, defined?: (symbol: string) => string | null): void {
  // The chain as PAL writes it, broken only between stages (at a `|`), never inside one.
  const owner = named ? `   in ${flow.owner ?? "top-level code"}` : "";
  const room = WIDTH - LABEL;
  const chain: string[] = [];
  let current = "";
  flow.text.split("|").forEach((stage, index, all) => {
    const piece = `${stage}${index < all.length - 1 ? "|" : ""}`;
    if (current && [...current].length + [...piece].length > room) { chain.push(current); current = piece; } else current += piece;
    // One stage longer than the line (a call with many arguments): broken after its commas, two columns in.
    if ([...current].length > room) { const split = pieces(current, "", "  ", room); chain.push(...split.slice(0, -1)); current = split.at(-1)!; }
  });
  if ([...current].length + owner.length <= room) chain.push(`${current}${owner}`);
  else chain.push(current, owner.trim());
  chain.forEach((text, index) => out(`${VERBATIM}${index === 0 ? "FLOW".padEnd(LABEL) : " ".repeat(LABEL)}${text}`));
  // What each state and kind below means, for the ones this flow has.
  const states = new Set(flow.stages.map((stage) => stage.state));
  const kinds = new Set<string>(flow.stages.flatMap((stage) => (stage.kind ? [stage.kind] : [])));
  const STATE: Record<string, string> = { implemented: "implemented: found in the code at that place", fill: "... and fill: a part PAL leaves to the code, at the lines given" };
  const KIND: Record<string, string> = { local: "(local): defined in this file", shared: "(shared): in another file of the source", scoped: "(scoped): inside the named module, class or routine",
    member: "(member): a member of a value", anchored: "(anchored): a marked region of the code" };
  const open = flow.stages.some((stage) => stage.text === "..." && !stage.fill);
  const key = [...Object.keys(STATE).filter((state) => states.has(state)).map((state) => STATE[state]!),
    ...(open ? ["no lines: no code line found for that part (nothing between its neighbours, or a neighbour is not found)"] : []),
    ...Object.keys(KIND).filter((kind) => kinds.has(kind)).map((kind) => KIND[kind]!)];
  // The key as one line of its own, its entries apart by semicolons (no brackets inside brackets).
  if (key.length) more(`Key: ${key.join("; ")}`);
  // Each stage at its whole path (one spelling per file: docs workflow/reading).
  const base = flow.file ?? "";
  const rows = flow.stages.map((stage) => {
    const range = stage.text === "..." ? stage.fill : stage.range;
    // The call's own file (a stage may sit in another file than the routine's), else the flow's.
    const file = stage.file ?? base;
    const where = range && file ? `${file}${span(range)}` : stage.text === "..." ? "no lines" : "-";
    const state = stage.reason ? `${stage.state} (${stage.reason.replace(/_/g, " ")})` : stage.state;
    return { head: [`${stage.you_are_here ? "> " : "  "}${stage.text}`, state], where, kind: stage.kind ? `(${stage.kind})` : "" };
  });
  const heads = columns(rows.map((row) => [...row.head, row.where]));
  const width = Math.max(0, ...heads.map((head) => head.length));
  // The kind in its own column; when that column would pass the width, under the stage's place instead.
  const beside = LABEL + width + 2 + Math.max(0, ...rows.map(({ kind }) => kind.length)) <= WIDTH;
  const lines = heads.map((head, index) => (rows[index]!.kind && beside ? `${head.padEnd(width)}  ${rows[index]!.kind}` : head));
  lines.forEach((row, index) => {
    // A row past the width puts its place alone on the next line at its own column (one unbreakable token there).
    const whereAt = heads[index]!.length - rows[index]!.where.length;
    if (LABEL + row.length > WIDTH && rows[index]!.where.length) {
      more(row.slice(0, whereAt).trimEnd());
      more(`${" ".repeat(whereAt)}${row.slice(whereAt)}`);
    } else more(row);
    if (rows[index]!.kind && !beside) more(`${" ".repeat(whereAt)}${rows[index]!.kind}`);
    // An implemented stage's code, by its symbol id: what `pal-cli refs` takes.
    const stage = flow.stages[index]!;
    const symbol = stage.state === "implemented" && stage.text !== "..." ? stageSymbol?.(flow.decl, stage.text) : null;
    // The callee by its symbol id (what `pal-cli refs` takes) and where it is defined.
    const at = symbol ? defined?.(symbol) : null;
    if (symbol) more(`      code: ${symbol}${at ? ` (defined at ${at})` : ""}`);
    const snippet = flow.stages[index]!.snippet;
    // A stage's code as it is; the step to the rest of it is an instruction, laid out (wrapped) as every one is.
    if (!brief && snippet) for (const text of snippet.split("\n")) out(/^See \(/.test(text) ? `${" ".repeat(LABEL)}      ${text}` : `${VERBATIM}${" ".repeat(LABEL)}      ${text}`);
  });
}

/**
 * PAL as written, its line breaks fitted to the width once indented by `indent`: a prose run (an intent's words, a
 * case's words, a comment) that runs past the width is wrapped again, its continuation lines under the first word of
 * its text; a declaration's parameters and a `^^` line break after a comma, under the column after `(` or `[`; a flow
 * breaks after a `|`. A line that fits stays as it is, so PAL that already fits reads as written.
 */
export function palWrapped(text: string, indent: number, width = WIDTH): string {
  const room = width - indent;
  const rows = text.split("\n");
  const out: string[] = [];
  const fill = (words: string[], first: string, lead: string) => {
    const lines: string[] = [];
    let current = first;
    let empty = true;
    for (const word of words) {
      const next = empty ? `${current}${word}` : `${current} ${word}`;
      if (!empty && [...next].length > room) {
        // At a phrase boundary when one is near the end (after a comma, before "and" or "when"), else at the width.
        const near = [...current.matchAll(/, | (?=and |when )/g)].map((match) => match.index + (match[0] === ", " ? 1 : 0))
          .filter((at) => at > lead.length + 10 && [...current].length - at <= 20).at(-1);
        if (near !== undefined) { lines.push(current.slice(0, near)); current = `${lead}${current.slice(near).trimStart()} ${word}`; }
        else { lines.push(current); current = `${lead}${word}`; }
      }
      else current = next;
      empty = false;
    }
    lines.push(current);
    return lines;
  };
  // Break a list after its commas, the rest under the column after its opening bracket.
  const listed = (row: string, open: number) => {
    const lead = " ".repeat(open + 1);
    const parts = row.slice(open + 1).split(/(?<=,) /);
    const lines: string[] = [];
    let current = row.slice(0, open + 1);
    let empty = true;
    for (const part of parts) {
      const next = `${current}${empty ? "" : " "}${part}`;
      if (!empty && [...next].length > room) { lines.push(current); current = `${lead}${part}`; }
      else current = next;
      empty = false;
    }
    lines.push(current);
    return lines;
  };
  const marker = /^(\s*)(!!|\?\?) (\[[^\]]*\] ?)(.*)$/;
  const isText = (row: string) => row.trim() !== "" && !/^\s*(!!|\?\?|\^\^|#|\.\.\.$)/.test(row) && !/^\s*(routine|class|module|value|type|flow|const)\s+[\p{L}_][\p{L}\p{N}_.:]*\s*(?:\(|=|:|->|\||$)/u.test(row) && !row.includes("|");
  for (let at = 0; at < rows.length; at++) {
    const row = rows[at]!;
    const own = /^ */.exec(row)![0];
    // A run of prose lines at one indentation: wrapped again as one paragraph when any of them is too long.
    if (isText(row)) {
      let end = at;
      while (end + 1 < rows.length && isText(rows[end + 1]!) && /^ */.exec(rows[end + 1]!)![0] === own) end++;
      const run = rows.slice(at, end + 1);
      if (run.some((one) => [...one].length > room)) out.push(...fill(run.join(" ").trim().split(/ +/), own, own));
      else out.push(...run);
      at = end;
      continue;
    }
    if ([...row].length <= room) { out.push(row); continue; }
    const head = marker.exec(row);
    if (head && head[4]) {
      const first = `${head[1]}${head[2]} ${head[3]}`;
      out.push(...fill(head[4].split(/ +/), first, " ".repeat([...first].length)));
      continue;
    }
    const open = /^\s*\^\^ \[/.test(row) ? row.indexOf("[") : /^\s*(routine|class)\b/.test(row) ? row.indexOf("(") : -1;
    if (open > 0) { out.push(...listed(row, open)); continue; }
    if (row.includes("|")) {
      // A stage written over several lines (its arguments run on, deeper in): one stage, wrapped as one.
      let joined = row.trim();
      while (at + 1 < rows.length && /^ */.exec(rows[at + 1]!)![0].length > own.length && !/^\s*(\||!!|\?\?|\^\^|#)/.test(rows[at + 1]!) && rows[at + 1]!.trim()) joined += ` ${rows[++at]!.trim()}`;
      out.push(...pieces(joined, own, `${own}  `, room));
      continue;
    }
    out.push(...fill(row.trim().split(/ +/), own, `${own}  `));
  }
  return out.join("\n");
}

/**
 * A flow as written, broken only after a `|` between stages, or after a comma inside a stage too long for a line;
 * each line after the first starts with `lead`. Nothing is added or dropped: joined back, the lines are the flow.
 */
function pieces(text: string, first: string, lead: string, room: number): string[] {
  const parts = text.split(/(?<=\|)|(?<=, )/);
  const lines: string[] = [];
  let current = first;
  let empty = true;
  for (const part of parts) {
    if (!empty && [...current].length + [...part].length > room) { lines.push(current.trimEnd()); current = `${lead}${part.trimStart()}`; }
    else current = `${current}${part}`;
    empty = false;
  }
  lines.push(current);
  return lines;
}

/** `@app/x.py` is `src/x.py`: a file as the repository names it. */
function repoOfFile(file: string): string {
  const aliased = /^@([^/]+)\/(.*)$/.exec(file);
  const folder = aliased ? sourceFolder(aliased[1]!) : null;
  return aliased && folder ? (folder === "./" ? aliased[2]! : `${folder}${aliased[2]}`) : file;
}

/** A level label in its column, with room after a long routine name. */
function padLevel(level: string): string {
  return level.length >= LEVEL - 1 ? `${level}  ` : level.padEnd(LEVEL);
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    groups.set(name, [...(groups.get(name) ?? []), item]);
  }
  return groups;
}

const ROUTINES = new Set(["function", "method"]);
const VALUES = new Set(["variable"]);
/**
 * A line no marker governs, in a routine where a marker governs other lines: an edit here changes no rule's
 * evidence, so PAL will not flag it. Say so, and how to widen the marker if this line enforces that rule.
 */
function ungoverned(mapping: Mapping, file: string, line: number): string | null {
  // Marker spans when an intent has them (its attachment's derived span is only a fallback), as review uses.
  const governed = mapping.intents.intents.some(({ spans }) => impactSpans(spans).some((at) => at.file === file && at.start <= line && line <= at.end));
  // A line any marker spans (an anchor of a flow stage too) is mapped.
  if (governed || (mapping.catalog.get(file)?.scan.markers ?? []).some((marker) => marker.line === line || (marker.span && marker.span.start.line <= line && line <= lastLine(marker.span)))) return null;
  const routine = enclosingSymbol(mapping.catalog.get(file)?.scan.symbols ?? [], line, ROUTINES);
  // A value bound at module level that rules' code reads by name: an edit here is listed under those rules.
  const value = routine ? null : enclosingSymbol(mapping.catalog.get(file)?.scan.symbols ?? [], line, VALUES);
  const readers = value && value.parent === null && !mapping.catalog.get(file)!.test ? rulesReading(mapping, file, value.id) : [];
  if (value && readers.length) {
    const names = readers.slice(0, 3).map(({ slug, at }) => `[${slug}] (${at.file}:${at.line})`).join(", ");
    return `line ${line} is in ${value.name} (${value.range.start.line === lastLine(value.range) ? `line ${value.range.start.line}` : `lines ${value.range.start.line}-${lastLine(value.range)}`}), a value the code of ${names}${readers.length > 3 ? ` and ${readers.length - 3} more intents` : ""} reads by name: review lists an edit here under ${readers.length === 1 ? "that intent" : "those intents"}, for the human. What PAL does not see: pal-cli docs workflow/boundaries`;
  }
  // Module code (a template, a top-level statement): the PAL shown is the file's, not this line's.
  if (!routine) return mapping.catalog.get(file) && !mapping.catalog.get(file)!.test
    ? `line ${line} is outside every named routine and marker of this file (top-level code or an unnamed handler): no marker governs it, and an edit here is listed by no review (PAL sees marked code only). A check named by a string here (authorize(user, "update", doc)) is not followed: search for that name. If this line carries an intent, add a marker above it. What PAL does not see: pal-cli docs workflow/boundaries` : null;
  // The routine's own first line (its signature, a decorator): the natural target, nothing to move.
  if (line === routine.range.start.line) return null;
  const nearby = mapping.intents.intents.flatMap(({ slug, spans }) => spans
    .filter((at) => at.from === "marker" && at.file === file && at.start >= routine.range.start.line && at.end <= lastLine(routine.range))
    .map((at) => `[${slug}] governs ${at.start === at.end ? `line ${at.start}` : `lines ${at.start}-${at.end}`}`));
  if (!nearby.length) return null;
  return `line ${line} is outside every marker's span; in this routine ${nearby.join(", ")}. An edit to this line still shows in review, as a change to the routine ${nearby.length === 1 ? "that intent is" : "those intents are"} marked in. If this line enforces ${nearby.length === 1 ? "it" : "one of them"}, move the marker above the statement that does. How: pal-cli docs writing/markers`;
}

/** Whether a line holds only a comment, by the language plugin's own line-comment token. */
function commentLine(mapping: Mapping, file: string, line: number): boolean {
  const token = mapping.index.adapterFor(file)?.lineComment;
  if (!token) return false;
  try { return (readFileSync(join(mapping.workspace.root, file), "utf8").split("\n")[line - 1] ?? "").trimStart().startsWith(token); } catch { return false; }
}
