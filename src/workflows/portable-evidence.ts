import { normaliseLine } from "../language/hash.js";
import { UNREAD_LINE_COMMENT } from "@pal-lang/sdk/lang";
import { contentHash, intentAcceptId, stageAcceptId } from "../engine/acceptance.js";
import { enclosingSymbol, lastLine, type MappedIntent } from "../engine/intents.js";
import { dependencyImpacts, isModuleValue, type ImpactHop, type ImpactSeed } from "../engine/dependency-impact.js";
import { derived } from "../engine/derived.js";
import { count, timed } from "../engine/timing.js";
import { statSync } from "node:fs";
import { RepoFiles } from "../config/files.js";
import { join } from "node:path";
import { siteRefs } from "../engine/refs.js";
import type { Mapping } from "../engine/mapping.js";
import { fingerprints, type HashedRange } from "../engine/tripwire.js";
import { agreementSnapshot, applyAgreement, changedDecisions, selectDecisionChanges, type DecisionChange } from "./agreement.js";
import { againstOf, agreementEntry, fingerprint, olderConds, helperCode, helperFactsOf, helperKey, helperWording, impactParts, updateCodeEvidence, type AgreementEntry } from "./project-record.js";
import { helperFacts, joinConditions, reducedFacts, statedHashes } from "./code-facts.js";
import { headerEnd, lineOf } from "../engine/line-facts.js";

/**
 * A governed file's lines, read once per mapping while the file is as it was (its size and modification time): every
 * rule, helper and test that file holds reads them, and none should read and split the file again.
 */
const sourceLines = new WeakMap<Mapping, Map<string, { size: number; mtime: number; lines: string[] }>>();
function linesOf(mapping: Mapping, file: string): string[] {
  const { tree } = mapping.workspace;
  let files = sourceLines.get(mapping);
  if (!files) sourceLines.set(mapping, files = new Map());
  // Only the working tree as the disk holds it says by its modification time that a file is unchanged: an editor's
  // buffers or a commit's files are read as before.
  const disk = Object.getPrototypeOf(tree) === RepoFiles.prototype;
  const stat = !disk ? null : (() => { try { const { size, mtimeMs } = statSync(join(tree.root, file)); return { size, mtime: mtimeMs }; } catch { return null; } })();
  const known = files.get(file);
  if (known && stat && known.size === stat.size && known.mtime === stat.mtime) return known.lines;
  const content = mapping.workspace.tree.read(file);
  if (!content) throw new Error(`Could not read governed source ${file}.`);
  count("source files read");
  const lines = content.toString("utf8").split(/\r?\n/);
  if (stat) files.set(file, { ...stat, lines });
  return lines;
}

function contents(mapping: Mapping, ranges: readonly HashedRange[]) {
  return ranges.map(({ file, start, end, hash }) => {
    const lines = linesOf(mapping, file);
    // A file no plugin reads is normalised with the contract's line comment for a file no plugin reads (@pal-lang/sdk's defaults).
    const comment = mapping.index.adapterFor(file)?.lineComment ?? UNREAD_LINE_COMMENT;
    const normalized = lines.slice(start - 1, end).flatMap((line, offset) => {
      const text = normaliseLine(line, comment);
      return text === null ? [] : [{ text, line: start + offset }];
    });
    return { file, hash, text: normalized.map(({ text }) => text).join("\n"),
      location: { start, end, lines: normalized.map(({ line }) => line) } };
  });
}

function rangedEntry(key: string, hash: string, slugs: string[], stored: ReturnType<typeof contents>): AgreementEntry {
  const ranges = stored.map(({ location: _location, ...range }) => range);
  return { ...agreementEntry(key, JSON.stringify({ hash, slugs, ranges })),
    locations: stored.map(({ location }) => location) };
}

type StoredEntry = { key: string; wording: string; digest: string; full?: string; locations?: AgreementEntry["locations"]; against?: string };
/**
 * The code evidence of the rules as the code stands: a function of the mapping (the scanned files' contents and the
 * PAL files), so stored with the other derived facts and read back while they are unchanged, not computed again
 * from every governed file on every run.
 */
