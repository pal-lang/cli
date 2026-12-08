import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { acquireLocalStateLock } from "../engine/local-state.js";

import { PROJECT_RECORD_FILE as LEGACY } from "../config/config.js";
import { holdsText, reducedFacts, routineFacts, spanFacts, type SpanRange } from "./code-facts.js";
import { nameDigits, wordNumbers } from "./wording-values.js";
import { encodeLine, fileTexts, folderContext, readLines, recordFiles, recordLayout, writeFiles, RECORD_NAME, RECORD_VERSION, type RecordLayout, type Section } from "./record-lines.js";

export interface AgreementEntry {
  key: string;
  wording: string;
  /** 16 hex characters of the wording's hash (or of the full wording it was reduced from). */
  digest: string;
  /** The wording's full hash, in memory only, for an entry built from current text: a check against words uses it. */
  full?: string;
  /** Where a span entry's code is now, its lines per range: in memory only, never written. */
  locations?: { start: number; end: number; lines: number[] }[];
  /**
   * The fingerprint of a reworded rule's words its code was checked against while those words waited for the human,
   * so the check stands when they are agreed. Dropped on write once those words are agreed: then it says nothing.
   */
  against?: string;
}

export interface ProjectRecord {
  version: 4;
  /**
   * In memory only: the code entries read from a file written before the record's version 5 (`RECORD_VERSION`), whose
   * facts core's own readers made; `rebaseRecord` re-reads them once.
   */
  olderReaders?: ReadonlySet<string>;
  /**
   * Read from an older file only (version 4 needs none): how far its recorded dependency paths reached. "own-routines"
   * is current; an older file's helpers that today's search first finds are recorded quietly, once.
   */
  impactScope?: "routine-wide" | "unique-names" | "own-routines";
  agreements: AgreementEntry[];
  evidence: AgreementEntry[];
  wordingAssessments?: AgreementEntry[];
  changeAssessments?: AgreementEntry[];
}

