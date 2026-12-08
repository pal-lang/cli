import { createHash } from "node:crypto";
import { units } from "../engine/units.js";
import type { Mapping } from "../engine/mapping.js";
import { agreementEntry, checkedAgainst, readProjectRecord, reducedWording, updateProjectRecord, type AgreementEntry } from "./project-record.js";

export function decisionEntries(mapping: Mapping): AgreementEntry[] {
  const sources = new Map(mapping.workspace.files.map(({ path, source }) => [path, source]));
  const texts = new Map<string, string>();
  for (const { intent } of mapping.intents.intents) if (!texts.has(intent.slug)) texts.set(intent.slug, intent.text);
  return mapping.intents.intents.map(({ file, block, intent, reasons }) => {
    const key = JSON.stringify([sources.get(file) ?? null, file, block, intent.slug]);
    const wording = JSON.stringify({
      text: intent.text,
      prove: intent.prove,
      count: intent.count,
      target: intent.target?.text ?? null,
      attachment: intent.attachment,
      cases: intent.cases.map(({ name, text }) => ({ name, text })),
      // A rule's reasons, each with its rule's words now: rewording a reason changes this rule's wording, so the human
      // is asked whether it still holds. Only the reasons' own words, not theirs above: each link is agreed once.
      // Absent when it names none, so a rule without reasons keeps its fingerprint.
      ...(reasons.length ? { reasons: reasons.map((slug) => ({ slug, text: texts.get(slug) ?? null })) } : {}),
    }, null, 2);
    return agreementEntry(key, wording);
  });
}

/** Structural changes are inspection candidates. Their significance is a judgment. */
export function structureEntries(mapping: Mapping): AgreementEntry[] {
  return mapping.workspace.files.flatMap(({ path, source, parse }) =>
    units(parse).flatMap(({ name, lines }) => {
      const code = lines.filter(({ line }) => parse.layout[line - 1]?.role === "code");
      return code.length ? [agreementEntry(JSON.stringify([source, path, name, null]), code.map(({ text }) => text).join("\n"))] : [];
    }));
}

export interface DecisionChange {
  key: string;
  before: AgreementEntry | null;
  after: AgreementEntry | null;
}

export function changedDecisions(
  current: readonly AgreementEntry[],
  agreed: readonly AgreementEntry[],
): DecisionChange[] {
  const previous = new Map(agreed.map((entry) => [entry.key, entry]));
  const working = new Map(current.map((entry) => [entry.key, entry]));
  const keys = [...new Set([...previous.keys(), ...working.keys()])].sort();
  return keys.flatMap((key) => {
    const before = previous.get(key) ?? null;
    const after = working.get(key) ?? null;
    return before?.digest === after?.digest ? [] : [{ key, before, after }];
  });
}

export function agreementSnapshot(
  revision: string | null,
  scope: readonly string[],
  changes: readonly DecisionChange[],
): string {
  const semantic = (entry: AgreementEntry | null) => {
    if (!entry) return null;
    const { locations: _locations, ...rest } = entry;
    return rest;
  };
  const contents = changes.map(({ key, before, after }) => ({ key, before: semantic(before), after: semantic(after) }));
  return createHash("sha256").update(JSON.stringify([revision, scope, contents])).digest("hex");
}

export function applyAgreement(
  agreed: readonly AgreementEntry[],
  changes: readonly DecisionChange[],
): AgreementEntry[] {
  const entries = new Map(agreed.map((entry) => [entry.key, entry]));
  for (const { key, after } of changes) {
    if (after) entries.set(key, after);
    else entries.delete(key);
  }
  return [...entries.values()];
}

/** Restrict an agreement to the exact ordered changes shown in its prepared view. */
export function selectDecisionChanges(
  changes: readonly DecisionChange[],
  keys: readonly string[],
): DecisionChange[] {
  if (!keys.length || new Set(keys).size !== keys.length) {
    throw new Error("Prepare agreement with a nonempty selection of distinct intents.");
  }
  const available = new Map(changes.map((change) => [change.key, change]));
  return keys.map((key) => {
    const change = available.get(key);
    if (!change) throw new Error("A selected intent changed. Prepare a fresh agreement view.");
    return change;
  });
}


export interface PreparedAgreement {
  revision: string | null;
  scope: readonly string[];
  keys: string[];
  snapshot: string;
  changes: DecisionChange[];
}

type ReadScopedDecisions = (agreed: readonly AgreementEntry[]) => Promise<{
  scope: readonly string[];
  changes: DecisionChange[];
  linked?: readonly [string, string][];
}>;