export function codeEvidence(mapping: Mapping, prints = fingerprints(mapping)): AgreementEntry[] {
  return derived<AgreementEntry[], StoredEntry[]>(mapping, "evidence", () => computeCodeEvidence(mapping, prints), {
    encode: (entries) => entries.map((entry) => ({ ...entry, ...(entry.full === undefined ? {} : { full: entry.full }) })),
    // The full hash goes back as it was made: in memory only, not enumerable.
    decode: (stored) => stored.map(({ full, ...entry }) => full === undefined ? entry as AgreementEntry
      : Object.defineProperty(entry as AgreementEntry, "full", { value: full, enumerable: false, writable: true, configurable: true })),
  });
}

function computeCodeEvidence(mapping: Mapping, prints: ReturnType<typeof fingerprints>): AgreementEntry[] {
  const spans = [...prints.intents].filter(([, print]) => print.spans.length).map(([slug, print]) =>
    rangedEntry(intentAcceptId(slug), print.hash, [slug], contents(mapping, print.spans)
      .sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0)),
  );
  const stages = [...prints.stages].map(([key, print]) => {
    const slugs = mapping.intents.intents.filter(({ spans }) => spans.some((span) =>
      print.ranges.some((range) => range.file === span.file && range.start <= span.end && span.start <= range.end)))
      .map(({ slug }) => slug).sort();
    return rangedEntry(stageAcceptId(key), print.hash, slugs, contents(mapping, print.ranges));
  });
  // One item per rule that reaches a helper now, each with the call path found (shown, never recorded), and the
  // hashes of the helper's conditions and values (recorded once per helper).
  const stated = statedHashes(mapping);
  const impacts = impactsOf(mapping, prints).seeds.flatMap(({ symbol, hash, codeHash, evidence }) => {
    const facts = helperFacts(helperLines(mapping, symbol.file, symbol.id), stated, symbol.file);
    // A value bound at module level that the rule's code reads by name: any change to it is the human's.
    const value = isModuleValue(mapping, symbol) ? { value: true } : {};
    return evidence.map(({ intent, path }) =>
      agreementEntry(JSON.stringify(["impact", symbol.file, symbol.id, intent.slug]), JSON.stringify({
        file: symbol.file, hash, codeHash, slugs: [intent.slug], path: path.map(({ caller, file }) => ({ caller, file })), ...facts, ...value,
      })),
    );
  });
  return [...spans, ...stages, ...impacts, ...routineCode(mapping), ...fileRoutines(mapping), ...proofTests(mapping)];
}

const MARKER_LINE = /^\s*\/?pal-(?:intent|anchor|proof): /;
/**
 * A function's code lines as its fingerprint reads them (no blank, comment or marker lines), a condition written over
 * several lines joined onto its first, each with its line number.
 */
export function helperLines(mapping: Mapping, file: string, id: string): { text: string; line: number }[] {
  const symbol = mapping.catalog.get(file)?.scan.symbols.find((one) => one.id === id);
  if (!symbol) return [];
  const [range] = contents(mapping, [{ file, start: symbol.range.start.line, end: lastLine(symbol.range), hash: "" }]);
  const lines = range!.text.split("\n").map((text, index) => ({ text, line: range!.location.lines[index]! })).filter(({ text }) => text.trim() && !MARKER_LINE.test(text));
  const scan = mapping.catalog.get(file)?.scan;
  const joined = joinConditions(lines.map(({ text }) => text), lines.map(({ line }) => line), (line) => headerEnd(scan, line, lineOf(mapping, file)), mapping.index.adapterFor(file));
  return lines.map(({ line }, index) => ({ text: joined[index]!, line }));
}

const impactsOf_ = new WeakMap<Mapping, ReturnType<typeof dependencyImpacts>>();
type StoredImpacts = { seeds: (Omit<ImpactSeed, "evidence"> & { evidence: { slug: string; path: ImpactHop[] }[] })[]; limited: number };
/** The helpers the rules' code reaches now, by the bounded search: once per mapping, and stored while the code and PAL are unchanged. */
function impactsOf(mapping: Mapping, given?: ReturnType<typeof fingerprints>): ReturnType<typeof dependencyImpacts> {
  let found = impactsOf_.get(mapping);
  // The fingerprints are made only when the search is not known yet in this run.
  const prints = found ? null : given ?? fingerprints(mapping);
  if (!found) impactsOf_.set(mapping, found = timed("rules", () => derived(mapping, "impacts", () => dependencyImpacts(mapping, null, prints!.intents), {
    encode: ({ seeds, limited }): StoredImpacts => ({ limited, seeds: seeds.map(({ evidence, ...seed }) => ({ ...seed, evidence: evidence.map(({ intent, path }) => ({ slug: intent.slug, path })) })) }),
    decode: ({ seeds, limited }: StoredImpacts) => ({ limited, seeds: seeds.map(({ evidence, ...seed }) => ({ ...seed, evidence: evidence.map(({ slug, path }) => ({ intent: prints!.intents.get(slug)!.intent, path })) })) }),
  })));
  return found;
}