function digest(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
/**
 * An entry's fingerprint: 16 hex characters, 64 bits. A record holds a few thousand entries, each compared only with
 * the entry of the same key, so a chance match of a changed text is about one in 2^64 per comparison.
 */
const short = (content: string): string => digest(content).slice(0, 16);
const HEX = /^[a-f0-9]{16}(?:[a-f0-9]{48})?$/;

export function agreementEntry(key: string, wording: string): AgreementEntry {
  const full = digest(wording);
  return withFull({ key, wording, digest: full.slice(0, 16) }, full);
}
/** The full hash rides along in memory, not enumerable: it is never written and never part of an entry's equality. */
function withFull(entry: AgreementEntry, full: string): AgreementEntry {
  return Object.defineProperty(entry, "full", { value: full, enumerable: false, writable: true, configurable: true });
}

/**
 * The record keeps no agreed wording and no old code facts in words: a text is kept as a short fingerprint, so PAL
 * can say "changed since agreed" and nothing more. The earlier text is in the project's history (Git), not here.
 */
const FINGERPRINT = /^#[0-9a-f]{16}$/;
export const isFingerprint = (text: unknown): text is string => typeof text === "string" && FINGERPRINT.test(text);
/** A text's fingerprint: `#` and 16 hex characters of its hash; a fingerprint is its own. */
export const fingerprint = (text: string): string => FINGERPRINT.test(text) ? text : `#${digest(text).slice(0, 16)}`;
/** Two texts are the same when they are, or when either is the other's fingerprint. */
export const sameText = (a: string | undefined, b: string | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && fingerprint(a) === fingerprint(b));

/**
 * The values a rule's text states, each as a short hash: `200`, and a one- or two-digit value with the word after it
 * (`7 day`). PAL can then tell that a number found in code was stated by the agreed wording, without keeping it.
 */
export const valueHash = (value: string): string => digest(`value\0${value.toLowerCase()}`).slice(0, 8);
export function statedValueHashes(text: string): string[] {
  const out = new Set<string>();
  for (const { value, index } of wordNumbers(text)) {
    out.add(valueHash(value));
    const unit = value.length <= 2 ? /^\s+([A-Za-z]{3,})/.exec(text.slice(index + value.length))?.[1] : undefined;
    // The value with its word, and a flag that it had one (`7 `): a line must then hold that word.
    if (unit) out.add(valueHash(`${value} ${unit.replace(/s$/i, "")}`)).add(valueHash(`${value} `));
  }
  return [...out].sort();
}
/**
 * Whether a number written on a line was a value of the agreed wording (`values`). A one- or two-digit value the
 * wording followed with a word (7 days) counts only on a line that also holds that word: 7 is everywhere else.
 */
export function wasStated(values: ReadonlySet<string>, value: string, line?: string): boolean {
  if (!values.has(valueHash(value))) return false;
  if (value.length > 2 || line === undefined || !values.has(valueHash(`${value} `))) return true;
  return (line.match(/[A-Za-z]{3,}/g) ?? []).some((word) => values.has(valueHash(`${value} ${word.replace(/s$/i, "")}`)));
}

/**
 * An agreement as the record keeps it: the rule's and its cases' text as fingerprints, the values the text states
 * as hashes, everything else (case names, attachment, count) as it is. Idempotent. A wording that is not a rule
 * (a structure entry's code lines) is kept as one fingerprint.
 */
export function reducedWording(wording: string): string {
  if (isFingerprint(wording)) return wording;
  let value: unknown;
  try { value = JSON.parse(wording); } catch { return fingerprint(wording); }
  const decision = value as { text?: unknown; cases?: { name: string; text: string }[]; reasons?: { slug: string; text: string | null }[]; values?: unknown };
  if (!decision || typeof decision !== "object" || typeof decision.text !== "string" || !Array.isArray(decision.cases)) return fingerprint(wording);
  if (isFingerprint(decision.text) && Array.isArray(decision.values)) return wording;
  const { values: _values, ...rest } = decision;
  // A reason's words are kept as a fingerprint too, so PAL can say which reason was reworded and nothing more.
  return JSON.stringify({ ...rest, text: fingerprint(decision.text),
    cases: decision.cases.map((item) => ({ ...item, text: fingerprint(item.text) })),
    ...(Array.isArray(decision.reasons) ? { reasons: decision.reasons.map((item) => ({ ...item, text: item.text === null ? null : fingerprint(item.text) })) } : {}),
    values: statedValueHashes(decision.text) }, null, 2);
}
/**
 * Code evidence as the record keeps it: a helper's facts without the call path (traced live on every run; the
 * record then keeps one entry per helper, `oneEntryPerHelper`), a span's facts without its code text (`spanFacts`: the span's hash and the
 * fingerprints of its deciding part), a file's routine list as hashes (`routineFacts`). Idempotent; other entries
 * are kept as they are. An older entry's `locations` are read once here, to tell which of its lines another rule's
 * marker governs, and never kept.
 */
export function reducedEvidence(key: string, wording: string, locations?: AgreementEntry["locations"]): string {
  let facts: Record<string, unknown>;
  try { facts = JSON.parse(wording) as Record<string, unknown>; } catch { return wording; }
  if (!facts || typeof facts !== "object") return wording;
  if (key.startsWith("routines:")) {
    if (!Array.isArray(facts.routines)) return wording;
    const reduced = JSON.stringify(routineFacts(facts as Parameters<typeof routineFacts>[0]));
    return reduced === wording ? wording : reduced;
  }
  if (Array.isArray(facts.ranges)) {
    const reduced = holdsText(facts as { ranges?: SpanRange[] }) ? spanFacts(key, facts as Parameters<typeof spanFacts>[1], locations) : facts;
    const shortened = JSON.stringify(shortHashes(reduced));
    return shortened === wording ? wording : shortened;
  }
  if (!("path" in facts)) return wording;
  const { path: _path, ...rest } = facts;
  return JSON.stringify(rest);
}

/** A span's hash and its ranges' hashes as the record keeps them: 16 hex characters each, enough for "same or not". */
export const shortHash = (hash: unknown): string => typeof hash === "string" ? hash.slice(0, 16) : "";
function shortHashes(facts: Record<string, unknown>): Record<string, unknown> {
  const ranges = facts.ranges as { hash?: unknown }[] | undefined;
  return { ...facts, ...(typeof facts.hash === "string" ? { hash: shortHash(facts.hash) } : {}),
    ...(Array.isArray(ranges) ? { ranges: ranges.map((range) => range && typeof range === "object" && typeof range.hash === "string" ? { ...range, hash: shortHash(range.hash) } : range) } : {}) };
}

/**
 * A helper's code evidence key: one entry per function that some rule's code calls, `["impact", file, id]`. Which
 * rules reach it, and by what path, is traced on every run; the key of a rule's item adds the rule's slug.
 */
export const helperKey = (file: string, id: string): string => JSON.stringify(["impact", file, id]);
/** A helper item's key, `["impact", file, id, slug]`, split; a helper entry's has no slug. */
export function impactParts(key: string): { file: string; id: string; slug?: string } | null {
  if (!key.startsWith('["impact",')) return null;
  try { const [, file, id, slug] = JSON.parse(key) as string[]; return file && id ? { file, id, ...(slug ? { slug } : {}) } : null; } catch { return null; }
}
/**
 * What the record keeps of a helper: one fingerprint of its code without comments and marker lines (and, beside it,
 * `helperFactsOf`).
 */
export function helperCode(wording: string): string | undefined {
  try {
    const facts = JSON.parse(wording) as { code?: unknown; codeHash?: unknown; hash?: unknown };
    if (typeof facts.code === "string") return facts.code;
    const code = typeof facts.codeHash === "string" && facts.codeHash ? facts.codeHash : facts.hash;
    return typeof code === "string" && code ? fingerprint(code) : undefined;
  } catch { return undefined; }
}
/**
 * A helper's condition and value hashes as recorded (`helperFacts`), or `undefined` for a helper recorded before they
 * were kept: its changed condition or value cannot be told from another edit until it is recorded again. `conds` is the
 * list of the conditions' entries (`helperCondition`: shape hash, a dot, text hash); a record written before kept the
 * shape hashes alone, compared by shape, or one fingerprint of them all (a string, `#` and 8 hex characters), compared
 * whole with `print`; either is replaced by the list on the next write while the code is as recorded (`recordSeeds`).
 * `print`: the current facts' fingerprint in that older form, never written.
 */
export type HelperFacts = { conds: string | readonly string[]; values: string[]; print?: string };
export function helperFactsOf(wording: string): HelperFacts | undefined {
  try {
    const facts = JSON.parse(wording) as { conds?: unknown; values?: unknown; print?: unknown };
    const conds = typeof facts.conds === "string" ? facts.conds
      : Array.isArray(facts.conds) && facts.conds.every((one) => typeof one === "string") ? facts.conds as string[] : undefined;
    if (conds === undefined) return undefined;
    return { conds, values: Array.isArray(facts.values) ? facts.values as string[] : [], ...(typeof facts.print === "string" ? { print: facts.print } : {}) };
  } catch { return undefined; }
}
/** Whether recorded helper facts are in the older one-fingerprint form. */
export const fingerprintedConds = (facts: HelperFacts): facts is HelperFacts & { conds: string } => typeof facts.conds === "string";
/**
 * Whether recorded helper facts are in an older form, rewritten quietly on the next write while the code is as
 * recorded: one fingerprint, or the list of shapes without their texts' hashes (no dot).
 */
export const olderConds = (facts: HelperFacts): boolean => typeof facts.conds === "string" || facts.conds.some((entry) => !entry.includes("."));
/** A helper's recorded entry: its code fingerprint, its conditions' hashes, and its stated values' hashes if any. */
export const helperWording = (code: string, facts?: HelperFacts): string =>
  JSON.stringify({ code, ...(facts ? { conds: facts.conds, ...(facts.values.length ? { values: facts.values } : {}) } : {}) });
const helperEntry = (key: string, code: string, facts?: HelperFacts): AgreementEntry => { const { full: _full, ...entry } = agreementEntry(key, helperWording(code, facts)); return entry; };

/**
 * One entry per helper. An older record's (or a just-closed item's) `["impact", file, id, slug]` entries become the
 * helper's `["impact", file, id]` entry; an item closed now replaces what was recorded. Several older entries of one
 * helper that disagree keep the code most of them recorded.
 */
function oneEntryPerHelper(entries: readonly AgreementEntry[]): AgreementEntry[] {
  const helpers = new Map<string, AgreementEntry>();
  const items = new Map<string, Map<string, number>>();
  // The condition and value hashes an item of that code carried (the same code has the same facts).
  const factsOf = new Map<string, HelperFacts>();
  const rest: AgreementEntry[] = [];
  for (const entry of entries) {
    const parts = impactParts(entry.key);
    if (!parts) { rest.push(entry); continue; }
    const code = helperCode(entry.wording);
    if (code === undefined) continue;
    const key = helperKey(parts.file, parts.id);
    const facts = helperFactsOf(entry.wording);
    if (!parts.slug) { if (!items.has(key)) helpers.set(key, helperEntry(key, code, facts)); continue; }
    if (facts) factsOf.set(`${key}\0${code}`, facts);
    const counts = items.get(key) ?? new Map<string, number>();
    items.set(key, counts.set(code, (counts.get(code) ?? 0) + 1));
  }
  for (const [key, counts] of items) {
    const code = [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0]![0];
    helpers.set(key, helperEntry(key, code, factsOf.get(`${key}\0${code}`)));
  }
  return [...rest, ...helpers.values()].sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
}

/** Whether a recorded entry's code was checked against these words (a reworded rule's digest), while they waited. */
export const checkedAgainst = (entry: Pick<AgreementEntry, "against">, wording: string | undefined): boolean =>
  wording !== undefined && entry.against !== undefined && (entry.against === againstOf(wording) || entry.against === fingerprint(wording));
/**
 * How a check against words is kept: `#` and the words' 16-character digest, the same as their agreement's. (A record
 * from before kept a fingerprint of their full digest; `checkedAgainst` reads both.)
 */
export const againstOf = (words: string): string => `#${words.slice(0, 16)}`;

/**
 * The stated-value hashes of an agreement entry, current or recorded. `now`: the intent's words today. A record
 * written before the reader of numbers skipped the digits inside names holds their hashes too (`0` from `Auth0`): a
 * value that today's words hold only inside a name, and never as a number, is set aside, since such a record cannot
 * say it was stated (exact when the words did not change; the words keep no other trace of it).
 */
export function agreedValues(wording: string, now?: string): Set<string> {
  let values: Set<string>;
  try { values = new Set((JSON.parse(reducedWording(wording)) as { values?: string[] }).values ?? []); } catch { return new Set(); }
  if (now) for (const value of nameDigits(now)) values.delete(valueHash(value));
  return values;
}

/**
 * On disk (version 2) a key or wording that is JSON is stored as JSON, not as an escaped string, so the
 * file reads and diffs plainly: `wording` holds a 2-space-indented value, `data` a compact one, and a plain
 * text wording stays a string. In memory both are the exact strings the digest covers.
 */
type DiskEntry = Omit<AgreementEntry, "key" | "wording"> & { key: unknown; wording?: unknown; data?: unknown };

/**
 * Version 4 holds only facts: each entry's key and fingerprints. An entry's presence with a matching fingerprint is the
 * whole statement: no disposition, no rationale. An older file's shared code text (`texts`), `locations`, rationales,
 * per-rule helper entries and routine signatures are read to reduce it, and never written again.
 */
type Ranged = { ranges?: { text?: unknown }[] };
const withTexts = (value: unknown, swap: (text: unknown) => unknown): unknown => {
  const ranged = value as Ranged;
  return value && typeof value === "object" && Array.isArray(ranged.ranges)
    ? { ...ranged, ranges: ranged.ranges.map((range) => range && typeof range === "object" && "text" in range ? { ...range, text: swap(range.text) } : range) } : value;
};

type Table = ReadonlyMap<string, string>;

function fromDisk(entry: DiskEntry & { assessment?: { wording?: unknown } }, texts: Table = new Map()): unknown {
  if (!entry || typeof entry !== "object") return entry;
  const key = Array.isArray(entry.key) ? JSON.stringify(entry.key) : entry.key;
  const wording = entry.data !== undefined ? JSON.stringify(withTexts(entry.data, (text) => typeof text === "number" || (typeof text === "string" && texts.has(text)) ? texts.get(String(text)) : text)) :
    entry.wording !== null && typeof entry.wording === "object" ? JSON.stringify(entry.wording, null, 2) : entry.wording;
  // An older entry's assessment: its disposition and rationale say nothing the entry's presence does not; the words
  // it was checked against are kept as their fingerprint.
  const { data: _data, assessment, ...rest } = entry;
  const checked = typeof rest.against === "string" ? rest.against : typeof assessment?.wording === "string" ? fingerprint(assessment.wording) : undefined;
  const locations = Array.isArray(rest.locations) ? rest.locations.map((location) => location && !Array.isArray(location.lines) &&
    Number.isSafeInteger(location.start) && Number.isSafeInteger(location.end) && location.end >= location.start
    ? { ...location, lines: Array.from({ length: location.end - location.start + 1 }, (_, index) => location.start + index) } : location) : rest.locations;
  // An older file's digests are 64 hex characters: the record keeps their first 16.
  const legacy = typeof rest.digest === "string" && /^[a-f0-9]{64}$/.test(rest.digest) ? rest.digest : undefined;
  const kept = legacy ? legacy.slice(0, 16) : rest.digest;
  return { ...rest, key, wording, ...(typeof wording === "string" ? { digest: kept === undefined ? short(wording) : kept } : {}), ...(legacy ? { full: legacy } : {}),
    ...(checked ? { against: checked } : {}), ...(locations ? { locations } : {}) };
}

type Reduce = (key: string, wording: string, locations?: AgreementEntry["locations"]) => string;
function parseEntries(value: unknown, texts: Table = new Map(), reduce?: Reduce): AgreementEntry[] {
  if (!Array.isArray(value)) throw new Error("Expected a project record entry list.");
  const entries = new Map<string, AgreementEntry>();
  for (const entry of value.map((item) => fromDisk(item, texts)) as AgreementEntry[]) {
    // A full entry (an older record, or one just agreed) has the digest of its wording; a reduced one keeps the
    // digest of the wording it was reduced from.
    const reduced = reduce && typeof entry?.wording === "string" && typeof entry.key === "string" ? reduce(entry.key, entry.wording, entry.locations) : entry?.wording;
    if (!entry || typeof entry.key !== "string" || !entry.key || typeof entry.wording !== "string" || entries.has(entry.key) ||
        typeof entry.digest !== "string" || !HEX.test(entry.digest)) {
      throw new Error("Invalid or duplicate project record entry.");
    }
    const kept = entry.digest.slice(0, 16);
    const canonical: AgreementEntry = { key: entry.key, wording: reduced!, digest: kept };
    // An entry built from current text keeps its full hash in memory, for a check against its words.
    const full = entry.full ?? (entry.digest.length === 64 ? entry.digest : undefined);
    if (typeof full === "string" && full.slice(0, 16) === kept && /^[a-f0-9]{64}$/.test(full)) withFull(canonical, full);
    if (entry.against !== undefined) {
      if (!isFingerprint(entry.against)) throw new Error("Invalid code evidence check.");
      canonical.against = entry.against;
    }
    if (entry.locations !== undefined) {
      if (!Array.isArray(entry.locations) || !entry.locations.every((location: NonNullable<AgreementEntry["locations"]>[number]) =>
        location && Number.isSafeInteger(location.start) && location.start > 0 &&
        Number.isSafeInteger(location.end) && location.end >= location.start && Array.isArray(location.lines) &&
        location.lines.every((line, index) => Number.isSafeInteger(line) && line >= location.start &&
          line <= location.end && (index === 0 || line > location.lines[index - 1]!)))) {
        throw new Error("Invalid assessed source locations.");
      }
    }
    entries.set(entry.key, canonical);
  }
  return [...entries.values()].sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
}

/**
 * A relationship change closed: the snapshot of what was shown and its scope. An older receipt's disposition and
 * rationale are read and not kept.
 */
function parseChangeAssessments(value: unknown): AgreementEntry[] {
  return parseEntries(value).map((entry) => {
    const receipt = JSON.parse(entry.wording);
    if (!receipt || typeof receipt.snapshot !== "string" || !/^[a-f0-9]{64}$/.test(receipt.snapshot) ||
        !Array.isArray(receipt.scope) || !receipt.scope.length ||
        !receipt.scope.every((item: unknown, index: number) =>
          typeof item === "string" && item.trim() && (index === 0 || receipt.scope[index - 1] < item))) {
      throw new Error("Invalid contract change assessment.");
    }
    return changeReceipt(entry.key, receipt.snapshot, receipt.scope);
  });
}
/** A relationship change's receipt as the record keeps it. */
export const changeReceipt = (key: string, snapshot: string, scope: readonly string[]): AgreementEntry =>
  agreementEntry(key, JSON.stringify({ snapshot, scope: [...new Set(scope)].sort() }));

function parseRecord(value: { version?: unknown } & Partial<Record<"agreements" | "evidence" | "wordingAssessments" | "changeAssessments" | "texts" | "impactScope", unknown>>): ProjectRecord {
  if (value?.version !== 1 && value?.version !== 2 && value?.version !== 3 && value?.version !== 4) throw new Error("Unsupported project record version.");
  // A table is { "#ref": text } (or, from the first version 3 files, a list referenced by position).
  const table = (list: unknown): Table => Array.isArray(list) ? new Map(list.flatMap((item, at) => typeof item === "string" ? [[String(at), item] as const] : []))
    : list && typeof list === "object" ? new Map(Object.entries(list).filter(([, item]) => typeof item === "string") as [string, string][]) : new Map();
  const texts = table(value.texts);
  // A version 4 file is written by a search that covers a marked routine's own code and unique names.
  const scope = value.version === 4 ? "own-routines" : value.impactScope;
  return {
    version: 4,
    ...(["routine-wide", "unique-names", "own-routines"].includes(scope as string) ? { impactScope: scope as NonNullable<ProjectRecord["impactScope"]> } : {}),
    agreements: parseEntries(value.agreements, new Map(), (_key, wording) => reducedWording(wording)),
    // A routine's signature is the PAL routine line, which status compares with the code: an older file's entries for
    // them are dropped. A helper is one entry, whichever rules reach it.
    evidence: oneEntryPerHelper(parseEntries(value.evidence, texts, reducedEvidence).filter(({ key }) => !key.startsWith("signature:"))),
    ...(value.wordingAssessments === undefined ? {} : { wordingAssessments: parseEntries(value.wordingAssessments) }),
    ...(value.changeAssessments === undefined ? {} : { changeAssessments: parseChangeAssessments(value.changeAssessments) }),
  };
}

/**
 * The record is read from its line files (`.pal-record`, one per PAL folder) and, in a project not yet converted,
 * from `pal-record.json`. Its revision is the hash of all of them: an approval checks nothing changed since it was
 * shown.
 */
export function readProjectRecord(root: string, layout: RecordLayout = recordLayout(root)): { revision: string | null; record: ProjectRecord } {
  return readRecordAt(root, layout).read;
}

function readRecordAt(root: string, layout: RecordLayout): { read: { revision: string | null; record: ProjectRecord }; files: string[]; legacy: boolean } {
  const files = recordFiles(root, layout);
  let legacy: string | null = null;
  try { legacy = readFileSync(join(root, LEGACY), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const texts = files.map((path) => readFileSync(join(root, path), "utf8"));
  if (legacy === null && !files.length) return { read: { revision: null, record: { version: 4, agreements: [], evidence: [] } }, files, legacy: false };
  const revision = digest(JSON.stringify([legacy, ...files.map((path, index) => [path, texts[index]])]));
  let old: ProjectRecord | null = null;
  if (legacy !== null) {
    try { old = parseRecord(JSON.parse(legacy)); }
    catch (error) { throw new Error(`Cannot read ${LEGACY}: ${String(error)}`, { cause: error }); }
  }
  let lines: ReturnType<typeof readLines>;
  try { lines = readLines(texts, short); }
  catch (error) { throw new Error(`Cannot read ${RECORD_NAME}: ${String(error)}`, { cause: error }); }
  // A line file's entry wins over the older file's: it was written later.
  const merge = (older: readonly AgreementEntry[] | undefined, newer: readonly AgreementEntry[]) => {
    const keys = new Set(newer.map(({ key }) => key));
    return [...(older ?? []).filter(({ key }) => !keys.has(key)), ...newer];
  };
  const parsed = parseRecord({
    version: 4,
    ...(old?.impactScope ? { impactScope: old.impactScope } : {}),
    agreements: merge(old?.agreements, lines.agreements),
    evidence: merge(old?.evidence, lines.evidence),
    ...(old?.wordingAssessments || lines.wordingAssessments.length ? { wordingAssessments: merge(old?.wordingAssessments, lines.wordingAssessments) } : {}),
    ...(old?.changeAssessments || lines.changeAssessments.length ? { changeAssessments: merge(old?.changeAssessments, lines.changeAssessments) } : {}),
  });
  // The code entries whose facts core's own readers made: every one of the older single file, and those of a line file
  // written before version 5 (a helper's by its own key, which its per-rule entries became).
  const olderKeys = new Set([...old?.evidence.map(({ key }) => key) ?? [], ...lines.older]);
  const helperOf = (key: string) => { const parts = impactParts(key); return parts ? helperKey(parts.file, parts.id) : key; };
  const older = new Set([...olderKeys].map(helperOf));
  const olderReaders = new Set(parsed.evidence.map(({ key }) => key).filter((key) => olderKeys.has(key) || older.has(key)));
  const record = olderReaders.size ? { ...parsed, olderReaders } : parsed;
  return { read: { revision, record }, files, legacy: legacy !== null };
}

/** Whether the project has a record yet: any line file, or the older `pal-record.json`. */
export function recordExists(root: string, layout: RecordLayout = recordLayout(root)): boolean {
  return existsSync(join(root, LEGACY)) || recordFiles(root, layout).length > 0;
}
/** Whether the project still has the older single file, `pal-record.json`. */
export const hasLegacyRecord = (root: string): boolean => existsSync(join(root, LEGACY));

/**
 * The code facts whose reading changed with record version 5 in a way that would say an entry whose code changed
 * since checks less than it did: read again for it, as it reads now. Conditions keep their fingerprint (their
 * operators as written), and calls and names read alike but for a call no project routine is named by: compared.
 */
const READ_FIELDS = ["assertTokens"] as const;
/** The current code evidence of a project, by its root: set by the command that mapped it. */
let currentOf: { root: string; entries: () => readonly AgreementEntry[] } | null = null;
export function useCurrentEvidence(root: string, entries: () => readonly AgreementEntry[]): void { currentOf = { root: resolve(root), entries }; }
/** How many older facts the last write re-read, by root: said once by the command (`takeRereadNotice`). */
let reread: { root: string; count: number } | null = null;

/**
 * A record whose code facts core's own readers made (`olderReaders`), read again with this pal-cli's readers, once.
 * An entry whose code is as recorded (its digest is the current entry's) takes the current facts whole: re-read, never
 * opened (an item opens by its code's digest, which no reading changes). An entry whose code changed since keeps its
 * facts, but for those `READ_FIELDS` names, taken as they read now: the code they were read from is not kept. A helper
 * whose code changed keeps its facts. `done` is false without the project's current evidence: nothing is re-read.
 * `write`: false for a command that only reads, which compares no entry whose code is as recorded: those are re-read
 * only on the write that keeps them.
 */
export function rebaseRecord(root: string, record: ProjectRecord, write = true): { record: ProjectRecord; count: number; done: boolean } {
  const older = record.olderReaders;
  if (!older?.size) return { record, count: 0, done: true };
  if (!currentOf || currentOf.root !== resolve(root)) return { record, count: 0, done: false };
  const current = currentOf.entries();
  const byKey = new Map(current.map((entry) => [entry.key, entry]));
  // A helper's current facts, from any rule's item of it.
  const helperNow = new Map<string, AgreementEntry>();
  for (const entry of current) { const parts = impactParts(entry.key); if (parts?.slug && !helperNow.has(helperKey(parts.file, parts.id))) helperNow.set(helperKey(parts.file, parts.id), entry); }
  let count = 0;
  const evidence = record.evidence.map((entry): AgreementEntry => {
    if (!older.has(entry.key)) return entry;
    const parts = impactParts(entry.key);
    if (parts && !parts.slug) {
      if (!write) return entry;
      const was = helperFactsOf(entry.wording);
      const now = helperNow.get(entry.key);
      const facts = now ? helperFactsOf(now.wording) : undefined;
      const code = helperCode(entry.wording);
      // A helper recorded before its facts were kept gains them quietly with its next record (`recordSeeds`).
      if (!was || !facts || code === undefined) return entry;
      if (code !== helperCode(now!.wording)) return entry;
      const wording = helperWording(code, facts);
      if (wording !== entry.wording) count++;
      return { key: entry.key, wording, digest: short(wording), ...(entry.against ? { against: entry.against } : {}) };
    }
    let was: Record<string, unknown>;
    try { was = JSON.parse(entry.wording) as Record<string, unknown>; } catch { return entry; }
    const now = byKey.get(entry.key);
    if (!Array.isArray(was.ranges) || !now || (!write && now.digest === entry.digest)) return entry;
    // The current entry's facts as the record keeps them (read once: review reads the same).
    const fresh = reducedFacts(now);
    if (now.digest === entry.digest) {
      const wording = JSON.stringify(fresh);
      if (wording !== entry.wording) count++;
      return { ...entry, wording };
    }
    const merged: Record<string, unknown> = { ...was };
    for (const field of READ_FIELDS) { if (fresh[field] === undefined) delete merged[field]; else merged[field] = fresh[field]; }
    return { ...entry, wording: JSON.stringify(merged) };
  });
  const { olderReaders: _older, ...rest } = record;
  return { record: { ...rest, evidence }, count, done: true };
}

/** The line a command says after the write that re-read older facts: once, then none. */
export function takeRereadNotice(): string | null {
  const found = reread;
  reread = null;
  if (!found) return null;
  return found.count ? `Re-read ${found.count} recorded ${found.count === 1 ? "fact" : "facts"} with the new readers; no item opened.`
    : "Re-read the recorded facts with the new readers: none changed; no item opened.";
}

/**
 * Revalidate against the current workspace while PAL holds the writer lock. The record is written as line files; an
 * older `pal-record.json` is removed with the first write.
 */
export async function updateProjectRecord(
  root: string,
  revision: string | null,
  revalidate: (current: Readonly<ProjectRecord>) => Promise<ProjectRecord>,
): Promise<void> {
  const release = acquireLocalStateLock(join(root, ".pal", "project-record"), "Project record");
  try {
    const layout = recordLayout(root);
    const before = readRecordAt(root, layout);
    if (before.read.revision !== revision) throw new Error("PAL or its record changed since this preview: run pal-cli approve <scope> again and show the human the new wording.");
    // Facts core's own readers made are re-read once, as they are written in the record's version.
    const rebased = rebaseRecord(root, before.read.record);
    const updated = parseRecord(await revalidate(rebased.record));
    const after = readRecordAt(root, layout);
    if (after.read.revision !== revision) {
      throw new Error("PAL or its record changed since this preview: run pal-cli approve <scope> again and show the human the new wording.");
    }
    // Nothing changed (a status that only re-checked): the files stay as they are, their times included.
    writeFiles(root, layout, recordTexts(updated, layout, rebased.done), after.files);
    if (after.legacy) unlinkSync(join(root, LEGACY));
    if (before.read.record.olderReaders?.size && rebased.done) reread = { root: resolve(root), count: rebased.count };
  } finally {
    release();
  }
}

function updateSection(
  root: string,
  revision: string | null,
  section: "agreements" | "evidence" | "wordingAssessments",
  revalidate: (current: readonly AgreementEntry[]) => Promise<AgreementEntry[]>,
): Promise<void> {
  return updateProjectRecord(root, revision, async (current) => ({
    ...current,
    [section]: await revalidate(current[section] ?? []),
  }));
}

export function updateAgreements(
  root: string,
  revision: string | null,
  revalidate: (current: readonly AgreementEntry[]) => Promise<AgreementEntry[]>,
): Promise<void> {
  return updateSection(root, revision, "agreements", revalidate);
}

export function updateCodeEvidence(
  root: string,
  revision: string | null,
  revalidate: (current: readonly AgreementEntry[]) => Promise<AgreementEntry[]>,
): Promise<void> {
  return updateSection(root, revision, "evidence", revalidate);
}

export function updateWordingAssessments(root: string, revision: string | null,
  revalidate: (current: readonly AgreementEntry[]) => Promise<AgreementEntry[]>): Promise<void> {
  return updateSection(root, revision, "wordingAssessments", revalidate);
}

/** The record's lines, by the file each belongs in. A check against words that are now agreed is dropped. */
export function recordTexts(record: ProjectRecord, layout: RecordLayout, versioned = true): Map<string, string> {
  const agreed = new Set(record.agreements.flatMap((entry) => [againstOf(entry.digest), ...(entry.full ? [fingerprint(entry.full)] : [])]));
  const evidence = record.evidence.map((entry) => entry.against && agreed.has(entry.against) ? (({ against: _against, ...rest }) => rest)(entry) : entry);
  // A rule's entries go beside the PAL file that states it; a function's beside the PAL of the code it belongs to.
  const palOf = new Map<string, string>();
  for (const { key } of record.agreements) {
    try { const [, file, , slug] = JSON.parse(key) as unknown[]; if (typeof slug === "string" && typeof file === "string") palOf.set(slug, folderOf(file)); } catch { /* a plain key */ }
  }
  const place = (section: Section, entry: AgreementEntry): string => {
    if (section === "agreements") {
      try { const file = (JSON.parse(entry.key) as unknown[])[1]; if (typeof file === "string" && file.endsWith(".pal")) return folderOf(file); } catch { /* a plain key */ }
      return layout.home;
    }
    const key = entry.key.replace(/^refer:/, "");
    const rule = /^(?:intent|proof|routine):(.+)$/.exec(key)?.[1];
    if (rule && palOf.has(rule)) return palOf.get(rule)!;
    const file = fileOfKey(key) ?? firstFile(entry.wording);
    return (file && layout.folderOfSource(file)) ?? layout.home;
  };
  const lines = new Map<string, string[]>();
  const dirs = new Map<string, string | null>();
  const add = (section: Section, entries: readonly AgreementEntry[] | undefined) => {
    for (const entry of entries ?? []) {
      const folder = place(section, entry);
      const path = `${folder}/${RECORD_NAME}`.replace(/^\//, "");
      const list = lines.get(path) ?? [];
      const dir = layout.sourceDirOf(folder);
      dirs.set(path, dir);
      list.push(encodeLine(section, entry, short, folderContext(dir)));
      lines.set(path, list);
    }
  };
  add("agreements", record.agreements);
  add("evidence", evidence);
  add("wordingAssessments", record.wordingAssessments);
  add("changeAssessments", record.changeAssessments);
  return fileTexts(lines, dirs, versioned ? RECORD_VERSION : undefined);
}

/** All of the record's lines as one text, its files in order: for measuring and tests. */
export function recordText(record: ProjectRecord, layout?: RecordLayout): string {
  const texts = recordTexts(record, layout ?? { roots: ["pal"], home: "pal", folderOfSource: () => null, sourceDirOf: () => null });
  return [...texts].map(([path, text]) => `## ${path}\n${text}`).join("");
}

const folderOf = (file: string): string => { const at = file.lastIndexOf("/"); return at < 0 ? "" : file.slice(0, at); };
/** The source file a code entry's key names: `stage:<file>#<id>`, `routines:<file>`, `["impact", <file>, <id>]`. */
function fileOfKey(key: string): string | undefined {
  const parts = impactParts(key);
  if (parts) return parts.file;
  const match = /^(?:stage|routines|anchor):([^#&]+)/.exec(key);
  return match?.[1];
}
function firstFile(wording: string): string | undefined {
  try {
    const facts = JSON.parse(wording) as { file?: unknown; ranges?: { file?: unknown }[] };
    const file = typeof facts.file === "string" ? facts.file : facts.ranges?.[0]?.file;
    return typeof file === "string" ? file : undefined;
  } catch { return undefined; }
}