export async function prepareAgreement(
  root: string,
  read: ReadScopedDecisions,
  selection?: readonly string[],
): Promise<PreparedAgreement> {
  const { record } = readProjectRecord(root);
  // A preview is bound to the recorded decisions, not the whole record: closing code review in between keeps it valid.
  const revision = decisionRevision(record.agreements);
  const view = await read(record.agreements);
  const selected = selection && new Set(selection);
  if (selected && selected.size !== selection!.length) throw new Error("Prepare agreement with distinct intents.");
  if (selected) for (const [before, after] of view.linked ?? []) {
    if (selected.has(before) || selected.has(after)) {
      selected.add(before);
      selected.add(after);
    }
  }
  const changes = selected ? selectDecisionChanges(view.changes, [...selected]) : view.changes;
  const keys = changes.map(({ key }) => key);
  return { revision, scope: view.scope, keys, changes, snapshot: agreementSnapshot(revision, view.scope, changes) };
}

/**
 * Record the prepared agreement. `baseline` names code evidence the same atomic write closes, from the fresh view;
 * returns how many items it closed.
 */
export async function recordAgreement<V extends Awaited<ReturnType<ReadScopedDecisions>>>(
  root: string,
  prepared: PreparedAgreement,
  read: (agreed: readonly AgreementEntry[]) => Promise<V>,
  baseline?: (view: V, changes: DecisionChange[], evidence: readonly AgreementEntry[], agreements: readonly AgreementEntry[]) => DecisionChange[],
  seeds?: (view: V, evidence: readonly AgreementEntry[]) => DecisionChange[],
): Promise<number> {
  let closed = 0;
  await updateProjectRecord(root, readProjectRecord(root).revision, async (record) => {
    if (decisionRevision(record.agreements) !== prepared.revision) {
      // Recorded already, through another preview of the same words: nothing is left to agree.
      const agreed = new Map(record.agreements.map(({ key, digest }) => [key, digest]));
      if (prepared.changes.every(({ key, after }) => after ? agreed.get(key) === after.digest : !agreed.has(key))) {
        throw new Error("Already agreed: these exact words are recorded (another preview recorded them). Nothing to do.");
      }
      throw new Error("The agreed intents changed since this preview: run pal-cli approve <scope> again and show the human the new wording.");
    }
    const view = await read(record.agreements);
    const changes = selectDecisionChanges(view.changes, prepared.keys);
    if (agreementSnapshot(prepared.revision, view.scope, changes) !== prepared.snapshot) {
      throw new Error("The selected wording or scope changed. Prepare a fresh agreement view.");
    }
    // A reworded rule: agreeing new words does not show the code already does them. Its code and tests are
    // reviewed again (their last assessment is dropped), never closed as existing behavior by this approval.
    const reworded = rewordedSlugs(changes);
    const slugsOf = (entry: AgreementEntry | null) => entry ? ((JSON.parse(entry.wording) as { slugs?: string[] }).slugs ?? []) : [];
    const evidence = (baseline?.(view, changes, record.evidence, record.agreements) ?? [])
      .filter(({ before, after }) => !slugsOf(after ?? before).some((slug) => reworded.has(slug)));
    closed = evidence.length;
    // Code already checked against these exact words (while the wording waited) stays reviewed.
    const slugOfKey = (key: string) => { try { return (JSON.parse(key) as unknown[])[3] as string; } catch { return undefined; } };
    const newWording = new Map(changes.flatMap(({ key, after }) => after && slugOfKey(key) ? [[slugOfKey(key)!, after.full ?? after.digest] as const] : []));
    const reopened = record.evidence.filter((entry) => !entry.key.startsWith("routine:") && !entry.key.startsWith("routines:") &&
      slugsOf(entry).some((slug) => reworded.has(slug) && !checkedAgainst(entry, newWording.get(slug))))
      .map((entry) => ({ key: entry.key, before: entry, after: null }));
    const closedEvidence = applyAgreement(applyAgreement(record.evidence, reopened), evidence);
    return { ...record, agreements: applyAgreement(record.agreements, changes),
      evidence: applyAgreement(closedEvidence, seeds?.(view, closedEvidence) ?? []) };
  });
  return closed;
}

/** The identity of the recorded agreements alone. */
export function decisionRevision(agreements: readonly AgreementEntry[]): string {
  return createHash("sha256").update(JSON.stringify(agreements.map(({ key, digest }) => [key, digest]))).digest("hex");
}