/**
 * The rules whose code reads a module-level value by name, each with the first read on its path: the same search
 * review uses, so a change there is listed under exactly these rules.
 */
export function rulesReading(mapping: Mapping, file: string, id: string): { slug: string; at: { file: string; line: number } }[] {
  const seed = impactsOf(mapping).seeds.find(({ symbol }) => symbol.file === file && symbol.id === id);
  return (seed?.evidence ?? []).map(({ intent, path }) => ({ slug: intent.slug, at: { file: path[0]!.file, line: path[0]!.line } }))
    .sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
}

/**
 * How a rule's own code stands in the record: checked; recorded but to be read again against new words (reworded);
 * or an agreed rule whose code is not recorded (reopened, or reworded and agreed before its code was checked).
 */
export type RuleCode = "checked" | "reworded" | "unchecked";

/**
 * The recorded side of each rule's helper items. The record keeps one entry per helper, whichever rules reach it, so
 * that entry stands for every rule whose code reaches the helper now: a rule's helper item is settled while the
 * helper's code is as recorded. A reworded rule reads its helpers again against its new words; an agreed rule whose
 * own code is not recorded has no earlier check of them.
 */
export function helperItems(current: readonly AgreementEntry[], recorded: readonly AgreementEntry[], rule: (slug: string) => RuleCode): AgreementEntry[] {
  const helpers = new Map(recorded.filter(({ key }) => { const parts = impactParts(key); return parts && !parts.slug; }).map((entry) => [entry.key, entry]));
  const items = current.flatMap((entry) => {
    const parts = impactParts(entry.key);
    const helper = parts?.slug ? helpers.get(helperKey(parts.file, parts.id)) : undefined;
    if (!helper || rule(parts!.slug!) === "unchecked") return [];
    const code = helperCode(helper.wording);
    const settled = code !== undefined && code === helperCode(entry.wording) && rule(parts!.slug!) === "checked";
    // The helper's recorded condition and value hashes go with it: a changed condition or stated value is the human's.
    const facts = helperFactsOf(helper.wording);
    return [{ key: entry.key, wording: JSON.stringify({ file: parts!.file, code, slugs: [parts!.slug], ...facts }), digest: settled ? entry.digest : helper.digest }];
  });
  return [...recorded.filter(({ key }) => !helpers.has(key)), ...items];
}

/**
 * How each rule's own code stands in these recorded entries (`intent:<slug>`), the ones still checked given apart.
 * A rule not agreed yet relies on the helper's fingerprint alone: its helpers close with its first agreement or by hand.
 */
export function ruleCode(recorded: readonly AgreementEntry[], checked: readonly AgreementEntry[], agreed: ReadonlySet<string>): (slug: string) => RuleCode {
  const has = (entries: readonly AgreementEntry[]) => new Set(entries.flatMap(({ key }) => key.startsWith("intent:") ? [key.slice("intent:".length)] : []));
  const [all, ok] = [has(recorded), has(checked)];
  return (slug) => ok.has(slug) ? "checked" : all.has(slug) ? "reworded" : agreed.has(slug) ? "unchecked" : "checked";
}

/** Whether a recorded helper's function still exists in its file. */
export const helperExists = (mapping: Mapping, key: string): boolean => {
  const parts = impactParts(key);
  return !!parts && !!mapping.catalog.get(parts.file)?.scan.symbols.some(({ id }) => id === parts.id);
};

