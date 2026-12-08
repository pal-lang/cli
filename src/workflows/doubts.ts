import { enclosingSymbol, type MappedIntent } from "../engine/intents.js";
import { noteWords, VERBATIM, words } from "../cli/render.js";
import { REPRESENTATIVE } from "../cli/output.js";
import type { Mapping } from "../engine/mapping.js";
import { palNotesOn } from "../engine/pal-notes.js";
import type { Flow } from "../parser/ast.js";
import { placeLines, placeSplits, type Split, testPlace } from "./test-place.js";

const ROUTINES = new Set(["function", "method"]);

/**
 * The doubts written beside a rule: in its block of a PAL file, or `pal-note: [doubt] …` right after its marker, inside one of its marker spans, or right above its
 * marker (the next marker below the note, within eight lines). Each doubt belongs to one rule, the nearest, so a doubt
 * about one rule never shows under another rule of the same routine. Shown where the human agrees the rule and where
 * a reader looks it up, so a doubtful rule is never agreed silently.
 */
export function doubtsFor(mapping: Mapping, slug: string): { file: string; line: number; text: string }[] {
  const intent = mapping.intents.intents.find((one) => one.slug === slug);
  if (!intent) return [];
  // A doubt written in the intent's own block of a PAL file is its doubt too (a story's or a feature's included).
  const written = palNotesOn(mapping.workspace, slug).filter((note) => note.tags.includes("doubt")).map(({ file, line, text }) => ({ file, line, text }));
  return [...[...new Set(intent.points.map((point) => point.file))].flatMap((file) => fileDoubts(mapping, file))
    .filter((doubt) => doubt.slug === slug).map(({ file, line, text }) => ({ file, line, text })), ...written]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/** The doubts in these files that sit beside no rule: the human hears of them only if the report says so. */
export function unattachedDoubts(mapping: Mapping, files: readonly string[]): { file: string; line: number; text: string }[] {
  return [...new Set(files)].flatMap((file) => fileDoubts(mapping, file)).filter((doubt) => doubt.slug === undefined)
    .map(({ file, line, text }) => ({ file, line, text }));
}

/** The rule each doubt of a file sits beside, by the note's line: what `note --json` names for a doubt. `undefined`: beside no rule. */
export function doubtRules(mapping: Mapping, file: string): Map<number, string | undefined> {
  return new Map(fileDoubts(mapping, file).map(({ line, slug }) => [line, slug]));
}

function fileDoubts(mapping: Mapping, file: string): { file: string; line: number; text: string; slug: string | undefined }[] {
  const scan = mapping.catalog.get(file)?.scan;
  if (!scan) return [];
  // Every rule's markers in the file, with the span each governs.
  const markers = mapping.intents.intents.flatMap((one) => one.points.filter((point) => point.file === file && point.marker.span)
    .map((point) => ({ slug: one.slug, line: point.marker.line, start: point.marker.span!.start.line, end: point.marker.span!.end.line })));
  return (scan.notes ?? []).filter((note) => note.tags.includes("doubt")).map((note) => {
    const at = note.position.line;
    // Nearest first: a note between a marker and the code it governs is that marker's; then the next marker below,
    // when it sits inside the span around the note (a nested rule of the same routine) or no span holds the note;
    // then the smallest span around it.
    const after = markers.filter((one) => one.line < at && at < one.start).sort((a, b) => b.line - a.line)[0];
    const inside = markers.filter((one) => one.start <= at && at <= one.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    const below = markers.filter((one) => one.line > at && one.line - at <= 8).sort((a, b) => a.line - b.line)[0];
    const nested = below && (!inside || (inside.start <= below.line && below.line <= inside.end)) ? below : undefined;
    // Last, a note elsewhere in a routine (after a closing marker): the routine's nearest marker above it, else below it.
    const routine = enclosingSymbol(scan.symbols, at, ROUTINES);
    const inRoutine = routine ? markers.filter((one) => routine.range.start.line <= one.line && one.line <= routine.range.end.line) : [];
    const sameRoutine = inRoutine.filter((one) => one.line < at).sort((a, b) => b.line - a.line)[0] ?? inRoutine.sort((a, b) => a.line - b.line)[0];
    const owner = after ?? nested ?? inside ?? below ?? sameRoutine;
    return { file, line: at, text: note.text.replace(/\s+/g, " ").trim(), slug: owner?.slug };
  });
}

/** One line per doubt, under a rule, each whole; a rule with no proof case says so (docs workflow/reading). */
export function doubtLines(mapping: Mapping, slug: string, indent: string): string[] {
  const untested = mapping.intents.intents.some((one) => one.slug === slug && one.intent.cases.length === 0 && !one.intent.prove && one.under.length === 0) ? [`${indent}Proof: no proof case ${REPRESENTATIVE}`] : [];
  // A person's note: their words in ‘…’, then where it is (cli/render.ts).
  return [...untested, ...doubtsFor(mapping, slug).map(({ file, line, text }) => `${indent}Doubt noted: ${noteWords(text)} at ${file}:${line}`)];
}

/**
 * The notes beside a rule: every note inside its marked lines, and the doubts written beside it (doubtsFor), each
 * whole, with its tags; or that there is none.
 */
export function ruleNoteLines(mapping: Mapping, slug: string, indent: string): string[] {
  if (!mapping.intents.intents.some((one) => one.slug === slug)) return [];
  const notes = ruleNotes(mapping, slug);
  if (!notes.length) return [`${indent}Notes: none beside this intent`];
  return [`${indent}Notes:`, ...notes.map(({ file, line, tags, text }) => `${indent}  [${tags.join(", ")}] ${noteWords(text)} at ${file}:${line}`)];
}

/** A note beside a rule: its place, tags, slots (each only when written) and words. */
export interface RuleNote {
  file: string;
  line: number;
  tags: readonly string[];
  category?: string;
  categories?: readonly string[];
  entities?: readonly string[];
  text: string;
  /** `pal`: written in the intent's block of a PAL file; absent for a note in code. */
  written?: "pal";
}

/**
 * The notes beside a rule, by file and line: every note inside its marked lines, the doubts written beside it, and the
 * notes written in its block of a PAL file.
 */
export function ruleNotes(mapping: Mapping, slug: string): RuleNote[] {
  const intent = mapping.intents.intents.find((one) => one.slug === slug);
  if (!intent) return [];
  const found = new Map<string, RuleNote>();
  const category = (note: { category?: string; categories?: readonly string[]; entities?: readonly string[] }) => ({
    ...(note.category ? { category: note.category } : {}),
    ...(note.categories?.length ? { categories: note.categories } : {}),
    ...(note.entities?.length ? { entities: note.entities } : {}),
  });
  for (const span of intent.spans.filter(({ from }) => from === "marker")) {
    for (const note of mapping.catalog.get(span.file)?.scan.notes ?? []) {
      if (note.position.line < span.start || note.position.line > span.end) continue;
      found.set(`${span.file}:${note.position.line}`, { file: span.file, line: note.position.line, tags: note.tags, ...category(note), text: note.text.replace(/\s+/g, " ").trim() });
    }
  }
  for (const { file, line, text } of doubtsFor(mapping, slug)) {
    const note = (mapping.catalog.get(file)?.scan.notes ?? []).find((one) => one.position.line === line);
    found.set(`${file}:${line}`, { file, line, tags: note?.tags ?? ["doubt"], ...(note ? category(note) : {}), text });
  }
  for (const note of palNotesOn(mapping.workspace, slug)) {
    found.set(`${note.file}:${note.line}`, { file: note.file, line: note.line, tags: note.tags, ...category(note), text: note.text, written: "pal" });
  }
  return [...found.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** The flow a stage-line rule stands in, in its PAL file. */
function flowOf(mapping: Mapping, intent: MappedIntent): Flow | null {
  const parse = mapping.workspace.files.find(({ path }) => path === intent.file)?.parse;
  const seen = new Set<unknown>();
  const walk = (node: unknown): Flow | null => {
    if (!node || typeof node !== "object" || seen.has(node)) return null;
    seen.add(node);
    const flow = node as Partial<Flow>;
    if (flow.type === "flow" && Array.isArray(flow.intents) && flow.intents.includes(intent.intent)) return flow as Flow;
    for (const value of Object.values(node)) {
      const found = walk(value);
      if (found) return found;
    }
    return null;
  };
  return walk(parse);
}

/**
 * A rule's words as `decisions` prints them in full: the words, how it applies, each case with its proof test
 * (`tested at <path:line  Class::name>`, or `no test tagged yet`), or that it has no proof case.
 */
export function decisionWordLines(mapping: Mapping, entry: { wording: string }, intent: MappedIntent | undefined): string[] {
  type Stored = { text?: string; prove?: boolean; count?: { min: number; max: number | null } | null; target?: string | null;
    attachment?: { kind: string; first?: number; last?: number; target?: string }; cases?: { name: string; text: string }[] };
  let stored: Stored | null = null;
  try { stored = JSON.parse(entry.wording) as Stored; } catch { stored = null; }
  if (!stored || typeof stored.text !== "string" || !Array.isArray(stored.cases)) {
    return [`  ${intent ? words(intent.intent.text.replace(/\s+/g, " ").trim()) : entry.wording}`];
  }
  const attachment = stored.attachment;
  const routine = intent && intent.block.includes("::") ? intent.block.slice(intent.block.indexOf("::") + 2) : null;
  const stages = (() => {
    if (attachment?.kind !== "stage_line" || attachment.first === undefined) return null;
    const flow = intent ? flowOf(mapping, intent) : null;
    const last = attachment.last ?? attachment.first;
    // A stage by the code it names, copyable as an argument (`app/utils/x.py::validate_redirect`); its PAL spelling
    // when it resolves to no code.
    const names = flow ? flow.stages.slice(attachment.first, last + 1).map((stage) => stage.type === "ref" ? stageSymbol(mapping, intent!.block, stage.text) ?? stage.text : "...") : [];
    const numbers = attachment.first === last ? `stage ${attachment.first + 1}` : `stages ${attachment.first + 1}–${last + 1}`;
    return `${numbers}${names.length ? ` (${names.join(", ")})` : ""} of ${routine ? `${routine}'s flow` : "the flow"}`;
  })();
  const appliesTo = attachment?.kind === "item" ? "the next item" : stages ?? (attachment?.kind === "target" ? attachment.target ?? null : null);
  const caseTests = (name: string) => intent?.cases.find((one) => one.name === name)?.tests ?? [];
  // One form for the intent's tests: when one name goes under its place, every name does.
  const split = Math.max(0, ...stored.cases.flatMap(({ name }) => caseTests(name).map(({ file, test, line }) => placeSplits("    tested at ", testPlace(mapping, file, test, line), "", 4)))) as Split;
  return [
    `  ${words(stored.text)}`,
    ...(stored.prove ? ["  Proof required"] : []),
    ...(stored.count ? [`  Count: ${stored.count.min}–${stored.count.max ?? "unbounded"}`] : []),
    ...(stored.target ? [`  Target: ${stored.target}`] : []),
    ...(appliesTo ? [`  Applies to: ${appliesTo}`] : []),
    ...stored.cases.flatMap(({ name, text }) => {
      const tests = caseTests(name);
      return [`  Case [${name}] ${words(text)}`,
        // The test's place and name printed whole (never broken between "at" and the place).
        ...(tests.length ? tests.flatMap(({ file, test, line }) => placeLines("    tested at ", testPlace(mapping, file, test, line), "", 4, split).map((one) => `${VERBATIM}${one}`)) : ["    no test tagged yet"])];
    }),
    ...(!stored.cases.length && !stored.prove && !intent?.under.length ? [`  Proof: no proof case ${REPRESENTATIVE}`] : []),
  ];
}

/** The symbol id of the code a stage of `block` resolves to, by its file (`app/x.py::name`); `null` when it names none. */
export function stageSymbol(mapping: Mapping, block: string, text: string): string | null {
  const reference = mapping.references.find((one) => one.owner === block && one.role === "stage" && one.text === text);
  const target = reference?.targets[0];
  if (!target) return null;
  if (target.kind === "symbol") return `${target.file}::${target.id}`;
  if (target.kind === "declaration" && target.symbol) return `${target.symbol.file}::${target.symbol.id}`;
  return null;
}