/** Slugs whose agreed rule text changed in these decisions (not only a case or a placement). */
export function rewordedSlugs(changes: readonly DecisionChange[]): Set<string> {
  return new Set(changes.flatMap(({ key, before, after }) => {
    if (!before || !after) return [];
    try {
      const [was, now] = [before, after].map((entry) => JSON.parse(reducedWording(entry.wording)) as { text?: string });
      return was!.text !== now!.text ? [(JSON.parse(key) as unknown[])[3] as string] : [];
    } catch { return []; }
  }));
}

/**
 * What changed in a rule's reasons between two wordings: a reason whose own words changed, one added, one dropped.
 * `null` when nothing in its reasons changed.
 */
export function reasonChanges(before: AgreementEntry | null, after: AgreementEntry | null): { reworded: string[]; added: string[]; dropped: string[] } | null {
  if (!before || !after) return null;
  try {
    const [was, now] = [before, after].map((entry) => (JSON.parse(reducedWording(entry.wording)) as { reasons?: { slug: string; text: string | null }[] }).reasons ?? []);
    const old = new Map(was!.map(({ slug, text }) => [slug, text]));
    const added = now!.filter(({ slug }) => !old.has(slug)).map(({ slug }) => slug);
    const dropped = was!.filter(({ slug }) => !now!.some((item) => item.slug === slug)).map(({ slug }) => slug);
    const reworded = now!.filter(({ slug, text }) => old.has(slug) && old.get(slug) !== text).map(({ slug }) => slug);
    return reworded.length || added.length || dropped.length ? { reworded, added, dropped } : null;
  } catch { return null; }
}

/** `[a], which it serves, was reworded; now serves [b]`, or `null` when what it serves did not change. */
export function reasonChangeText(before: AgreementEntry | null, after: AgreementEntry | null): string | null {
  const change = reasonChanges(before, after);
  if (!change) return null;
  const list = (slugs: string[]) => slugs.map((slug) => `[${slug}]`).join(", ");
  return [
    ...(change.reworded.length ? [`${list(change.reworded)}, which it serves, ${change.reworded.length === 1 ? "was" : "were"} reworded`] : []),
    ...(change.added.length ? [`now serves ${list(change.added)}`] : []),
    ...(change.dropped.length ? [`no longer serves ${list(change.dropped)}`] : []),
  ].join("; ");
}

/** What of a rule waits for the human's yes: the rule itself (new or reworded), or only some of its cases. */
export interface WaitingPart { rule: "new" | "changed" | null; cases: string[]; /** Of `cases`, those added (the rest are reworded). */ added?: string[] }

/**
 * Per rule, what is not agreed yet, read from the record: the rule's words (new or changed), or, when its words are
 * agreed, the cases added or reworded since (docs workflow/reading: agreement is said at the level it applies).
 */
export function waitingParts(mapping: Mapping, root: string, recorded?: readonly AgreementEntry[]): Map<string, WaitingPart> {
  const out = new Map<string, WaitingPart>();
  let agreed: Map<string, AgreementEntry>;
  // `recorded`: the record's agreements, when the caller has read the record already.
  try { agreed = new Map((recorded ?? readProjectRecord(root).record.agreements).map((one) => [one.key, one])); } catch { return out; }
  type Stored = { text?: string; cases?: { name: string; text: string }[] };
  const read = (wording: string): Stored | null => { try { return JSON.parse(reducedWording(wording)) as Stored; } catch { return null; } };
  for (const entry of decisionEntries(mapping)) {
    const slug = (JSON.parse(entry.key) as unknown[])[3] as string;
    const before = agreed.get(entry.key);
    if (before === undefined) { out.set(slug, { rule: "new", cases: [] }); continue; }
    if (before.digest === entry.digest) continue;
    const [was, now] = [read(before.wording), read(entry.wording)];
    if (!was || !now || was.text !== now.text) { out.set(slug, { rule: "changed", cases: [] }); continue; }
    const old = new Map((was.cases ?? []).map(({ name, text }) => [name, text]));
    const cases = (now.cases ?? []).filter(({ name, text }) => old.get(name) !== text).map(({ name }) => name);
    out.set(slug, cases.length ? { rule: null, cases, added: cases.filter((name) => !old.has(name)) } : { rule: "changed", cases: [] });
  }
  return out;
}

/** The state words for what waits: `proposed`, or `1 case not agreed yet` when the rule's words are agreed. */
export function waitingWords(part: WaitingPart | undefined): string | null {
  if (!part) return null;
  return part.rule ? "proposed" : `${part.cases.length} ${part.cases.length === 1 ? "case" : "cases"} not agreed yet`;
}