/** The rules whose marked routine calls this name: who called a helper that is gone (the record keeps no rule). */
export function rulesCalling(mapping: Mapping, name: string): string[] {
  const short = name.split(".").at(-1)!;
  return mapping.intents.intents.filter(({ spans }) => spans.some((span) => {
    if (span.from !== "marker") return false;
    const scan = mapping.catalog.get(span.file)?.scan;
    const routine = scan ? enclosingSymbol(scan.symbols, span.start, ROUTINES) : null;
    const [start, end] = routine ? [routine.range.start.line, lastLine(routine.range)] : [span.start, span.end];
    return (scan?.referenceSites ?? []).some((site) => site.position.line >= start && site.position.line <= end &&
      site.text.split(".").at(-1)!.replace(/\W.*$/, "") === short);
  })).map(({ slug }) => slug).sort();
}

/**
 * A recorded helper whose function is gone from its file (renamed or removed): an item for the rules whose code still
 * calls its name, so the agent checks they hold without it; closing it drops the helper.
 */
export function goneHelpers(mapping: Mapping, recorded: readonly AgreementEntry[]): AgreementEntry[] {
  return recorded.flatMap((entry) => {
    const parts = impactParts(entry.key);
    if (!parts || parts.slug || helperExists(mapping, entry.key)) return [];
    return [{ ...entry, wording: JSON.stringify({ file: parts.file, code: helperCode(entry.wording), slugs: rulesCalling(mapping, parts.id) }) }];
  });
}

/** Whether a helper item's helper code is the same as recorded (a marker written in it is no change to its code). */
export const sameHelperCode = (before: AgreementEntry, after: AgreementEntry): boolean => {
  const code = helperCode(before.wording);
  return code !== undefined && code === helperCode(after.wording);
};

/** The code evidence key of the routines in a file that holds rule markers. */
export const routinesKey = (file: string) => `routines:${file}`;

/**
 * The routines of each file that holds rule markers, with the rules marked there. A routine added later (a new
 * endpoint beside module-wide auth and CSRF rules) opens an item: check those rules apply to it. Seeded silently.
 */
const fileRoutines_ = new WeakMap<Mapping, AgreementEntry[]>();
function fileRoutines(mapping: Mapping): AgreementEntry[] {
  let found = fileRoutines_.get(mapping);
  if (!found) fileRoutines_.set(mapping, found = derived(mapping, "file-routines", () => computeFileRoutines(mapping)));
  return found;
}

function computeFileRoutines(mapping: Mapping): AgreementEntry[] {
  // The calls each marked routine makes, resolved once: every file with markers asks which of them reach it.
  let marked: { intent: MappedIntent; span: MappedIntent["spans"][number]; calls: { ref: ReturnType<typeof siteRefs>; name: string; imported: boolean }[] }[] | undefined;
  const markedCalls = () => marked ??= mapping.intents.intents.flatMap((intent) => intent.spans.flatMap((span) => {
    if (span.from !== "marker") return [];
    const other = mapping.catalog.get(span.file)?.scan;
    const holder = other ? enclosingSymbol(other.symbols, span.start, ROUTINES) : null;
    if (!other || !holder) return [];
    return [{ intent, span, calls: other.referenceSites.filter((entry) => entry.in === holder.id && entry.call).map((site) => {
      const name = site.text.split(".").at(-1)!.replace(/\W.*$/, "");
      return { ref: siteRefs(mapping.index, mapping.catalog.get(span.file)!, site), name, imported: other.imports.some((item) => item.local === name || item.name === name) };
    }) }];
  }));
  const byFile = new Map<string, Set<string>>();
  for (const { slug, spans } of mapping.intents.intents) for (const span of spans) {
    if (span.from !== "marker") continue;
    byFile.set(span.file, (byFile.get(span.file) ?? new Set()).add(slug));
  }
  return [...byFile].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).flatMap(([file, slugs]) => {
    const scan = mapping.catalog.get(file)?.scan;
    if (!scan || mapping.catalog.get(file)?.test) return [];
    const symbols = scan.symbols.filter((symbol) => ROUTINES.has(symbol.kind));
    const routines = symbols.map(({ id }) => id).sort();
    // The file's sites by the routine they are in, in file order: each routine's sites are read once, not by a pass
    // over every site of the file per routine.
    const sitesIn = new Map<string | null, (typeof scan.referenceSites)[number][]>();
    for (const site of scan.referenceSites) {
      let list = sitesIn.get(site.in);
      if (!list) sitesIn.set(site.in, list = []);
      list.push(site);
    }
    // Which marked rules each routine reaches by name (a call, or a dependency passed as an argument).
    const marked = new Map<string, string[]>();
    for (const intent of mapping.intents.intents) for (const span of intent.spans) {
      if (span.from !== "marker" || span.file !== file) continue;
      const holder = enclosingSymbol(scan.symbols, span.start, ROUTINES);
      if (holder) marked.set(holder.id.split(".").at(-1)!, [...new Set([...(marked.get(holder.id.split(".").at(-1)!) ?? []), intent.slug])]);
    }
    const uses = Object.fromEntries(symbols.map((symbol) => {
      const names = (sitesIn.get(symbol.id) ?? [])
        .flatMap((site) => [site.text, ...site.args]).map((text) => text.split(".").at(-1)!.replace(/\W.*$/, ""));
      return [symbol.id, [...new Set(names.flatMap((name) => marked.get(name) ?? []))].sort()];
    }).filter(([, used]) => (used as string[]).length));
    // The rules whose marked routines call each routine (a helper extracted from governed code).
    const holders = new Map<string, string[]>();
    for (const intent of mapping.intents.intents) for (const span of intent.spans) {
      if (span.from !== "marker" || span.file !== file) continue;
      const holder = enclosingSymbol(scan.symbols, span.start, ROUTINES);
      if (holder) holders.set(holder.id, [...new Set([...(holders.get(holder.id) ?? []), intent.slug])]);
    }
    const calledBy: Record<string, string[]> = {};
    for (const [holder, ruled] of holders) for (const site of sitesIn.get(holder) ?? []) {
      const name = site.text.split(".").at(-1)!.replace(/\W.*$/, "");
      for (const symbol of symbols.filter(({ id }) => id !== holder && id.split(".").at(-1) === name)) {
        calledBy[symbol.id] = [...new Set([...(calledBy[symbol.id] ?? []), ...ruled])].sort();
      }
    }
    // Marked top-level code (a policy file's `allow(...)` declarations, their callbacks included): a routine of this
    // file its calls name serves those rules too.
    for (const intent of mapping.intents.intents) for (const span of intent.spans) {
      if (span.from !== "marker" || span.file !== file || enclosingSymbol(scan.symbols, span.start, ROUTINES)) continue;
      for (const site of scan.referenceSites.filter((entry) => entry.position.line >= span.start && entry.position.line <= span.end)) {
        const name = site.text.split(".").at(-1)!.replace(/\W.*$/, "");
        for (const symbol of symbols.filter(({ id }) => id === name)) calledBy[symbol.id] = [...new Set([...(calledBy[symbol.id] ?? []), intent.slug])].sort();
      }
    }
    // Marked routines of other files that import a routine of this one by name and call it (`require_author_or_admin`,
    // extracted into a shared module): the routine serves their rules too.
    for (const { intent, span, calls } of markedCalls()) {
      if (span.file === file) continue;
      for (const { ref, name, imported } of calls) {
        // A call the map resolves for certain into this file (an inherited `$this->checkMovePermission(...)`).
        if (ref.kind === "certain") for (const target of ref.targets) {
          if (target.file === file) calledBy[target.id] = [...new Set([...(calledBy[target.id] ?? []), intent.slug])].sort();
        }
        if (!imported) continue;
        for (const symbol of symbols.filter(({ id, name: own }) => own === name && !id.includes("."))) {
          calledBy[symbol.id] = [...new Set([...(calledBy[symbol.id] ?? []), intent.slug])].sort();
        }
      }
    }
    // The rules each routine enforces itself (it holds their markers).
    const holds = Object.fromEntries([...holders].sort(([a], [b]) => a < b ? -1 : 1).map(([id, ruled]) => [id, [...ruled].sort()]));
    return [agreementEntry(routinesKey(file), JSON.stringify({ file, routines, slugs: [...slugs].sort(), uses,
      ...(Object.keys(calledBy).length ? { calledBy } : {}), ...(Object.keys(holds).length ? { holds } : {}) }))];
  });
}

/** The code evidence key of the rest of the routine an intent's marker sits in. */
export const routineKey = (slug: string) => `routine:${slug}`;

const ROUTINES = new Set(["function", "method"]);
/**
 * The lines of each routine holding an intent's marker that no span of that intent covers. A marker governs
 * its span only, but the statements around it in the same routine often enforce the same rule: an edit
 * there opens an item for this intent, so it is checked against its wording. Seeded silently (`codeSeeds`).
 */
const routineCode_ = new WeakMap<Mapping, AgreementEntry[]>();
function routineCode(mapping: Mapping): AgreementEntry[] {
  let found = routineCode_.get(mapping);
  if (!found) routineCode_.set(mapping, found = derived(mapping, "routine-code", () => computeRoutineCode(mapping)));
  return found;
}

function computeRoutineCode(mapping: Mapping): AgreementEntry[] {
  return mapping.intents.intents.flatMap(({ slug, spans }) => {
    const own = spans.filter(({ from }) => from === "marker");
    const segments: HashedRange[] = [];
    const seen = new Set<string>();
    for (const span of own) {
      const routine = enclosingSymbol(mapping.catalog.get(span.file)?.scan.symbols ?? [], span.start, ROUTINES);
      if (!routine || seen.has(`${span.file}:${routine.id}`)) continue;
      seen.add(`${span.file}:${routine.id}`);
      let line = routine.range.start.line;
      const end = lastLine(routine.range);
      // Every span of the intent counts as covered: a rule attached to the routine already governs all of it.
      // A function nested in the routine (a route in an app factory) is its own routine, not this one's code.
      const nested = (mapping.catalog.get(span.file)?.scan.symbols ?? []).filter((symbol) => ROUTINES.has(symbol.kind) && symbol.id !== routine.id &&
        symbol.range.start.line > routine.range.start.line && lastLine(symbol.range) <= lastLine(routine.range))
        .map((symbol) => ({ file: span.file, start: symbol.range.start.line, end: lastLine(symbol.range) }));
      for (const covered of [...spans.filter(({ file }) => file === span.file), ...nested].sort((a, b) => a.start - b.start)) {
        if (covered.end < line || covered.start > end) continue;
        if (covered.start > line) segments.push({ file: span.file, start: line, end: covered.start - 1, hash: "" });
        line = Math.max(line, covered.end + 1);
      }
      if (line <= end) segments.push({ file: span.file, start: line, end, hash: "" });
    }
    if (!segments.length) return [];
    const stored = contents(mapping, segments).map((range) => ({ ...range, hash: contentHash([range.file, range.text]) }));
    if (!stored.some(({ text }) => text.trim())) return [];
    // Order-free, like the intent's own evidence: moving a method keeps its routine code unchanged, and so does a
    // segment split differently (a nested function inserted between them): the hash is over the lines themselves.
    stored.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);
    const lines = stored.flatMap(({ file, text }) => text.split("\n").filter((line) => line.trim()).map((line) => `${file}\0${line}`)).sort();
    return [rangedEntry(routineKey(slug), contentHash(lines), [slug], stored)];
  });
}

/** The code evidence key of an intent's proof tests. */
export const proofTestsKey = (slug: string) => `proof:${slug}`;

/**
 * The bodies of an intent's proof tests. Tags alone keep the mapping, so a weakened test would go unseen;
 * its body is evidence the agent reads again after an edit.
 */
function proofTests(mapping: Mapping): AgreementEntry[] {
  return mapping.intents.intents.flatMap(({ slug, cases }) => {
    const ranges = new Map<string, HashedRange>();
    for (const { tests } of cases) for (const { file, test } of tests) {
      const scan = mapping.catalog.get(file)?.scan;
      const unit = scan?.testUnits.find(({ id }) => id === test) ?? scan?.testGroups.find(({ id }) => id === test);
      if (!scan || !unit) continue;
      const start = unit.range.start.line;
      const end = lastLine(unit.range);
      ranges.set(JSON.stringify([file, test]), { file, start, end, hash: contentHash(scan.lineHashes.slice(start - 1, end)) });
    }
    if (!ranges.size) return [];
    const sorted = [...ranges.values()].sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start);
    return [rangedEntry(proofTestsKey(slug), contentHash(sorted.map(({ hash }) => hash)), [slug], contents(mapping, sorted))];
  });
}

/** Whether the bounded helper search stopped before it reached every caller. */
const searchLimited = (mapping: Mapping): boolean => impactsOf(mapping).limited > 0;

/**
 * What the record lacks or no longer needs, written with any evidence write: routine code and a file's routine list
 * no record holds yet, as existing behavior (a project gets no item per rule for them, only for later edits); a routine
 * list recorded before it kept `holds`/`calledBy`; and helpers no rule's code reaches any more, dropped (unless the
 * bounded search stopped first). A routine's signature is the PAL routine line, which status compares with the code.
 */
export function recordSeeds(mapping: Mapping, evidence: readonly AgreementEntry[]): DecisionChange[] {
  const recorded = new Set(evidence.map(({ key }) => key));
  const routines = [...routineCode(mapping), ...fileRoutines(mapping)];
  // A file's routine list recorded before it kept `holds`/`calledBy`, and otherwise the same: upgraded silently,
  // so a marker removed later is noticed.
  const byKey = new Map(evidence.map((entry) => [entry.key, entry]));
  const upgrades = routines.filter(({ key }) => key.startsWith("routines:")).flatMap((after) => {
    const before = byKey.get(after.key);
    // The same wording as recorded (its digest): nothing to upgrade, and writing it would change no line.
    if (!before || before.digest === after.digest) return [];
    try {
      // Compared as the record keeps them: hashes of routine ids and of `id\0slug` pairs.
      const [was, now] = [before, after].map((entry) => reducedFacts(entry));
      const same = (field: string) => JSON.stringify(was![field]) === JSON.stringify(now![field]);
      // Also a routine list that differs only in `calledBy` (callers in other files now counted): the same code.
      return ((!("holds" in was!) && ("holds" in now! || "calledBy" in now!)) || (same("holds") && !same("calledBy"))) && same("routines") && same("uses") && same("slugs")
        ? [{ key: after.key, before, after }] : [];
    } catch { return []; }
  });
  const reached = new Set(impactsOf(mapping).seeds.map(({ symbol }) => helperKey(symbol.file, symbol.id)));
  // A helper recorded before its condition and value hashes were kept, or before its conditions were kept one entry
  // each with their text's hash (one fingerprint of them all, or shapes alone), its code unchanged: they are added, or
  // written as the list, quietly.
  const facts = impactsOf(mapping).seeds.flatMap(({ symbol, codeHash }) => {
    const before = byKey.get(helperKey(symbol.file, symbol.id));
    const recorded = before ? helperFactsOf(before.wording) : undefined;
    if (!before || (recorded && !olderConds(recorded)) || helperCode(before.wording) !== helperCode(JSON.stringify({ codeHash }))) return [];
    const after = agreementEntry(before.key, helperWording(helperCode(before.wording)!, helperFacts(helperLines(mapping, symbol.file, symbol.id), statedHashes(mapping), symbol.file)));
    return [{ key: before.key, before, after }];
  });
  // A helper whose function is gone is an item instead (`goneHelpers`), dropped when it closes.
  const gone = searchLimited(mapping) ? [] : evidence.filter(({ key }) => { const parts = impactParts(key); return !!parts && !parts.slug && !reached.has(key) && helperExists(mapping, key); })
    .map((before) => ({ key: before.key, before, after: null }));
  return [...routines.filter(({ key }) => !recorded.has(key)).map((after) => ({ key: after.key, before: null, after })), ...upgrades, ...facts, ...gone];
}

type ReadCodeEvidence = (accepted: readonly AgreementEntry[]) => Promise<{
  scope: readonly string[];
  changes: DecisionChange[];
  /** Entries recorded with the write as they are, outside the closed group: `recordSeeds`. */
  seeds?: DecisionChange[];
  /** The wording digest of the rule a change's code serves: a reworded rule's code is checked against it. */
  wordingOf?: (change: DecisionChange) => string | undefined;
}>;

/**
 * Close only the exact group the agent checked. A moved or removed member invalidates the group. A closed item's
 * entry is its whole record: no disposition, no rationale.
 */
export async function closeCodeEvidence(
  root: string,
  revision: string | null,
  shown: { scope: readonly string[]; changes: DecisionChange[] },
  read: ReadCodeEvidence,
): Promise<void> {
  const snapshot = agreementSnapshot(revision, shown.scope, shown.changes);
  await updateCodeEvidence(root, revision, async (accepted) => {
    const current = await read(accepted);
    const changes = selectDecisionChanges(current.changes, shown.changes.map(({ key }) => key));
    if (agreementSnapshot(revision, current.scope, changes) !== snapshot) {
      throw new Error("The assessed code or scope changed. Inspect the current evidence again.");
    }
    return applyAgreement(accepted, [...changes.map((change) => {
      const wording = current.wordingOf?.(change);
      return { ...change, after: change.after && { ...change.after, ...(wording ? { against: againstOf(wording) } : {}) } };
    }), ...current.seeds ?? []]);
  });
}

/**
 * The open code evidence an approval closes: current items whose every intent is agreed by it, is enforced
 * by a marker and has a proof test for each proof case. A human agreeing to the wording of mapped code
 * asserts that the current code is the agreed behavior.
 */
export function adoptionBaseline(mapping: Mapping, agreed: readonly DecisionChange[], evidence: readonly AgreementEntry[], agreements: readonly AgreementEntry[] = []): DecisionChange[] {
  const slugs = new Set(agreed.flatMap(({ key, after }) => after ? [JSON.parse(key)[3] as string] : []));
  const mapped = new Set(mapping.intents.intents.filter(({ slug, points, cases }) => slugs.has(slug) && points.length > 0 &&
    cases.every(({ tests }) => tests.length > 0)).map(({ slug }) => slug));
  // An approved removal (the old half of a rename, too) also retires the closed code facts of that intent.
  const removed = new Set(agreed.flatMap(({ key, before, after }) => before && !after ? [JSON.parse(key)[3] as string] : []));
  // An intent that was never agreed and is gone from PAL (the old half of a rename before any agreement) has no
  // decision to remove: an approval retires its code facts too, instead of leaving them under the old slug.
  const inPal = new Set(mapping.intents.intents.map(({ slug }) => slug));
  const everAgreed = new Set(agreements.map(({ key }) => (JSON.parse(key) as unknown[])[3] as string));
  for (const entry of evidence) {
    const slugs = (JSON.parse(entry.wording) as { slugs?: string[] }).slugs ?? [];
    for (const slug of slugs) if (!inPal.has(slug) && !everAgreed.has(slug)) removed.add(slug);
  }
  if (!mapped.size && !removed.size) return [];
  // A stage of an approved routine is agreed with it, even when no intent governs the stage's own code.
  const owners = new Set(agreed.flatMap(({ key, after }) => {
    const [, , owner, slug] = JSON.parse(key) as [unknown, unknown, string, string];
    return after && mapped.has(slug) ? [owner] : [];
  }));
  const prints = fingerprints(mapping);
  const stageOwners = new Map([...prints.stages].map(([key, print]) => [stageAcceptId(key), print.reference.owner]));
  const all = codeEvidence(mapping, prints);
  const live = new Set(all.map(({ key }) => key));
  const retired: DecisionChange[] = removed.size ? evidence.filter(({ key, wording }) => {
    if (live.has(key)) return false;
    const fact = JSON.parse(wording) as { slugs?: string[] };
    return !!fact.slugs?.length && fact.slugs.every((slug) => removed.has(slug));
  }).map((entry) => ({ key: entry.key, before: entry, after: null })) : [];
  // The first agreement (an adoption): every stage PAL describes is existing behavior too, so stages of routines
  // no agreed rule governs are recorded with it instead of waiting in review as "no previous code assessment".
  const first = agreements.length === 0;
  const recorded = new Set(evidence.map(({ key }) => key));
  const current = all.filter(({ key, wording }) => {
    const fact = JSON.parse(wording) as { slugs?: string[] };
    if (fact.slugs?.length) return fact.slugs.every((slug) => mapped.has(slug));
    return owners.has(stageOwners.get(key) ?? "") || (first && stageOwners.has(key) && !recorded.has(key));
  });
  const keys = new Set(current.map(({ key }) => key));
  const agreedSlugs = new Set(agreements.map(({ key }) => (JSON.parse(key) as unknown[])[3] as string));
  return [...changedDecisions(current, helperItems(current, evidence, ruleCode(evidence, evidence, agreedSlugs)).filter(({ key }) => keys.has(key)))
    .filter(({ after }) => after), ...retired];
}
