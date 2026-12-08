import { GLOSSARY_WARNINGS, SLOT_CODES } from "../model/codes.js";
import { hasAlarm } from "../language/notes.js";
import { GLANCE_ORDER, glanceKey, glanceLines, type GlanceRule, glanceRules, glanceSummary } from "./decisions-glance.js";
import { askProblem, asks, type FilingAsk, filedBy, filedWords, filesAnything, filingFields, filingOf, ownSlots, servesAnything, storyCounts, whyFiled } from "../engine/filing.js";
import { reasonsAbove, rulesUnder, type ReasonLink } from "../engine/reasons.js";
import { format } from "../parser/format.js";
import { decisionWordLines, doubtLines, ruleNoteLines } from "./doubts.js";
import { searchNotes } from "../engine/notes.js";
import { markedWhereUsed } from "../engine/context.js";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { MAP_FILE, OLD_MAP_FILE } from "../engine/workspace.js";
import { hubStatusLine } from "../hub/status-line.js";
import { CONFIG_FILE } from "../config/config.js";
import { excludedBy } from "../config/files.js";
import { recordFiles, recordLayout, RECORD_NAME } from "./record-lines.js";
import { dependents, dependentsAt, impactSpans, type Dependent } from "../engine/dependency-impact.js";
import { draftPal, endOf } from "../engine/draft.js";
import { unboundHandlers } from "./template-handlers.js";
import type { Attachment, Intent } from "../parser/ast.js";
import { repoFile, symbolId } from "../engine/ids.js";
import { testsReaching } from "../engine/test-reach.js";
import { enclosingSymbol, isNewRuleMarker, lastLine, type MappedIntent } from "../engine/intents.js";
import { entryPoints } from "../engine/entry-points.js";
import { missedRefusalLine, missedRefusals } from "../engine/marker-misses.js";
import { refusalsOf, sourceRefusalKinds } from "../engine/refusals.js";
import { REFUSAL_KIND_WORDS } from "../cli/survey-words.js";
import { resolveTarget, type Target } from "../engine/targets.js";
import { coveredBy } from "../engine/covers.js";
import { clearReviewView, coveringReviewView, readReviewView, saveReviewView } from "./review-view.js";
import { closableBy, compactWorklistReport, implementationSummary, openItemsLine, reportAction, worklistLines, worklistReport, type FindingRoot, type Finding } from "./worklist-report.js";
import { shellWord } from "../cli/reporting.js";
import { gitDiff } from "./git-pointer.js";
import { reviewSelections } from "./review-selection.js";
import { type ChangeGroup, mappedChanges, savedFingerprint } from "./change-groups.js";
import { staleInstructionSection } from "../cli/init.js";
import { type CommandOptions, loadMapping, ProjectionDiagnostics } from "../cli/load.js";
import { type CommandResult, count, diagnosticLine, isBlocking, REPRESENTATIVE, stopped } from "../cli/output.js";
import { withRefs } from "../cli/status.js";
import { mappedLine, scanCoverage } from "../cli/coverage.js";
import { copiedTags, diagnosticKind, diagnosticRepair, type Located, secondCopy } from "../cli/diagnostic-block.js";
import { placeLines, placeSplits, type Split, testPlace } from "./test-place.js";
import { stateLines } from "./approve.js";
import { implementationWorklist } from "../engine/worklist.js";
import { proofEvidence } from "../engine/proof-results.js";
import { fingerprints } from "../engine/tripwire.js";
import { unmarkedSiblings } from "../engine/unmarked-siblings.js";
import { statusOf } from "../engine/status.js";
import { agreementSnapshot, applyAgreement, changedDecisions, decisionEntries, reasonChangeText, reasonChanges, rewordedSlugs, selectDecisionChanges, type DecisionChange, waitingParts, waitingWords } from "./agreement.js";
import { scopedImpacts, workflowIntentSlugs } from "./decisions.js";
import { carryRoutineRenames, mergeRenames, pathsFor, projectAgreementChanges, recordRenames } from "./evidence.js";
import { adoptionBaseline, closeCodeEvidence, codeEvidence, goneHelpers, helperItems, helperLines, recordSeeds, ruleCode, rulesReading, sameHelperCode } from "./portable-evidence.js";
import { joinConditions, conditionParts, factDiff, factHash, helperFacts, lineConditions, mappingFacts, readCondition, statedValues, lineValues, pairHash, routinesOf, spanOf, distinctive, type ReducedRoutines } from "./code-facts.js";
import { againstOf, agreedValues, agreementEntry, rebaseRecord, changeReceipt, checkedAgainst, fingerprintedConds, helperCode, helperFactsOf, helperKey, helperWording, impactParts, isFingerprint, hasLegacyRecord, readProjectRecord, recordExists, reducedWording, shortHash, updateCodeEvidence, valueHash, wasStated, updateProjectRecord, updateWordingAssessments, type AgreementEntry, type HelperFacts } from "./project-record.js";
import { count as countWork } from "../engine/timing.js";
import { layout, VERBATIM, words, words as quoted } from "../cli/render.js";
import { derived } from "../engine/derived.js";
import { literalsOn, numbersOn } from "../language/literals.js";
import { holdsName, namesIn, namesOf } from "../language/names.js";
import { bindingsAt, callsAtLine, conditionsOn, headerEnd, lineOf } from "../engine/line-facts.js";
import { codeLikeWords, plainNumbers, wordNumbers } from "./wording-values.js";

type CodeFacts = { slugs?: string[]; ranges?: { file: string; hash: string; text?: string }[]; path?: { file: string; caller?: string }[]; file?: string; pal?: string };

function publicEvidence(entry: AgreementEntry | null) {
  if (!entry) return null;
  const { slugs, ranges, file } = JSON.parse(entry.wording) as CodeFacts;
  return { key: entry.key, digest: entry.digest, slugs: slugs ?? [],
    paths: [...new Set([...(file ? [file] : []), ...(ranges ?? []).map((range) => range.file)])] };
}

/** Code last reviewed for a rule since reworded: the diff's baseline, though the item is open again. */
let rewordedBaseline = new Map<string, AgreementEntry>();

/** What a span review says when its code changed: the record has no copy, the project's history has. */
// Where the project has Git, review adds the command that shows the change (git-pointer.ts); PAL never runs it.
const EARLIER = "The record keeps fingerprints, not code.";

function evidenceChanges(change: DecisionChange): EvidenceView {
  const earlier = !change.before ? rewordedBaseline.get(change.key) : undefined;
  if (!earlier) return evidenceDiff(change);
  const shown = evidenceDiff({ ...change, before: earlier });
  return { ...shown, reason: `The intent was reworded: check this code against the new words. ${shown.same ? "Its code is unchanged since its last review" : `Its code also changed since its last review. ${EARLIER}`}` };
}


/** Where a current span entry's code is: `app/items.py:57-59`, up to three places. */
function placesOf(entry: AgreementEntry | null | undefined, only?: ReadonlySet<number>): string {
  if (!entry) return "";
  try {
    const ranges = (JSON.parse(entry.wording) as CodeFacts).ranges ?? [];
    const places = ranges.flatMap((range, index) => {
      const at = only && !only.has(index) ? undefined : entry.locations?.[index];
      return at ? [`${range.file}:${at.start}${at.end > at.start ? `-${at.end}` : ""}`] : [];
    });
    const unique = [...new Set(places)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return unique.length > 3 ? `${unique.slice(0, 3).join(", ")}, ...` : unique.join(", ");
  } catch { return ""; }
}

/**
 * The indexes of a span's current ranges whose fingerprint the record does not hold, when some others it does: the
 * ranges an edit touched. Undefined when all or none changed (or the facts do not say), so every range is named.
 */
function changedRanges(row: DecisionChange): ReadonlySet<number> | undefined {
  if (!row.before || !row.after) return undefined;
  try {
    const was = new Set((spanOf(row.before).ranges ?? []).map(({ hash }) => shortHash(hash)));
    const now = (JSON.parse(row.after.wording) as CodeFacts).ranges ?? [];
    const changed = new Set(now.flatMap((range, index) => was.has(shortHash(range.hash)) ? [] : [index]));
    return changed.size && changed.size < now.length ? changed : undefined;
  } catch { return undefined; }
}

/**
 * A code item's baseline. The record keeps fingerprints of the code it checked, never its text: an item says that
 * its code changed since it was last checked and where it is now, and Git holds the earlier text. `same` when its
 * lines are the same, other rules' marker lines left out (only moved, or another rule's marker written beside it).
 */
type EvidenceView = { baseline: "assessed" | "initial" | "unavailable"; reason: string; same?: boolean };

function evidenceDiff(change: DecisionChange): EvidenceView {
  if (!change.before) return { baseline: "initial", reason: "No previous code assessment" };
  if (change.key.startsWith('["impact"')) {
    // A helper is recorded once, as a fingerprint of its code; which rules reach it, and how, is traced live.
    if (!change.after) return { baseline: "assessed", reason: "The helper no longer reaches code this intent governs: check that the intent still holds without it" };
    // An unchanged helper is open only for its rule's new wording.
    if (sameHelperCode(change.before, change.after)) return { baseline: "assessed", reason: "Helper code unchanged since its last assessment; the wording of the intent it serves changed: check that the helper still serves it" };
    if (readsValue(change.after)) return { baseline: "unavailable", reason: "A value the intent's code reads changed since its last assessment. The record keeps only a hash of it, so read its definition as it is now" };
    return { baseline: "unavailable", reason: "Helper code changed since its last assessment. The record keeps only a hash of dependency code, so read the helper as it is now" };
  }
  // A file's routine list keeps names, not code: a new routine is read as it is.
  if (change.key.startsWith("routines:")) return { baseline: "unavailable", reason: "A routine list keeps no code: read the routine at its location" };
  if (!change.after) return { baseline: "assessed", reason: "Its code is gone since it was last checked", same: false };
  const [was, now] = [spanOf(change.before), spanOf(change.after)];
  const same = was.code !== undefined && now.code !== undefined ? was.code === now.code : was.hash === now.hash;
  return { baseline: "assessed", same, reason: same ? "Source content unchanged" : `Changed since it was last checked. ${EARLIER}` };
}



function evidenceLines(evidence: EvidenceView): string[] {
  return [evidence.reason];
}


/** A bare word read as a code name (`playlist` → a variable in one file): say which, and how to search the rules' wording instead. */
function bareWordNotes(mapping: Parameters<typeof resolveTarget>[0], inputs: readonly string[], command: "decisions" | "status"): string[] {
  // A word that is one name as a language of the project writes one (its plugin's `identifier`).
  const adapters = new Set([...mapping.catalog.values()].map((file) => mapping.index.adapterFor(file.path)));
  return inputs.filter((input) => [...adapters].some((adapter) => namesOf(adapter).name.test(input))).flatMap((input) => {
    const found = resolveTarget(mapping, input);
    if (!("kind" in found) || found.kind !== "symbol") return [];
    return [`\`${input}\` is read as the code name ${found.path}::${found.symbol.id.split("#")[0]} (${found.symbol.kind}, line ${found.symbol.range.start.line}), not a search word.`,
      `  ${command === "decisions" ? "The intents' wording, searched" : "The intents that name it"}: pal-cli decisions --match ${shellWord(input)}`, ...(command === "status" ? [`  This file alone: pal-cli status ${shellWord(found.path)}`] : [])];
  });
}

/** What a recorded wording reads as: PAL keeps its fingerprint, the project's history keeps its words. */
export const AGREED_EARLIER = "the words agreed earlier (the record keeps their fingerprint, not their text; Git holds it)";

/** A decision's words and their parts, one per line; `quoted` for the text output, where agreed words are in “…”. */
export function wordingLines(entry: Pick<AgreementEntry, "wording"> | null, fallback: string, continuation: string, reasons = true, quoted = false): string {
  const said = (text: string) => quoted ? words(text) : text;
  if (!entry) return fallback;
  let decision: {
    text: string; prove: boolean; count: Intent["count"]; target: string | null;
    attachment: Attachment; cases: { name: string; text: string }[]; reasons?: { slug: string; text: string | null }[];
  };
  // The record keeps no agreed words, only their fingerprint: say so, and where the earlier words are.
  if (isFingerprint(entry.wording)) return AGREED_EARLIER;
  try { decision = JSON.parse(entry.wording); }
  catch { return entry.wording; }
  if (!decision?.attachment || !Array.isArray(decision.cases)) return entry.wording;
  if (isFingerprint(decision.text)) return AGREED_EARLIER;
  const attachment = decision.attachment;
  const appliesTo = attachment.kind === "item" ? "Next item" :
    attachment.kind === "stage_line" ? (attachment.first === attachment.last ? `flow stage ${attachment.first + 1}` : `flow stages ${attachment.first + 1}–${attachment.last + 1}`) :
    attachment.kind === "target" ? attachment.target : null;
  return [
    said(decision.text),
    ...(decision.prove ? ["Proof required"] : []),
    ...(decision.count !== null ? [`Count: ${decision.count.min}–${decision.count.max ?? "unbounded"}`] : []),
    ...(decision.target ? [`Target: ${decision.target}`] : []),
    ...(appliesTo ? [`Applies to: ${appliesTo}`] : []),
    ...(reasons ? decision.reasons ?? [] : []).map(({ slug, text }) => `Serves [${slug}]${quoted ? " " : " · "}${text === null ? "(no such intent)" : isFingerprint(text) ? "(its words as agreed earlier)" : said(text)}`),
    ...decision.cases.map(({ name, text }) => `Case [${name}]${quoted ? " " : " · "}${said(text)}`),
  ].join(`\n${continuation}`);
}

type LiveRoutines = { file: string; routines: string[]; slugs: string[]; uses?: Record<string, string[]>; holds?: Record<string, string[]>; calledBy?: Record<string, string[]> };

/**
 * A file's routine list as last checked (hashes of routine ids and of `id\0slug` pairs) against now (names): the
 * current names are looked up, so a new routine, a dropped marker or a lost use is still named.
 */
function routineLists(change: DecisionChange): { was: ReducedRoutines; now: LiveRoutines; known: (id: string) => boolean;
  had: (field: "uses" | "holds" | "calledBy", id: string, slug: string) => boolean; removed: number; slugs: string[] } {
  const was = routinesOf(change.before!);
  const now = JSON.parse(change.after!.wording) as LiveRoutines;
  const ids = new Set(was.routines);
  const pairs = { uses: new Set(was.uses ?? []), holds: new Set(was.holds ?? []), calledBy: new Set(was.calledBy ?? []) };
  const known = (id: string) => ids.has(factHash(id));
  return { was, now, known, had: (field, id, slug) => pairs[field].has(pairHash(id, slug)),
    removed: was.routines.length - now.routines.filter(known).length, slugs: [...new Set([...was.slugs, ...now.slugs])] };
}

function facts(change: DecisionChange): CodeFacts[] {
  const all = [change.before, change.after].flatMap((entry) => entry ? [JSON.parse(entry.wording) as CodeFacts] : []);
  if (!change.key.startsWith("routines:") || all.length < 2) return all;
  // A file's routine list: the rules of the routines added, lost or changed in what they use, not every rule of the file.
  try {
    const { now, known, had, slugs: all_slugs } = routineLists(change);
    const usedBefore = (id: string) => all_slugs.filter((slug) => had("uses", id, slug));
    const ids = new Set([...now.routines.filter((id) => !known(id)),
      ...now.routines.filter((id) => JSON.stringify([...now.uses?.[id] ?? []].sort()) !== JSON.stringify(usedBefore(id).sort()))]);
    // A routine that only dropped a rule's marker: that rule, not every rule of the file.
    const marked = now.routines.filter((id) => known(id) && !ids.has(id))
      .flatMap((id) => all_slugs.filter((slug) => had("holds", id, slug) && !(now.holds?.[id] ?? []).includes(slug)));
    // A new helper that code marked elsewhere calls (an inherited check): the rules of its callers, not the file's.
    const callers = [...new Set([...ids].filter((id) => !known(id) && !(now.uses?.[id] ?? []).length && !(now.holds?.[id] ?? []).length)
      .flatMap((id) => now.calledBy?.[id] ?? []))];
    const slugs = new Set([...[...ids].flatMap((id) => [...now.uses?.[id] ?? [], ...usedBefore(id)]), ...marked]);
    // Only where nothing else names the rules: otherwise the row would fall back to every rule of the file.
    if (!slugs.size) return callers.length ? all.map((fact) => ({ ...fact, slugs: callers })) : all;
    return all.map((fact) => ({ ...fact, slugs: (fact.slugs ?? []).filter((slug) => slugs.has(slug)) }));
  } catch { return all; }
}

export async function portableProjection(inputs: readonly string[], options: CommandOptions, accepted?: readonly AgreementEntry[]) {
  const loaded = await loadMapping(options);
  if ("errors" in loaded) throw new ProjectionDiagnostics(loaded.errors);
  const { mapping } = loaded;
  const read = readProjectRecord(options.root);
  const { revision } = read;
  // Facts an older pal-cli's readers made are read again with this one's (written so by the next status).
  const record = rebaseRecord(options.root, read.record, false).record;
  const readersUpgrade = (read.record.olderReaders?.size ?? 0) > 0;
  const changed = inputs.includes("changed");
  if (changed && inputs.length !== 1) throw new Error("Use changed on its own, or use ./changed for a path.");
  const prior = accepted ?? record.evidence;
  const prints = fingerprints(mapping);
  const current = codeEvidence(mapping, prints);
  const agreements = carryRoutineRenames(mapping, record.agreements);
  const agreedWording = new Map(agreements.map(({ key, digest }) => [key, digest]));
  const decisions = decisionEntries(mapping);
  const pendingSlugs = new Set(decisions.filter(({ key, digest }) => agreedWording.get(key) !== digest)
    .map(({ key }) => (JSON.parse(key) as unknown[])[3] as string));
  // The wording each rule has now; a reworded agreed rule's code counts as reviewed only against these words.
  const wordingDigest = new Map(decisions.map(({ key, digest, full }) => [(JSON.parse(key) as unknown[])[3] as string, full ?? digest]));
  const reworded = rewordedSlugs(changedDecisions(decisions, agreements).filter(({ before, after }) => before && after));
  const slugsOfEntry = (entry: AgreementEntry) => { try { return (JSON.parse(entry.wording) as { slugs?: string[] }).slugs ?? []; } catch { return []; } };
  const upgrade = record.evidence.length > 0 && record.impactScope !== "own-routines";
  /**
   * The open code items against these recorded entries: the record as it is, or as one resolve would leave it
   * (`closesTogether`), read by the same steps.
   */
  const openAgainst = (prior: readonly AgreementEntry[]) => {
    // meta: entries mark record upgrades, not code: never compared, never removed.
    const checked = prior.filter((entry) => !entry.key.startsWith("meta:")).filter((entry) => entry.key.startsWith("routine:") || entry.key.startsWith("routines:") || entry.key.startsWith('["impact"') ||
      !slugsOfEntry(entry).some((slug) => reworded.has(slug) && !checkedAgainst(entry, wordingDigest.get(slug))));
    // A file's routine list opens only when a routine was added (removals and renames show elsewhere).
    const addedRoutine = (change: DecisionChange) => {
      try {
        const { now, known, removed } = routineLists(change);
        // As many routines gone as added: renames (decl_missing and the rename guide cover them), not new code.
        return now.routines.filter((id) => !known(id)).length > removed;
      } catch { return false; }
    };
    // A routine that stopped using code that enforces a rule (`guard(require_csrf)` taken out): the rule may no longer hold there.
    const lostUse = (change: DecisionChange) => {
      try {
        const { now, known, had } = routineLists(change);
        // Only a rule the file still has: a renamed or removed rule is its own item.
        const lost = (field: "uses" | "holds") => now.routines.some((id) => known(id) &&
          now.slugs.some((slug) => had(field, id, slug) && !(now[field]?.[id] ?? []).includes(slug)));
        return lost("uses") || lost("holds");
      } catch { return false; }
    };
    // A helper is recorded once: its entry stands for each rule that reaches it now, settled while its code is as
    // recorded (a reworded rule reads its helpers again). One whose function is gone is an item for its callers' rules.
    const recordedSide = [...helperItems(current, checked, ruleCode(prior.filter((entry) => !entry.key.startsWith("meta:")), checked, agreedSlugsOf(agreements))),
      ...goneHelpers(mapping, checked)];
    const unsettled = changedDecisions(current, recordedSide).filter((change) => !change.key.startsWith("routines:") || (change.before && change.after && (addedRoutine(change) || lostUse(change))))
      .filter(({ key, before, after }) => !key.startsWith("routine:") || (before && after))
      // Routine code whose lines did not change (only moved or split around a new nested function), or a rule's code
      // that only gained another rule's marker: nothing to read.
      .filter((change) => {
        if (!(change.key.startsWith("routine:") || change.key.startsWith("intent:")) || !change.before || !change.after) return true;
        try { return !evidenceChanges(change).same; } catch { return true; }
      });
    // Proof tests without a recorded baseline open only with other review of their intent, so a project that
    // predates this evidence gets no item per intent; the baseline is recorded when that review closes.
    const reviewed = new Set([...pendingSlugs, ...unsettled.filter(({ key }) => !key.startsWith("proof:"))
      .flatMap((change) => facts(change).flatMap(({ slugs }) => slugs ?? []))]);
    // A record from before dependency paths reached a marked routine's whole code: the helpers that wider reach
    // first finds are recorded once, quietly, as existing behavior (then a helper edit or new path opens as usual).
    // ...and again for paths through a name-only call to the only method of that name; and once more when calls
    // in routines nested in a marked routine stopped reaching it: those recorded paths are dropped quietly.
    // A value bound at module level that a rule's code reads, not in the record yet (a record from before such reads
    // were followed, or a value first read now): recorded quietly as it is, so only a later change to it opens an item.
    const recordedHelpers = new Set(checked.flatMap(({ key }) => { const parts = impactParts(key); return parts && !parts.slug ? [key] : []; }));
    const firstValues = unsettled.filter(({ key, before, after }) => {
      const parts = before ? null : impactParts(key);
      return !!parts?.slug && !!after && readsValue(after) && !recordedHelpers.has(helperKey(parts.file, parts.id));
    });
    const upgraded = [...upgrade ? unsettled.filter(({ key, before, after }) => key.startsWith('["impact"') && (!before || !after)) : [],
      ...upgrade ? [] : firstValues];
    const open = unsettled.filter((change) => !upgraded.includes(change))
      .filter(({ key, before }) => before || !key.startsWith("proof:") || reviewed.has(key.slice("proof:".length)));
    return { checked, unsettled, upgraded, open };
  };
  const { checked, unsettled, upgraded, open } = openAgainst(prior);
  // A reworded rule's code is open again, but its diff is still shown against the code last reviewed.
  rewordedBaseline = new Map(prior.filter((entry) => !checked.includes(entry) && !entry.key.startsWith("meta:")).map((entry) => [entry.key, entry]));
  openRows.set(mapping, open);
  // Proof tests no record holds yet and no other review of their intent opens: recorded quietly as they are (status
  // does it, as for routine code), so a later edit to one, a dropped value or assertion, opens an item.
  const quietProofs = unsettled.filter((change) => !change.before && change.after && change.key.startsWith("proof:") && !open.includes(change) &&
    agreedSlugsOf(agreements).has(change.key.slice("proof:".length)));
  const seeds = [...recordSeeds(mapping, prior), ...upgraded, ...quietProofs];
  const edited = new Set(open.filter(({ before, after }) => before && after).map(({ key }) => key));
  const receipts = new Map(record.changeAssessments?.map((entry) => [entry.key, JSON.parse(entry.wording).snapshot as string]));
  const { changes: mapped } = mappedChanges(mapping, edited, new Set(receipts.keys()));
  // Bindings see a rename while a marker still uses the old slug; the record sees it once markers follow.
  const renames = mergeRenames(mapped.flatMap(({ renamed }) => renamed ? [renamed] : []), recordRenames(mapping, agreements));
  const slugOf = (key: string) => (JSON.parse(key) as unknown[])[3] as string;
  // The old slug of a renamed intent reviews the renamed intent, which holds the removal and the addition.
  const renamedTo = new Map<string, string>();
  const effective = inputs.map((operand) => {
    if (!operand.startsWith("!") || mapping.intents.intents.some(({ slug }) => slug === operand.slice(1))) return operand;
    const matching = renames.filter(([before]) => slugOf(before) === operand.slice(1));
    if (matching.length !== 1) return operand;
    renamedTo.set(operand, `!${slugOf(matching[0]![1])}`);
    return `!${slugOf(matching[0]![1])}`;
  });
  const files = ({ ranges = [], path = [], file, pal }: CodeFacts) =>
    [...(file === undefined ? [] : [file]), ...(pal === undefined ? [] : [pal]), ...ranges.map((range) => range.file), ...path.map((hop) => repoFile(mapping, hop.file))];
  const agreement = projectAgreementChanges(mapping, changed ? [] : effective, options, record.agreements,
    [...prior.flatMap(({ wording }) => files(JSON.parse(wording) as CodeFacts)),
      ...mapped.flatMap(({ group }) => [group.previous.pal?.path, group.previous.code?.path].filter((path): path is string => !!path))], renames);
  const { workspace, targets } = agreement.targets;
  const precise = (target: Target): target is Extract<Target, { kind: "line" | "symbol" }> =>
    target.kind === "line" || target.kind === "symbol";
  const overlaps = (target: Target, file: string, start: number, end = start) => {
    if (!precise(target)) return pathsFor(mapping, target, file);
    if (file !== target.path) return false;
    return target.kind === "line" ? start <= target.line && target.line <= end :
      start <= target.symbol.range.end.line && target.symbol.range.start.line <= end;
  };
  const governs = (target: Target, slug: string) => {
    const intent = mapping.intents.intents.find((item) => item.slug === slug);
    return !!intent && (intent.spans.some(({ file, start, end }) => overlaps(target, file, start, end)) ||
      intent.points.some(({ file, marker }) => overlaps(target, file, marker.line)) ||
      intent.cases.some(({ tests }) => tests.some(({ file, line }) => overlaps(target, file, line))));
  };
  const matchingEntry = (entry: AgreementEntry) => {
    if (workspace) return true;
    const fact = JSON.parse(entry.wording) as CodeFacts;
    return targets.some(({ target }) => {
      if (target.kind === "intent") return fact.slugs?.includes(target.slug);
      // The proof tests of a rule that governs the scope's code belong to the scope: they prove that code.
      if (entry.key.startsWith("proof:") && fact.slugs?.some((slug) => governs(target, slug))) return true;
      if (!precise(target)) return files(fact).some((file) => pathsFor(mapping, target, file));
      if (fact.ranges?.some(({ file }, index) => {
        const range = entry.locations?.[index];
        return range && overlaps(target, file, range.start, range.end);
      })) return true;
      if (entry.key.startsWith("[")) {
        const [, file, id] = JSON.parse(entry.key) as [string, string, string];
        const symbol = mapping.catalog.get(file)?.scan.symbols.find((item) => item.id === id);
        return !!symbol && overlaps(target, file, symbol.range.start.line, symbol.range.end.line);
      }
      return !entry.locations && fact.slugs?.some((slug) => governs(target, slug));
    });
  };
  const changes = open.filter(({ before, after }) => [after, before].some((entry) => entry && matchingEntry(entry)));
  if (!workspace && targets.some(({ target }) => precise(target))) {
    const decisionInScope = ({ key }: { key: string }) => {
      const [, file, , slug] = JSON.parse(key) as [unknown, string, string, string];
      return targets.some(({ target }) => precise(target) ? governs(target, slug) :
        target.kind === "intent" ? target.slug === slug : pathsFor(mapping, target, file) ||
          mapping.workspace.files.some(({ path, covers }) => path === file && covers !== null && pathsFor(mapping, target, covers)));
    };
    const relatedKeys = new Set(renames.filter(([before, after]) => decisionInScope({ key: before }) || decisionInScope({ key: after })).flat());
    agreement.changes = agreement.changes.filter((entry) => decisionInScope(entry) || relatedKeys.has(entry.key));
    agreement.standing = agreement.standing.filter((entry) => decisionInScope(entry) || relatedKeys.has(entry.key));
  }
  const status = statusOf(mapping, null, workspace ? null : targets.map(({ target }) => target), { implement: implementationWorklist(mapping), review: [], pal_changes: [] });
  const scope = changed ? ["changed"] : agreement.scope;
  const selectedFacts = changed ? changes.flatMap(facts) :
    [...current.filter(matchingEntry).map(({ wording }) => JSON.parse(wording) as CodeFacts), ...changes.flatMap(facts)];
  const slugs = [...new Set([
    ...selectedFacts.flatMap((fact) => fact.slugs ?? []),
    ...agreement.changes.flatMap(({ after }) => after ? [JSON.parse(after.key)[3] as string] : []),
  ])].filter((slug) => mapping.intents.intents.some((intent) => intent.slug === slug)).sort();
  if (changed) agreement.standing = agreement.standing.filter(({ key }) => slugs.includes(JSON.parse(key)[3]));
  const related = (change: DecisionChange, item: (typeof mapped)[number]) =>
    item.evidenceKeys.includes(change.key) || facts(change).some(({ slugs }) => slugs?.some((slug) => item.slugs.includes(slug)));
  const transitions = mapped.flatMap((item) => {
    if (!item.transition || receipts.get(item.group.id) === item.transition) return [];
    const evidence = open.filter((change) => related(change, item));
    return [{ ...item, snapshot: item.transition, evidence, id: agreementSnapshot(item.transition, [], evidence) }];
  });
  const changeGroups = mapped.filter((item) =>
    !item.transition || receipts.get(item.group.id) !== item.transition ||
      changes.some((change) => related(change, item))).filter(({ group, slugs }) => workspace || targets.some(({ target }) =>
    target.kind === "intent" ? slugs.includes(target.slug) :
      [group.current.pal, group.current.code, group.previous.pal, group.previous.code, ...group.children.flatMap(({ current, previous }) => [current, previous])]
        .some((location) => location && overlaps(target, location.path, location.line)) ||
      (precise(target) && slugs.some((slug) => governs(target, slug)))));
  const allWording = workspace && !changed ? agreement.changes :
    projectAgreementChanges(mapping, [], options, record.agreements, [], [], changed ? [] : effective).changes;
  const selections = reviewSelections([
    ...open.map((change) => ({ kind: "c" as const, digest: reviewId(change) })),
    ...wordingSelections({ agreement: { changes: allWording }, renames }).map(({ id }) => ({ kind: "w" as const, digest: id })),
    ...transitions.map(({ id }) => ({ kind: "r" as const, digest: id })),
  ]);
  const wordingOf = (change: DecisionChange) => {
    const slug = facts(change).flatMap((fact) => fact.slugs ?? [])[0];
    return slug ? wordingDigest.get(slug) : undefined;
  };
  return { changeGroups, transitions, renames, renamedTo, selections, mapping, revision, agreement, scope, changes, seeds, wordingOf, status, slugs, recordedAgreements: agreements, recordedEvidence: record.evidence, wordingAssessments: record.wordingAssessments ?? [], prints, recordUpgrade: upgrade, readersUpgrade,
    // Every open code item of the project, whatever the scope, and how they would stand against other recorded entries.
    open, prior, openAgainst: (entries: readonly AgreementEntry[]) => openAgainst(entries).open };
}

/**
 * Whether an open code item is the human's: a value the rule states changed, the agent referred it, a rule was dropped
 * or a condition it decides with changed (in its code or in a helper it calls), or a proof test was weakened. The
 * report's rule, and the rule `closesTogether` reads again against the record as one resolve leaves it.
 */
function humanTests(view: Pick<Awaited<ReturnType<typeof portableProjection>>, "mapping" | "agreement" | "wordingAssessments">, options: { valueUnrelated?: boolean | undefined }) {
  const { mapping } = view;
  const rowSlugs = (row: DecisionChange) => facts(row).flatMap((fact) => fact.slugs ?? []);
  const rewordedSlugs = new Set(view.agreement.changes.flatMap(({ key }) => [JSON.parse(key)[3] as string]));
  // A proof test that lost assertions while its rule's wording did not change: the proof may have been weakened (to
  // fit new behavior, or emptied to pass). Whether the case is still proved is the human's call, not the agent's.
  // A test left with no assertion at all proves nothing, whatever the wording does: always the human's.
  // ...or one that proves its cases with fewer tests than before (tests deleted, a tag moved onto another test).
  const fewerTests = (row: DecisionChange) => { try {
    const count = (entry: AgreementEntry | null | undefined) => entry ? ((JSON.parse(entry.wording) as CodeFacts).ranges ?? []).length : 0;
    return !!row.before && !!row.after && count(row.after) < count(row.before);
  } catch { return false; } };
  const weakened = (row: DecisionChange) => row.key.startsWith("proof:") &&
    (emptiedTests(mapping, row) > 0 || fewerTests(row) || !!row.before && (!rowSlugs(row).some((slug) => rewordedSlugs.has(slug)) && assertionsWeakened(mapping, row)));
  // A routine that dropped a rule's marker: whether the rule still applies there is the human's call.
  // A routine that dropped a rule's marker, or stopped using code that enforces a rule (a removed guard(require_csrf)):
  // whether the rule still applies there is the human's call.
  const lostMarker = (change: DecisionChange) => change.key.startsWith("routines:") && (/ no longer (holds the marker of|uses code that enforces) | does not use code that enforces .*skipping it is the human's decision| has no marker of .*leaving it out is the human's decision| does not run .*skipping (it|them) is the human's decision/.test(newRoutines(change, mapping))
    // A new helper its callers call differently, under a rule: whether the rule's meaning changed is the human's.
    || (/ is called by code that enforces /.test(newRoutines(change, mapping)) && differingCallers(mapping, change) !== ""))
    // The call a rule decides with, swapped for another: the human judges whether the rule still holds.
    || swappedCall(change, mapping) !== null
    // A refusal's condition moved into a helper whose condition names more: the human judges it the same way.
    || movedGuard(change, mapping) !== null
    // A condition of the governed code changed in place: what the rule allows may have changed.
    || changedGuard(change, mapping) !== null
    // A condition, or a value the rule states, changed in a helper the rule's code reaches: the same, one call away.
    || changedHelper(change, mapping) !== null;
  // Code items the agent referred to the human (needs-human-review), while their code is unchanged.
  const referral = (change: DecisionChange) => {
    const entry = view.wordingAssessments.find(({ key }) => key === `refer:${change.key}`);
    try { const data = entry ? JSON.parse(entry.wording) as { id: string; rationale: string } : null; return data && data.id === reviewId(change) ? data.rationale : null; } catch { return null; }
  };
  const human = (row: DecisionChange) => (!options.valueUnrelated && changedRuleValues(mapping, row).length > 0) || referral(row) !== null || lostMarker(row) || weakened(row);
  return { referral, lostMarker, weakened, human };
}

/**
 * Code items of this scope the agent referred to the human (needs-human-review) whose code is unchanged since:
 * approve preview lists them, so the one message to the human carries their questions too.
 */
export async function referredItems(inputs: readonly string[], options: CommandOptions): Promise<{ id: string; slugs: string[]; at: string; rationale: string }[]> {
  try {
    const view = await portableProjection(inputs, options);
    return view.changes.flatMap((change) => {
      const entry = view.wordingAssessments.find(({ key }) => key === `refer:${change.key}`);
      if (!entry) return [];
      const data = JSON.parse(entry.wording) as { id: string; rationale: string };
      if (data.id !== reviewId(change)) return [];
      const fact = facts(change).at(-1);
      const file = fact?.ranges?.[0]?.file ?? fact?.file;
      const start = change.after?.locations?.[0]?.start;
      // Where the code is now: the record keeps no copy to say which of its lines changed.
      return [{ id: `c-${reviewId(change).slice(0, 12)}`, slugs: fact?.slugs ?? [], at: placesOf(change.after).split(", ")[0]?.replace(/-\d+$/, "") || (file ? `${file}${start ? `:${start}` : ""}` : ""), rationale: data.rationale }];
    });
  } catch { return []; }
}

/**
 * The open code items only the human closes under these rules (a changed helper condition, a changed stated value):
 * recording a rule's wording records its code as it is now, so those changes would be agreed with it.
 */
export async function humanCodeItems(slugs: readonly string[], options: CommandOptions): Promise<{ id: string; slug: string; what: string; at: string }[]> {
  if (!slugs.length) return [];
  try {
    const shown = await portableReview("review", slugs.map((slug) => `!${slug}`), { ...options, remember: false });
    if (shown.exitCode !== 0) return [];
    const report = (shown.fields as { report: { items: { kind: string; category: string; label: string; active: boolean; closableBy: string | null; select: string | null; current: { code: { path: string; line: number } | null } }[] } }).report;
    return report.items.flatMap((item) => {
      if (!item.active || item.closableBy !== "human" || item.kind === "wording" || !item.select) return [];
      // The row's opening words in review: its kind and what changed ("Dependency impact · is_privileged").
      const slug = slugs.find((one) => item.label.includes(`[${one}]`)) ?? slugs[0]!;
      const what = [item.category, item.label.split(" · ")[0]!.replace(`[${slug}]`, "").trim()].filter(Boolean).join(" · ");
      return [{ id: item.select, slug, what, at: item.current.code ? `${item.current.code.path}:${item.current.code.line}` : "" }];
    });
  } catch { return []; }
}

/** The slugs of intents with a recorded agreement. */
function agreedSlugsOf(agreements: readonly AgreementEntry[]): Set<string> {
  return new Set(agreements.flatMap(({ key }) => { try { return [(JSON.parse(key) as unknown[])[3] as string]; } catch { return []; } }));
}

function reviewId(change: DecisionChange): string {
  return agreementSnapshot(null, [], [change]);
}

/**
 * A workspace projection's review ids by what each stands for: a change's id, and each selection with the keys of its
 * changes (a transition with its change group). `pal-cli init` finds them again after it renames older-named maps.
 */
export function reviewIdentities(view: Awaited<ReturnType<typeof portableProjection>>) {
  return {
    reviewId,
    selections: (): { kind: "c" | "w" | "r"; digest: string; keys: string[]; group?: ChangeGroup }[] => [
      ...view.open.map((change) => ({ kind: "c" as const, digest: reviewId(change), keys: [change.key] })),
      ...wordingSelections({ agreement: { changes: view.agreement.changes }, renames: view.renames })
        .map(({ id, members }) => ({ kind: "w" as const, digest: id, keys: members.map(({ key }) => key) })),
      ...view.transitions.map(({ id, group }) => ({ kind: "r" as const, digest: id, keys: [], group })),
    ],
  };
}

function wordingSelections(view: { agreement: { changes: DecisionChange[] }; renames: readonly [string, string][] }) {
  const proposals = new Map(view.agreement.changes.map((proposal) => [proposal.key, proposal]));
  const renamed = view.renames.flatMap(([oldKey, newKey]) => {
    const removal = proposals.get(oldKey);
    const addition = proposals.get(newKey);
    if (!removal?.before || removal.after || !addition?.after || addition.before) return [];
    proposals.delete(oldKey);
    proposals.delete(newKey);
    const members = [removal, addition].sort((a, b) => a.key.localeCompare(b.key));
    return [{ id: agreementSnapshot(null, [], members), proposal: { ...addition, before: removal.before }, members }];
  });
  return [...renamed, ...[...proposals.values()].map((proposal) => ({ id: reviewId(proposal), proposal, members: [proposal] }))];
}

/** Keep actual source spans in navigation; line-only fallbacks remain points. */
function sourcePlace(mapping: Awaited<ReturnType<typeof portableProjection>>["mapping"], path: string, line: number, endLine = line) {
  const lines = mapping.workspace.tree.read(path)?.toString("utf8").split(/\r?\n/) ?? [];
  return { path, line, column: 1, endLine, endColumn: (lines[endLine - 1]?.length ?? 0) + 1 };
}

function markerPlace(mapping: Awaited<ReturnType<typeof portableProjection>>["mapping"], point: MappedIntent["points"][number]) {
  // The marker line through the end of what it governs, the same span context reports.
  const end = point.marker.span?.end;
  const last = end ? end.line - (end.col === 1 ? 1 : 0) : point.marker.line;
  return sourcePlace(mapping, point.file, point.marker.line, Math.max(point.marker.line, last));
}

function decisionLocation(change: DecisionChange, mapping: Awaited<ReturnType<typeof portableProjection>>["mapping"]) {
  const [, file, , slug] = JSON.parse(change.key) as [unknown, string, unknown, string];
  const intent = mapping.intents.intents.find((item) => item.file === file && item.slug === slug);
  const point = intent?.points[0];
  return {
    label: `[${slug}]`,
    ...(point ? { code: markerPlace(mapping, point) } : {}),
    ...(mapping.workspace.files.some(({ path }) => path === file) ? { pal: { path: file, line: intent?.intent.pos.line ?? 1 } } : {}),
  };
}

/** `stage:src/a.js#rate` → `stage rate in src/a.js`, for a stage whose PAL reference no longer exists as written. */
function stageName(key: string): string | null {
  const match = /^stage:(.+)#([^#]+)$/.exec(key);
  return match ? `stage ${match[2]} in ${match[1]}` : null;
}

function evidenceLocation(change: DecisionChange, mapping: Awaited<ReturnType<typeof portableProjection>>["mapping"], prints: ReturnType<typeof fingerprints>): {
  category: string; label: string; root?: string; pal?: { path: string; line: number }; code?: ReturnType<typeof sourcePlace>;
} {
  // A file's routine list: point at the routine that was added or lost a use, not at the file's first rule.
  if (change.key.startsWith("routines:") && change.after) {
    const file = change.key.slice("routines:".length);
    try {
      const [was, now] = [change.before, change.after].map((entry) => entry ? JSON.parse(entry.wording) as { routines: string[]; uses?: Record<string, string[]> } : null);
      const changed = now!.routines.find((id) => !was?.routines.includes(id)) ??
        Object.entries(was?.uses ?? {}).find(([id, slugs]) => now!.routines.includes(id) && slugs.some((slug) => !(now!.uses?.[id] ?? []).includes(slug)))?.[0];
      const symbol = changed ? mapping.catalog.get(file)?.scan.symbols.find(({ id }) => id === changed) : undefined;
      const differs = differingCallers(mapping, change);
      // A new helper called inside other files' marked code (canManageShare at a share route's marker): those rules,
      // not this file's, are the ones it may change.
      const calledUnder = (() => {
        const added = now!.routines.filter((id) => !was?.routines.includes(id));
        if (!added.length || !/ uses no governed code/.test(newRoutines(change, mapping))) return "";
        const rules = markedWhereUsed(mapping, file).filter(({ places }) => places.some(({ uses }) => added.includes(uses))).map(({ slug }) => `[${slug}]`);
        return rules.length ? ` · it is called inside the marked code of ${rules.slice(0, 4).join(", ")}: check it keeps those intents` : "";
      })();
      return { category: newRoutines(change, mapping).startsWith("new ") ? "New routine" : "Routine uses", label: newRoutines(change, mapping) + calledUnder + differs, root: `Routines · ${file}`,
        ...(symbol ? { code: sourcePlace(mapping, file, symbol.range.start.line) } : {}) };
    } catch { /* fall through */ }
  }
  const current = change.after ? JSON.parse(change.after.wording) as CodeFacts : undefined;
  const previous = change.before ? JSON.parse(change.before.wording) as CodeFacts : undefined;
  const slug = (current ?? previous)?.slugs?.[0];
  const intent = slug ? prints.intents.get(slug)?.intent : undefined;
  const stage = change.key.startsWith("stage:") ? prints.stages.get(change.key.slice(6)) : undefined;
  const dependency = change.key.startsWith("[") ? JSON.parse(change.key) as [string, string, string, string] : undefined;
  const proof = change.key.startsWith("proof:");
  // Proof tests and routine code record their own ranges: the row is located at the one that changed, not at the
  // rule's first marker (a rule marked in 40 files is not located in the first of them).
  const tested = proof || change.key.startsWith("routine:") ? (current?.ranges ?? []).flatMap(({ file, hash }, index) => {
    const at = change.after?.locations?.[index];
    return at ? [{ file, hash, start: at.start, end: at.end }] : [];
  }) : undefined;
  const ranges = tested ?? stage?.ranges ?? (dependency || !slug ? [] : prints.intents.get(slug)?.spans ?? []);
  const range = ranges.find(({ file, hash }) => !previous?.ranges?.some((old) => old.file === file && shortHash(old.hash) === shortHash(hash))) ?? ranges[0];
  const helper = dependency && mapping.catalog.get(dependency[1])?.scan.symbols.find(({ id }) => id === dependency[2]);
  const marker = intent?.points.find(({ file, marker }) => file === range?.file && marker.span?.start.line === range.start);
  const pal = stage ? { path: stage.reference.file, line: stage.reference.pos.line } :
    intent ? { path: intent.file, line: intent.intent.pos.line } : undefined;
  const code = !current ? undefined : helper && dependency ? sourcePlace(mapping, dependency[1], helper.range.start.line, helper.range.end.line - (helper.range.end.col === 1 ? 1 : 0)) :
    range ? sourcePlace(mapping, range.file, marker?.marker.line ?? range.start, range.end) : undefined;
  // A helper that no longer exists is located in its file, not at a PAL line.
  const gone = !!dependency && !helper;
  const place = code ?? (gone && mapping.catalog.has(dependency![1]) ? sourcePlace(mapping, dependency![1], 1, 1) : undefined);
  return {
    category: dependency ? "Dependency impact" : change.key.startsWith("stage:") ? "Stage evidence" : proof ? change.before ? "Proof test changed" : "Proof tests" :
      change.key.startsWith("routine:") ? "Routine code" : change.key.startsWith("routines:") ? (newRoutines(change, mapping).startsWith("new ") ? "New routine" : "Routine uses") : "Governed code",
    label: change.key.startsWith("routines:") ? newRoutines(change, mapping) : ([slug ? `[${slug}]` : "", stage?.reference.text ?? dependency?.[2] ?? (proof ? "proof tests" : change.key.startsWith("routine:") ? "outside its marker, same routine" : "")].filter(Boolean).join(" ") || stageName(change.key) || change.key) + (gone ? " (removed)" : "")
      + (slug && !dependency && !stage && !intent ? " (no longer in PAL: an old slug; closes with resolve or when its rename is recorded)" : ""),
    ...(pal && !gone ? { pal } : {}),
    ...(place ? { code: place } : {}),
  };
}

/**
 * Potential impact in plain words: the intents whose governed code calls into the scope, then, per symbol,
 * the direct users no intent governs, counted and named once instead of a line each. Proof tests are proof,
 * not impact.
 */
function impactLines(hints: ReturnType<typeof scopedImpacts>["hints"]): string[] {
  const at = ({ caller, file, line }: { caller: string; file: string; line: number }) => `${caller} (${file}:${line})`;
  const governed = hints.filter(({ slug }) => slug !== null).flatMap(({ slug, targets, paths }) => targets.map((target, index) => {
    const path = paths[index]!;
    const through = path.slice(1).map(({ caller }) => caller);
    return `[${slug}]  its governed code ${at(path[0]!)} calls ${target}${through.length ? ` through ${through.join(", ")}` : ""}`;
  }));
  const users = new Map<string, { certain: string[]; named: string[]; tests: number }>();
  for (const { slug, confidence, targets, paths } of hints) {
    if (slug !== null) continue;
    for (const [index, target] of targets.entries()) {
      const hop = paths[index]![0]!;
      const entry = users.get(target) ?? { certain: [], named: [], tests: 0 };
      users.set(target, entry);
      if (hop.caller.includes("#test:")) entry.tests++;
      else (confidence === "name-only" ? entry.named : entry.certain).push(at(hop));
    }
  }
  const names = (list: string[]) => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}`;
  const ungoverned = [...users].flatMap(([target, { certain, named, tests }]) => {
    if (!certain.length && !named.length) return [];
    return [`${target}  used by ${[
      ...(certain.length ? [`${count(certain.length, "caller")} no intent governs: ${names(certain)}`] : []),
      ...(named.length ? [`${count(named.length, "unconfirmed name match", "unconfirmed name matches")}: ${names(named)}`] : []),
      ...(tests ? [count(tests, "test")] : []),
    ].join("; ")}`, `  pal-cli refs ${shellWord(target)} --down 0`];
  });
  return [...governed, ...(ungoverned.length ? [...(governed.length ? [""] : []),
    "Uses no intent covers (check them when you change the symbol):", ...ungoverned.map((line) => `  ${line}`)] : [])];
}

type ReviewOptions = CommandOptions & { details?: boolean | undefined; remember?: boolean; all?: boolean; valueUnrelated?: boolean; match?: string;
  /** decisions only: the intents filed under any of these categories, domains or entities (each flag given must hold). */
  category?: string[]; domain?: string[]; entity?: string[] };

/**
 * `status`, `review`, `decisions`. The first `status` in a project that still has `pal-record.json` moves it into the
 * line files (`.pal-record` under `pal/`) and says so in one line; the open items are the same before and after.
 */
export async function portableReview(command: "review" | "status" | "decisions", inputs: readonly string[], options: ReviewOptions): Promise<CommandResult> {
  const converting = command === "status" && options.remember !== false && hasLegacyRecord(options.root);
  if (converting) {
    try {
      // The mapping first: an older file's tests are read with the plugins' assertion patterns.
      await portableProjection(inputs, options);
      const { revision } = readProjectRecord(options.root);
      if (hasLegacyRecord(options.root)) await updateProjectRecord(options.root, revision, async (record) => record);
    } catch { /* the report below says what is wrong */ }
  }
  const result = await reviewReport(command, inputs, options);
  if (!converting || hasLegacyRecord(options.root)) return result;
  const files = recordFiles(options.root, recordLayout(options.root)).length;
  const note = `Moved pal-record.json into ${count(files, "record file")} (${RECORD_NAME}, beside the PAL files; written by pal-cli): commit them with the removal.`;
  return { ...result, text: `${result.text}${note}\n` };
}

async function reviewReport(
  command: "review" | "status" | "decisions",
  inputs: readonly string[],
  options: ReviewOptions,
): Promise<CommandResult> {
  try {
    // status is the first command of a task: before any edit, it records the review baselines a project lacks
    // (routine code, signatures) as existing behavior, so the edits that follow are reviewed against them.
    let result = await portableProjection(inputs, options);
    // Only into a record that exists: a project without one has agreed nothing, and status must not create it.
    if (command === "status" && options.remember !== false && (result.seeds.some(({ key, after }) => key.startsWith("routine:") || key.startsWith("routines:") || key.startsWith('["impact"') || key.startsWith("proof:") || (key.startsWith("signature:") && !after)) || result.recordUpgrade || result.readersUpgrade) &&
      recordExists(options.root)) {
      await recordBaselines(options);
      result = await portableProjection(inputs, options);
    }
    const { status, changes, agreement, mapping, recordedAgreements, recordedEvidence, prints } = result;
    // Routine code no record holds yet: an edit next to those markers is not reviewed until a resolve records it.
    const unbaselined = result.seeds.filter(({ key }) => key.startsWith("routine:")).length;
    const recorded = recordExists(options.root);
    const baselineLine = unbaselined ? [`${count(unbaselined, "intent has", "intents have")} code not recorded yet; until then an edit next to their markers is not listed. ${recorded
      ? "It is recorded once PAL and the code agree, by a status run before editing: pal-cli status"
      : "The human's first agreement records it."}`] : [];
    const view = command === "status" ? "implementation" : command === "review" ? "review" : "all";
    const groupedWork = new Set<(typeof status.implement)[number]>();
    const groupedErrors = new Set<(typeof status.errors)[number]>();
    const groups = result.changeGroups.map(({ group, owner, slugs }) => {
      const rows = status.implement.filter(({ intent, pal }) => intent
        ? slugs.includes(intent.slug)
        : group.kind !== "intent" && pal && owner === pal.decl &&
          group.current.pal?.path === pal.file && group.current.pal.line === pal.line);
      const errors = status.errors.filter(({ file, message }) => file && group.children.some(({ current }) => current?.path === file) &&
        slugs.some((slug) => message.includes(`[${slug}]`) || message.includes(`${slug}/`)));
      rows.forEach((row) => groupedWork.add(row));
      errors.forEach((error) => groupedErrors.add(error));
      const diagnostics = errors.map(({ code, file, line, col, message }) => ({
        id: JSON.stringify([code, file, line, col]), kind: "diagnostic", title: `${code} · ${message}`,
        current: file ? { path: file, line, column: col } : null, previous: null,
        informational: false, selectionId: null, ref: null,
      }));
      const slugMismatch = group.title.startsWith("Intent slug mismatch");
      const marker = slugMismatch ? group.children.find(({ kind, title }) => kind === "marker" && title.startsWith("still uses ")) : undefined;
      const implementation = rows.map((row) => {
        const caseName = row.proof_case?.id.split("/").at(-1);
        const proof = slugMismatch && row.kind === "proof_missing" && caseName ? group.children.find(({ kind, title }) =>
          kind === "proof" && title.startsWith("still uses ") && title.endsWith(`/${caseName}`)) : undefined;
        const misplacedMarker = row.kind === "intent_unplaced" ? marker : undefined;
        const linkedSite = misplacedMarker?.current ?? proof?.current;
        const title = misplacedMarker
          ? "Update the existing enforcement marker to use the PAL slug. Check that the code still enforces the intent."
          : proof ? "Check the existing test against the PAL proof case, then update the proof tag to use the PAL slug."
            : row.action;
        return {
          id: JSON.stringify([row.kind, row.pal]), kind: "implementation",
          implementationKind: misplacedMarker ? "marker_slug_mismatch" : proof ? "proof_tag_slug_mismatch" : row.kind,
          title,
          current: row.pal ? { path: row.pal.file, line: row.pal.line ?? 1, column: 1 } : null,
          code: linkedSite ?? (row.code ? { path: repoFile(mapping, row.code.file), line: row.code.range?.[0] ?? 1 } : null),
          previous: null, informational: false, selectionId: null, ref: null,
        };
      });
      const transition = result.transitions.find(({ group: item }) => item.id === group.id);
      const assessment = transition && {
        id: transition.id, kind: "change", title: group.case === "removed" ? "Assess the deliberate removal" : "Assess the aligned relationship change",
        current: group.current.pal, previous: group.previous.pal,
        informational: false, ...result.selections.display("r", transition.id), ref: null,
      };
      return { ...group, children: [...group.children, ...(assessment ? [assessment] : []),
        ...implementation, ...diagnostics] };
    });
    for (const group of groups) {
      const sites = new Map(group.candidates.map((location) => [JSON.stringify(location), location]));
      for (const [key, location] of sites) group.children.push({
        id: `${group.id}:candidate:${key}`, kind: "candidate", title: "Candidate location",
        current: location, previous: null, informational: true, selectionId: null, ref: null,
      });
    }
    const assessed = new Map<string, string>();
    const proposals = wordingSelections(result).flatMap(({ id, proposal, members }) => {
      const recorded = members.map((member) => {
        const assessment = result.wordingAssessments.find(({ key }) => key === member.key);
        return assessment ? JSON.parse(assessment.wording) as { id: string; disposition: "assessed" | "needs-human-review"; rationale: string } : null;
      });
      const matching = recorded.every((entry, index) => entry?.id === reviewId(members[index]!));
      const wording: "assessed" | "needs-human-review" | "inspect" = matching ? recorded[0]!.disposition : "inspect";
      // A legacy agent assessment of wording is shown in decisions, but the wording still waits for the human.
      if (wording === "assessed") for (const member of members) assessed.set(member.key, recorded[0]!.rationale);
      const [, , , slug] = JSON.parse(proposal.key) as [unknown, string, unknown, string];
      const removed = members.length === 2 ? members.find(({ before, after }) => before && !after) : undefined;
      const renamedFrom = removed && (JSON.parse(removed.key) as unknown[])[3] as string;
      const rename = renamedFrom ? `[${renamedFrom}] renamed to [${slug}], wording unchanged` : null;
      const location = { ...decisionLocation(proposal, mapping), ...(rename ? { label: rename } : {}) };
      const pal = location.pal ? { ...location.pal, column: 1 } : null;
      const group = groups.find((entry) => result.changeGroups.some((item) => item.group.id === entry.id && item.slugs.includes(slug)));
      // Say what kind of wording this is: an edit of agreed text may be the human's own (theirs to record), new text is not.
      // Only cases added or dropped under unchanged text: say that, so identical Previous/Current lines do not puzzle.
      const caseChange = (() => {
        try {
          const [was, now] = [proposal.before, proposal.after].map((entry) => entry ? JSON.parse(reducedWording(entry.wording)) as { text?: string; cases?: { name: string }[] } : null);
          if (!was || !now || was.text !== now.text) return null;
          const names = (value: typeof was) => new Set((value.cases ?? []).map(({ name }) => name));
          const added = [...names(now)].filter((name) => !names(was).has(name));
          const dropped = [...names(was)].filter((name) => !names(now).has(name));
          return added.length || dropped.length ? [...(added.length ? [`adds case ${added.map((name) => `[${name}]`).join(", ")}`] : []),
            ...(dropped.length ? [`drops case ${dropped.map((name) => `[${name}]`).join(", ")}`] : [])].join(", ") : null;
        } catch { return null; }
      })();
      // Only its reasons changed (a reason reworded, added or dropped) under unchanged text and cases.
      const reasonOnly = (() => {
        try {
          const [was, now] = [proposal.before, proposal.after].map((entry) => entry ? JSON.parse(reducedWording(entry.wording)) as { text?: string; cases?: unknown } : null);
          return !!was && !!now && was.text === now.text && JSON.stringify(was.cases ?? []) === JSON.stringify(now.cases ?? []) ? reasonChangeText(proposal.before, proposal.after) : null;
        } catch { return null; }
      })();
      const reworded = reasonChanges(proposal.before, proposal.after)?.reworded ?? [];
      const action = wording === "needs-human-review" ? "Human review requested" : rename ? "Agree to the rename"
        : proposal.before && !proposal.after ? "Removed agreed intent"
        : reasonOnly ? `What it serves changed (${reasonOnly}; the intent's text is unchanged): does it still hold?` : caseChange ? `Changed agreed cases (${caseChange}; the intent's text is unchanged and stays binding)`
        : proposal.before ? "Changed agreed wording" : "Not yet agreed";
      // A rule reworded while its cases kept their text: the cases (and their tests) may still prove the old rule.
      const casesKept = (() => {
        try {
          const [was, now] = [proposal.before, proposal.after].map((entry) => entry ? JSON.parse(reducedWording(entry.wording)) as { text?: string; cases?: unknown } : null);
          return !!was && !!now && was.text !== now.text && JSON.stringify(was.cases ?? []) === JSON.stringify(now.cases ?? []) && Array.isArray(now.cases) && now.cases.length > 0;
        } catch { return false; }
      })();
      const advice = wording === "needs-human-review" || rename ? undefined : proposal.before && !proposal.after
        ? "Removed agreed intent: if the human removed it, record it; otherwise restore it or ask before dropping an intent they agreed"
        : reasonOnly && reworded.length
        ? `An intent this one serves was reworded: ask the human whether it still holds under the new words of ${reworded.map((slug) => `[${slug}]`).join(", ")}; agreeing it (approve '!${slug}' --record) closes this`
        : reasonOnly
        ? "Its ^^ line changed: what an intent serves is part of its wording. If the human named it, record it; otherwise ask"
        : proposal.before && caseChange
        ? `Changed agreed cases (${caseChange}): a ?? case is part of the intent. If the human asked for it, record it once its test passes; otherwise ask`
        : proposal.before
        ? `Changed agreed wording: if the human made this edit, record it once the code follows; otherwise ask${casesKept ? ". Its ?? cases did not change: check each, and its test, still match the new wording" : ""}`
        : "Not agreed yet";
      if (group) {
        group.wording = wording;
        group.children.push({ id, kind: "wording", title: `${action} · ${rename ?? `[${slug}]`}`, current: pal, previous: null,
          informational: false, ...result.selections.display("w", id), ref: proposal.key, ...(advice ? { reason: advice } : {}) });
      }
      return [{ ...proposal, ...location, id, ...result.selections.display("w", id), wording, action, advice, rationale: matching ? recorded[0]?.rationale : undefined }];
    });
    const evidenceRows = changes.map((change) => ({
      ...change, id: reviewId(change), ...result.selections.display("c", reviewId(change)), ...evidenceLocation(change, mapping, prints),
    }));
    const groupedEvidence = new Set<string>();
    for (const evidence of evidenceRows) {
      const slugs = facts(evidence).flatMap((fact) => fact.slugs ?? []);
      const group = groups.find((entry) => result.changeGroups.some((item) => item.group.id === entry.id && (item.slugs.some((slug) => slugs.includes(slug)) || item.evidenceKeys.includes(evidence.key))) ||
        slugs.some((slug) => entry.title.startsWith(`Intent [${slug}]`)));
      if (!group) continue;
      groupedEvidence.add(evidence.id);
      group.children.push({ id: evidence.id, kind: evidence.category === "Dependency impact" ? "dependency" : "evidence",
        title: evidence.label, current: evidence.code ? { ...evidence.code, column: 1 } : null, previous: null,
        informational: false, selectionId: evidence.selectionId, select: evidence.select, ref: null });
    }
    const priority = (group: (typeof groups)[number]) => group.children.some(({ kind }) => kind === "diagnostic") ? 0 :
      group.children.some(({ kind }) => kind === "implementation") ? 1 :
        group.wording === "needs-human-review" ? 3 : 2;
    groups.sort((left, right) => {
      const a = left.current.pal ?? left.previous.pal ?? left.current.code;
      const b = right.current.pal ?? right.previous.pal ?? right.current.code;
      return priority(left) - priority(right) || (a?.path ?? "").localeCompare(b?.path ?? "") ||
        (a?.line ?? 0) - (b?.line ?? 0) || left.id.localeCompare(right.id);
    });
    const groupedWording = new Set(groups.flatMap(({ children }) =>
      children.filter(({ kind }) => kind === "wording").map(({ id }) => id)));
    const visible = new Set<string>();
    for (const group of groups) group.children = group.children.map((child) => {
      if (visible.has(child.id)) return { ...child, kind: "reference", ref: child.id, selectionId: null, select: null };
      visible.add(child.id);
      return child;
    });
    const coverage = scanCoverage(mapping);
    // A rule's marked code as decisions prints it: the lines its first marker governs (docs workflow/reading).
    const markedAt = (slug: string) => {
      const span = mapping.intents.intents.find((one) => one.slug === slug)?.spans.find(({ from }) => from === "marker");
      return span ? `${span.file}:${span.start}${span.end > span.start ? `-${span.end}` : ""}` : null;
    };
    const scope = { mapping, scope: agreement.targets, worklist: { implement: status.implement, review: [], pal_changes: [] } };
    // Named intents ('!slug') show just those; a path shows every intent that governs its code.
    const named = inputs.length > 0 && inputs.every((input) => input.startsWith("!"));
    const sharing = command === "decisions" && !inputs.includes("changed") ? new Set(workflowIntentSlugs(scope)) : new Set<string>();
    const namedSlugs = new Set(inputs.map((input) => input.slice(1).split("/")[0]!));
    const governing = named ? new Set([...sharing].filter((slug) => namedSlugs.has(slug))) : sharing;
    // The other rules marked in the same routines as the named ones: what an edit there may also break.
    const alsoGoverning = named ? sameRoutine(mapping, namedSlugs) : [];
    const standing = new Map(agreement.standing.map((entry) => [entry.key, entry]));
    if (governing.size) {
      const agreed = new Map(recordedAgreements.map(({ key, digest }) => [key, digest]));
      for (const entry of decisionEntries(mapping)) {
        if (!governing.has(JSON.parse(entry.key)[3]) || standing.has(entry.key)) continue;
        standing.set(entry.key, { ...entry, standing: agreed.get(entry.key) === entry.digest ? "agreed" : "proposed" });
      }
    }
    if (command === "decisions") for (const { key, before, after } of agreement.changes) {
      if (before && !after && assessed.has(key)) standing.set(key, { ...before, standing: "agreed" });
    }
    // Proposed decisions first: they are what waits on the human, and a page limit must not hide them.
    // --match: the rules whose slug, text or cases hold every word given (plain text, case-insensitive): "who creates accounts".
    const words = (options.match ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    // --category, --domain, --entity: the intents filed under them, by their own slots, through what they serve, or by
    // the entities their marked code names (engine/filing.ts). A name the glossary does not hold stops the command.
    const ask: FilingAsk = { categories: command === "decisions" ? options.category ?? [] : [], domains: command === "decisions" ? options.domain ?? [] : [],
      entities: command === "decisions" ? options.entity ?? [] : [] };
    const asked = asks(ask);
    if (asked) { const problem = askProblem(mapping.glossary, ask); if (problem) return stopped(command, [problem]); }
    const filing = command === "decisions" && (asked || filesAnything(mapping)) ? filingOf(mapping) : null;
    const filed = (entry: { key: string }) => !asked || filedBy(filing!.intents.get((JSON.parse(entry.key) as unknown[])[3] as string), ask);
    // How many of the words a rule holds; with none holding every word, the rules holding the most (half or more).
    const held = (entry: { key: string; wording: string }) => {
      if (!words.length) return 0;
      // The rule's own words only: the stored wording also holds field names ("owner", "kind"), which are not the rule.
      type Stored = { text?: string; cases?: { name?: string; text?: string }[] };
      const stored = ((): Stored | null => { try { return JSON.parse(entry.wording) as Stored | null; } catch { return null; } })();
      const said = stored && typeof stored === "object"
        ? [stored.text ?? "", ...(Array.isArray(stored.cases) ? stored.cases.flatMap((one) => [one.name ?? "", one.text ?? ""]) : [])]
        : [entry.wording];
      const text = `${(JSON.parse(entry.key) as unknown[])[3]} ${said.join(" ")}`.toLowerCase();
      // A word's stem too (invite, invitation, invites): rules name a thing in more than one form.
      const stem = (word: string) => { const cut = word.replace(/(?:ations?|ions?|ing|ed|es|e|s)$/, ""); return cut.length >= 4 ? cut : word; };
      // At a word's start: "move" finds "moved" and "moving", not "removed".
      const at = (part: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(text);
      return words.filter((word) => at(word) || at(stem(word))).length;
    };
    const heldBy = new Map([...standing.values()].map((entry) => [entry.key, held(entry)]));
    const most = Math.max(0, ...heldBy.values());
    // Some words but not all, in the best rules: "refresh token used twice" lists the rules holding "refresh token".
    const partial = words.length > 1 && most < words.length && most >= Math.ceil(words.length / 2) ? most : 0;
    const matches = (entry: { key: string }) => !words.length || heldBy.get(entry.key) === (partial || words.length);
    const partialLine = partial ? [`No intent holds every word of "${words.join(" ")}"; these hold ${partial} of its ${words.length} words:`] : [];
    const decisionRows = [...standing.values()].filter((entry) => matches(entry) && filed(entry)).map((entry) => {
      const rationale = assessed.get(entry.key);
      return rationale === undefined ? entry : { ...entry, assessment: { disposition: "assessed", rationale } };
    }).sort((a, b) => Number(a.standing === "agreed") - Number(b.standing === "agreed"));
    const impact = command === "decisions" ? scopedImpacts(scope, options.details === true) : null;
    const details = options.details === true;
    // No target, no --details or --all: the compact view of every rule.
    const glance = command === "decisions" && agreement.targets.workspace && !details && !options.all;
    let glanceFields: GlanceRule[] | null = null;
    const scopedDetails = details && !agreement.targets.workspace;
    const next = status.implement.length ? "Address the implementation findings." :
      groups.some((group) => group.case) ? "Start with the changed PAL primitive above." :
        changes.length || proposals.length ? scopedDetails && command === "review"
          ? "Inspect the listed locations before recording an assessment."
          : "Inspect a specific file or intent with review <target> --details." : "Review complete for this scope.";
    const counts = { implement: status.implement.length, review: changes.length, proposed: proposals.length };
    const transitionCount = groups.filter((group) => group.children.some(({ kind }) => kind === "change")).length;
    const remainingEvidence = evidenceRows.filter(({ id }) => !groupedEvidence.has(id));
    const evidenceRow = new Map(evidenceRows.map((row) => [row.id, row]));
    // A rule whose code and proof test both changed while its wording did not: behavior may have moved under it.
    const rowSlugs = (row: DecisionChange) => facts(row).flatMap((fact) => fact.slugs ?? []);
    // Rules never agreed before: their first approve record records the code, helpers and tests they rely on as
    // agreed existing behavior. Those rows close with the human's agreement; review counts them, --details lists them.
    // Exactly what approve record of those rules would close (the adoption baseline), nothing more.
    const closedByAgreement = (() => {
      try {
        const first = proposals.filter((row) => !row.before && row.after).map(({ key, before, after }) => ({ key, before, after }));
        return new Set(first.length ? adoptionBaseline(mapping, first, recordedEvidence, recordedAgreements).filter(({ before }) => !before).map(({ key }) => key) : []);
      } catch { return new Set<string>(); }
    })();
    // A row that carries a span warning folds too: the fold block lists each warning once (worklistLines).
    const onAgreement = (row: DecisionChange | undefined) => !!row && !row.before && !!row.after && closedByAgreement.has(row.key);
    const rewordedSlugs = new Set(agreement.changes.flatMap(({ key }) => [JSON.parse(key)[3] as string]));
    const codeChanged = new Set(evidenceRows.filter((row) => row.before && !row.key.startsWith("proof:") && !row.key.startsWith('["impact"')).flatMap(rowSlugs));
    const bothChanged = (row: DecisionChange) => row.key.startsWith("proof:") && row.before && rowSlugs(row).some((slug) => codeChanged.has(slug) && !rewordedSlugs.has(slug))
      ? " · its code changed too, its wording did not: if the behavior changed, the wording must change first (the human's decision)" : "";
    const { referral, lostMarker, weakened } = humanTests(result, options);
    const remainingWording = proposals.filter(({ id }) => !groupedWording.has(id));
    const roots: FindingRoot[] = [];
    const positions = (pal: { path: string; line: number; endLine?: number; endColumn?: number } | null | undefined, code?: { path: string; line: number; endLine?: number; endColumn?: number } | null) => ({
      pal: pal ? { column: 1, ...pal } : null, code: code ? { column: 1, ...code } : null,
    });
    const previous = positions(null);
    const fallback = inputs.length === 1 && !inputs.includes("changed") ? inputs[0]! : ".";
    const awaiting = new Map(proposals.map((row) => [row.id, row]));
    // What makes a code item the human's, in the closing line's words: only the causes of the items shown are named.
    const humanCauses = (change: DecisionChange): string[] => {
      const helper = changedHelper(change, mapping);
      return [
        ...(change.key.startsWith("routines:") && / no longer (holds the marker of|uses code that enforces) | does not use code that enforces .*skipping it is the human's decision| has no marker of .*leaving it out is the human's decision/.test(newRoutines(change, mapping)) ? ["a dropped intent"] : []),
        ...(change.key.startsWith("routines:") && / does not run .*skipping (it|them) is the human's decision/.test(newRoutines(change, mapping)) ? ["a skipped gate"] : []),
        ...((!options.valueUnrelated && changedRuleValues(mapping, change).length) || helper?.values.length || helper?.now.length || helper?.value ? ["a changed value"] : []),
        ...((change.key.startsWith("routines:") && / is called by code that enforces /.test(newRoutines(change, mapping)) && differingCallers(mapping, change) !== "") ||
          swappedCall(change, mapping) !== null || movedGuard(change, mapping) !== null || changedGuard(change, mapping) !== null || helper?.conditions ? ["a changed condition"] : []),
        ...(weakened(change) ? ["a weakened test"] : []),
      ];
    };
    for (const group of groups) {
      const location = group.current.pal ?? group.current.code ?? group.previous.pal ?? group.previous.code;
      const currentSlug = result.changeGroups.find(({ group: source }) => source.id === group.id)?.slugs.at(-1);
      const target = currentSlug && mapping.intents.intents.some(({ slug }) => slug === currentSlug) ? `!${currentSlug}` : location?.path ?? fallback;
      const needsInspection = group.case === "mismatch" || group.case === "detached-mismatch" || group.case === "detached-unknown";
      const hasRepair = group.children.some(({ kind }) => kind === "diagnostic" || kind === "implementation");
      const unresolved: Finding[] = needsInspection && !hasRepair ? [{
        key: `${group.id}:unresolved`, kind: "change", category: "Relationship",
        label: group.next, reason: group.next, count: "review",
        current: positions(group.current.pal, group.current.code),
        previous: positions(group.previous.pal, group.previous.code),
      }] : [];
      roots.push({ key: group.id, primitive: { kind: group.kind, label: group.title },
        case: ({ mismatch: "retained-mismatch", aligned: "aligned-change", removed: "removal" } as Record<string, string>)[group.case ?? ""] ?? group.case ?? "related",
        trigger: [group.next, ...group.children.filter(({ kind }) => kind === "diagnostic")
          .map(({ title }) => title.split(" · ", 1)[0])].join(" · "), target, location,
        findings: [...unresolved, ...group.children.flatMap((child) => {
          if (child.kind === "reference") return [];
          const count = child.kind === "implementation" || child.kind === "diagnostic" ? "implementation" as const :
            !child.selectionId ? undefined :
              // A change to a value the rule states is the human's from the start (resolve refuses it anyway).
              closableBy({ kind: child.kind, escalated: awaiting.get(child.id)?.wording === "needs-human-review" ||
                (evidenceRow.has(child.id) && (referral(evidenceRow.get(child.id)!) !== null || lostMarker(evidenceRow.get(child.id)!) || weakened(evidenceRow.get(child.id)!))) ||
                (!options.valueUnrelated && evidenceRow.has(child.id) && changedRuleValues(mapping, evidenceRow.get(child.id)!).length > 0) }) === "human"
                ? "humanReview" as const : "review" as const;
          const source = child.kind === "wording" || child.kind === "implementation" || child.kind === "change";
          const implementationKind = "implementationKind" in child ? String(child.implementationKind) : null;
          return [{ key: child.id, kind: implementationKind ?? child.kind,
            category: implementationKind ? "Implementation" : child.kind,
            label: implementationKind ? `${implementationKind} · ${child.title}` :
              awaiting.get(child.id)?.wording === "needs-human-review" ? `${child.title} · referred to the human: ${awaiting.get(child.id)?.rationale ?? ""}` :
              `${child.title}${evidenceRow.has(child.id) ? changeSize(evidenceRow.get(child.id)!) + swapText(evidenceRow.get(child.id)!, mapping) + helperText(evidenceRow.get(child.id)!, mapping) + ruleValue(mapping, evidenceRow.get(child.id)!) + lostAssertions(mapping, evidenceRow.get(child.id)!) + narrowSpan(mapping, evidenceRow.get(child.id)!) + reliedOn(mapping, evidenceRow.get(child.id)!) + alsoHere(mapping, evidenceRow.get(child.id)!) + bothChanged(evidenceRow.get(child.id)!) +
                (referral(evidenceRow.get(child.id)!) !== null ? ` · referred to the human: ${referral(evidenceRow.get(child.id)!)}` : "") : ""}`,
            reason: awaiting.get(child.id)?.rationale ?? ("reason" in child && typeof child.reason === "string" ? child.reason : child.title),
            current: positions(source ? child.current : group.current.pal,
              source ? ("code" in child ? child.code as { path: string; line: number } | null : null) : child.current),
            previous: positions(source ? child.previous : null, source ? null : child.previous),
            selectionId: child.selectionId, select: "select" in child ? child.select ?? null : null, ...(count ? { count } : {}),
            ...(count === "review" && onAgreement(evidenceRow.get(child.id)) ? { onAgreement: true } : {}) }];
        })],
      });
    }
    const add = (key: string, kind: FindingRoot["primitive"]["kind"], label: string, target: string, location: FindingRoot["location"], finding: Finding) => {
      const existing = roots.find((root) => root.key === key);
      if (existing) existing.findings.push(finding);
      else roots.push({ key, primitive: { kind, label }, case: finding.count === "implementation" ? "related" : "initial",
        trigger: finding.kind === "diagnostic" ? "Diagnostics in this file." : finding.reason, target, location, findings: [finding] });
    };
    for (const row of remainingEvidence) {
      // A file's new routines belong to the file, not to whichever of its rules sorts first.
      // A routine that only dropped one rule's marker belongs to that rule.
      const dropped = row.key.startsWith("routines:") && / no longer holds the marker of /.test(row.label) ? [...new Set(facts(row).flatMap((fact) => fact.slugs ?? []))] : [];
      const fileLevel = row.key.startsWith("routines:") && dropped.length !== 1;
      const slug = fileLevel ? undefined : facts(row).flatMap((fact) => fact.slugs ?? [])[0];
      const current = positions(row.pal, row.code);
      const target = slug && mapping.intents.intents.some((intent) => intent.slug === slug) ? `!${slug}` : row.code?.path ?? row.pal?.path ?? fallback;
      // An intent's starting point is the intent itself, not the stage or helper row that reached it first.
      const own = slug ? mapping.intents.intents.find((intent) => intent.slug === slug) : undefined;
      const at = own ? { ...(current.pal ?? current.code ?? {}), path: own.file, line: own.intent.pos.line } as NonNullable<typeof current.pal> : current.pal ?? current.code;
      add(slug ? `intent:${slug}` : `module:${target}`, slug ? "intent" : "related",
        // Stages no rule governs are grouped by their file: the group is the file's, not its first stage's.
        slug ? `Intent [${slug}]` : fileLevel ? `Routines · ${row.key.slice("routines:".length)}` : row.key.startsWith("stage:") && row.code ? `Flow stages · ${row.code.path}` : row.root ?? row.label,
        target, at, { key: row.key, kind: "code", label: `${row.label}${changeSize(row)}${swapText(row, mapping)}${helperText(row, mapping)}${ruleValue(mapping, row)}${referral(row) !== null ? ` · referred to the human: ${referral(row)}` : ""}${lostAssertions(mapping, row)}${narrowSpan(mapping, row)}${reliedOn(mapping, row)}${alsoHere(mapping, row)}${bothChanged(row)}`, category: row.category,
          reason: row.key.startsWith("proof:") ? row.before ? "A proof test changed: check that it still asserts its proof case" : "Proof tests not yet assessed: check each asserts its case, then close with this intent's rows"
            : row.before ? "Code evidence changed" : "No previous code assessment", current, previous,
          count: (!options.valueUnrelated && changedRuleValues(mapping, row).length) || referral(row) !== null || lostMarker(row) || weakened(row) ? "humanReview" : "review",
          select: row.select, selectionId: row.selectionId,
          ...(onAgreement(row) && !((!options.valueUnrelated && changedRuleValues(mapping, row).length) || referral(row) !== null || lostMarker(row) || weakened(row)) ? { onAgreement: true } : {}),
          nextActions: [reportAction("inspect", "review", target, "--details"), reportAction("verify", "verify", target)] });
    }
    for (const row of remainingWording) {
      const slug = JSON.parse(row.key)[3] as string;
      const target = row.after ? `!${slug}` : row.pal?.path ?? fallback;
      const current = positions(row.pal, row.code);
      add(`intent:${slug}`, "intent", `Intent [${slug}]`, target, current.pal ?? current.code,
        { key: row.key, kind: "wording", category: "Decision wording",
          label: row.wording === "needs-human-review" ? `${row.label} · referred to the human: ${row.rationale ?? ""}` : row.label,
          reason: row.rationale ?? row.advice ?? row.action, current, previous,
          selectionId: row.selectionId, select: row.select,
          count: closableBy({ kind: "wording", escalated: row.wording === "needs-human-review" }) === "human" ? "humanReview" : "review" });
    }
    for (const row of status.implement.filter((item) => !groupedWork.has(item))) {
      const current = positions(row.pal ? { path: row.pal.file, line: row.pal.line ?? 1 } : null,
        row.code ? sourcePlace(mapping, repoFile(mapping, row.code.file), row.code.range?.[0] ?? 1, row.code.range?.[1] ?? 1) : null);
      const target = row.intent ? `!${row.intent.slug}` : current.pal?.path ?? fallback;
      add(row.intent ? `intent:${row.intent.slug}` : `module:${target}`, row.intent ? "intent" : "related",
        row.intent ? `Intent [${row.intent.slug}]` : target, target, current.pal,
        { key: JSON.stringify([row.kind, row.pal]), kind: row.kind, category: "Implementation", label: `${row.kind} · ${row.action}`,
          reason: row.action, current, previous, count: "implementation" });
    }
    for (const row of status.errors.filter((item) => !groupedErrors.has(item))) {
      const current = positions(null, row.file ? { path: repoFile(mapping, row.file), line: row.line } : null);
      const target = row.file ?? fallback;
      add(`module:${target}`, "related", target, target, current.code,
        { key: JSON.stringify([row.code, row.file, row.line, row.col]), kind: "diagnostic", category: row.code,
          label: `${row.code} · ${row.message}`, reason: row.message, current, previous, count: "implementation" });
    }
    const codeRange = (place: Finding["current"]["code"]) => {
      if (!place || place.endLine !== undefined) return place;
      const scan = mapping.catalog.get(place.path)?.scan;
      const marker = scan?.markers.find((marker) => marker.line === place.line && "span" in marker && marker.span);
      const span = marker && "span" in marker ? marker.span : undefined;
      if (span) return sourcePlace(mapping, place.path, place.line, Math.max(place.line, span.end.line - (span.end.col === 1 ? 1 : 0)));
      const ranges = [...prints.stages.values()].flatMap(({ ranges }) => ranges)
        .filter((range) => range.file === place.path && range.start === place.line);
      if (ranges.length) return sourcePlace(mapping, place.path, place.line, Math.max(...ranges.map(({ end }) => end)));
      return place;
    };
    // A rule's PAL place is its whole block: the head line through its wording, `^^` and `??` lines.
    const ruleBlock = (place: Finding["current"]["pal"]) => {
      if (!place) return place;
      const intent = mapping.intents.intents.find((item) => item.file === place.path && item.intent.pos.line === place.line);
      const parse = intent && mapping.workspace.files.find(({ path }) => path === intent.file)?.parse;
      const end = parse ? endOf(parse, intent!.intent) : 0;
      return end > place.line ? { ...sourcePlace(mapping, place.path, place.line, end), column: place.column } : place;
    };
    // A proof row: its case's lines in PAL, and in code the tag through the first line of the test it tags.
    const proofPlaces = (finding: Finding) => {
      const code = finding.current.code;
      if (finding.kind !== "proof" || !code) return;
      const scan = mapping.catalog.get(code.path)?.scan;
      const tag = scan?.markers.find((marker) => marker.kind === "proof" && marker.line === code.line);
      const unit = tag?.test ? scan?.testUnits.find(({ id }) => id === tag.test) ?? scan?.testGroups.find(({ id }) => id === tag.test) : undefined;
      if (unit) finding.current.code = sourcePlace(mapping, code.path, code.line, Math.max(code.line, unit.range.start.line));
      for (const intent of mapping.intents.intents) {
        const name = intent.cases.find(({ tests }) => tests.some((test) => test.file === code.path && test.line === code.line))?.name;
        const written = name ? intent.intent.cases.find((item) => item.name === name) : undefined;
        const parse = written && mapping.workspace.files.find(({ path }) => path === intent.file)?.parse;
        if (written && parse) {
          finding.current.pal = { ...sourcePlace(mapping, intent.file, written.pos.line, endOf(parse, written)), column: written.pos.col };
          break;
        }
      }
    };
    for (const root of roots) {
      for (const finding of root.findings) {
        finding.current.code = codeRange(finding.current.code);
        finding.current.pal = ruleBlock(finding.current.pal);
        proofPlaces(finding);
      }
      root.location = ruleBlock(root.location);
      const intent = root.target.startsWith("!") ? mapping.intents.intents.find(({ slug }) => root.target === `!${slug}`) : undefined;
      // A rule's root names its slug and its wording as data, for every reader of the report.
      if (intent && root.primitive.kind === "intent") Object.assign(root, { slug: intent.slug, text: intent.intent.text });
      const point = intent?.points[0];
      if (intent && point) root.navigation = {
        pal: ruleBlock({ path: intent.file, line: intent.intent.pos.line, column: 1 }),
        code: markerPlace(mapping, point),
      };
      else {
        const group = groups.find(({ id }) => id === root.key);
        const code = group?.current.code;
        const marker = code && mapping.catalog.get(code.path)?.scan.markers.some((item) => item.kind === "intent" && item.line === code.line);
        if (code && (root.primitive.kind !== "intent" || marker)) root.navigation = { pal: ruleBlock(group!.current.pal), code: codeRange(code) };
      }
    }
    // Each of the human's code items that one answer closes together with others names them, and the human's items it
    // leaves to the agent: computed once per record line the answer writes (one per helper), not per item.
    const together = new Map<string, ReturnType<typeof closesTogether>>();
    const alsoCloses = new Map<string, string>();
    const openBySelection = new Map(result.open.map((change) => [result.selections.display("c", reviewId(change)).selectionId, change]));
    const footprint = (change: DecisionChange) => {
      const parts = impactParts(change.key);
      return parts?.slug && change.after ? `${helperKey(parts.file, parts.id)}\0${helperCode(change.after.wording)}\0${JSON.stringify(helperFactsOf(change.after.wording) ?? null)}` : `${change.key}\0${change.after?.digest ?? ""}`;
    };
    const idOf = (change: DecisionChange) => result.selections.display("c", reviewId(change)).selectionId;
    for (const finding of roots.flatMap((root) => root.findings)) {
      const change = finding.count === "humanReview" && finding.kind !== "wording" && finding.selectionId ? openBySelection.get(finding.selectionId) : undefined;
      if (!change) continue;
      const key = footprint(change);
      if (!together.has(key)) together.set(key, closesTogether(result, [change], options));
      const { closed, toAgent } = together.get(key)!;
      const others = closed.filter((other) => other.key !== change.key);
      if (others.length) finding.closesWith = others.map(idOf);
      if (toAgent.length) finding.toAgent = toAgent.map(idOf);
      const line = alsoClosesLine(others, toAgent);
      if (line) alsoCloses.set(finding.selectionId!, line);
    }
    const report = worklistReport(roots, assessed.size, agreement.targets.workspace);
    // Rules whose own code changed since it was last checked, or with an open code item for the human (a changed
    // helper condition): decisions names them, so "agreed" is not read as "the code still does this".
    const changedRules = new Set([...codeChanged, ...report.items
      .filter((item) => item.active && item.closableBy === "human" && item.kind !== "wording")
      .flatMap((item) => [...`${item.label} ${item.reason}`.matchAll(/\[([\w-]+)\]/g)].map((match) => match[1]!))]);
    // The workspace too, while the review is small enough to read in one go.
    const showExactWording = details && command === "review" && (!agreement.targets.workspace || evidenceRows.length <= 30);
    const evidenceById = showExactWording
      ? new Map(evidenceRows.map((row) => [row.id, evidenceChanges(row)])) : new Map<string, EvidenceView>();
    const focusedEvidence = new Map<string, {
      kind: "code";
      category: string;
      primitive: string;
      current: { path: string; line: number } | null;
      previous: { path: string; line: number } | null;
      baseline: string;
      reason: string;
      selectionId: string;
      select: string;
      proof: { missing: string[]; tests: ReturnType<typeof proofEvidence>["tests"] };
      related: { primitive: string; selectionId: string; select: string; path: NonNullable<CodeFacts["path"]>;
        proof: { missing: string[]; tests: ReturnType<typeof proofEvidence>["tests"] }; review: string[]; verify: string[][] }[];
    }>();
    if (showExactWording) {
      const affected = [...new Set(changes.flatMap((change) => facts(change).flatMap(({ slugs }) => slugs ?? [])))];
      const proofs = proofEvidence(mapping, [], affected, options.root);
      for (const row of evidenceRows) {
        const [current, previous] = [row.after, row.before].map((entry) => entry ? JSON.parse(entry.wording) as CodeFacts : undefined);
        const slugs = [...new Set(row.key.startsWith("routines:") ? facts(row).flatMap((fact) => fact.slugs ?? []) : [...(current?.slugs ?? []), ...(previous?.slugs ?? [])])];
        const dependency = row.key.startsWith("[") ? (JSON.parse(row.key) as string[]).slice(0, 3) : null;
        const key = dependency ? JSON.stringify(dependency) : row.key;
        const canonical = focusedEvidence.get(key) ?? {
          kind: "code", category: row.category, primitive: dependency?.[2] ?? row.label, current: row.code ?? null,
          // The record keeps no earlier lines: only the file the code was in.
          previous: null,
          ...evidenceById.get(row.id)!, selectionId: row.selectionId, select: row.select, proof: { missing: [], tests: [] }, related: [],
        };
        for (const slug of slugs.length ? slugs : [row.root ?? row.label]) {
          const currentIntent = mapping.intents.intents.find((intent) => intent.slug === slug);
          const scope = dependency?.[1] ?? (currentIntent ? `!${slug}` : row.code?.path ?? row.pal?.path ?? ".");
          const cases = currentIntent?.cases.map(({ name }) => `${slug}/${name}`) ?? [];
          const proof = { missing: proofs.missing.filter((name) => cases.includes(name)),
            tests: proofs.tests.filter((test) => test.cases.some((name) => cases.includes(name))) };
          for (const name of proof.missing) if (!canonical.proof.missing.includes(name)) canonical.proof.missing.push(name);
          for (const test of proof.tests) if (!canonical.proof.tests.includes(test)) canonical.proof.tests.push(test);
          canonical.related.push({ primitive: slug, selectionId: row.selectionId, select: row.select,
            path: current?.path ?? previous?.path ?? [],
            proof,
            review: ["review", scope, "--details"],
            verify: (cases.length ? cases.map((name) => `!${name}`) : [scope]).map((target) => ["verify", target]),
          });
        }
        focusedEvidence.set(key, canonical);
      }
    }
    const bySelection = new Map([...focusedEvidence.values()].flatMap((item) =>
      item.related.map(({ selectionId }) => [selectionId, item] as const)));
    const args0 = (verify: readonly string[][]) => verify.every((args) => args[0] === "verify" && args.length === 2);
    const focusedLines = (id: string, selectionId: string | null) => {
      const item = selectionId && bySelection.get(selectionId);
      if (!item || item.selectionId !== selectionId) return [];
      const diff = gitDiff(options.root, [item.current?.path ?? item.previous?.path ?? ""]);
      const said = evidenceLines(evidenceById.get(id)!).map((line) => diff && line.endsWith(EARLIER) ? `${line} ${diff} shows what changed.` : line);
      return [...said, ...item.related.flatMap(({ primitive, select, path, verify }) => {
        // One verify per intent when it names each of its cases: verify '!slug' runs them all.
        const cases = verify.map((args) => /^!([^/]+)\/[^/]+$/.exec(args[1] ?? "")?.[1] ?? null);
        const one = args0(verify) && cases.every((slug) => slug && slug === cases[0]) && verify.length > 1 ? [["verify", `!${cases[0]}`]] : verify;
        const lines = [...path.map(({ caller, file }) => `  Call path: ${caller ?? file} (${file})`),
          ...one.map((args) => `  Verify: pal-cli ${args.map(shellWord).join(" ")}`)];
        // The row's own intent and Select line are already shown above it.
        const own = item.related.length === 1;
        return own ? lines.map((line) => line.slice(2)) : [item.category === "Signature changed" ? primitive : `Intent [${primitive}]`, `  Select: ${select}`, ...lines];
      })];
    };
    const wordingBySelection = new Map(proposals.map((proposal) => [proposal.selectionId, proposal]));
    const codeBySelection = new Map(evidenceRows.map((row) => [row.selectionId, row]));
    const compact = agreement.targets.workspace && command !== "decisions";
    // Under the human's item, with --details: what one answer on it also closes, in one line.
    const withAlsoCloses = (item: (typeof report.items)[number]): string[] =>
      [...(item.selectionId && alsoCloses.has(item.selectionId) ? [alsoCloses.get(item.selectionId)!] : []), ...detailedLines(item)];
    const detailedLines = (item: (typeof report.items)[number]): string[] => {
      if (!item.selectionId || !showExactWording) return [];
      const row = codeBySelection.get(item.selectionId);
      if (row) return focusedLines(row.id, item.selectionId);
      const wording = wordingBySelection.get(item.selectionId);
      if (!wording) return [];
      // The rule as it stands, each part with whether the human agreed it; earlier words only by the Git command.
      const palFile = (wording as { pal?: { file?: string } | null }).pal?.file ?? (() => { try { return String((JSON.parse(wording.key) as unknown[])[1]); } catch { return ""; } })();
      return [
        "The intent as it stands",
        ...stateLines(wording.before, wording.after, palFile, "  "),
        // A referral's rationale is already on the row's own line ("referred to the human: ...").
        ...(wording.rationale && wording.wording !== "needs-human-review" ? [`Rationale: ${wording.rationale}`] : []),
      ];
    };
    if (details && !compact) for (const item of report.items) {
      if (!item.selectionId) continue;
      const code = bySelection.get(item.selectionId);
      const wording = wordingBySelection.get(item.selectionId);
      if (!code && !wording) continue;
      item.evidence = {
        baseline: code?.baseline === "assessed" || code?.baseline === "initial" ? code.baseline : "unavailable",
        changes: wording ? [{ field: "wording", before: wording.before?.wording ?? null, after: wording.after?.wording ?? null }] : [],
        // The record keeps fingerprints of code, never its text: no hunks to show (Git holds the earlier text).
        hunks: [],
        proof: code?.proof.tests.flatMap(({ cases, file, outcome }) => cases.map((name) => ({
          case: name, file, outcome, fresh: outcome === "unverified" ? null : true,
        }))) ?? [],
        omitted: { hunks: 0, lines: 0 },
      };
    }
    let closableItems: { selectionId: string; root: string; file?: string; onAgreement?: boolean }[] = [];
    let waitingCounts = { human: 0, agent: 0, blocked: 0 };
    // status's open items, as its open-items sentence counts them (`CommandResult.open`).
    let openCounts: CommandResult["open"];
    // The rules the human's items name, for the open-items sentence verify prints after closing.
    let humanRuleNames: string[] = [];
    let valueChangeSlugs: string[] = [];
    const sections: NonNullable<CommandResult["sections"]> = [];
    const section = (title: string, lines: string[]) => {
      if (lines.length) sections.push({ title, lines: lines.flatMap((line) => line.split("\n")) });
    };
    const { implementation, review, humanReview } = report.activeCounts;
    // The scope rides on the headline: one line, not a section.
    let glanceTitle: string | null = null;
    // `status changed`: the files that differ from the record, named in the title; when nothing differs, the
    // whole workspace (and only then its workspace-wide lines).
    const changedFiles = command === "status" && inputs.length === 1 && inputs[0] === "changed" ? [...new Set([
      ...changes.flatMap((change) => { try { return facts(change).flatMap(({ ranges = [], file }) => [...(file === undefined ? [] : [file]), ...ranges.map((range) => range.file)]); } catch { return []; } }),
      ...agreement.changes.flatMap(({ key }) => { try { return [(JSON.parse(key) as unknown[])[1] as string]; } catch { return []; } }),
    ].filter((file) => typeof file === "string" && file).map((file) => repoFile(mapping, file)))].sort() : null;
    const wide = agreement.targets.workspace && !changedFiles?.length;
    // `changed` scopes the edits; the worklist's problems are the workspace's (they block verify wherever they are):
    // those outside the changed files are said on the title, so a file the title does not name is not a puzzle.
    const outsideChanged = changedFiles?.length ? report.items.filter((item) => item.active && item.kind === "diagnostic"
      && !changedFiles.includes(repoFile(mapping, (item.current.code ?? item.previous.code)?.path ?? ""))).length : 0;
    const changedTitle = changedFiles === null ? "" : changedFiles.length
      ? ` (${count(changedFiles.length, "file differs", "files differ")} from the record: ${changedFiles.join(", ")}${outsideChanged ? `; and the ${count(outsideChanged, "error")} present anywhere in the workspace, which ${outsideChanged === 1 ? "blocks" : "block"} verify` : ""})`
      : " (nothing differs from the record; showing the whole workspace)";
    const scopeLine = (inputs.map((input) => result.renamedTo.has(input)
      ? `${input} (renamed to ${result.renamedTo.get(input)} in PAL, not agreed yet: shown under the new slug)` : input).join(", ") || "the whole workspace")
      // The title names a view flag (G15).
      + changedTitle
      + (command === "decisions" || command === "review" || command === "status" ? `${details ? " --details" : ""}${command === "decisions" && options.all ? " --all" : ""}` : "");
    if (command === "decisions" && glance) {
      // The human's glance: every rule, one line each, by the file where it is marked (decisions-glance.ts).
      // Each rule's open items, from the report's roots of that rule, by who closes them (as activeCounts counts them).
      const open = new Map<string, { human: number; agent: number; implement: number }>();
      const reportItems = new Map(report.items.map((item) => [item.id, item]));
      for (const root of report.roots) {
        if (!root.slug) continue;
        const counts = open.get(root.slug) ?? { human: 0, agent: 0, implement: 0 };
        for (const id of root.primary) {
          const item = reportItems.get(id);
          if (!item?.active) continue;
          counts[item.closableBy === "human" ? "human" : item.closableBy === "agent" ? "agent" : "implement"]++;
        }
        open.set(root.slug, counts);
      }
      const rules = glanceRules(mapping, decisionRows, changedRules, open, filing);
      // Listed by a filter only through what it serves, or by its marked code: the row says how.
      const why = new Map(asked ? rules.map((rule) => [rule.slug, whyFiled(filing!.intents.get(rule.slug), ask, mapping.glossary)] as const) : []);
      let waitingCache: Map<string, string> | null = null;
      const waitingMap = () => (waitingCache ??= new Map([...waitingParts(mapping, options.root)].map(([slug, part]) => [slug, waitingWords(part)!])));
      glanceFields = rules;
      // --match names itself and what it found of how many.
      // How a word matches, said with the words given: at the start of a word, and without its ending (`delet…`).
      const forms = words.map((word) => { const cut = word.replace(/(?:ations?|ions?|ing|ed|es|e|s)$/, ""); return `${cut.length >= 4 ? cut : word}…`; });
      if (words.length) glanceTitle = `--match ${shellWord(options.match ?? "")} (${rules.length} of ${count(standing.size, "intent")}${partial ? "" : `; ${words.length > 1 ? "every word must match" : "the word must match"}, as the start of a word: ${forms.join(", ")}`})`;
      // A filter names itself and how many it lists: `17 intents in domain finance`.
      if (asked) glanceTitle = `${glanceTitle ? `${glanceTitle}, ` : ""}${count(rules.length, "intent")} ${filedWords(ask)}`;
      // Every doubt note of the workspace, beside the count of intents with one (status counts the notes).
      // A doubt filed under an alarm category is counted with those; one under a project category is still a doubt.
      const doubtNotes = searchNotes(mapping, ["doubt"], undefined, () => true).filter((note) => note.match === "exact" && !hasAlarm(note.categories)).length;
      section("Intents", rules.length ? [...partialLine, glanceSummary(rules, waitingMap(), words.length || asked ? undefined : doubtNotes,
        servesAnything(mapping) ? storyCounts(mapping, rules.map(({ slug }) => slug)) : undefined), ...glanceLines(rules, waitingMap(), words, why)]
        : [words.length ? `No intent holds ${words.map((word) => `"${word}"`).join(" and ")}${asked ? ` and is ${filedWords(ask)}` : ""}. Every intent, one line each: pal-cli decisions`
          : asked ? `No intent is ${filedWords(ask)}. Every intent, one line each: pal-cli decisions` : "No governing intents found.",
          ...bareWordNotes(mapping, inputs, "decisions")]);
      // The commands with this output's own first rule, file and spot.
      const first = rules[0];
      const firstFile = rules.find((rule) => rule.line !== null)?.file ?? first?.file;
      const firstSpot = rules.find((rule) => rule.line !== null);
      if (first) section("Next step", [
        `One intent in full: pal-cli decisions ${shellWord(`!${first.slug}`)}`,
        ...(firstFile ? [`A file's intents in full: pal-cli decisions ${shellWord(firstFile)}`] : []),
        ...(words.length && firstSpot ? [`One spot in the code: pal-cli context ${shellWord(`${firstSpot.file}:${firstSpot.line}`)}`] : []),
        words.length || asked ? "Every intent, one line each: pal-cli decisions" : "Every intent in full: pal-cli decisions . --all",
      ]);
      section("Potential impact", impactLines(impact?.hints ?? []));
    } else if (command === "decisions") {
      // A file or folder: the rules marked in it in full; rules in force over the whole source but marked elsewhere
      // (sign-in for every route) in one line, so the file's own rules stand out.
      // Files and folders only: a symbol or a line target names code inside a file, not a path to fold by.
      const isPath = (input: string) => mapping.catalog.has(input) || [...mapping.catalog.keys()].some((file) => file.startsWith(`${input}/`));
      const scopePaths = agreement.targets.workspace || words.length ? [] : inputs.filter((input) => !input.startsWith("!")).map((input) => input.replace(/^\.\//, "").replace(/\/$/, "")).filter(isPath);
      const markedInScope = (entry: { key: string }) => {
        const slug = (JSON.parse(entry.key) as unknown[])[3] as string;
        const intent = mapping.intents.intents.find((one) => one.slug === slug);
        return !intent || !intent.spans.length || intent.spans.some((span) => scopePaths.some((path) => span.file === path || span.file.startsWith(`${path}/`))) ||
          scopePaths.some((path) => intent.file === path || intent.file.startsWith(`${path}/`) || intent.file.startsWith(`pal/${path}`));
      };
      const elsewhere = scopePaths.length && inputs.length === scopePaths.length ? decisionRows.filter((entry) => entry.standing === "agreed" && !markedInScope(entry)) : [];
      const visibleRows = elsewhere.length ? decisionRows.filter((entry) => !elsewhere.includes(entry)) : decisionRows;
      // A file or folder: its own rules, then only the parent decisions those rules name (transitively), apart.
      const slugOf = (entry: { key: string }) => (JSON.parse(entry.key) as unknown[])[3] as string;
      const isParent = (entry: { key: string }) => { const one = mapping.intents.intents.find(({ slug }) => slug === slugOf(entry)); return !!one?.under.length && !one.spans.some(({ from }) => from === "marker"); };
      const parentRows = (() => {
        if (!scopePaths.length) return [];
        const own = visibleRows.filter((entry) => !isParent(entry));
        const named = new Set<string>();
        const visit = (slug: string) => { for (const reason of mapping.intents.intents.find((one) => one.slug === slug)?.reasons ?? []) if (!named.has(reason)) { named.add(reason); visit(reason); } };
        for (const entry of own) visit(slugOf(entry));
        return visibleRows.filter((entry) => isParent(entry) && named.has(slugOf(entry)));
      })();
      const scopedRows = scopePaths.length ? visibleRows.filter((entry) => !isParent(entry)) : visibleRows;
      // A PAL file asked for: its own intents, then (apart, labelled) the ones other PAL files write that apply here.
      const palInputs = inputs.map((input) => input.replace(/^\.\//, "")).filter((input) => mapping.workspace.files.some(({ path }) => path === input));
      const otherPal = palInputs.length && palInputs.length === inputs.length ? scopedRows.filter((entry) => !palInputs.includes((JSON.parse(entry.key) as unknown[])[1] as string)) : [];
      const ownRows = otherPal.length ? scopedRows.filter((entry) => !otherPal.includes(entry)) : scopedRows;
      // A file or folder lists its intents in the glance's order (by file; those whose code refuses something first).
      const keyOf = new Map(scopePaths.length ? ownRows.map((entry) => [entry, glanceKey(mapping, slugOf(entry))] as const) : []);
      const shownRows = scopePaths.length ? [...ownRows].sort((a, b) => { const [x, y] = [keyOf.get(a)!, keyOf.get(b)!];
        return x.file.localeCompare(y.file) || Number(y.refuses) - Number(x.refuses) || x.line - y.line; }) : ownRows;
      const limit = agreement.targets.workspace && !options.all && !words.length ? 10 : shownRows.length;
      // --all names every one (it promised to); else three and the count.
      const shownElsewhere = options.all ? elsewhere : elsewhere.slice(0, 3);
      // The real commands: a rule of this output, by its slug.
      const oneSlug = (elsewhere[0] ? (JSON.parse(elsewhere[0].key) as unknown[])[3] as string : null);
      // Source-wide rules marked in other files: one line each, said as every command says them (docs workflow/reading).
      const wideLine = (key: string) => {
        const slug = (JSON.parse(key) as unknown[])[3] as string;
        const one = mapping.intents.intents.find((intent) => intent.slug === slug);
        const files = new Set(one?.spans.filter(({ from }) => from === "marker").map(({ file }) => file) ?? []).size;
        const source = mapping.workspace.config?.sources.find(({ pal }) => one?.file.startsWith(`${pal}/`));
        const under = source ? (source.path === "." ? "every file" : `every file under ${source.path}/`) : "every file";
        return `  source-wide intent [${slug}] (${one ? `${one.file}:${one.intent.pos.line}; ` : ""}applies in ${under}; marked in ${files} ${files === 1 ? "file" : "files"})`;
      };
      void shownElsewhere;
      // What --details adds for one rule asked for by name: said on the title, or, under the title, that it adds nothing.
      const namedOne = named && inputs.length === 1 ? inputs[0]!.slice(1) : null;
      const servesNone = !!namedOne && !(mapping.intents.intents.find(({ slug }) => slug === namedOne)?.reasons.length);
      if (details && namedOne && !rulesUnder(mapping, namedOne).length) section("", [servesNone ? "--details adds nothing for this intent: no intent serves it and it serves none."
        : "--details adds nothing for this intent: no intent serves it, and what it serves is printed in full without it."]);
      if (elsewhere.length) section("Also in force here", [...elsewhere.map(({ key }) => wideLine(key)),
        `  See (one in full): pal-cli decisions ${shellWord(`!${oneSlug}`)}`]);
      if (details && namedOne) glanceTitle = rulesUnder(mapping, namedOne).length ? `${scopeLine} (with the intents that serve it)` : scopeLine;
      // A cut list says so where it starts too, or it reads as complete (the full notice stays at the end).
      // A chain of reasons several rules share: in full under the first, named under the rest.
      const chainsShown = new Map<string, string>();
      const decisionRow = (entry: (typeof shownRows)[number], index: number): string[] => {
        const [, file, , slug] = JSON.parse(entry.key) as [unknown, string, unknown, string];
        // Only a case added or dropped: the rule's own text stays agreed while the case waits.
        const was = recordedAgreements.find(({ key }) => key === entry.key);
        const casesOnly = (() => {
          if (entry.standing !== "proposed" || !was) return "";
          try {
            const [a, b] = [was, entry].map(({ wording }) => JSON.parse(reducedWording(wording)) as { text?: string; cases?: { name: string }[] });
            if (a!.text !== b!.text) return "";
            const names = (value: typeof a) => new Set((value!.cases ?? []).map(({ name }) => name));
            const added = [...names(b)].filter((name) => !names(a).has(name)).map((name) => `adds case [${name}]`);
            const dropped = [...names(a)].filter((name) => !names(b).has(name)).map((name) => `drops case [${name}]`);
            if (!added.length && !dropped.length) return "";
            // Said at the level it applies (docs workflow/reading): the rule's words are agreed, the case is not.
            const newCases = [...names(b)].filter((name) => !names(a).has(name));
            // The one phrase for a case that waits (G30): counted, then each case named with "new".
            return newCases.length && !dropped.length ? `; ${count(newCases.length, "case")} not agreed yet (${newCases.map((name) => `[${name}], new`).join("; ")})`
              : ` (${[...added, ...dropped].join(", ")}; the intent's words are agreed)`;
          } catch { return ""; }
        })();
        const reasonsOnly = entry.standing === "proposed" && was && !casesOnly ? reasonChangeText(was, entry as AgreementEntry) : null;
        const intent = mapping.intents.intents.find((one) => one.slug === slug);
        const drift = changedRules.has(slug) ? ` · its code changed since it was agreed` : "";
        const marked = intent?.spans.filter(({ from }) => from === "marker") ?? [];
        const at = [...new Set(marked.map(({ file: path, start, end }) => `${path}:${start}${end > start ? `-${end}` : ""}`))];
        // One rule asked for by name ('!slug'): every place, as its hint promises.
        const room = inputs.length === 1 && inputs[0]!.startsWith("!") ? at.length : 6;
        const markedLines = at.length ? [`  Marked at: ${at.slice(0, room).join(", ")}${at.length > room ? `, and ${at.length - room} more; every one: pal-cli decisions ${shellWord(`!${slug}`)}` : ""}`]
          : intent?.under.length ? ["  Marked at: nowhere (served by others, no marker needed: the intents that serve it are marked)"] : ["  Marked at: nowhere (not marked in the code yet)"];
        // One intent by name, marked over a range that holds several routines (a file-level marker): what it covers.
        if (inputs.length === 1 && inputs[0]!.startsWith("!")) {
          const seenRanges = new Set<string>();
          for (const span of marked) {
            const key = `${span.file}:${span.start}-${span.end}`;
            if (seenRanges.has(key)) continue;
            seenRanges.add(key);
            const held = coveredBy(mapping, span.file, span.start, span.end);
            if (held.routines.length < 2) continue;
            markedLines.push(`    ${key} covers ${count(held.routines.length, "routine")}, ${count(held.entries, "entry", "entries")}`,
              `    See (what it covers): pal-cli context ${shellWord(`${span.file}:${span.start}`)}`);
          }
        }
        const reasons = reasonLines(mapping, slug, details, chainsShown);
        const hasReasons = reasons.some((line) => line.startsWith("  Serves"));
        // A file's view states its order (refusing intents first): the row says which refuse.
        const refusesMark = scopePaths.length && shownRows.length > 1 && keyOf.get(entry)?.refuses ? ", refuses" : "";
        // Its own slots after its slug; listed by a filter through what it serves or by its marked code: how.
        const slots = filing ? ownSlots(filing.intents.get(slug)) : "";
        const filedHow = asked ? whyFiled(filing!.intents.get(slug), ask, mapping.glossary).map((line) => `  ${line}`) : [];
        return [...(index ? [""] : []), `[${slug}]${slots ? ` ${slots}` : ""}  ${casesOnly.startsWith(";") ? "agreed" : entry.standing}${refusesMark}${casesOnly}${reasonsOnly ? ` (${reasonsOnly})` : ""}${drift}`,
          ...filedHow,
          `  PAL at ${file}:${intent?.intent.pos.line ?? 1}`, ...decisionWordLines(mapping, entry, intent),
          // Where the code enforces it: the question a reader asks next.
          ...markedLines,
          ...(hasReasons ? [] : ["  Serves: none"]),
          ...reasons,
          ...ruleNoteLines(mapping, slug, "  "),
          ...(drift ? [`  What changed: pal-cli review ${shellWord(`!${slug}`)}`] : []),
          ...("assessment" in entry ? [`  Agent assessment: ${entry.assessment.rationale}`] : [])];
      };
      if (asked) glanceTitle = `${glanceTitle ?? scopeLine}, ${count(shownRows.length, "intent")} ${filedWords(ask)}`;
      section("Intents", shownRows.length ? [...partialLine, ...(scopePaths.length && shownRows.length > 1 ? [GLANCE_ORDER] : []),
        ...(shownRows.length > limit ? [`  (the first ${limit} of ${shownRows.length}; the Next step names every one)`] : []), ...shownRows.slice(0, limit).flatMap((entry, index) => decisionRow(entry, index))] : [asked ? `No intent here is ${filedWords(ask)}. Every intent, one line each: pal-cli decisions`
        : words.length ? `No intent holds ${words.map((word) => `"${word}"`).join(" and ")}. Every intent in full: pal-cli decisions . --all`
        : scopePaths.length ? `No intent is marked here. The intents this file's calls reach, per routine (DECIDES): pal-cli context ${shellWord(scopePaths[0]!)}` : "No governing intents found.", ...bareWordNotes(mapping, inputs, "decisions")]);
      // A file whose code runs only as rules marked elsewhere allow (a router mounted in development only).
      const shownSlugs = new Set(decisionRows.map(({ key }) => (JSON.parse(key) as unknown[])[3] as string));
      const usedBy = inputs.map((input) => input.replace(/^\.\//, "")).filter((input) => mapping.catalog.has(input))
        .flatMap((file) => markedWhereUsed(mapping, file, shownSlugs));
      if (usedBy.length) section("Intents marked where other files use this code (they may decide when it runs)", usedBy.flatMap(({ slug, text, places }) =>
        [`  [${slug}] ${quoted(text)}`, `    at ${places.map(({ file, line, uses }) => `${file}:${line} (${uses})`).join(", ")}`]));
      if (otherPal.length) section("Also in force here (written in other .pal files)", otherPal.flatMap((entry, index) => decisionRow(entry, index)));
      if (parentRows.length) section("What these intents serve", parentRows.flatMap((entry, index) => decisionRow(entry, index)));
      if (alsoGoverning.length) {
        const routineFile = mapping.intents.intents.find(({ slug }) => slug === alsoGoverning[0])?.spans.find(({ from }) => from === "marker")?.file;
        section("Also marked in the same routines", [`  ${alsoGoverning.map((slug) => `[${slug}]`).join(", ")} · the same routines hold their markers: an edit there may affect them too`,
          ...(routineFile ? [`  List: pal-cli decisions ${shellWord(routineFile)}`] : [])]);
      }
      // One rule by name: where to read its code, and how to check it.
      const one = namedOne ? mapping.intents.intents.find(({ slug }) => slug === namedOne) : undefined;
      const spot = one?.spans.find(({ from }) => from === "marker");
      if (one && !(shownRows.length > limit)) section("Next step", [
        ...(spot ? [`Open (the code and what must stay true around it): pal-cli context ${shellWord(`${spot.file}:${spot.start}`)}`] : []),
        `Run (check it): pal-cli verify ${shellWord(`!${one.slug}`)}`,
        ...(waitingParts(mapping, options.root).has(one.slug) ? [`See (what waits for the human's yes): pal-cli review ${shellWord(`!${one.slug}`)}`] : []),
        ...(details || !rulesUnder(mapping, one.slug).length ? [] : [`List (the intents that serve it, each with where it is marked): pal-cli decisions ${shellWord(`!${one.slug}`)} --details`]),
        `See (what changing it would reopen): pal-cli survey --view intents ${shellWord(`!${one.slug}`)}`,
      ]);
      else if (shownRows.length > limit) section("Next step", [
        (() => {
          // A case-only wait is not a proposed intent (G30): the intent's words are agreed, one of its cases is not.
          const waitingNow = waitingParts(mapping, options.root);
          const open = decisionRows.filter(({ standing }) => standing !== "agreed").map(({ key }) => (JSON.parse(key) as unknown[])[3] as string);
          const casesOnly = open.filter((slug) => { const part = waitingNow.get(slug); return !!part && !part.rule; }).length;
          const proposed = open.length - casesOnly;
          const parts = [...(proposed ? [`${proposed} proposed`] : []), ...(casesOnly ? [`${casesOnly} with a case not agreed yet`] : [])];
          return `Showing ${limit} of ${shownRows.length} intents${parts.length ? ` (${parts.join(", ")}, listed first; the rest agreed)` : ""}.`;
        })(),
        "List (every one): pal-cli decisions . --all",
      ]);
      else if (shownRows.length) {
        // A file, folder or the whole workspace in full: the first rule's code, the check, every rule at a glance.
        const firstSpot = shownRows.map((entry) => mapping.intents.intents.find(({ slug }) => slug === slugOf(entry))?.spans.find(({ from }) => from === "marker")).find(Boolean);
        const check = scopePaths.length ? scopePaths.map(shellWord).join(" ") : ".";
        section("Next step", [
          ...(firstSpot ? [`Open: pal-cli context ${shellWord(`${firstSpot.file}:${firstSpot.start}`)}`] : []),
          `Run: pal-cli verify ${check}`,
          check === "." ? "List (every intent, one line each): pal-cli decisions" : "List (every intent of the workspace): pal-cli decisions",
        ]);
      }
      section("Potential impact", impactLines(impact?.hints ?? []));
    } else {
      const scopeArgs = inputs.length ? inputs : ["."];
      const bucketOf = new Map(report.buckets.flatMap(({ kind, roots }) => roots.map((id) => [id, kind] as const)));
      const waiting = { human: 0, agent: 0, blocked: 0 };
      const closable: { selectionId: string; root: string; file?: string; onAgreement?: boolean }[] = [];
      // Value changes shown to the human: saved with the view, so resolve --value-unrelated can close what this showed.
      const valueIds: string[] = [];
      const valueSlugs = new Set<string>();
      const isWork = (item: (typeof report.items)[number] | undefined) => !!item?.active && (item.category === "Implementation" || item.kind === "diagnostic" || item.kind === "implementation");
      for (const root of report.roots) for (const id of root.primary) {
        const item = report.items.find((entry) => entry.id === id);
        if (!item?.active || item.category === "Implementation" || item.kind === "diagnostic") continue;
        // A code row that changes a value the rule states is the human's, as its bucket says.
        const referred = (() => { const row = codeBySelection.get(item.selectionId ?? ""); return !!row && (referral(row) !== null || lostMarker(row) || weakened(row)); })();
        const valueChange = !options.valueUnrelated && (() => { const row = codeBySelection.get(item.selectionId ?? ""); return !!row && changedRuleValues(mapping, row).length > 0; })();
        if (valueChange && item.selectionId) {
          valueIds.push(item.selectionId);
          const row = codeBySelection.get(item.selectionId);
          for (const slug of row ? facts(row).flatMap((fact) => fact.slugs ?? []) : []) valueSlugs.add(slug);
        }
        const human = closableBy({ kind: item.kind, escalated: wordingBySelection.get(item.selectionId ?? "")?.wording === "needs-human-review" || valueChange || referred }) === "human";
        // The human's wording never waits for code; the agent's items wait while their root still has implementation work.
        if (human) waiting.human++;
        else if (bucketOf.get(root.id) === "blocked" || root.primary.some((other) => isWork(report.items.find((entry) => entry.id === other)))) waiting.blocked++;
        else {
          waiting.agent++;
          // The file the item sits in: verify names it when map problems elsewhere hold a wider scope.
          const file = (item.current.code ?? item.previous.code)?.path;
          if (item.selectionId) closable.push({ selectionId: item.selectionId, root: root.primitive.label, ...(file ? { file } : {}), ...(item.onAgreement ? { onAgreement: true } : {}) });
        }
      }
      closableItems = closable;
      valueChangeSlugs = [...valueSlugs].sort();
      waitingCounts = waiting;
      if (command === "review" && options.remember !== false && !inputs.includes("changed")) saveReviewView(options.root, result.scope, [...closable.map(({ selectionId }) => selectionId), ...valueIds]);
      const reviewItems = waiting.human + waiting.agent + waiting.blocked;
      // The same callers under several blocks (each stage of one routine): listed the first time, then named.
      // Keyed by the block that showed them first: that block, rendered again, shows them in full.
      const callersShown = new Map<string, { owner: string; label: string }>();
      const callerLines = (slug: string, indent: string, found?: { items: Dependent[]; more: number }, limit = 8, owner = slug) => {
        const intent = found ? null : mapping.intents.intents.find((entry) => entry.slug === slug);
        if (!found && !intent) return [];
        const { items, more } = found ?? dependents(mapping, intent!, limit);
        const key = JSON.stringify([items.map((dependent) => `${dependent.file}:${dependent.line}:${dependent.symbol}`), more]);
        const earlier = items.length ? callersShown.get(key) : undefined;
        if (earlier && earlier.owner !== owner) return [`${indent}Callers that rely on it: the same ${items.length + more === 1 ? "one" : items.length + more} as ${earlier.label}.`];
        if (items.length && !earlier) callersShown.set(key, { owner, label: slug ? `for [${slug}] above` : `for ${owner} above` });
        return [...items.map((dependent, index) => `${indent}${index ? "  " : "Callers that rely on it (found by reference; read each and test its behavior): "}${dependent.symbol} (${dependent.file}:${dependent.line})${callSite(options.root, dependent)}`),
          ...(more ? [`${indent}  ${more} more · pal-cli refs <symbol> --up`] : [])];
      };
      // A changed rule: name the code that relies on it, so the agent checks it before closing.
      const rootLines = (root: (typeof report.roots)[number], rows: typeof report.items) => {
        // A changed flow: the callers of its routine rely on the order of its stages.
        const flowRow = (row: (typeof rows)[number]) => row.active && /stage/i.test(`${row.kind} ${row.category} ${row.label} ${row.reason}`);
        if (root.primitive.kind !== "intent" && root.location?.path.endsWith(".pal") && rows.some(flowRow)) {
          const at = root.location;
          const routine = mapping.declarations.filter(({ file, symbol, node }) => file === at.path && symbol && node.pos.line <= at.line)
            .sort((a, b) => b.node.pos.line - a.node.pos.line)[0];
          if (!routine?.symbol) return [];
          const code = mapping.catalog.get(routine.symbol.file)?.scan.symbols.find(({ id }) => id === routine.symbol!.id);
          const lines = code ? callerLines("", "    ", dependentsAt(mapping, routine.symbol.file, code.range.start.line, "flow"), 8, root.primitive.label) : [];
          const again = lines.length === 1 && lines[0]!.includes("Callers that rely on it: the same");
          return lines.length ? [...lines, ...(again ? [] : ["    Check each still holds with the changed flow before closing."])] : [];
        }
        const slug = root.primitive.kind === "intent" ? /^Intent \[([^\]]+)\]/.exec(root.primitive.label)?.[1] : undefined;
        // A stale marker row already names them.
        // Only a changed agreed rule names its callers: never-agreed wording changes nothing they rely on.
        const changedRule = rows.some((row) => row.active && row.kind === "wording" && /Changed agreed wording/.test(`${row.label} ${row.reason}`));
        // A rule enforced in several places: the Location line names its first marker; list them all.
        const markers = slug ? [...new Set(mapping.intents.intents.filter((intent) => intent.slug === slug)
          .flatMap(({ spans }) => spans.filter(({ from }) => from === "marker").map(({ file, start }) => `${file}:${start}`)))] : [];
        const markerLine = markers.length > 1 ? [`    Enforced at ${markers.length} markers: ${markers.join(", ")}`] : [];
        if (!slug || !changedRule || rows.some((row) => row.kind === "marker_stale")) return markerLine;
        const lines = callerLines(slug, "    ", undefined, 3);
        const again = lines.length === 1 && lines[0]!.includes("Callers that rely on it: the same");
        return [...markerLine, ...(lines.length ? [...lines, ...(again ? [] : ["    Check each still holds under the changed intent; close them with this intent's agent rows."])] : [])];
      };
      // Under a changed routine's code rows: how many tests call it directly, and the command that lists them (with
      // the tests that reach it further away), tagged or not.
      // A routine's tests are said once in the whole output: a later row under another intent names the same routine,
      // and its two lines would be the same sentence again.
      const testsShown = new Set<string>();
      const testLines = (rows: typeof report.items) => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const row of rows) {
          const at = row.kind === "code" || row.kind === "evidence" ? row.current.code : null;
          const file = at ? mapping.catalog.get(at.path) : undefined;
          const routine = at && file && !file.test ? enclosingSymbol(file.scan.symbols, at.line, ROUTINES) : null;
          if (!routine || seen.has(`${file!.path}#${routine.id}`) || seen.size >= 3) continue;
          seen.add(`${file!.path}#${routine.id}`);
          if (testsShown.has(`${file!.path}#${routine.id}`)) continue;
          testsShown.add(`${file!.path}#${routine.id}`);
          const count = testsReaching(mapping, [{ file: file!.path, id: routine.id }]).units.length;
          out.push(`    Tests that call ${routine.name} directly: ${count || "none"} (context lists them, and the tests that reach it further away).`,
            `    List: pal-cli context ${symbolId(mapping, file!.path, routine.id)}`);
        }
        return out;
      };
      const implementationLines = (item: (typeof report.items)[number]) => {
        // The @owner right after the slug, not an "@" in the rule's words ("=, +, -, @, or |").
        const ownerIn = (text: string) => /^\s*\/?pal-(?:intent|proof):\s*\S+\s+@(\S+)/.exec(text)?.[1];
        if (item.kind !== "marker_stale") return undefined;
        const location = item.current.code;
        let marker = mapping.intents.stale.find(({ file, line }) => file === location?.path && line === location.line);
        if (!marker || !location) return undefined;
        const tag = marker.case === null ? "marker" : "proof tag";
        // A rename only when the routine PAL names is the one missing from the code (not some other decl_missing).
        const named = ownerIn(marker.expected);
        const renamedSide = !!named && !ownerIn(marker.written) && status.implement.some((item) => item.kind === "decl_missing" &&
          new RegExp(`Implement ${named.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `).test(item.action ?? ""));
        // The marker already sits inside the owner PAL names (it only lost its @owner and words): say that, not "moved".
        const owner = ownerIn(marker.expected);
        const ownerSymbol = owner ? mapping.catalog.get(location.path)?.scan.symbols.find(({ id }) => id === owner) : undefined;
        const insideOwner = !!ownerSymbol && ownerSymbol.range.start.line <= location.line && location.line <= lastLine(ownerSymbol.range);
        // Inside the very routine PAL names, a marker needs no @owner: only its words differ, so show the line without it.
        const ownRoutine = insideOwner && ROUTINES.has(ownerSymbol!.kind) && !ownerIn(marker.written);
        const withOwner = marker.expected;
        if (ownRoutine) marker = { ...marker, expected: marker.expected.replace(` @${owner}`, "") };
        return [
          `    - ${tag === "marker" ? "Marker" : "Proof tag"} differs from PAL`,
          // A rename on one side: lead with that, before the "requires" line suggests an @owner.
          ...(renamedSide
            ? ["      A decl_missing below names a routine PAL has and the code lacks: if you renamed it in code, rename the PAL routine line; your marker is then right as written (do not add @owner)."] : []),
          // The same words on both sides: only the place differs, so printing them twice says nothing.
          ...(marker.expected === marker.written && !renamedSide
            ? [`      Its words agree with PAL at ${location.path}:${location.line}; its place does not${marker.stages.length ? `: its span must hold the code of ${marker.stages.join(", ")}, or move the intent in PAL to the routine` : ""}. How: pal-cli docs writing/markers`,
              // The line that places it, owner included: guessing an owner costs a round.
              ...(!marker.stages.length && withOwner !== marker.written ? [`      PAL requires: ${withOwner}`] : [])]
            : [`      ${renamedSide ? "PAL's old routine line would need" : "PAL requires"}: ${marker.expected}`,
              `      Code contains at ${location.path}:${location.line}: ${marker.written}`]),
          ...(insideOwner && !ownRoutine && !ownerIn(marker.written) ? [`      The marker is inside ${owner} but lacks its @${owner}${!marker.written.replace(/^\s*\/?pal-(?:intent|proof):\s*\S+/, "").trim() ? " and the intent's words" : ""}: write it as PAL requires above.`] : []),
          ...(!!ownerIn(marker.expected) && !ownerIn(marker.written) && !renamedSide && !insideOwner && !ownRoutine ? [
            "      The marker sits outside the routine PAL names. Most often: the marker was moved, or a routine was renamed on one side only.",
            "      Move the marker into the routine PAL names, or rename the other side to match (a rename is a fix, the wording stays agreed): a decl_missing for the old name means the code was renamed, so rename the PAL routine line.",
            "      Add the @owner only when this code truly enforces the intent on that routine's behalf; the routine itself then has no marker. How: pal-cli docs writing/markers"] : []),
          // A changed intent text: its proof tests may still assert the old wording.
          ...(marker.case === null ? [...new Set(mapping.intents.intents.filter(({ slug }) => slug === marker.slug)
            .flatMap(({ cases }) => cases.flatMap(({ tests }) => tests.map(({ file, test, line }) => testPlace(mapping, file, test, line)))))]
            .slice(0, 8).map((test, index) => `${index ? "        " : "      Re-check its proof tests: "}${test}`) : []),
          // A changed rule can break the code that relies on it, not only its own code.
          ...(marker.case === null ? callerLines(marker.slug, "      ") : []),
          ...(renamedSide ? ["      Next: rename the PAL routine line to the code's name; the marker then matches; then its proof tests:", `        pal-cli verify ${shellWord(`!${marker.slug}`)} --run`]
            : [`      Next: which side is right? PAL (an agreed intent the task did not change): update the ${tag}. The code's words (the task changed the intent): capture rewords PAL, by:`,
              `        pal-cli capture ${shellWord(location.path)}`,
              `      Then check that the implementation${marker.case === null && callerLines(marker.slug, "").length ? " and its callers still satisfy" : " still satisfies"} PAL, and run its proof tests after the work:`,
              `        pal-cli verify ${shellWord(`!${marker.slug}`)} --run`]),
          ...marker.stages.map((stage) => `      Include code for stage: ${stage}`),
        ];
      };
      // The human's wording item, whole (docs workflow/reading): the rule and what changed, where it is in PAL and in
      // the code, each new case with its words and its proof test's last run, why it is theirs, and its item id.
      const proofRuns = new Map<string, ReturnType<typeof proofEvidence>["tests"]>();
      const runOf = (slug: string, name: string) => {
        if (!proofRuns.has(slug)) proofRuns.set(slug, proofEvidence(mapping, [], [slug], options.root).tests);
        const test = proofRuns.get(slug)!.find(({ cases }) => cases.includes(`${slug}/${name}`));
        if (!test) return "";
        const outcome = test.outcome as string;
        const ran = "recorded_at" in test && typeof test.recorded_at === "string";
        return outcome === "stale" && "was" in test ? ` (last run ${String(test.was)}; files changed since)` : outcome === "unverified" && !ran ? " (not run yet)" : ` (last run ${outcome})`;
      };
      const number = (n: number) => ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][n] ?? String(n);
      const humanBlock = (root: (typeof report.roots)[number], rows: typeof report.items): string[] | undefined => {
        const slug = root.slug;
        const proposal = rows.map((row) => wordingBySelection.get(row.selectionId ?? "")).find(Boolean);
        const intent = slug ? mapping.intents.intents.find((one) => one.slug === slug) : undefined;
        if (!slug || !proposal || proposal.wording === "needs-human-review" || proposal.label.includes(" renamed to ")) return undefined;
        type Stored = { text?: string; cases?: { name: string; text: string }[] };
        const read = (entry: AgreementEntry | null): Stored | null => { try { return entry ? JSON.parse(reducedWording(entry.wording)) as Stored : null; } catch { return null; } };
        const [was, reduced] = [read(proposal.before), read(proposal.after)];
        // The words themselves, from PAL as it is now (the record keeps fingerprints only).
        const now: Stored | null = reduced && intent ? { text: intent.intent.text.replace(/\s+/g, " ").trim(),
          cases: (reduced.cases ?? []).map(({ name }) => ({ name, text: (intent.intent.cases.find((one) => one.name === name)?.text ?? "").replace(/\s+/g, " ").trim() })) } : reduced;
        const textChangedRaw = !!was && !!reduced && was.text !== reduced.text;
        const names = (value: Stored | null) => (value?.cases ?? []).map(({ name }) => name);
        const added = (now?.cases ?? []).filter(({ name }) => was && !names(was).includes(name));
        const dropped = names(was).filter((name) => now && !names(now).includes(name));
        const textChanged = textChangedRaw;
        const reasonsOnly = !!was && !!now && !textChanged && !added.length && !dropped.length;
        if (reasonsOnly) return undefined;
        const state = !was ? "new intent, not agreed yet" : !now ? "removed from PAL" : textChanged ? "wording changed"
          : `wording unchanged; ${[...(added.length ? [`${number(added.length)} ${added.length === 1 ? "case" : "cases"} added`] : []), ...(dropped.length ? [`${number(dropped.length)} ${dropped.length === 1 ? "case" : "cases"} dropped`] : [])].join(", ")}`;
        const spans = [...new Set((intent?.spans ?? []).filter(({ from }) => from === "marker").map(({ file, start, end }) => `${file}:${start}${end > start ? `-${end}` : ""}`))];
        const palFile = intent?.file ?? (JSON.parse(proposal.key) as unknown[])[1] as string;
        const palAt = `PAL at ${palFile}:${intent?.intent.pos.line ?? proposal.pal?.line ?? 1}`;
        const marked = spans.length ? ` · marked at ${spans[0]}${spans.length > 1 ? `, and ${spans.length - 1} more places` : ""}` : " · not marked in the code";
        const git = gitDiff(options.root, [palFile]) !== null;
        const earlier = git ? ["    Agreed before: not kept as text; see it with", `      git log -p -- ${shellWord(palFile)}`] : ["    Agreed before: not kept as text (no Git here to show it)"];
        const caseLines = (cases: { name: string; text: string }[], title: string) => {
          const testsOf = (name: string) => intent?.cases.find((one) => one.name === name)?.tests ?? [];
          // One form for the block's tests: when one name goes under its place, every name does.
          const split = Math.max(0, ...cases.flatMap(({ name }) => testsOf(name).map(({ file, test, line }) => placeSplits("      tested at ", testPlace(mapping, file, test, line), runOf(slug, name))))) as Split;
          return cases.flatMap(({ name, text }) => {
            const tests = testsOf(name);
            return [`    ${title} [${name}]`, `      ${quoted(text)}`,
              ...(tests.length ? tests.flatMap(({ file, test, line }) => placeLines("      tested at ", testPlace(mapping, file, test, line), runOf(slug, name), 0, split).map((one) => `${VERBATIM}${one}`)) : ["      no test tagged yet"])];
          });
        };
        const item = rows.find((row) => row.select)?.select;
        // What the root's label says beyond the rule (a markers-aligned edit) stays on its line.
        const suffix = root.primitive.label.split(" · ").slice(1).join(" · ");
        return [`  Intent [${slug}]  ${state}${suffix ? ` · ${suffix}` : ""}`, `    ${palAt}${marked}`,
          ...(!was ? [`    ${quoted(now?.text ?? "")}`, ...caseLines(now?.cases ?? [], "Case"), "    A new intent binds once the human agrees to its words."]
            : !now ? [...earlier, "    If the human removed it, record it; otherwise restore it or ask before dropping an intent they agreed."]
            : textChanged ? [`    Now: ${quoted(now.text ?? "")}`, ...earlier, ...caseLines(added, "New case"),
              "    The wording is the human's: if they made this edit, record it once the code follows; otherwise ask."]
            : [...caseLines(added, "New case"), ...dropped.map((name) => `    Dropped case [${name}] (its words as agreed are not kept as text)`),
              `    A case is part of the agreed intent, so the human agrees to ${added.length + dropped.length === 1 ? "it" : "them"} as they do to wording.`]),
          ];
      };
      // Which part of the count is whose: wordings that need the human (often left by earlier work), and the agent's.
      // The rows the human's first agreement closes by itself: counted apart, so the headline is what someone must do.
      const closingRows = report.items.filter((item) => item.active && item.closableBy === "agent" && item.onAgreement).length;
      openCounts = { human: waiting.human, yours: Math.max(0, reviewItems - waiting.human - closingRows),
        steps: report.items.filter((item) => item.active && item.category === "Implementation" && item.kind !== "diagnostic").length };
      const actionable = reviewItems - closingRows;
      // No runner configured: verify --run cannot pass here, so say what to do instead of a step that cannot happen.
      const runner = Object.keys(mapping.workspace.config?.testRunners ?? {}).length > 0;
      // Who the waiting review items are for, one line each: the human's (by rule), the agent's (and whether they can
      // close here), and the places the human's first agreement records by itself.
      const humanRulesOf = () => [...new Set(report.items.filter((item) => item.active && item.closableBy === "human")
        .flatMap((item) => [...`${item.label} ${item.reason}`.matchAll(/\[([\w-]+)\]/g)].map((match) => `[${match[1]}]`)))];
      humanRuleNames = humanRulesOf();
      // The open items in the sentence status, review and verify share (openItemsLine).
      // Where the next line is not review itself, the line names the command that lists them.
      // The rules the human's items are on, each with what waits on it (`[x] (new case [y])`): a case is no rule.
      const humanLabels = () => [...new Set(report.roots.filter((root) => root.primary.some((id) => { const item = report.items.find((entry) => entry.id === id); return !!item?.active && item.closableBy === "human"; }))
        .flatMap((root) => root.slug ?? /^Intent \[([^\]]+)\]/.exec(root.primitive.label)?.[1] ?? []))].map((slug) => ruleLabel(slug, agreement.changes));
      const waitingLines = (_named = true): string[] => {
        const yours = Math.max(0, reviewItems - waiting.human - closingRows);
        return [openItemsLine({ human: waiting.human, yours, humanRules: humanLabels(), scope: inputs })];
      };
      // The questions the notes in this scope leave for the human: doubts, and notes filed as a security matter or a
      // verified vulnerability, each named by its real category (status names them; the human answers them).
      const openQuestions = (() => {
        const scopedTo = wide ? null : changedFiles?.length ? changedFiles : inputs.map((input) => input.replace(/^\.\//, "").replace(/\/$/, ""));
        const included = (file: { path: string }) => !scopedTo || scopedTo.some((input) => input === "." || file.path === input || file.path.startsWith(`${input}/`));
        const categories = (["security", "vulnerability"] as const).map((category) => ({ category, notes: searchNotes(mapping, [], category, included) })).filter(({ notes }) => notes.length);
        const filed = new Set(categories.flatMap(({ notes }) => notes.map(({ file, line }) => `${file}:${line}`)));
        const doubts = searchNotes(mapping, ["doubt"], undefined, included).filter((note) => note.match === "exact" && !filed.has(`${note.file}:${note.line}`));
        const spans = mapping.intents.intents.flatMap(({ slug, spans: all }) => all.filter(({ from }) => from === "marker").map((one) => ({ slug, ...one })));
        const ruleAt = (file: string, line: number) => spans.filter((one) => one.file === repoFile(mapping, file) && one.start <= line && line <= one.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.slug;
        const parts = [...(doubts.length ? [count(doubts.length, "doubt")] : []), ...categories.map(({ category, notes }) => count(notes.length, `${category} note`))];
        const total = doubts.length + categories.reduce((sum, { notes }) => sum + notes.length, 0);
        const scopeFlag = scopedTo ? ` --scope ${scopedTo.map(shellWord).join(" ")}` : "";
        // Each item's kind first: a doubt is a question, a security note is a warning about the code.
        const lines = [
          ...(doubts.length ? [`${doubts.length === 1 ? "Doubt" : "Doubts"} (${doubts.length}): questions noted in the code${doubts.some((note) => note.on !== undefined) ? " or in a PAL file" : ""}${scopedTo ? " here" : ""}; name them in your report until the human answers.`, `  List: pal-cli note doubt${scopeFlag}`] : []),
          ...categories.flatMap(({ category, notes }) => [`${category.charAt(0).toUpperCase()}${category.slice(1)} ${notes.length === 1 ? "note" : "notes"} (${notes.length}), in category ${category}, at ${notes.map(({ file, line, on }) => { const rule = on ? on.slug : ruleAt(file, line); return `${repoFile(mapping, file)}:${line}${rule ? ` in [${rule}]` : ""}`; }).join(", ")}: the code may break an agreed intent there; bring it to the human.`,
            `  List: pal-cli note --category ${category}${scopeFlag}`]),
        ];
        // One phrase for Summary and Next step: "44 notes for the human (43 doubts, 1 security note)".
        const said = total === 1 ? parts[0]! : `${total} notes for the human (${parts.join(", ")})`;
        return { total, lines, said, parts };
      })();
      // The Next step of status, for both readers: the repair each finding names, then the check; the human's items.
      const owners = () => forYouLines({
        diagnostics: report.items.filter((item) => item.active && item.kind === "diagnostic").map((item) => {
          const code = item.label.split(" · ", 1)[0]!;
          const where = item.current.code ?? item.previous.code;
          return { code, message: item.label.slice(code.length + 3), file: where?.path ?? null, ...(where ? { line: where.line } : {}) };
        }),
        steps: report.items.filter((item) => item.active && item.category === "Implementation" && item.kind !== "diagnostic").map(({ kind }) => kind),
        yours: Math.max(0, reviewItems - waiting.human - closingRows - waiting.blocked), human: waiting.human, humanRules: humanLabels(), scope: scopeArgs, runner,
        copies: secondCopy(mapping),
        ...(command === "status" && openQuestions.total ? { questions: openQuestions.said.replace(" for the human", "") } : {}),
      });
      // Conformance warnings belong on the plate too: verify would report them, so status must not look clean.
      // Marker conformance, a warning of how pal.toml uses a plugin (said where it is written), and the glossary files'.
      const conformanceWarnings = status.warnings.filter((warning) => /^W6\d\d$/.test(warning.code) || warning.file === CONFIG_FILE || GLOSSARY_WARNINGS.has(warning.code));
      if (command === "status") {
        const plate = implementationSummary(report);
        // The last tagged run failed (and nothing changed since): say so here, not only in verify and resolve.
        const failedRun = () => {
          try {
            const slugs = workflowIntentSlugs({ mapping, scope: agreement.targets, worklist: { implement: status.implement, review: [], pal_changes: [] } });
            // A failed run stays worth saying after a later edit made it stale: it was never seen passing.
            const tests = proofEvidence(mapping, [], slugs, options.root).tests;
            // Files changed since that run (a fix, or a revert): that failure is the last result seen, not a current one.
            // Said per test: a test whose inputs did not change still fails.
            const changed = [...new Set(tests.filter((test) => test.outcome === "stale" && "was" in test && test.was === "failed").flatMap(({ cases }) => cases))];
            const current = [...new Set(tests.filter((test) => test.outcome === "failed").flatMap(({ cases }) => cases))].filter((name) => !changed.includes(name));
            const list = (names: string[]) => `${names.join(", ")}`;
            const parts = [...(current.length ? [`${list(current)} (nothing it runs changed since)`] : []), ...(changed.length ? [`${list(changed)} (files changed since, so it may pass now)`] : [])];
            return parts.length ? [`Last tagged run failed: ${parts.join("; ")} (${reportAction("verify", "verify", ...scopeArgs, "--run").display} ${current.length ? "shows why" : "runs it again"}).`] : [];
          } catch { return []; }
        };
        // Cases whose recorded proof test sat in a scoped test file and that no test tags now: the tag was deleted here.
        const removedTags = () => {
          const testFiles = inputs.map((input) => input.replace(/^\.\//, "")).filter((file) => mapping.catalog.get(file)?.test);
          const gone: string[] = [];
          if (testFiles.length) try {
            const { record } = readProjectRecord(options.root);
            const recorded = record.evidence.filter(({ key }) => key.startsWith("proof:"));
            // A case the agreed wording holds: one added since has never had a tag to remove (proof_missing says write one).
            const agreedWording = (slug: string) => record.agreements.filter(({ key }) => { try { return (JSON.parse(key) as unknown[])[3] === slug; } catch { return false; } }).map(({ wording }) => wording).join("\n");
            for (const entry of recorded) {
              const facts = JSON.parse(entry.wording) as CodeFacts;
              if (!(facts.ranges ?? []).some(({ file }) => testFiles.includes(file))) continue;
              for (const intent of mapping.intents.intents.filter(({ slug }) => (facts.slugs ?? []).includes(slug))) {
                const agreed = agreedWording(intent.slug);
                for (const { name, tests } of intent.cases) if (!tests.length && agreed.includes(JSON.stringify(name))) gone.push(`${intent.slug}/${name}`);
              }
            }
          } catch { /* no record: the general hint still applies */ }
          return { testFiles, unique: [...new Set(gone)] };
        };
        // The summary in labelled blocks: the verdict, what changed, then (after the worklist) what waits for the human
        // and the mapping backlog, so one long list does not bury the line this task is about.
        const CHANGED = "\u0001changed\u0001", ASKS = "\u0001asks\u0001", BACKLOG = "\u0001backlog\u0001";
        const tag = (mark: string, lines: readonly string[]) => lines.map((line) => `${mark}${line}`);
        // Markers of new rules written code first, before capture: their E402 is the only work, and capture is its step.
        const knownSlugs = mapping.intents.intents.map(({ slug }) => slug);
        const freshMarkers = status.errors.filter(({ code, file, line }) => code === "E402" && file
          && mapping.catalog.get(repoFile(mapping, file))?.scan.markers.some((marker) => marker.kind === "intent" && marker.line === line && isNewRuleMarker(marker, knownSlugs)));
        const onlyFresh = freshMarkers.length > 0 && freshMarkers.length === status.errors.length && !status.implement.length;
        const freshFiles = [...new Set(freshMarkers.map(({ file }) => file!))];
        // Code no PAL file covers and no marker names: nothing was compared, which is not agreement. The workspace
        // before adoption (only the bootstrap), or a file or folder outside the map.
        const unmapped = (() => {
          if (inputs.some((input) => input.startsWith("!") || input === "changed") || mapping.intents.intents.length && agreement.targets.workspace) return false;
          const paths = agreement.targets.workspace ? ["."] : inputs.map((input) => input.replace(/^\.\//, "").replace(/\/$/, "") || ".");
          const bootstraps = new Set((mapping.workspace.config?.sources ?? []).flatMap(({ bootstrap }) => bootstrap ? [bootstrap] : []));
          const files = [...mapping.catalog.values()].filter((file) => !file.test && paths.some((path) => path === "." || file.path === path || file.path.startsWith(`${path}/`)));
          // A helper an agreed rule's code reaches is compared with its recorded fingerprint: that file is mapped.
          const reached = new Set(result.recordedEvidence.flatMap(({ key }) => impactParts(key)?.file ?? []));
          return files.length > 0 && files.every((file) => !file.scan.markers.length && !reached.has(file.path)
            && (bootstraps.has(file.path) || !mapping.index.coveringPal.has(file.path)));
        })();
        // The headline is the open-items sentence: the next step does not repeat it.
        const countHeadline = !onlyFresh && !plate.groups && !unboundHandlers(mapping, agreement.targets.workspace ? undefined : inputs.map((input) => input.replace(/^\.\//, ""))).length
          && !changes.some((change) => change.before && changedRuleValues(mapping, change).length)
          && !changes.some((change) => !change.key.startsWith("proof:") && ruleValueFacts(mapping, change).some(({ movedTo }) => movedTo))
          && !removedTags().unique.length && (waiting.human > 0 || reviewItems - waiting.human - closingRows > 0);
        // What the work is, in plain words, for whom: "2 invalid proof tags in tests/x.py (E603) for you; 1 item for the human".
        const workSummary = () => {
          const found = report.items.filter((item) => item.active && item.kind === "diagnostic").map((item) => {
            const code = item.label.split(" · ", 1)[0]!;
            return { code, message: item.label.slice(code.length + 3), file: (item.current.code ?? item.previous.code)?.path ?? "" };
          });
          const groups = new Map<string, typeof found>();
          for (const one of found) groups.set(`${one.code}\0${one.file}`, [...(groups.get(`${one.code}\0${one.file}`) ?? []), one]);
          const steps = report.items.filter((item) => item.active && item.category === "Implementation" && item.kind !== "diagnostic").length;
          const yours = [...[...groups].map(([key, group]) => { const [code, file] = key.split("\0") as [string, string]; return `${diagnosticKind(code, group)}${file ? ` in ${file}` : ""} (${code})`; }),
            ...(steps ? [count(steps, "implementation step")] : [])];
          return `${yours.join(", ")} for you; ${waiting.human ? `${count(waiting.human, "item")} for the human to agree` : "none for the human to agree"}${openQuestions.total ? `; ${openQuestions.total === 1 ? `1 ${openQuestions.parts[0]!.replace(/^1 /, "")} for the human` : openQuestions.said}` : ""}`;
        };
        const summary = [onlyFresh
          ? `${count(freshMarkers.length, "new intent")} marked in the code, not in PAL yet: ${freshMarkers.map(({ file, line, message }) => `${/\[([a-z0-9_]+)\]/.exec(message)?.[0] ?? ""} at ${file}:${line}`).join(", ")}`
          : plate.groups
          ? workSummary()
          : unboundHandlers(mapping, agreement.targets.workspace ? undefined : inputs.map((input) => input.replace(/^\.\//, ""))).length
            ? "A template handler names nothing (below): fix it before you report"
            : command === "status" && changes.some((change) => change.before && changedRuleValues(mapping, change).length)
            ? "An edit changes a value the intent states (below): that is the human's decision"
            : command === "status" && changes.some((change) => !change.key.startsWith("proof:") && ruleValueFacts(mapping, change).some(({ movedTo }) => movedTo))
            ? "A value the intent states moved outside its marked code (below): resolve refuses it until that line is marked"
            : command === "status" && removedTags().unique.length
            ? "No findings in these test files, but a proof tag was removed (below): its intent has lost its proof"
            // Open items, the human's first: the sentence review prints, so the two never read apart. "Map and code
            // agree" heads the line only when nothing waits for anyone.
            : command === "status" && countHeadline
            ? `${waitingLines()[0]}; no map problems`
            : unmapped && !reviewItems
            ? "No intent maps this code yet: nothing to compare"
            : reviewItems ? "Map and code agree" : `Map and code agree; no open items in this scope${command === "status" && openQuestions.total ? `; ${openQuestions.total === 1 ? `1 ${openQuestions.parts[0]!.replace(/^1 /, "")} for the human` : openQuestions.said}` : ""}`,
          // Map problems elsewhere in the workspace: counted, not this scope's work; the whole workspace's status lists them.
          ...(status.elsewhere?.length ? [`Elsewhere in the workspace: ${count(status.elsewhere.length, "map problem")} (${[...new Set(status.elsewhere.map(({ code }) => code))].join(", ")}), not part of this scope.`,
            "  See (them): pal-cli status"] : []),
          // A clean plate speaks for the mapped code only: say how much that is, workspace-wide.
          ...tag(BACKLOG, command === "status" && wide && coverage.fields.code_files ? [mappedLine(coverage.fields.mapped_files, coverage.fields.code_files, coverage.fields.sources.length),
            "  See (the adoption on one screen, with one next step): pal-cli survey --view health"] : []),
          ...failedRun(),
          // A routine added beside rules: say so during the work, not only in review after it.
          // Once referred to the human (needs-human-review), the line has done its work: the referral carries it.
          ...tag(CHANGED, changes.filter(({ key, before, after }) => key.startsWith("routines:") && before && after && !result.wordingAssessments.some((entry) => entry.key === `refer:${key}`)).map((change) => { const text = newRoutines(change, mapping); return `${text.startsWith("new ") ? "New" : "Changed"}: ${text} (review lists it after the work).`; })),
          // A reworded rule whose numbers changed: other places still holding the old value (a frontend maxlength, a
          // README line) are copies PAL does not link. A text search, nothing more.
          ...tag(CHANGED, oldValues(mapping, agreement.changes)),
          // A note its author marked a verified vulnerability: a clean plate must not hide it (status, workspace only).
          ...tag(ASKS, command === "status" ? openQuestions.lines : []),
          // Top-level calls of a name that marked statements call (a policy file's other `allow(...)`), with no marker.
          ...tag(BACKLOG, command === "status" ? (() => {
            const found = unmarkedSiblings(mapping, wide ? undefined : changedFiles?.length ? changedFiles : inputs.map((input) => input.replace(/^\.\//, "")));
            if (!found.length) return [];
            const total = found.reduce((sum, { lines }) => sum + lines.length, 0);
            // One line: an adoption backlog, not this task's work (context <file> lists the lines; --json all of them).
            const top = found.slice(0, 3).map(({ file, name, lines }) => `${file} ${lines.length} ${name}(...)`).join(", ");
            return [`${count(total, "top-level call carries", "top-level calls carry")} no marker beside marked calls of the same name, each perhaps an intent to map (${top}${found.length > 3 ? `, +${found.length - 3} files` : ""}).`, `  See (their lines): pal-cli context ${shellWord(found[0]!.file)}`];
          })() : []),
          // A new or changed rule whose words other rules share: they may now disagree (newlines in titles).
          ...tag(CHANGED, relatedWording(mapping, agreement.changes, (() => { try { return readProjectRecord(options.root).record.agreements.length === 0; } catch { return false; } })())),
          // The agent instructions PAL wrote, from an older pal-cli: they may name commands that no longer exist.
          ...(command === "status" && wide ? (() => {
            const stale = staleInstructionSection(options.root, mapping.workspace.config?.instructionFile ?? "AGENTS.md");
            return stale ? [`The PAL section of ${stale} differs from this pal-cli's (an older one wrote it, or it was edited); until it is refreshed its commands may not exist. In a project already set up, init replaces only that section, brings pal.toml's older keys and the PAL lines of .gitignore up to date, and keeps the PAL files and the rest of ${stale} as they are.`, `  Run (the refresh): pal-cli init`] : [];
          })() : []),
          // Maps under their older name: still read; one line names the command that renames them.
          ...(command === "status" ? (() => {
            const old = mapping.workspace.files.filter(({ path, role }) => role !== "module" && posix.basename(path) === OLD_MAP_FILE).length;
            return old ? [`Run (${old === 1 ? "1 map has" : `${old} maps have`} the older name ${OLD_MAP_FILE}; rename ${old === 1 ? "it" : "them"} to ${MAP_FILE}): pal-cli init --yes`] : [];
          })() : []),
          // Hub tasks and answers that wait, from .pal/hub/summary.json alone (nothing is contacted); none without it.
          ...(command === "status" ? hubStatusLine(options.root) : []),
          // A helper a rule's code calls that no longer exists in its file (renamed or removed): its callers may now
          // call a name nothing defines, which status does not report as a finding.
          ...tag(CHANGED, command === "status" ? (() => {
            const gone = [...new Set(changes.flatMap(({ key, before, after }) => {
              if (after || !key.startsWith('["impact"')) return [];
              const [, file, helper] = JSON.parse(key) as string[];
              const exists = mapping.catalog.get(file!)?.scan.symbols.some(({ id }) => id === helper);
              const slugs = facts({ key, before, after }).flatMap((fact) => fact.slugs ?? []);
              return exists ? [] : [`${helper} (${file}${slugs.length ? `, called by the code of ${slugs.map((slug) => `[${slug}]`).join(", ")}` : ""})`];
            }))];
            return gone.length ? [`Removed: ${gone.join(", ")} no longer exists there. If you renamed it, update every caller and import of the old name; PAL does not report a call to a missing name. refs finds them, given the helper's old symbol (file::name).`] : [];
          })() : []),
          // A marker that governs a line next to the check: the rule's number sits in its routine, outside the span.
          // A marker just above a refusal no marker governs: the rule reads as not refusing there. That line says the
          // same miss as a stated value outside the span, so a rule it names gets that one line only.
          ...(command === "status" ? (() => {
            const files = wide ? null : changedFiles?.length ? changedFiles : inputs.map((input) => input.replace(/^\.\//, ""));
            const refusals = missedRefusals(mapping, files);
            const said = new Set(refusals.flatMap(({ file, slugs }) => slugs.map((slug) => `${file}\u0000${slug}`)));
            // A miss in a file no edit touched, under rules all agreed, was there before this task: it is backlog.
            const touched = new Set(changes.flatMap(({ key, before, after }) => [...(key.startsWith("routines:") ? [key.slice("routines:".length)] : []),
              ...[before, after].flatMap((entry) => { try { const facts = JSON.parse(entry?.wording ?? "null") as CodeFacts | null; return [...(facts?.ranges ?? []).map(({ file }) => file), ...(facts?.file ? [facts.file] : [])]; } catch { return []; } })]));
            const pending = new Set(agreement.changes.flatMap(({ key }) => { try { return [(JSON.parse(key) as unknown[])[3] as string]; } catch { return []; } }));
            const old = (miss: (typeof refusals)[number]) => !touched.has(miss.file) && miss.slugs.every((slug) => !pending.has(slug))
              && mapping.intents.intents.some(({ slug }) => miss.slugs.includes(slug));
            // A stated value outside an agreed rule's span in a file no edit touched is a standing hint, not this task's:
            // backlog, as a missed refusal is (shown at capture and when the code changes, not at the top of every status).
            const values = missedValues(mapping, files, said);
            const oldValue = (miss: (typeof values)[number]) => old({ file: miss.file, slugs: [miss.slug] } as (typeof refusals)[number]);
            return [...values.filter((miss) => !oldValue(miss)).map(({ text }) => text).slice(0, 3), ...refusals.filter((miss) => !old(miss)).map(missedRefusalLine),
              ...tag(BACKLOG, [...values.filter(oldValue).map(({ text }) => text).slice(0, 3), ...refusals.filter(old).map(missedRefusalLine)])];
          })() : []),
          // Before verify: an edit that drops a value the rule's wording states will not close.
          ...tag(CHANGED, command === "status" ? (() => {
            const values = [...new Set(changes.filter((change) => change.before).flatMap((change) => changedRuleValues(mapping, change)))];
            // New code (an adoption, a new rule): nothing was edited, the marked code and the wording just disagree.
            const fresh = [...new Set(changes.filter((change) => !change.before).flatMap((change) => changedRuleValues(mapping, change)))];
            const moved = movedValueLines(mapping, changes);
            const valueDiff = gitDiff(options.root, changes.filter((change) => change.before && changedRuleValues(mapping, change).length)
              .flatMap((change) => { try { return ((JSON.parse(change.after?.wording ?? "{}") as CodeFacts).ranges ?? []).map(({ file }) => file); } catch { return []; } }));
            // A stated value changed in a helper the rule's code reaches: one line per helper and rule, as review words it.
            const inHelpers = [...new Set(changes.flatMap((change) => {
              const changed = changedHelper(change, mapping);
              const slug = impactParts(change.key)?.slug;
              return changed?.values.length && !changed.older && slug ? [`${changed.helper.split(".").at(-1)} ${helperValueWords(changed, slug)}`] : [];
            }))];
            const helperLine = inHelpers.length ? [`A function the intent's code calls changes a value the intent's wording states: ${inHelpers.slice(0, 3).join("; ")}. It is the human's: put it back, or ask them with the intent's words.`] : [];
            // A value bound at module level that a rule's code reads, changed: one line per value, with its rules.
            const read = new Map<string, Set<string>>();
            for (const change of changes) {
              const parts = impactParts(change.key);
              if (!parts?.slug || !changedHelper(change, mapping)?.value) continue;
              const line = mapping.catalog.get(parts.file)?.scan.symbols.find(({ id }) => id === parts.id)?.range.start.line;
              const name = `${parts.id} (${parts.file}${line ? `:${line}` : ""})`;
              read.set(name, (read.get(name) ?? new Set()).add(parts.slug));
            }
            const readLine = read.size ? [`Changes a value an intent's code reads: ${[...read].slice(0, 3).map(([name, slugs]) => {
              const list = [...slugs];
              return `${name}, read by the code of ${list.slice(0, 2).map((slug) => `[${slug}]`).join(", ")}${list.length > 2 ? ` and ${list.length - 2} more intents` : ""}`;
            }).join("; ")}${read.size > 3 ? `; +${read.size - 3} more` : ""}. It is the human's: put it back, or ask them with the intent's words beside the changed line. Each: pal-cli review .`] : [];
            const movedLine = moved.length ? [`A value the intent states moved outside its marked code: ${moved.slice(0, 3).join(", ")}. Put the intent's marker on that line, or resolve will refuse it.`] : [];
            return [...movedLine, ...helperLine, ...readLine, ...(values.length ? [`Changes a value the intent's wording states: ${values.slice(0, 3).join(", ")}. It is the human's: put it back, or ask them with the intent's words beside the changed line${valueDiff ? ` (${valueDiff} shows the change)` : ""}; after their yes, write the new value in the marker, capture, then approve.`] : []),
              ...(fresh.length ? [`The marked code holds a value its intent's wording does not state: ${fresh.slice(0, 3).join(", ")}. State it in the wording, or narrow the marker to the code the intent is about.`] : [])];
          })() : []),
          // A condition a rule decides with, changed in its own code or in a helper its code calls: the human's items
          // review files under "Needs human decision", named here too, one place each (a helper once, with its rules).
          ...tag(CHANGED, command === "status" ? (() => {
            const quote = (text: string) => `\`${text.trim().length > 80 ? `${text.trim().slice(0, 77)}...` : text.trim()}\``;
            const own = [...new Set(changes.flatMap((change) => {
              const changed = changedGuard(change, mapping);
              const slugs = [...new Set(facts(change).flatMap((fact) => fact.slugs ?? []))];
              if (!changed || !slugs.length) return [];
              const at = changed.after ? currentLines(mapping, change).find(({ text }) => text.includes(changed.after!.trim())) : undefined;
              return [`${slugs.map((slug) => `[${slug}]`).join(", ")} now ${changed.after ? quote(changed.after) : "differs"}${at ? ` at ${at.file}:${at.line}` : ""}`];
            }))];
            const helpers = new Map<string, { now: string; slugs: Set<string> }>();
            for (const change of changes) {
              const changed = changedHelper(change, mapping);
              const parts = impactParts(change.key);
              if (!changed?.conditions || !parts?.slug) continue;
              const name = `${changed.helper.split(".").at(-1)} (${parts.file})`;
              // The condition that came, when the record tells it (a fingerprint of them all, or shapes alone, may not).
              const entry = helpers.get(name) ?? { now: changed.conditions.length && !changed.whole && !changed.unsure ? ` now ${quote(changed.conditions[0]!)}` : "", slugs: new Set<string>() };
              helpers.set(name, entry.slugs.add(parts.slug) && entry);
            }
            const called = [...helpers].map(([name, { now, slugs }]) => {
              const list = [...slugs];
              return `${name}, which the code of ${list.slice(0, 2).map((slug) => `[${slug}]`).join(", ")}${list.length > 2 ? ` and ${list.length - 2} more intents` : ""} calls,${now}`;
            });
            const all = [...own, ...called];
            return all.length ? [`Changes a condition an intent decides with: ${all.slice(0, 3).join("; ")}${all.length > 3 ? `; +${all.length - 3} more` : ""}. It is the human's: put it back, or ask them with the intent's words beside the changed line. Each: pal-cli review .`] : [];
          })() : []),
          // A template event bound to a name the component no longer defines (a rename left behind).
          ...(() => {
            const files = agreement.targets.workspace ? undefined : inputs.map((input) => input.replace(/^\.\//, ""));
            const unbound = unboundHandlers(mapping, files);
            return unbound.map(({ file, line, event, name }) => `Template handler ${file}:${line} ${event} calls ${name}, which nothing in this component's script names: renamed or removed? Point it at the current name.`);
          })(),
          // One test proves each case: a second test tagging the same case is either a duplicate or a missing case.
          ...(() => {
            const doubled = mapping.intents.intents.flatMap(({ slug, cases }) => cases.filter(({ tests }) => tests.length > 1).map(({ name, tests }) => `${slug}/${name} (${tests.length} tests)`));
            return doubled.length ? [`Tagged by more than one test: ${doubled.join(", ")}. One test proves each case: retag the extra as its own case.`] : [];
          })(),
          // A test file holds tags, not rules: a tag removed from it is a gap of the rule it proved, seen from that rule's code.
          ...tag(CHANGED, (() => {
            const { testFiles, unique } = removedTags();
            if (!testFiles.length) return [];
            return unique.length
              ? [`A proof tag was removed from ${testFiles.join(", ")}: ${unique.join(", ")} no longer ${unique.length === 1 ? "has a" : "have"} proof test${unique.length === 1 ? "" : "s"}. Put the tag back; listed as proof_missing by: pal-cli status .`]
              : [];
          })()),
          ...tag(BACKLOG, !agreement.targets.workspace ? (() => {
            const named = mapping.intents.intents.filter(({ slug, cases, intent, under }) => inputs.includes(`!${slug}`) && !cases.length && !intent.prove && !under.length).map(({ slug }) => `[${slug}]`);
            return named.length ? [`${named.join(", ")} ${named.length === 1 ? "has" : "have"} no proof case ${REPRESENTATIVE}: agreement rests on the words and markers.`] : [];
          })() : []),
          ...tag(BACKLOG, wide && unprovenCount(mapping) ? [`${count(unprovenCount(mapping), "intent has", "intents have")} no proof case ${REPRESENTATIVE}: ${unprovenSlugs(mapping)}.`,
            // The list is openable: one command takes any of them, the first filled in (G29).
            ...(() => { const first = /\[([a-z0-9_]+)\]/.exec(unprovenSlugs(mapping))?.[1]; return first ? [`  See (${unprovenCount(mapping) === 1 ? "it" : `one of them, [${first}] for example`}): pal-cli decisions ${shellWord(`!${first}`)}`] : []; })(),
            "  More (adding one): pal-cli docs writing/proofs"] : []),
          // Not while a marker and PAL disagree: capture would copy the code's old wording back over the decision.
          ...tag(BACKLOG, status.implement.some(({ kind }) => kind === "marker_stale") ? [] : undescribed(mapping, inputs))];
        const plain = (mark: string) => summary.filter((line) => line.startsWith(mark)).map((line) => line.slice(mark.length));
        // "No open items" above a backlog item: say the backlog is there, and that it is not required.
        // The line saying how much of the code PAL maps is a fact about the map, not an item.
        const backlogItems = plain(BACKLOG).filter((line) => !line.startsWith(" ") && !line.startsWith("PAL maps ")).length;
        if (backlogItems && summary[0]?.startsWith("Map and code agree; no open items in this scope")) {
          summary[0] = summary[0].replace("no open items in this scope", `no open items in this scope; ${count(backlogItems, "backlog item")} (not required, below)`);
        }
        section("Summary", summary.filter((line) => !line.startsWith("\u0001")));
        section("Changed since the last agreement", plain(CHANGED));
        // New rules' markers are said in the summary and the next step; their E402 rows add nothing (--details keeps them).
        const freshItems = new Set(onlyFresh && !details ? report.items.filter(({ kind, category }) => kind === "diagnostic" && category === "E402").map(({ id }) => id) : []);
        const listed = freshItems.size ? { ...report, roots: report.roots.filter(({ primary }) => !primary.every((id) => freshItems.has(id))) } : report;
        section("Worklist", foldImpact(worklistLines(listed, details, view, withAlsoCloses, implementationLines, rootLines, !inputs.some((input) => input.startsWith("!")), (files) => gitDiff(options.root, files), copiedTags(mapping), undefined, undefined, markedAt, testLines), details));
        if (conformanceWarnings.length) section("Warnings", [...conformanceWarnings.map((warning) => `  ${diagnosticLine(warning)}`),
          ...(conformanceWarnings.some(({ code }) => code === "W601") ? ["  W601: name the anchor as a stage in its routine's flow (...|&name|...), or remove the anchor."] : []),
          ...(conformanceWarnings.some(({ code }) => GLOSSARY_WARNINGS.has(code) || SLOT_CODES.has(code)) ? ["  More: pal-cli docs writing/glossary"] : [])]);
        section("For the human", plain(ASKS));
        section("Mapping backlog (not required for your change)", plain(BACKLOG));
        const review = reportAction("inspect", "review", ...inputs).display;
        // Markers in files no PAL file covers yet: capture drafts that PAL, which is the next step, not verify.
        // Markers capture has not turned into PAL: a rule PAL already writes (at a source's root map) is captured, and
        // a file outside the scope asked about is another task.
        const known = new Set(mapping.intents.intents.map(({ slug }) => slug));
        const scoped = agreement.targets.workspace ? null : inputs.map((input) => input.replace(/^\.\//, "").replace(/\/$/, ""));
        const uncaptured = [...mapping.catalog.values()].filter((file) => !file.test && file.scan.markers.some((marker) => marker.kind === "intent" && !known.has(marker.name))
          && !mapping.index.coveringPal.has(file.path) && (!scoped || scoped.some((input) => input === "." || file.path === input || file.path.startsWith(`${input}/`)))).map((file) => file.path);
        // Next step says only who does what next (the counts are the Summary's).
        if (implementation && onlyFresh) section("Next step", [
          `Next, write ${freshMarkers.length === 1 ? "it" : "them"} into PAL: pal-cli capture ${freshFiles.join(" ")}`,
          `      then: ${reportAction("verify", "verify", ...scopeArgs, ...(runner ? ["--run"] : [])).display}`,
        ]);
        else if (implementation) section("Next step", [
          ...(uncaptured.length ? [`First, draft PAL from the markers there: pal-cli capture ${uncaptured.join(" ")}`, "  how capture works: pal-cli docs capture"] : []),
          // Who has what to do: the repair each finding names, then the check; the human's items, by rule.
          ...owners(),
          ...(runner ? [] : ["(no test runner here, so the check runs no tests; to set one up: pal-cli docs test-runner)"]),
        ]);
        // Only places the human's next agreement records: nothing to do (review --details lists them).
        else if (reviewItems) { if (actionable) section("Next step", [
          // Who has what to do: yours close on the check; the human's are listed by review.
          ...owners(),
        ]) }
        else section("Next step", [unboundHandlers(mapping, agreement.targets.workspace ? undefined : inputs.map((input) => input.replace(/^\.\//, ""))).length
          ? "No open items, but a template handler above names nothing: fix it."
          : unmapped
          ? agreement.targets.workspace ? "Nothing was compared: no intent maps the code yet."
            : "Nothing was compared: no PAL file covers this scope and no marker is in it. How to map it: pal-cli docs workflow/adopt"
          : command === "status" && openQuestions.total ? `For you: nothing\nFor the human: ${openQuestions.total === 1 ? openQuestions.parts[0]!.replace(/^1 /, "1 ") : openQuestions.said.replace(" for the human", "")}; name ${openQuestions.total === 1 ? "it" : "them"} in your report`
          : "Nothing waits here, for you or the human.",
          // Where agreement stands, so a continuing session need not read decisions --all to learn it.
          ...(agreement.targets.workspace && mapping.intents.intents.length ? [agreement.changes.some((change) => change.after)
            ? `${count(new Set(agreement.changes.filter((change) => change.after).map((change) => (JSON.parse(change.key) as unknown[])[3])).size, "intent")} proposed, waiting for the human; the rest of the ${count(mapping.intents.intents.length, "intent")} agreed. The wording for them: pal-cli approve . --wording`
            : `All ${count(mapping.intents.intents.length, "intent")} agreed.`] : []),
          ...bareWordNotes(mapping, agreement.targets.workspace ? [] : inputs, "status"),
          ...(mapping.workspace.config?.sources.length ? [] : ["No source is registered yet. How to register one: pal-cli init --help"]),
          // Before adoption a clean scope says nothing about where to start: the survey and the adopt guide do.
          ...(mapping.workspace.config?.sources.length && ![...mapping.catalog.values()].some((file) => !file.test && mapping.index.coveringPal.has(file.path)
            && mapping.workspace.config!.sources.find((source) => source.alias === file.source)?.bootstrap !== file.path)
            ? ["No PAL file yet beyond the bootstrap. The code, mapped: pal-cli survey", "How to start: pal-cli docs workflow/adopt"] : [])]);
        // A project whose intents are filed in a business area: that area's intents, the last step (none without one;
        // glossary files no intent uses change nothing).
        const area = mapping.glossary.domains.size ? (() => {
          const filing = filingOf(mapping);
          return [...mapping.glossary.domains.keys()].find((name) => { const one = filing.byDomain(name); return one.own.length + one.through.length > 0; });
        })() : undefined;
        const steps = sections.find((one) => one.title === "Next step");
        if (area && steps) steps.lines.push(`List (one business area's intents; the areas: pal-cli glossary): pal-cli decisions --domain ${shellWord(area)}`);
      } else {
        section("Summary", [
          ...(() => {
            // What the agent closes itself first; the rows the human's agreement records are a separate count.
            const closing = report.items.filter((item) => item.active && item.closableBy === "agent" && item.onAgreement).length;
            const mine = Math.max(0, waiting.agent - closing);
            return [openItemsLine({ human: waiting.human, yours: mine, humanRules: humanLabels(), scope: inputs }),
              ...(closing ? [`Agreeing also records ${count(closing, "code place")} as ${closing === 1 ? "it is" : "they are"} today; each of them: pal-cli review ${(inputs.length ? inputs : ["."]).map(shellWord).join(" ")} --details`] : [])];
          })(),
          ...(waiting.blocked ? [`${count(waiting.blocked, "item is", "items are")} blocked by map problems`] : []),
          ...(command === "review" ? baselineLine : []),
        ]);
        // The groups' own titles head the list: no "Worklist" heading above them.
        // The command that printed this: never printed again as its own next step.
        const self = details ? reportAction("inspect", "review", ...(inputs.length ? inputs : ["."]), "--details").display : undefined;
        section("", foldImpact(worklistLines(report, details, view, withAlsoCloses, implementationLines, rootLines, !inputs.some((input) => input.startsWith("!")), (files) => gitDiff(options.root, files), copiedTags(mapping), humanBlock, self, markedAt, testLines), details).filter((line, index) => index > 0 || line !== ""));
        // Structure without a recorded previous form says nothing to compare; a signature change is its own item above.
        if (scopedDetails) section("Structural changes", agreement.structure.filter(({ before }) => before).flatMap(({ key, before, after }) => {
          const [, file, declaration] = JSON.parse(key) as [unknown, string, string];
          return [`${declaration} in ${file}`, `  Previous: ${before ? (isFingerprint(before.wording) ? AGREED_EARLIER : before.wording) : "(none)"}`, `  Current: ${after?.wording ?? "(removed)"}`];
        }));
        const valueRows = changes.filter((change) => changedRuleValues(mapping, change).length).length;
        // Rows the human's agreement keeps are no work for the agent: with only those, no closing step.
        const agreementRows = report.items.filter((item) => item.active && item.closableBy === "agent" && item.onAgreement).length;
        const noRunner = Object.keys(mapping.workspace.config?.testRunners ?? {}).length === 0;
        const scopeText = inputs.length && !inputs.includes("changed") ? inputs : ["."];
        const humanCode = changes.filter((row) => (!options.valueUnrelated && changedRuleValues(mapping, row).length) || referral(row) !== null || lostMarker(row) || weakened(row)).length;
        // Facts first, then one next step per side; why and how live in docs workflow/review.
        if (waiting.agent > agreementRows) section("Next step", [
          ...(valueRows ? [`First: ${count(valueRows, "row changes", "rows change")} a value the intent's wording states: the human's, until the value is back or they agree the new one.`] : []),
          `Run (yours close once the map agrees${noRunner ? "" : " and their proof tests pass"}): ${reportAction("verify", "verify", ...scopeArgs, ...(noRunner ? [] : ["--run"])).display}`,
          ...(waiting.human ? [] : ["How (review works): pal-cli docs workflow/review"]),
        ]);
        // Wording to agree, then code items only the human judges: each its own line, only when there is one.
        const wordingItems = waiting.human > humanCode;
        // The human's code items, and what makes each theirs: only the causes of the items shown are named.
        const humanRows = changes.filter((row) => (!options.valueUnrelated && changedRuleValues(mapping, row).length) || referral(row) !== null || lostMarker(row) || weakened(row));
        const causes = ((present) => ["a dropped intent", "a skipped gate", "a changed value", "a changed condition", "a weakened test"].filter((cause) => present.has(cause)))(new Set(humanRows.flatMap(humanCauses)));
        // Recording a rule's wording records its code as it is now: a change under that same rule would be agreed with it.
        const proposedSlugs = new Set(proposals.flatMap(({ key }) => { try { return [(JSON.parse(key) as unknown[])[3] as string]; } catch { return []; } }));
        const under = wordingItems ? [...new Set(humanRows.flatMap(rowSlugs).filter((slug) => proposedSlugs.has(slug)))] : [];
        const referred = changes.filter((row) => referral(row) !== null).length;
        const codeLine = humanCode ? [`${count(humanCode, "code item is", "code items are")} the human's to judge${causes.length ? ` (${causes.join(", ")})` : ""}${
          under.length ? `: recording the wording of ${under.slice(0, 3).map((slug) => `[${slug}]`).join(", ")} would also agree the change under it, so the human answers that first`
            : wordingItems ? `: agreeing wording does not close ${humanCode === 1 ? "it" : "them"}` : ""}.`,
          ...(under.length ? [`See (what recording would agree with it): pal-cli approve ${shellWord(`!${under[0]}`)}`] : []),
          // Already referred: the question is asked; what is left is their answer.
          ...(referred >= humanCode ? [`${referred === 1 ? "It is" : "All are"} referred, waiting for their answer.`, `See (the question): pal-cli approve ${scopeText.map(shellWord).join(" ")}`]
            : [`Ask the human once; after their answer, the resolve line under ${humanCode === 1 ? "its intent closes it" : "each intent closes it"}.`])] : [];
        // The wording: the rule's own scope when one rule waits, so --record agrees that rule and nothing else.
        const waitingRules = [...new Set(proposals.flatMap(({ key }) => { try { return [(JSON.parse(key) as unknown[])[3] as string]; } catch { return []; } }))];
        const approveAt = waitingRules.length === 1 ? [`!${waitingRules[0]}`] : scopeText;
        const casesOnlyWait = proposals.length > 0 && proposals.every((row) => { const what = ruleChange(row); return !!what && /^(new cases? |cases? .* dropped)/.test(what); });
        const subject = casesOnlyWait ? (proposals.length === 1 && /^new case \[/.test(ruleChange(proposals[0]!) ?? "") ? "this case" : "these cases") : waitingRules.length === 1 ? "this intent" : "these intents";
        // One --record, its two conditions said together above nothing else: printed once (D13).
        const agreeLines = wordingItems ? [`See (the wording to show the human; ask once, in business terms): ${reportAction("approve", "approve", ...approveAt, "--wording").display}`,
          `Run (after their yes, or now if the human's own request asked for ${subject}; if unsure, ask): ${reportAction("approve", "approve", ...approveAt, "--record").display}`] : [];
        // Each of the human's items in full, unless this is that view already.
        const inFull = !details && waiting.human ? [`List (each item in full): ${reportAction("inspect", "review", ...(waitingRules.length === 1 ? [`!${waitingRules[0]}`] : scopeText), "--details").display}`] : [];
        const howReview = waiting.human ? [...inFull, "How (review works): pal-cli docs workflow/review"] : [];
        // A change waiting under a rule to be reworded comes first: recording would agree it.
        if (waiting.human) section(waiting.agent > agreementRows ? "Then, for the human" : "Next step", [...(under.length ? [...codeLine, ...agreeLines] : [...agreeLines, ...codeLine]), ...howReview]);
        if (waiting.blocked) section("Blocked", [`${count(waiting.blocked, "agent item waits", "agent items wait")} for the implementation findings in the group above it; fix them first.`, `List: ${reportAction("inspect", "status", ...inputs).display}`]);
        if (!reviewItems) section("Result", ["No review items in this scope."]);
      }
    }
    // `status changed` with open items about product code: what that code reaches, as the impact view draws it (its
    // seeds are these same items).
    if (changedFiles?.length && report.items.some((item) => item.active && !item.informational && item.kind !== "wording" && item.kind !== "diagnostic" && item.category !== "Implementation"
      && (() => { const at = item.current.code ?? item.previous.code; const file = at ? mapping.catalog.get(at.path) : undefined; return !!file && !file.test; })())) {
      const step = "See (what the change reaches): pal-cli survey --view impact changed";
      const next = sections.find((one) => one.title === "Next step");
      if (next) next.lines.push(step); else sections.push({ title: "Next step", lines: [step] });
    }
    // Column 0 holds the title and the headings only; what a heading holds is indented under it (cli/render.ts). A
    // section with no heading of its own (review's groups) keeps its group titles at column 0, as headings.
    // A section whose lines are all indented already keeps them where they are; no section opens with a blank line.
    const under = (lines: string[]) => lines.some((line) => line && !line.startsWith("  ") && !line.startsWith(VERBATIM)) ? lines.map((line) => line.startsWith(VERBATIM) ? `${VERBATIM}  ${line.slice(1)}` : line ? `  ${line}` : line) : lines;
    const render = () => [`${command}: ${glanceTitle ?? scopeLine}`, ...sections.flatMap(({ title, lines }) => {
      const body = lines.slice(lines.findIndex((line) => line !== ""));
      return ["", ...(title ? [title, ...under(body)] : body)];
    })].join("\n") + "\n";
    let text = render();
    // A review whose items run past a screen: its first step, named once under the Summary, so a reader who stops at the
    // top still learns it (the Next step at the end says why, and what follows it).
    const SCREEN = 40;
    const nextAt = layout(text).split("\n").indexOf("Next step");
    const first = sections.find((one) => one.title === "Next step")?.lines.find((line) => /: pal-cli \S/.test(line));
    const summary = sections.find((one) => one.title === "Summary");
    if (command === "review" && nextAt > SCREEN && first && summary) {
      summary.lines.push(`Next (the first step; the Next step at the end says why): ${first.slice(first.indexOf(": pal-cli ") + 2).trim()}`);
      text = render();
    }
    return { command, base: null, sections, compactJson: compact, fields: {
      // The string table only for a large workspace report; a normal project gets plain keyed JSON (still without source text).
      report: compact && report.items.length > 300 ? compactWorklistReport(report) : report, changeGroups: groups, counts, transitionCount, scope: result.scope, coverage: coverage.fields, implement: details ? status.implement.map((item) => withRefs(mapping, item)) : status.implement,
      // The record keeps no source text: the JSON names where each item is now.
      ...(showExactWording && !compact ? { evidence: [...focusedEvidence.values()] } : {}),
      codeEvidence: evidenceRows.map(({ before, after, ...row }) => compact
        ? { id: row.id, key: row.key, category: row.category, code: row.code, pal: row.pal }
        : { ...row, before: publicEvidence(before), after: publicEvidence(after), ...evidenceById.get(row.id) }),
      proposedDecisions: proposals.map(({ id, key, label, pal, wording, before, after, code }) => compact
        ? { id, key, label, pal, code, wording }
        : { key, before, after, ...(command === "status" ? { label, pal, code, wording } : {}) }),
      ...(!compact ? { wordingAssessments: proposals.map(({ id, key, wording, selectionId, select }) => ({ id, key, wording, selectionId, select })) } : {}),
      structure: compact ? agreement.structure.map(({ key }) => ({ key })) : agreement.structure,
      ...(command === "decisions" ? { decisions: filing ? decisionRows.map((entry) => ({ ...entry, ...filingFields(filing.intents.get((JSON.parse(entry.key) as unknown[])[3] as string)) })) : decisionRows,
        impact, ...(glanceFields ? { rules: glanceFields } : {}) } : {}),
      ...(command === "review" ? { closable: closableItems, waiting: waitingCounts, humanRules: humanRuleNames, valueChanges: valueChangeSlugs,
        runner: Object.keys(mapping.workspace.config?.testRunners ?? {}).length > 0,
        // Values moved out of marked code: resolve refuses the scope until each line is marked.
        staleValues: options.valueUnrelated ? [] : staleRuleValues(mapping, [...new Set([...changes.flatMap((change) => facts(change).flatMap((fact) => fact.slugs ?? [])), ...agreement.changes.map(({ key }) => JSON.parse(key)[3] as string)])], options.root),
        movedValues: options.valueUnrelated ? [] : movedValueLines(mapping, changes),
        // Rules in this scope no test proves (the workspace: all of them).
        unproven: mapping.intents.intents.filter(({ cases, intent, slug, spans, file, under }) => !cases.length && !intent.prove && !under.length &&
          (agreement.targets.workspace || inputs.includes(`!${slug}`) || inputs.some((input) => file === input || spans.some((span) => span.file === input.replace(/^\.\//, ""))))).map(({ slug }) => slug) } : {}),
      next,
    }, errors: status.errors, warnings: status.warnings, stderr: [], text, exitCode: 0, ...(command === "status" && openCounts ? { open: openCounts } : {}) };
  } catch (error) {
    return error instanceof ProjectionDiagnostics ? stopped(command, [], error.diagnostics) :
      stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}

/**
 * A rule reworded from one number to another (200 to 300) whose marked code still holds the old number and not the
 * new one: the code was not changed to match, so closing it as the rule's code is refused. "[valid_title] now states
 * 300, but its marked code at app/main.py:29 still has 200".
 */
function staleRuleValues(mapping: Parameters<typeof draftPal>[0], slugs: readonly string[], root: string): string[] {
  let agreed: AgreementEntry[] = [];
  try { agreed = readProjectRecord(root).record.agreements; } catch { return []; }
  const out: string[] = [];
  for (const intent of mapping.intents.intents.filter(({ slug }) => slugs.includes(slug))) {
    const entry = agreed.find(({ key }) => { try { return (JSON.parse(key) as unknown[])[3] === intent.slug; } catch { return false; } });
    if (!entry) continue;
    // The agreed wording is kept as hashes of the values it stated: a number is "gone" when it was stated and is not now.
    const stated = agreedValues(entry.wording, intent.intent.text);
    const now = new Set(plainNumbers(intent.intent.text));
    const isGone = (value: string) => !now.has(value) && wasStated(stated, value);
    const added = [...now].filter((value) => !wasStated(stated, value));
    if (!added.length) continue;
    for (const span of intent.spans.filter(({ from }) => from === "marker")) {
      // The numbers of a line of the span's code, through its language's plugin.
      const adapter = mapping.index.adapterFor(span.file);
      const numbers = (line: string) => new Set(numbersOn(adapter, line, false).map(({ value }) => value));
      const gone = (line: string) => [...numbers(line)].filter(isGone);
      let lines: string[];
      try { lines = readFileSync(join(mapping.workspace.root, span.file), "utf8").split("\n"); } catch { continue; }
      // The routine around the marker: the check is often the line after the one the marker governs.
      const routine = enclosingSymbol(mapping.catalog.get(span.file)?.scan.symbols ?? [], span.start, ROUTINES);
      const [from, to] = routine ? [routine.range.start.line, lastLine(routine.range)] : [span.start, span.end];
      const code = lines.slice(from - 1, to).map((line, index) => ({ line, at: from + index }))
        .filter(({ line }) => !/pal-(?:intent|proof|anchor):/.test(line));
      const stale = code.find(({ line }) => gone(line).length);
      if (stale && !code.some(({ line }) => added.some((value) => numbers(line).has(value)))) {
        out.push(`[${intent.slug}] now states ${added.join(", ")}, but its code at ${span.file}:${stale.at} still has ${gone(stale.line).join(", ")}`);
        break;
      }
    }
  }
  return out;
}

/**
 * Another rule marked in the same routine whose proof test last failed (or failed and has not passed since): the
 * edit may be what broke it, so the routine's code is not closed under one rule while its neighbour fails.
 */
function neighbourGuard(mapping: Parameters<typeof draftPal>[0], slugs: readonly string[], root: string, inputs: readonly string[] = []): string[] {
  try {
    // Rules marked in the same routine, and every rule marked in the files this resolve names (app/main.py): a test
    // of theirs that failed may have been broken by the edit being closed.
    const files = inputs.map((input) => input.replace(/^\.\//, "")).filter((input) => input && input !== "." && !input.startsWith("!"));
    const inScope = mapping.intents.intents.filter(({ slug, spans }) => !slugs.includes(slug) &&
      spans.some((span) => span.from === "marker" && files.some((file) => span.file === file || span.file.startsWith(`${file.replace(/\/$/, "")}/`)))).map(({ slug }) => slug);
    const others = [...new Set([...sameRoutine(mapping, new Set(slugs)), ...inScope])];
    if (!others.length) return [];
    const failed = proofEvidence(mapping, [], others, root).tests
      .filter((test) => test.outcome === "failed" || (test.outcome === "stale" && "was" in test && test.was === "failed"))
      .flatMap(({ cases }) => cases);
    if (!failed.length) return [];
    const named = [...new Set(failed.map((name) => `[${name.split("/")[0]}]`))].join(", ");
    return [`Nothing was closed: ${named}, marked in the same routine or scope, last failed its proof test (${[...new Set(failed)].slice(0, 3).join(", ")}). ` +
      `This edit may be what broke it: make it pass, then resolve; the run: pal-cli verify '!${failed[0]!.split("/")[0]}' --run`];
  } catch { return []; }
}

function staleRuleGuard(mapping: Parameters<typeof draftPal>[0], slugs: readonly string[], root: string, options: { valueUnrelated?: boolean }): string[] {
  const found = options.valueUnrelated ? [] : staleRuleValues(mapping, slugs, root);
  return found.length ? [["Nothing was closed: a reworded intent's code still holds the old value:", ...found.map((line) => `  ${line}`),
    "Change the code to the new value (and its tests), or put the old value back in the wording. If the number is not the intent's, add --value-unrelated and say so."].join("\n")] : [];
}

/** An agent does not close an edit that changes a value the rule states, unless it says the number is not the rule's. */
function valueGuard(mapping: Parameters<typeof draftPal>[0], changes: readonly DecisionChange[], options: CommandOptions & { valueUnrelated?: boolean }): void {
  if (options.valueUnrelated) return;
  // A value moved out of the governed code (into a constant): watched only once that line is marked.
  const moves = movedValueLines(mapping, changes)
    .map((moved) => `  ${moved}: put the intent's marker on that line (pal-intent: <slug> ...) so a later change to it is reviewed, then resolve`);
  const hits = changes.flatMap((change) => {
    const values = changedRuleValues(mapping, change);
    return values.length ? [`  ${(JSON.parse(change.after!.wording) as CodeFacts).slugs?.map((slug) => `[${slug}]`).join(", ")}: ${values.join(", ")} (${change.key.startsWith("proof:") ? "a proof test" : "governed code"})`] : [];
  });
  if (!hits.length && moves.length) throw new Error(["Nothing was closed: a value the intent states moved outside its marked code:", ...moves,
    "If the value is not the intent's, add --value-unrelated and say so in your report."].join("\n"));
  if (!hits.length) return;
  throw new Error(["Nothing was closed: these edits change a value the intent's wording states:", ...hits,
    "A changed limit is the human's decision. Put the value back, or reword the intent and each case that states the value and bring it to the human; the wording for them:",
    `  pal-cli approve ${[...new Set(changes.flatMap((change) => { try { return (JSON.parse(change.after!.wording) as CodeFacts).slugs ?? []; } catch { return []; } }))].slice(0, 1).map((slug) => shellWord(`!${slug}`))[0] ?? "."} --wording`,
    "If the number is not the intent's (an HTTP status, an index), add --value-unrelated and say so in your report."].join("\n"));
}

type Projection = Awaited<ReturnType<typeof portableProjection>>;

/**
 * The record's evidence as a resolve of these open items leaves it, without writing it: what `closeCodeEvidence`
 * applies (the items, each checked against its rule's words, and the quiet baselines), with a helper's item kept as
 * the one entry of its helper, as the record reads it back (`oneEntryPerHelper`).
 */
function recordedAfter(view: Projection, selected: readonly DecisionChange[]): AgreementEntry[] {
  const entries = new Map(view.prior.map((entry) => [entry.key, entry]));
  const checked = selected.map((change) => {
    const wording = view.wordingOf(change);
    return { ...change, after: change.after && { ...change.after, ...(wording ? { against: againstOf(wording) } : {}) } };
  });
  for (const { key, after } of [...checked, ...view.seeds]) {
    const parts = impactParts(key);
    if (parts?.slug) {
      const code = after ? helperCode(after.wording) : undefined;
      if (after && code !== undefined) {
        const helper = helperKey(parts.file, parts.id);
        entries.set(helper, agreementEntry(helper, helperWording(code, helperFactsOf(after.wording))));
      }
      continue;
    }
    if (after) entries.set(key, after);
    else entries.delete(key);
  }
  return [...entries.values()];
}

/**
 * `fn` as the report reads the rows when only `rows` are open: a rule marked inside a helper is the human's while the
 * helper's own rows show a changed condition (`insideChangedHelper`), so what one record closes there is read again.
 */
function withOpenRows<T>(mapping: object, rows: readonly DecisionChange[], fn: () => T): T {
  const [was, helpers] = [openRows.get(mapping), changedHelpers_.get(mapping)];
  openRows.set(mapping, rows);
  changedHelpers_.delete(mapping);
  try { return fn(); } finally {
    if (was) openRows.set(mapping, was); else openRows.delete(mapping);
    if (helpers) changedHelpers_.set(mapping, helpers); else changedHelpers_.delete(mapping);
  }
}

/**
 * What resolving these open code items closes, read by the same steps that read the record, against the record as
 * the resolve leaves it: every open item of the project that it closes (the selected ones and the others the same
 * record line holds: one line per helper stands for every rule that reaches it), and the human's items it leaves to
 * the agent (a rule marked inside a helper whose changed condition the record now holds: still open, the agent's).
 * Nothing is written.
 */
export function closesTogether(view: Projection, selected: readonly DecisionChange[], options: { valueUnrelated?: boolean | undefined }): { closed: DecisionChange[]; toAgent: DecisionChange[] } {
  const after = view.openAgainst(recordedAfter(view, selected));
  const still = new Map(after.map((change) => [change.key, change]));
  const closed = view.open.filter(({ key }) => !still.has(key));
  // Only a rule's own code reads other rows to be the human's: its condition changed in the helper it is marked in,
  // as that helper's open rows show. So only when a helper's row closes can such an item pass to the agent.
  if (!closed.some(({ key }) => impactParts(key)?.slug)) return { closed, toAgent: [] };
  const { human, before } = humanOwnCode(view, options);
  const toAgent = before.filter((change) => still.get(change.key) && reviewId(still.get(change.key)!) === reviewId(change) &&
    !withOpenRows(view.mapping, after, () => human(still.get(change.key)!)));
  return { closed, toAgent };
}

/** The human's open items of a rule's own code in this projection, found once, with the test that found them. */
const humanOwnCode_ = new WeakMap<Projection, { human: (row: DecisionChange) => boolean; before: DecisionChange[] }>();
function humanOwnCode(view: Projection, options: { valueUnrelated?: boolean | undefined }) {
  let found = humanOwnCode_.get(view);
  if (!found) {
    const { human } = humanTests(view, options);
    humanOwnCode_.set(view, found = { human, before: view.open.filter((change) => change.key.startsWith("intent:") && human(change)) });
  }
  return found;
}

/** An open code item as resolve and review name it: its rule's words, slug, kind and place. */
export function closedItem(view: Projection, change: DecisionChange, selected: boolean) {
  const { category, code } = evidenceLocation(change, view.mapping, view.prints);
  const slug = facts(change).flatMap((fact) => fact.slugs ?? [])[0] ?? null;
  const words = slug ? view.mapping.intents.intents.find((intent) => intent.slug === slug)?.intent.text ?? null : null;
  return { id: view.selections.display("c", reviewId(change)).selectionId, slug, words, kind: category, path: code?.path ?? null, line: code?.line ?? null, selected };
}

/**
 * What one answer on an item also closes, as review --details says it under the item: the rules of the other items,
 * six at most, and the human's items it leaves to the agent. Empty when it closes the item alone.
 */
function alsoClosesLine(others: readonly DecisionChange[], toAgent: readonly DecisionChange[]): string {
  const rules = (rows: readonly DecisionChange[]) => [...new Set(rows.map((row) => facts(row).flatMap((fact) => fact.slugs ?? [])[0] ?? row.key))];
  const listed = (names: readonly string[]) => [...names.slice(0, 6).map((name) => `[${name}]`), ...(names.length > 6 ? [`+${names.length - 6} more`] : [])].join(", ");
  const closed = rules(others);
  const left = rules(toAgent);
  const closes = closed.length ? `One answer also closes: ${listed(closed)} (${closed.length} ${closed.length === 1 ? "intent" : "intents"})` : "";
  const passes = left.length ? `${closes ? "; it" : "One answer"} leaves ${listed(left)} to the agent` : "";
  return closes + passes;
}

/** One line of resolve's closing text: the rule's words (cut at 80 characters), `[slug]`, the kind and the place. */
function closedLine({ slug, words, kind, path, line }: ReturnType<typeof closedItem>): string {
  const said = words && words.length > 80 ? `${words.slice(0, 79).trimEnd()}...` : words;
  return `  ${[said, slug ? `[${slug}]` : null].filter(Boolean).join(" ")} · ${kind}${path ? ` · ${path}:${line}` : ""}`;
}

/**
 * How an item is resolved: preserved or fixed close code items (the record keeps the closed entry, not the
 * disposition or a rationale); needs-human-review refers an item, its rationale the question the human answers.
 */
export type Resolution = { disposition: "preserved" | "fixed" | "assessed" | "needs-human-review"; rationale: string };

export async function resolvePortableReview(
  inputs: readonly string[],
  requested: readonly string[],
  assessment: Resolution,
  options: CommandOptions & { valueUnrelated?: boolean; notRunOk?: boolean; quiet?: boolean },
): Promise<CommandResult> {
  const command = "review resolve";
  if (!inputs.length || inputs.includes("changed")) return stopped(command, ["`changed` moves with every edit, so it cannot name what is closed: give the files, a folder or `.`, the same scope as the review that listed the items."]);
  try {
    const view = await portableProjection(inputs, options);
    const historical = inputs.find((input) => input.startsWith("!") &&
      !view.mapping.intents.intents.some(({ slug }) => slug === input.slice(1)));
    if (historical) {
      const related = view.renames.find(([before]) => JSON.parse(before)[3] === historical.slice(1));
      const current = related && ` Use !${JSON.parse(related[1])[3]} for the write scope.`;
      throw new Error(`Historical intent scopes are read-only.${current ?? ""}`);
    }
    const kinds = assessment.disposition === "assessed" ? ["w"] as const
      : assessment.disposition === "needs-human-review" ? ["w", "c"] as const : ["c", "r"] as const;
    const normalize = (current: typeof view) => requested.map((key) => current.selections.resolve(key, kinds));
    const keys = normalize(view);
    const recheck = (current: typeof view) => {
      if (JSON.stringify(normalize(current)) !== JSON.stringify(keys)) throw new Error("The selected item changed. Inspect current review.");
    };
    if (assessment.disposition === "assessed") {
      throw new Error(`--disposition assessed is retired: an agent never closes a wording. The human agrees to it, or refer it with --disposition needs-human-review. The wording for them: pal-cli approve ${inputs.map(shellWord).join(" ")} --wording`);
    }
    if (assessment.disposition === "needs-human-review") {
      const { disposition, rationale } = assessment;
      if (!keys.length || keys.length !== new Set(keys).size || !rationale.trim()) throw new Error("Select distinct items (wording or code) and give a rationale.");
      const choose = (current: typeof view) => {
        const candidates = wordingSelections(current);
        return keys.flatMap((id) => {
          const selection = candidates.find((candidate) => candidate.id === id);
          // A code item referred to the human: bound to this exact code, so an edit after it reopens the item.
          const code = selection ? undefined : current.changes.find((change) => reviewId(change) === id);
          if (code) return [agreementEntry(`refer:${code.key}`, JSON.stringify({ id, disposition, rationale, scope: current.scope }))];
          if (!selection) throw new Error("A selected wording proposal is stale. Inspect current review.");
          return selection.members.map((proposal) => agreementEntry(proposal.key,
            JSON.stringify({ id: reviewId(proposal), disposition, rationale, scope: current.scope })));
        });
      };
      choose(view);
      await updateWordingAssessments(options.root, view.revision, async (current) => {
        const fresh = await portableProjection(inputs, options);
        recheck(fresh);
        if (JSON.stringify(fresh.scope) !== JSON.stringify(view.scope)) throw new Error("Review scope changed.");
        const entries = new Map(current.map((entry) => [entry.key, entry]));
        for (const entry of choose(fresh)) entries.set(entry.key, entry);
        return [...entries.values()];
      });
      // What is left, as after any resolve: the referral is one step of the scope, not its end.
      const left = await scopeState(inputs, options);
      return { command, base: null, fields: { recorded: keys }, errors: [], warnings: [], stderr: [], exitCode: 0,
        text: `Marked ${keys.length} item(s) for human review: they wait under Needs human decision with your rationale.\n${left.length ? `${left.join("\n")}\n` : ""}` };
    }
    const chosen = view.transitions.filter(({ id, group }) =>
      keys.includes(id) && view.changeGroups.some((item) => item.group.id === group.id));
    if (chosen.length) {
      if (keys.length !== new Set(keys).size) throw new Error("Select distinct items.");
      const scoped = new Set(view.changes.map(reviewId));
      const outside = chosen.flatMap(({ evidence }) => evidence.filter((item) => !scoped.has(reviewId(item))));
      if (outside.length) {
        const paths = [...new Set(outside.flatMap((item) => facts(item).flatMap(({ file, ranges }) =>
          [...(file ? [file] : []), ...(ranges ?? []).map((range) => range.file)])))].sort();
        throw new Error(`Include these explicit scopes before resolving the change: ${paths.join(", ")}.`);
      }
      const before = savedFingerprint(options.root);
      if (!before) throw new Error("Could not snapshot the saved workspace.");
      await updateProjectRecord(options.root, view.revision, async (record) => {
        const current = await portableProjection(inputs, options, record.evidence);
        recheck(current);
        const roots = current.transitions.filter(({ id }) => chosen.some((item) => item.id === id));
        if (roots.length !== chosen.length || JSON.stringify(current.scope) !== JSON.stringify(view.scope) ||
            before !== savedFingerprint(options.root)) throw new Error("The assessed change or scope changed. Inspect current review.");
        if (current.status.implement.length || current.status.errors.some(({ code }) => isBlocking(code))) {
          throw new Error("Resolve implementation findings before closing the relationship change.");
        }
        const explicit = keys.filter((id) => !roots.some((root) => root.id === id));
        const evidence = current.changes.filter((change) => explicit.includes(reviewId(change)) ||
          roots.some((root) => root.evidence.some((item) => reviewId(item) === reviewId(change))));
        if (explicit.some((id) => !evidence.some((change) => reviewId(change) === id))) {
          throw new Error("A selected code evidence item is stale. Inspect current review.");
        }
        const slugs = [...new Set([...roots.flatMap((root) => root.slugs),
          ...evidence.flatMap((change) => facts(change).flatMap((fact) => fact.slugs ?? []))])];
        const proof = proofEvidence(current.mapping, [], slugs, options.root);
        // Every reason at once: stale or failing evidence and a changed stated value, not one per attempt.
        const refusals = [
          ...(proofOpen(current.mapping, proof, options.notRunOk) ? [staleEvidence(proof)] : []),
          ...(() => { try { valueGuard(current.mapping, evidence, options); return []; } catch (error) { return [(error as Error).message]; } })(),
          ...staleRuleGuard(current.mapping, slugs, options.root, options),
          ...neighbourGuard(current.mapping, slugs, options.root, inputs),
        ];
        if (refusals.length) throw new Error(refusals.join("\n\n"));
        if (before !== savedFingerprint(options.root)) throw new Error("Saved workspace changed. Inspect current review.");
        const receipt = new Map(record.changeAssessments?.map((entry) => [entry.key, entry]));
        for (const { group, snapshot } of roots) receipt.set(group.id, changeReceipt(group.id, snapshot, current.scope));
        return { ...record, changeAssessments: [...receipt.values()], evidence: applyAgreement(record.evidence, [...evidence, ...current.seeds]) };
      });
      return { command, base: null, fields: { recorded: keys }, errors: [], warnings: [], stderr: [],
        text: `Recorded ${chosen.length} relationship change assessment(s).\n`, exitCode: 0 };
    }
    const candidates = new Map(view.changes.map((change) => [reviewId(change), change.key]));
    const selection = keys.map((id) => {
      const key = candidates.get(id);
      if (!key) throw new Error("A selected code evidence item is stale. Inspect current review.");
      return key;
    });
    const shown = { scope: view.scope, changes: selectDecisionChanges(view.changes, selection) };
    // What this resolve closes, read against the record as the write leaves it, from the projection the write uses.
    let closing: { closed: ReturnType<typeof closedItem>[]; toAgent: ReturnType<typeof closedItem>[] } = { closed: [], toAgent: [] };
    await closeCodeEvidence(options.root, view.revision, shown, async (accepted) => {
      const current = await portableProjection(inputs, options, accepted);
      recheck(current);
      const blocking = current.status.errors.filter(({ code }) => isBlocking(code));
      if (blocking.length) throw new Error("Resolve blocking diagnostics before closing code evidence.");
      const selected = selectDecisionChanges(current.changes, selection);
      const slugs = [...new Set(selected.flatMap((change) => facts(change).flatMap((fact) => fact.slugs ?? [])))];
      const proof = proofEvidence(current.mapping, [], slugs, options.root);
      // Every reason at once: stale or failing evidence and a changed stated value, not one per attempt.
      const refusals = [
        ...(proofOpen(current.mapping, proof, options.notRunOk) ? [staleEvidence(proof)] : []),
        ...(() => { try { valueGuard(current.mapping, selected, options); return []; } catch (error) { return [(error as Error).message]; } })(),
        ...staleRuleGuard(current.mapping, slugs, options.root, options),
          ...neighbourGuard(current.mapping, slugs, options.root, inputs),
      ];
      if (refusals.length) throw new Error(refusals.join("\n\n"));
      const together = closesTogether(current, selected, options);
      const chosen = new Set(selection);
      closing = { closed: [...together.closed].sort((a, b) => Number(chosen.has(b.key)) - Number(chosen.has(a.key)))
        .map((change) => closedItem(current, change, chosen.has(change.key))), toAgent: together.toAgent.map((change) => closedItem(current, change, false)) };
      return current;
    });
    // An item the agent referred to the human closes with the human's answer: say so, as the record holds it as theirs.
    const referred = view.changes.filter((change) => keys.includes(reviewId(change)) && view.wordingAssessments.some(({ key }) => key === `refer:${change.key}`)).length;
    // Only what was selected closed: the one line it always printed. Anything more is named, the selected first.
    const others = closing.closed.filter(({ selected }) => !selected);
    const named = (items: readonly ReturnType<typeof closedItem>[]) => items.map((item) => `${closedLine(item)}\n`).join("");
    const closedText = !others.length && !closing.toAgent.length ? `Closed ${keys.length} code evidence item(s).\n`
      : `Closed ${closing.closed.length} item(s):\n${named(closing.closed.filter(({ selected }) => selected))}` +
        (others.length ? `Also closed, as the same record holds them:\n${named(others)}` : "") +
        (closing.toAgent.length ? `Now the agent's, as the same record holds the condition that made them the human's:\n${named(closing.toAgent)}` : "");
    const plain = (item: ReturnType<typeof closedItem>) => ({ id: item.id, slug: item.slug, kind: item.kind, path: item.path, line: item.line, selected: item.selected });
    return { command, base: null, fields: { recorded: keys, closed: closing.closed.map(plain), ...(closing.toAgent.length ? { toAgent: closing.toAgent.map(plain) } : {}) }, errors: [], warnings: [], stderr: [],
      text: closedText + (referred ? `${referred === 1 ? "It was" : `${referred} of them were`} referred to the human: closing it records their answer. If they have not answered, reopen ${referred === 1 ? "it" : "them"}: pal-cli review reopen ${[...new Set(closing.closed.map(({ slug }) => slug))].map((slug) => shellWord(`!${slug}`)).join(" ") || "."}\n` : "") +
        (options.quiet ? [] : await scopeState(inputs, options)).map((line) => `${line}\n`).join(""), exitCode: 0 };
  } catch (error) {
    return error instanceof ProjectionDiagnostics ? stopped(command, [], error.diagnostics) :
      stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}

/**
 * Close every item the agent may close in exactly the scope the last `review <scope>` showed (contract D2-4).
 * Saved inputs that changed since that review reject the whole write; items needing a human decision are never closed.
 */
export async function resolveAllReview(
  inputs: readonly string[],
  assessment: Resolution,
  options: CommandOptions & { valueUnrelated?: boolean; except?: readonly string[] },
): Promise<CommandResult> {
  const command = "review resolve";
  if (!inputs.length || inputs.includes("changed")) return stopped(command, ["`changed` moves with every edit, so it cannot name what is closed: give the files, a folder or `.`, the same scope as the review that listed the items."]);
  if (assessment.disposition === "needs-human-review") {
    return stopped(command, ["--all closes only items the agent may close. Use --select to refer one item to a person."]);
  }
  const again = reportAction("inspect", "review", ...inputs).display;
  const shown = await portableReview("review", inputs, { ...options, remember: false });
  if (shown.exitCode !== 0) return shown;
  const fields = shown.fields as { scope: string[]; closable: { selectionId: string; root: string }[]; waiting: { human: number; blocked: number } };
  // A narrower scope (one intent) inside a review of the whole workspace: that review showed its items too.
  // ...or any wider review that showed every item this one closes (review app/main.py, then resolve '!slug').
  const saved = readReviewView(options.root, fields.scope) ?? readReviewView(options.root, ["."]) ??
    coveringReviewView(options.root, fields.closable.map(({ selectionId }) => selectionId));
  // Say every blocker at once: also the proof tests that would refuse the close after that review.
  const blockedBy = async () => {
    try {
      const projected = await portableProjection(inputs, options);
      const slugs = [...new Set(projected.changes.flatMap((change) => facts(change).flatMap((fact) => fact.slugs ?? [])))];
      const proof = proofEvidence(projected.mapping, [], slugs, options.root);
      return proof.missing.length || proof.tests.some(({ outcome }) => outcome !== "passed") ? [staleEvidence(proof)] : [];
    } catch { return []; }
  };
  // Nothing left to close (verify closed it): no earlier review is needed to say so.
  if (!saved && fields.closable.length) return stopped(command, [...await blockedBy(), `Run ${again} first. --all closes exactly what that review showed (a passing verify --run counts as review only for the scope it ran on: resolve with that scope, or review this one).`]);
  const closable = fields.closable.map(({ selectionId }) => selectionId).sort();
  // --except leaves named items open, so a large group with a few doubtful items needs no long --select list.
  const left = new Set<string>();
  for (const input of options.except ?? []) {
    const matches = /^[cwr]-[a-f0-9]{12,64}$/.test(input) ? closable.filter((id) => id.startsWith(input)) : [];
    if (matches.length !== 1) {
      return stopped(command, [`${input} is not ${matches.length ? "a unique item" : "an item"} the agent can close in this scope. Nothing was closed. Run ${again} and copy the id it shows.`]);
    }
    left.add(matches[0]!);
  }
  const current = closable.filter((id) => !left.has(id));
  // Items may only have left since that review (an agreement recorded, code that no longer changes): every
  // item closed now was shown. A new or changed item rejects the write.
  const shownBefore = new Set(saved?.selections ?? []);
  if (!closable.every((id) => shownBefore.has(id))) {
    // Read from a wider review (verify . --run, then resolve '!slug'): another scope, not a changed file.
    const wider = !readReviewView(options.root, fields.scope);
    return stopped(command, [wider
      ? `The last review of this scope was not run: a passing verify --run counts as review only for the scope it ran on. Nothing was closed. Resolve with that scope, or run ${again} first.`
      : `Saved inputs changed since the last review of this scope (or a review of it ran before this edit). Nothing was closed. Run ${again} again.`]);
  }
  const remaining = left.size ? [`Left open with --except: ${count(left.size, "item")}.`] : [];
  if (!current.length && assessment.disposition !== "assessed") {
    // Nothing to close: still record the silent baselines (routine code, signatures) a later edit compares with.
    const projected = await portableProjection(inputs, options);
    if (projected.seeds.length) await updateCodeEvidence(options.root, projected.revision, async (accepted) => applyAgreement(accepted, projected.seeds));
  }
  if (!current.length || assessment.disposition === "assessed") {
    // A refused --disposition assessed is a refused write (16: exit 2); an empty agent group is not.
    return { command, base: null, fields: { recorded: [], remaining: fields.waiting }, errors: [], warnings: [], stderr: [], exitCode: assessment.disposition === "assessed" && current.length ? 2 : 0,
      text: [assessment.disposition === "assessed" && current.length
        ? "The agent group holds code evidence. Close it with --disposition preserved or fixed."
        : "No items the agent can close in this scope.", ...remaining, ...await scopeState(inputs, options)].join("\n") + "\n" };
  }
  // Close what can close: items whose rules' proof tests lack a current pass stay open, named with the one run that
  // refreshes them, instead of refusing the whole group.
  const waitingRun: string[] = [];
  let runLine = "";
  try {
    const projected = await portableProjection(inputs, options);
    for (const id of current) {
      // A Select id is the item's review id with its kind's prefix (`c-…` for code evidence).
      const change = projected.changes.find((one) => reviewId(one) === id.replace(/^[cwr]-/, ""));
      if (!change) continue;
      const slugs = [...new Set(facts(change).flatMap((fact) => fact.slugs ?? []))];
      const proof = proofEvidence(projected.mapping, [], slugs, options.root);
      if (proof.missing.length || proof.tests.some(({ outcome }) => outcome !== "passed")) waitingRun.push(id);
    }
    if (waitingRun.length && waitingRun.length < current.length) {
      const slugs = [...new Set(projected.changes.filter((one) => waitingRun.some((id) => id.replace(/^[cwr]-/, "") === reviewId(one))).flatMap((one) => facts(one).flatMap((fact) => fact.slugs ?? [])))];
      runLine = /^Run: .*$/m.exec(staleEvidence(proofEvidence(projected.mapping, [], slugs, options.root)))?.[0] ?? "";
    }
  } catch { waitingRun.length = 0; }
  const partial = waitingRun.length > 0 && waitingRun.length < current.length;
  const closing = partial ? current.filter((id) => !waitingRun.includes(id)) : current;
  const closed = await resolvePortableReview(inputs, closing, assessment, options);
  if (closed.exitCode !== 0) return closed;
  if (partial) {
    clearReviewView(options.root, fields.scope);
    return { command, base: null, fields: { recorded: closing, left_open: waitingRun, remaining: fields.waiting }, errors: [], warnings: [], stderr: [], exitCode: 0,
      text: [`Closed ${count(closing.length, "review item")}; left open ${count(waitingRun.length, "item")} whose proof tests need a passing run first${runLine ? ` (${runLine.replace(/^Run: /, "")})` : ""}.`,
        ...(left.size ? [`Left open with --except: ${count(left.size, "item")}.`] : []), ...await scopeState(inputs, options)].join("\n") + "\n" };
  }
  clearReviewView(options.root, fields.scope);
  const byRoot = new Map<string, number>();
  for (const { root, selectionId } of fields.closable) if (!left.has(selectionId)) byRoot.set(root, (byRoot.get(root) ?? 0) + 1);
  return { command, base: null, fields: { recorded: current, ...(left.size ? { left_open: [...left] } : {}), remaining: fields.waiting }, errors: [], warnings: [], stderr: [], exitCode: 0,
    text: [`Closed ${count(current.length, "review item")}:`, ...[...byRoot].map(([root, n]) => `  ${root} · ${n}`),
      ...(left.size ? [`Left open with --except: ${count(left.size, "item")}.`] : []), ...await scopeState(inputs, options)].join("\n") + "\n" };
}


/**
 * Whether the proof tests of an item hold it open. With notRunOk (verify's close), a test whose source has no runner
 * cannot run here and does not hold it: verify says once to name it in the report.
 */
function proofOpen(mapping: Parameters<typeof draftPal>[0], proof: ReturnType<typeof proofEvidence>, notRunOk = false): boolean {
  const runners = mapping.workspace.config?.testRunners ?? {};
  const counted = notRunOk ? proof.tests.filter((test) => Object.hasOwn(runners, test.source)) : proof.tests;
  return proof.missing.length > 0 || counted.some(({ outcome }) => outcome !== "passed");
}

export interface VerifyClose {
  /** Items of the agent's that this verify closed. */
  closed: number;
  /** The agent's items still open, and why (one line each, distinct). */
  open: number;
  held: string[];
  /** Some closed item's rule has proof tests that could not run here (no runner). */
  notRun: boolean;
  /** The intents whose proof tests, with no current pass, hold an item open, in the order the run command names them. */
  waitingOn?: string[];
}

/**
 * The agent's own items close on a passing check: the map agrees with the code and, where a runner is set, the rules'
 * proof tests passed. What a human must answer (wording, a changed value, a weakened test, a referral) is never among
 * them, and the same guards as review resolve apply, so a changed meaning still reaches the human.
 */
export async function closeOnVerify(inputs: readonly string[], options: CommandOptions, ran: boolean): Promise<VerifyClose> {
  const none: VerifyClose = { closed: 0, open: 0, held: [], notRun: false };
  const scope = inputs.length ? [...inputs] : ["."];
  const shown = await portableReview("review", scope, { ...options, remember: false });
  if (shown.exitCode !== 0) return none;
  const ids = (shown.fields as { closable: { selectionId: string; onAgreement?: boolean }[] }).closable
    .filter(({ onAgreement }) => !onAgreement).map(({ selectionId }) => selectionId);
  if (!ids.length) return none;
  // Which of them have proof tests no runner here can run: said once in verify's output, never a reason to stay open.
  let notRun = false;
  try {
    const projected = await portableProjection(scope, options);
    const runners = projected.mapping.workspace.config?.testRunners ?? {};
    const slugs = [...new Set(projected.changes.filter((change) => ids.some((id) => id.replace(/^[cwr]-/, "") === reviewId(change)))
      .flatMap((change) => facts(change).flatMap((fact) => fact.slugs ?? [])))];
    notRun = proofEvidence(projected.mapping, [], slugs, options.root).tests.some((test) => !Object.hasOwn(runners, test.source));
  } catch { notRun = false; }
  // The record keeps what was closed (each entry and its fingerprints), not why: verify asks for no rationale.
  const assessment: Resolution = { disposition: "preserved", rationale: "" };
  const quiet = { ...options, notRunOk: true, quiet: true };
  const all = await resolvePortableReview(scope, ids, assessment, quiet);
  if (all.exitCode === 0) return { closed: ids.length, open: 0, held: [], notRun };
  // One item holds the rest back: close each on its own and keep why the others stay open.
  let closed = 0;
  const held = new Set<string>();
  const waitingOn = new Set<string>();
  for (const id of ids) {
    const one = await resolvePortableReview(scope, [id], assessment, quiet);
    if (one.exitCode === 0) { closed++; continue; }
    const problem = one.stderr.join("\n");
    // The intents whose proof tests the run would take: '!slug/case' in its command.
    if (/^Current passing evidence is required/.test(problem)) for (const found of (/^Run: (.*)$/m.exec(problem)?.[1] ?? "").matchAll(/!([\w-]+)/g)) waitingOn.add(found[1]!);
    held.add(/^Current passing evidence is required/.test(problem)
      ? `their proof tests have no current pass${(() => {
        // Name the tests (file::test, from the evidence lines), three at most.
        const tests = [...new Set([...problem.matchAll(/\(([^()\s]+::[^()\s]+)\)$/gm)].map((found) => found[1]!))];
        return tests.length ? ` (${tests.join(", ")})` : "";
      })()}: ${/^Run: (.*)$/m.exec(problem)?.[1] ?? `pal-cli verify ${scope.map(shellWord).join(" ")} --run`}`
      : problem.split("\n").slice(0, 2).join(" ").replace(/^Nothing was closed: /, "").replace(/\s+/g, " "));
  }
  return { closed, open: ids.length - closed, held: [...held], notRun, ...(waitingOn.size ? { waitingOn: [...waitingOn] } : {}) };
}

/**
 * One line on what a write left in its scope, so the agent need not run status, review and decisions to learn it.
 * Read-only: it never saves a review view.
 */
export async function scopeState(inputs: readonly string[], options: CommandOptions): Promise<string[]> {
  const shown = await portableReview("review", inputs, { ...options, remember: false });
  if (shown.exitCode !== 0) return [];
  const f = shown.fields as { counts: { implement: number; proposed: number }; closable: { onAgreement?: boolean }[]; waiting: { human: number; blocked: number }; unproven?: string[]; runner?: boolean };
  const scope = inputs.length ? inputs.join(" ") : ".";
  // Rows the human's first agreement keeps as they are today are no work of the agent's: counted apart, as review does.
  const kept = f.closable.filter(({ onAgreement }) => onAgreement).length;
  f.closable = f.closable.filter(({ onAgreement }) => !onAgreement);
  if (!f.counts.implement && !f.closable.length && !kept && !f.waiting.human && !f.waiting.blocked) {
    const unproven = (f.unproven ?? []).map((slug) => `[${slug}]`);
    // An intent scope leaves out items of other code that relies on it (a stage it calls): say so when the workspace has some.
    const slugs = inputs.filter((input) => input.startsWith("!")).map((input) => input.slice(1).split("/")[0]!);
    let elsewhere = 0;
    if (slugs.length === inputs.length && slugs.length) {
      const wide = await portableReview("review", ["."], { ...options, remember: false });
      if (wide.exitCode === 0) elsewhere = wide.text.split("\n").filter((line) => /^\s+- /.test(line) && slugs.some((slug) => line.includes(`[${slug}]`))).length;
    }
    return [`Scope ${scope} is clean: no findings, no review items, every intent in it agreed.${unproven.length ? ` No proof case for ${unproven.slice(0, 3).join(", ")}${unproven.length > 3 ? ` and ${unproven.length - 3} more` : ""} ${REPRESENTATIVE}.` : ""}` +
      (elsewhere ? ` ${count(elsewhere, "item")} elsewhere still ${elsewhere === 1 ? "names" : "name"} it (code that relies on it); ${elsewhere === 1 ? "it is" : "they are"} listed by: pal-cli review .` : "")];
  }
  // The sentence status, review and verify print, then the one next step.
  const at = inputs.length ? inputs : ["."];
  const next = f.counts.implement || f.waiting.blocked ? `See (what to repair): ${reportAction("inspect", "status", ...at).display}`
    : f.closable.length ? `Run (yours close once the map agrees): ${reportAction("verify", "verify", ...at, ...(f.runner ? ["--run"] : [])).display}`
    : f.counts.proposed ? `See (the wording to show the human; ask once, in business terms): ${reportAction("approve", "approve", ...at, "--wording").display}\nRun (after their yes, or now if the human's own request asked for this; if unsure, ask): ${reportAction("approve", "approve", ...at, "--record").display}`
    : `See (the human's items, to ask them about once): ${reportAction("inspect", "review", ...at).display}`;
  return [
    ...(f.counts.implement ? [`${count(f.counts.implement, "map problem")} to repair first.`] : []),
    openItemsLine({ human: f.waiting.human, yours: f.closable.length + f.waiting.blocked, scope: inputs }),
    ...(kept ? [`Agreeing also records ${count(kept, "code place")} as they are today.`] : []),
    next,
  ];
}

const sourceLines = new Map<string, string[]>();
/** The caller's line that makes the call, so the agent sees how it uses the rule before opening the file. */
function callSite(root: string, { file, line }: Dependent): string {
  let lines = sourceLines.get(file);
  if (!lines) {
    try { lines = readFileSync(join(root, file), "utf8").split(/\r?\n/); } catch { lines = []; }
    sourceLines.set(file, lines);
  }
  const text = lines[line - 1]?.trim();
  return text ? `  ${text.length > 110 ? `${text.slice(0, 107)}...` : text}` : "";
}

/**
 * One line when code in the scope has moved past its PAL: capture would add routines, stages or decisions
 * PAL does not describe yet. Not a finding (PAL may describe only part of the code), but never silent.
 */
function undescribed(mapping: Parameters<typeof draftPal>[0], inputs: readonly string[]): string[] {
  // changed: drift is not tied to the edited files, so it is checked across the workspace.
  // While a proof tag names a case PAL does not write (often a typo), capture would add it: fix the tag first.
  if (mapping.diagnostics.some(({ code }) => code === "E502")) return [];
  const paths = !inputs.length || (inputs.length === 1 && inputs[0] === "changed") ? ["."] : inputs;
  if (!paths.every((path) => !path.startsWith("!") && !path.includes("::") && !/:\d+$/.test(path) && path !== "changed")) return [];
  // The whole tree's answer is a function of the mapping: stored with the other derived facts.
  if (paths.length === 1 && paths[0] === ".") return derived(mapping, "undescribed", () => describedLines(mapping, paths));
  return describedLines(mapping, paths);
}

function describedLines(mapping: Parameters<typeof draftPal>[0], paths: readonly string[]): string[] {
  let drafted: ReturnType<typeof draftPal>["files"];
  try { drafted = draftPal(mapping, paths.map((path) => path.replace(/\/$/, ""))).files; } catch { return []; }
  // A draft that only re-lays-out the file (an unwrapped long line) is formatting, not undescribed code.
  const layoutOnly = (file: (typeof drafted)[number]) => { try { const formatted = format(file.before); return !file.created && "text" in formatted && formatted.text === file.after; } catch { return false; } };
  const unformatted = drafted.filter(layoutOnly).map(({ pal }) => pal);
  const files = drafted.filter((file) => !layoutOnly(file)).map(({ pal }) => pal);
  const scope = paths.map(shellWord).join(" ");
  return [...(unformatted.length ? [`Not formatted (layout only): ${unformatted.slice(0, 3).join(", ")}${unformatted.length > 3 ? ` and ${unformatted.length - 3} more` : ""}; the fix: pal-cli fmt ${unformatted.map(shellWord).join(" ")}`] : []),
    ...(files.length ? [`Code PAL does not describe yet: ${count(files.length, "PAL file")} would change (${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}); describe what matters, leave the rest. The preview: pal-cli capture ${scope}`] : [])];
}

/** Which proof cases lack current passing evidence, and the one command that refreshes exactly those. */
export function staleEvidence(proof: ReturnType<typeof proofEvidence>): string {
  const lines = [
    ...proof.tests.filter(({ outcome }) => outcome !== "passed").flatMap((test) =>
      test.cases.map((name) => `  ${name}: ${test.outcome === "stale" ? `inputs changed since its last run${"was" in test && test.was && test.was !== "passed" ? `, which ${test.was}` : ""} (a file under a source or test path, at the project root, or in the runner's folder was edited or added since; prose files and .pal do not count)` : `last run ${test.outcome}`} (${test.file}::${test.test})`)),
    ...proof.missing.map((name) => `  ${name}: no proof test`),
  ];
  const run = [...new Set(proof.tests.filter(({ outcome }) => outcome !== "passed").flatMap((test) => test.cases))];
  return ["Current passing evidence is required for the selected tagged proof cases. Not current:", ...lines,
    ...(run.length ? [`Run: pal-cli verify ${run.map((name) => shellWord(`!${name}`)).join(" ")} --run`] : []),
  ].join("\n");
}

/** How much governed code changed since its last assessment, so a row is cheap to judge: ` · 3 lines changed`. */
function changeSize(row: DecisionChange): string {
  return changeLines(row) + shrunkSpan(row);
}

/**
 * A new marker of a rule that had others: its proof tests were written for the old places. By content, not position:
 * code inserted above shifts the other spans without making them new. (The record keeps no earlier lines, so a marker
 * span that only got shorter is not named: review names where the code is now.)
 */
function shrunkSpan(row: DecisionChange): string {
  if (row.key.startsWith("routine:") || row.key.startsWith("proof:") || !row.before || !row.after) return "";
  try {
    const was = spanOf(row.before).ranges ?? [];
    const now = row.after.locations ?? [];
    const files = (JSON.parse(row.after.wording) as CodeFacts).ranges ?? [];
    const oldHashes = new Set(was.map(({ hash }) => shortHash(hash)));
    const added = was.length && now.length > was.length ? now.find((_span, index) => !oldHashes.has(shortHash(files[index]?.hash))) : undefined;
    return added ? ` · a new place enforces this intent (${files[now.indexOf(added)]?.file ?? ""}:${added.start}): check its proof tests exercise it, or extend one` : "";
  } catch { return ""; }
}

function changeLines(row: DecisionChange): string {
  try {
    const evidence = evidenceChanges(row);
    if (evidence.baseline !== "assessed") {
      // No earlier text to compare: say how much governed code there is to read.
      const facts = row.after ? (JSON.parse(row.after.wording) as CodeFacts).ranges ?? [] : [];
      const lines = facts.reduce((total, _range, index) => {
        const at = row.after?.locations?.[index];
        // The code lines the evidence hashes: notes and blank lines are not counted.
        return total + (at ? at.lines.length : 0);
      }, 0);
      return lines ? ` · ${lines} line${lines === 1 ? "" : "s"} to read` : "";
    }
    if (evidence.same !== false || !row.after) return "";
    // The record keeps a fingerprint, not the code: where the code is now, not which line changed. Of several
    // ranges, the ones whose fingerprint changed (a docstring in the routine, not the marked lines inside it).
    const at = placesOf(row.after, changedRanges(row));
    return ` · changed since its last review${at ? `, now ${at}` : ""}`;
  } catch { return ""; }
}

/**
 * Numbers the governed rule's own wording states that this edit took out of its code or tests: `> 200` became
 * `> 300` while the rule says 200. A changed limit is the human's to agree, not a refactor the agent closes.
 * A test's boundary values (201 for "more than 200") count as the rule's.
 */
export function changedRuleValues(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string[] {
  return [...ruleValueFacts(mapping, row).filter(({ movedTo }) => !movedTo).map(valueWords), ...contradictingConstants(mapping, row)];
}

/** One changed stated value in the words status, review and verify share: the value, where it is stated, what holds now. */
function valueWords({ value, where, added, replaces, now }: ReturnType<typeof ruleValueFacts>[number]): string {
  const at = now ? ` ${now}` : "";
  return added ? `${value} (added to the values ${where} states)${at}` : replaces ? `${value} (written in place of ${replaces}, where ${where})${at}` : `${value} (stated in ${where})${at}`;
}

/**
 * A marked constant (MAX_TITLE = 300) whose number is none the rule states (120, or its boundary 121): new marked code
 * has no earlier text to compare, so this is checked on the code as it is.
 */
function contradictingConstants(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string[] {
  if (!row.after || row.key.startsWith("proof:") || row.key.startsWith("routines:") || row.key.startsWith("routine:") || row.key.startsWith('["impact"')) return [];
  try {
    const facts = JSON.parse(row.after.wording) as CodeFacts;
    const numbers = plainNumbers;
    const out: string[] = [];
    for (const intent of mapping.intents.intents.filter(({ slug }) => (facts.slugs ?? []).includes(slug))) {
      const stated = new Set([intent.intent.text, ...intent.intent.cases.map(({ text }) => text)].flatMap(numbers)
        .flatMap((value) => /^\d+$/.test(value) ? [value, String(Number(value) - 1), String(Number(value) + 1)] : [value]));
      if (!stated.size) continue;
      // The lines its markers govern when it has markers (a class-level rule marked at one field is not every field of
      // the class); its whole governed code otherwise.
      const marked = intent.spans.filter(({ from }) => from === "marker");
      const places = marked.length ? marked.flatMap((span) => Array.from({ length: span.end - span.start + 1 }, (_, at) => ({ file: span.file, line: span.start + at })))
        : (facts.ranges ?? []).flatMap((range, index) => (row.after!.locations?.[index]?.lines ?? []).map((line) => ({ file: range.file, line })));
      // A constant the scan says the line binds: a name written in capitals bound to one number, read by its plugin.
      for (const { file, line } of places) for (const { name, literal } of bindingsAt(mapping.catalog.get(file)?.scan, line)) {
        if (literal === null || name !== name.toUpperCase() || !/\p{Lu}/u.test(name)) continue;
        const written = numbersOn(mapping.index.adapterFor(file), literal, false);
        const value = written.length === 1 && written[0]!.value === literal.trim() ? written[0]!.value : null;
        if (value !== null && !stated.has(value)) out.push(`${value} (${name}; [${intent.slug}] states ${numbers(intent.intent.text).join(", ") || [...stated][0]})`);
      }
    }
    return [...new Set(out)];
  } catch { return []; }
}

/** Values moved out of the governed code, one line per place they now sit: `=, +, -, @ now at app/export.py:6`. */
function movedValueLines(mapping: Parameters<typeof draftPal>[0], changes: readonly DecisionChange[]): string[] {
  const at = new Map<string, Set<string>>();
  for (const change of changes) if (!change.key.startsWith("proof:")) for (const { value, movedTo } of ruleValueFacts(mapping, change)) {
    if (movedTo) at.set(movedTo, (at.get(movedTo) ?? new Set()).add(value));
  }
  return [...at].map(([where, values]) => `${[...values].join(", ")} now at ${where}`);
}

/** The current lines of a span entry, with their file and number, other rules' marked lines left out (as `spanFacts`). */
function currentLines(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): { file: string; line: number; text: string }[] {
  if (!row.after) return [];
  const own = row.key.startsWith("intent:") ? row.key.slice("intent:".length) : row.key.startsWith("routine:") ? row.key.slice("routine:".length) : undefined;
  const marked = row.key.startsWith("proof:") ? [] : mapping.intents.intents.filter(({ slug }) => slug !== own)
    .flatMap(({ spans }) => impactSpans(spans).filter(({ from }) => from === "marker"));
  const ranges = (JSON.parse(row.after.wording) as CodeFacts).ranges ?? [];
  return ranges.flatMap((range, index) => {
    const at = row.after!.locations?.[index]?.lines ?? [];
    const scan = mapping.catalog.get(range.file)?.scan;
    return joinConditions((range.text ?? "").split("\n"), at, (line) => headerEnd(scan, line, lineOf(mapping, range.file)), mapping.index.adapterFor(range.file)).flatMap((text, offset) => {
      const line = at[offset];
      if (line === undefined || !text.trim() || marked.some((span) => span.file === range.file && span.start <= line && line <= span.end)) return [];
      return [{ file: range.file, line, text }];
    });
  });
}



/**
 * The values a rule states that this edit changed in its code or tests, from the record's value fingerprints: a value
 * gone (`403` became `401`), a comparison changed (`> 200` to `>= 200`), a number written where the rule states
 * another, a symbol added beside the ones the rule names. A value gone with nothing written in its place, and now
 * written elsewhere in the file, moved. The old value is named only because the rule's wording states it.
 */
function ruleValueFacts(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): { value: string; where: string; movedTo?: string; added?: true; replaces?: string; now?: string }[] {
  if (!row.before || !row.after || row.key.startsWith("routines:") || row.key.startsWith('["impact"')) return [];
  try {
    const [was, now] = [spanOf(row.before), spanOf(row.after)];
    const { gone, came } = factDiff(was.values, now.values);
    if (!gone.length && !came.length) return [];
    const facts = JSON.parse(row.after.wording) as CodeFacts;
    const slugs = facts.slugs ?? [];
    const { stated, near, byHash } = statedValues(mapping, slugs);
    const goneNamed = gone.flatMap((hash) => byHash.has(hash) ? [byHash.get(hash)!] : []);
    const lines = currentLines(mapping, row);
    const items = lines.flatMap((line) => lineValues(line.text, mapping.index.adapterFor(line.file)).map((item) => ({ ...item, line })));
    const pending = [...came];
    const cameItems = items.filter(({ item }) => { const at = pending.indexOf(factHash(item)); if (at < 0) return false; pending.splice(at, 1); return true; });
    const whereOf = (value: string) => [...new Set(stated.filter((entry) => entry.value === value).map((entry) => entry.where))];
    // The same value with another comparison: the boundary moved.
    const boundaries = goneNamed.flatMap(({ value, op }) => {
      const now = cameItems.find((item) => item.value === value && item.op.replace("<-", "") !== op);
      const where = whereOf(value);
      return now && where.length ? [{ value, where: `${where.join(", ")}; its comparison changed from ${op || "none"} to ${now.op.replace("<-", "") || "none"}`, now: `at ${now.line.file}:${now.line.line}` }] : [];
    });
    const shifted = new Set(boundaries.map(({ value }) => value));
    const statedSymbols = new Set(stated.filter(({ value }) => !/^\d/.test(value)).map(({ value }) => value));
    const symbolsOn = (text: string, file: string) => lineValues(text, mapping.index.adapterFor(file)).map(({ value }) => value).filter((value) => !/^\d/.test(value));
    // A quoted symbol written beside symbols the wording names ("%" added to "=", "+", "@"): the list grew.
    const widened = [...new Map(cameItems.filter(({ value, line }) => !/^\d/.test(value) && !statedSymbols.has(value) && symbolsOn(line.text, line.file).some((other) => statedSymbols.has(other)))
      .map(({ value, line }) => [value, { value, where: [...new Set(stated.filter((entry) => statedSymbols.has(entry.value)).map((entry) => entry.where))].join(", "), added: true as const, now: `at ${line.file}:${line.line}` }])).values()];
    const statedNumbers = stated.filter(({ value }) => /^\d/.test(value));
    // A number written in a comparison while the rule states another, with no number taken out: a value written in.
    const numberGone = gone.some((hash) => byHash.has(hash)) || goneNamed.length > 0;
    const written = statedNumbers.length && !numberGone ? cameItems.filter(({ value, op }) => /^\d/.test(value) && op && !statedNumbers.some((entry) => near(entry.value).includes(value)))
      .map(({ value, line }) => ({ value, where: `[${slugs.join("], [")}] states ${[...new Set(statedNumbers.map((entry) => entry.value))].join(", ")}`, replaces: "a name or another value", now: `at ${line.file}:${line.line}` })) : [];
    // Moved (a constant), not changed: nothing written in its place, and the value now sits outside this row's spans and
    // routine; inside a marker of the same rule it is watched there.
    const proof = row.key.startsWith("proof:");
    const current = lines.map(({ text }) => text).join("\n");
    // A line that binds a name the current code uses (`MAX_TITLE = 200`, `EXPECTED = 90`), by the scan of its file.
    const defines = (file: string, line: number) => bindingsAt(mapping.catalog.get(file)?.scan, line)
      .some(({ name }) => name.length > 2 && holdsName(mapping.index.adapterFor(file), current, name));
    const movedTo = (value: string, items: readonly string[]): string | undefined => {
      if (came.length) return undefined;
      const governed = mapping.intents.intents.filter(({ slug }) => slugs.includes(slug)).flatMap(({ spans }) => spans.filter(({ from }) => from === "marker"));
      for (const range of facts.ranges ?? []) {
        const text = mapping.workspace.tree.read(range.file)?.toString("utf8").split("\n") ?? [];
        const adapter = mapping.index.adapterFor(range.file);
        const has = (source: string) => lineValues(source, adapter).some((item) => item.value === value);
        const inGoverned = (i: number) => governed.some((span) => span.file === range.file && span.start <= i + 1 && i + 1 <= span.end);
        // Checks merged into one place (three `if not ok: raise 403` became one helper): the value, with its
        // comparison, is still written in code the same rule's marker governs, so it is watched there.
        if (text.some((source, i) => inGoverned(i) && lineValues(source, adapter).some(({ item }) => items.includes(item)))) return "watched";
        // Only for a routine's other code: from the marked code itself, a value gone is a change wherever else it appears.
        if (row.key.startsWith("routine:") && text.some((source, i) => has(source) && inGoverned(i))) return "watched";
        const symbols = mapping.catalog.get(range.file)?.scan.symbols ?? [];
        const own = (row.after!.locations ?? []).flatMap((at) => {
          const routine = enclosingSymbol(symbols, at.start, ROUTINES);
          return [[at.start, at.end] as const, ...(routine ? [[routine.range.start.line, lastLine(routine.range)] as const] : [])];
        });
        // A comment that mentions the value (a note about a 403) holds no value: only code lines count.
        const token = mapping.index.adapterFor(range.file)?.lineComment;
        // A proof test's value moved only into a name its body now uses (toBe(EXPECTED)).
        const line = text.findIndex((source, i) => !(token && source.trimStart().startsWith(token)) && has(source) && !own.some(([start, end]) => start <= i + 1 && i + 1 <= end) &&
          (!proof || defines(range.file, i + 1)));
        if (line >= 0) return `${range.file}:${line + 1}`;
      }
      if (proof) return undefined;
      // A name the code uses (TITLE_LIMIT), defined with the value in another code file: moved there.
      const files = new Set((facts.ranges ?? []).map(({ file }) => file));
      for (const file of mapping.catalog.values()) {
        if (file.test || files.has(file.path)) continue;
        const text = mapping.workspace.tree.read(file.path)?.toString("utf8").split("\n") ?? [];
        const adapter = mapping.index.adapterFor(file.path);
        const line = text.findIndex((source, i) => lineValues(source, adapter).some((item) => item.value === value) && defines(file.path, i + 1));
        if (line >= 0) return `${file.path}:${line + 1} (another file: if a marker there is refused as outside the intent's scope, E403, keep the value in the intent's file)`;
      }
      return undefined;
    };
    // In the order the wording states them.
    const order = (value: string) => { const at = stated.findIndex((entry) => near(entry.value).includes(value)); return at < 0 ? stated.length : at; };
    // What holds now where a stated value was taken out, from the values this edit wrote (the record holds every value
    // of the span, so a value not in it is new). One new value of the same kind with the same comparison, and no other
    // changed stated value it could replace: "5 is now 15". Several, or none: the new values and their lines, or the
    // changed code's place. Never a guessed pairing.
    const explained = new Set([...shifted, ...widened.map(({ value }) => value), ...written.map(({ value }) => value)]);
    // Where each new value is written. A line can sit in two of the row's ranges (the routine and its marker), so it
    // counts once per range; a line holds a new occurrence for certain when the other lines with that value could not
    // account for all of them (a 404 written beside an older 404). Otherwise every line holding it is named.
    const lineKey = (item: (typeof items)[number]) => `${item.line.file}:${item.line.line}`;
    const counts = came.reduce((map, hash) => map.set(hash, (map.get(hash) ?? 0) + 1), new Map<string, number>());
    const free = [...counts].flatMap(([hash, count]) => {
      const holding = new Map<string, { item: (typeof items)[number]; times: number }>();
      for (const item of items) if (factHash(item.item) === hash) {
        const seen = holding.get(lineKey(item));
        if (seen) seen.times += 1; else holding.set(lineKey(item), { item, times: 1 });
      }
      const total = [...holding.values()].reduce((sum, { times }) => sum + times, 0);
      const sure = [...holding.values()].filter(({ times }) => total - times < count);
      return (sure.length ? sure : [...holding.values()]).map(({ item }) => ({ ...item, sure: sure.length > 0 }));
    }).filter(({ value }) => !explained.has(value));
    const number = (value: string) => /^\d/.test(value);
    const opsOf = (value: string) => new Set(goneNamed.filter((entry) => entry.value === value).map(({ op }) => op.replace("<-", "")));
    const goneValues = [...new Set(goneNamed.map(({ value }) => value))].filter((value) => !shifted.has(value));
    const at = (item: (typeof cameItems)[number]) => `${item.line.file}:${item.line.line}`;
    const nowOf = (value: string): string => {
      const ops = opsOf(value);
      const kind = free.filter((item) => number(item.value) === number(value));
      const same = kind.filter((item) => ops.has(item.op.replace("<-", "")));
      const rivals = goneValues.filter((other) => number(other) === number(value) && [...opsOf(other)].some((op) => ops.has(op)));
      if (same.length === 1 && same[0]!.sure && rivals.length === 1) return `is now ${same[0]!.value} at ${at(same[0]!)}`;
      // A value whose new occurrence cannot be placed on one line: its lines, as "one of".
      const named = [...new Map(kind.map((item) => [item.value, kind.filter((other) => other.value === item.value)])).values()]
        .map((list) => list[0]!.sure ? list.map((item) => `${item.value} at ${at(item)}`).join(", ") : `${list[0]!.value} at one of ${list.map(at).join(", ")}`);
      if (kind.length) return `no longer appears there; new values: ${named.join(", ")}`;
      const place = placesOf(row.after, changedRanges(row));
      return `no longer appears in its code${place ? ` (now ${place})` : ""}`;
    };
    const changed = goneValues.sort((a, b) => order(a) - order(b)).flatMap((value) => {
      const matched = stated.filter((entry) => near(value).includes(entry.value));
      if (!matched.length) return [];
      const exact = matched.some((entry) => entry.value === value);
      // A test's boundary (201 for "more than 200") is next to the stated value, not stated itself.
      const where = [...new Set(matched.map((entry) => entry.where))].join(", ") + (exact ? "" : `; the boundary next to ${matched[0]!.value}`);
      const moved = movedTo(value, goneNamed.filter((entry) => entry.value === value).map(({ item }) => item));
      if (moved === "watched") return [];
      return [{ value, where, ...(moved ? { movedTo: moved } : { now: nowOf(value) }) }];
    });
    return [...boundaries, ...widened, ...written, ...changed];
  } catch { return []; }
}

/**
 * Other rules whose marked routines call the routine this changed code sits in (TodoUpdate.validate_new_title calls
 * TodoCreate.validate_title): they rely on it, so a change here may break them too.
 */
function reliedOn(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string {
  if (!row.after || !row.before || row.key.startsWith("routines:") || row.key.startsWith("proof:")) return "";
  try {
    const facts = JSON.parse(row.after.wording) as CodeFacts;
    const own = new Set(facts.slugs ?? []);
    const names = new Set<string>();
    (facts.ranges ?? []).forEach((range, index) => {
      const at = row.after!.locations?.[index];
      const routine = at ? enclosingSymbol(mapping.catalog.get(range.file)?.scan.symbols ?? [], at.start, ROUTINES) : null;
      if (routine) names.add(routine.id.split(".").at(-1)!);
    });
    if (!names.size) return "";
    const found = new Set<string>();
    for (const intent of mapping.intents.intents) {
      if (own.has(intent.slug)) continue;
      // Only a call inside the rule's own marked code: a marker somewhere in a factory routine does not make the
      // rule rely on everything that routine calls.
      for (const span of intent.spans.filter(({ from }) => from === "marker")) {
        const scan = mapping.catalog.get(span.file)?.scan;
        if (scan?.referenceSites.some((site) => site.position.line >= span.start && site.position.line <= span.end &&
          names.has(site.text.split(".").at(-1)!.replace(/\W.*$/, "")))) found.add(intent.slug);
      }
    }
    return found.size ? ` · relied on by ${[...found].sort().map((slug) => `[${slug}]`).join(", ")} (its code calls this routine): check ${found.size === 1 ? "it still holds" : "they still hold"}` : "";
  } catch { return ""; }
}

/**
 * A proof test whose assertions now check less: fewer assertion lines, or as many using fewer distinct names and
 * literals (`assert content` where `assert rows(content) == [...]` was). The record keeps counts, not the lines.
 */
function assertionsWeakened(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): boolean {
  const counts = assertionCounts(mapping, row);
  if (!counts) return false;
  if (counts[1] < counts[0]) return true;
  const [was, now] = [spanOf(row.before!), spanOf(row.after!)];
  return counts[1] === counts[0] && was.assertLines !== now.assertLines && was.assertTokens !== undefined &&
    now.assertTokens !== undefined && now.assertTokens < was.assertTokens;
}

/** Proof tests of this row that had assertion lines and now have none (each range is one test). */
function emptiedTests(_mapping: Parameters<typeof draftPal>[0], row: DecisionChange): number {
  if (!row.key.startsWith("proof:") || !row.after) return 0;
  try {
    // Compared with the tests at their last review when the rule was reworded since.
    const before = row.before ?? rewordedBaseline.get(row.key);
    if (!before) return 0;
    const [was, now] = [spanOf(before).asserts, spanOf(row.after).asserts];
    if (!was || !now || was.length !== now.length) return 0;
    return was.filter((count, i) => count > 0 && now[i] === 0).length;
  } catch { return 0; }
}



/** Assertion lines (the adapter says what one looks like) in a proof test before and after this change. */
function assertionCounts(_mapping: Parameters<typeof draftPal>[0], row: DecisionChange): [number, number] | null {
  if (!row.key.startsWith("proof:") || !row.before || !row.after) return null;
  try {
    const [was, now] = [spanOf(row.before).asserts, spanOf(row.after).asserts];
    const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0);
    return was && now ? [sum(was), sum(now)] : null;
  } catch { return null; }
}

/** A proof test that lost assertion lines: all of them, or some. */
function lostAssertions(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string {
  try {
    const count = (entry: AgreementEntry | null | undefined) => entry ? ((JSON.parse(entry.wording) as CodeFacts).ranges ?? []).length : 0;
    if (row.key.startsWith("proof:") && row.before && row.after && count(row.after) < count(row.before)) {
      return ` · its cases are now proved by ${count(row.after)} test${count(row.after) === 1 ? "" : "s"} (was ${count(row.before)}): a test was deleted or a tag moved onto another test`;
    }
  } catch { /* counted below */ }
  const counts = assertionCounts(mapping, row);
  if (!counts) {
    if (!emptiedTests(mapping, row)) return "";
    // Assertions left in the test now: a test that keeps some still proves something, so say how many remain.
    const left = (() => { try { return (spanOf(row.after!).asserts ?? []).reduce((sum, count) => sum + count, 0); } catch { return 0; } })();
    return left ? ` · its change removes assertion lines and adds none (${count(left, "assertion")} left): check the cases are still proved`
      : " · its change removes assertion lines and adds none: a test without assertions proves nothing";
  }
  const [was, now] = counts;
  if (was > 0 && now === 0) return ` · its test no longer asserts anything (${was} assertion line${was === 1 ? "" : "s"} removed, none left): a test without assertions proves nothing`;
  const emptied = emptiedTests(mapping, row);
  if (emptied) return ` · ${emptied === 1 ? "one of its tests no longer asserts anything" : `${emptied} of its tests no longer assert anything`} (${was - now} of ${was} assertion lines removed): a test without assertions proves nothing`;
  if (now < was) return ` · its tests lost ${was - now} of ${was} assertion lines (${now} left across them): check the case is still asserted`;
  return assertionsWeakened(mapping, row) ? " · its assertions now check less (they use fewer names and values than they did): check the case is still asserted" : "";
}

/**
 * A rule's first assessment, where its marker governs only part of the routine it sits in (a guard at the top, with
 * the real work below): "governs lines 184-185 of clear_completed_todos (lines 181-187)". Said once, before the first
 * close, since a marker silently governs only its next statement.
 */
function narrowSpan(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string {
  if (row.before || !row.after || row.key.startsWith("proof:") || row.key.startsWith("stage:") || row.key.startsWith("routines:") || row.key.startsWith('["impact"')) return "";
  try {
    const slugs = new Set(facts(row).flatMap((fact) => fact.slugs ?? []));
    const out: string[] = [];
    for (const intent of mapping.intents.intents) {
      if (!slugs.has(intent.slug)) continue;
      for (const span of intent.spans.filter(({ from }) => from === "marker")) {
        const routine = enclosingSymbol(mapping.catalog.get(span.file)?.scan.symbols ?? [], span.start, ROUTINES);
        if (!routine) continue;
        const text = readFileSync(join(mapping.workspace.root, span.file), "utf8").split("\n");
        const end = lastLine(routine.range);
        // A closed region is deliberate; so is a span that already reaches the routine's end.
        if (text.slice(span.start - 1, Math.min(span.end + 1, text.length)).some((line) => /\/pal-intent:/.test(line))) continue;
        // A comment line, by the language's own line comment, holds no code.
        const token = mapping.index.adapterFor(span.file)?.lineComment;
        const codeLine = (line: string) => !!line.trim() && !(token && line.trimStart().startsWith(token));
        const after = text.slice(span.end, end).filter(codeLine);
        if (!after.length) continue;
        const name = routine.id.split(".").at(-1)!;
        // Counts, not line numbers: the label stays the same when lines above shift.
        // Code lines only, so a comment or note added nearby changes nothing.
        const code = (from: number, to: number) => text.slice(from - 1, to).filter(codeLine).length;
        const governed = code(span.start, span.end);
        out.push(`its marker governs ${governed} of the ${code(routine.range.start.line, end)} code lines of ${name} ([${intent.slug}]; covers more? close a region)`);
      }
    }
    return out.length ? ` · ${[...new Set(out)].slice(0, 2).join("; ")}` : "";
  } catch { return ""; }
}

function ruleValue(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string {
  const facts = ruleValueFacts(mapping, row);
  const changed = facts.filter(({ movedTo }) => !movedTo);
  const moved = facts.filter(({ movedTo }) => movedTo);
  const slug = (() => { try { return (JSON.parse(row.after?.wording ?? row.before?.wording ?? "{}") as CodeFacts).slugs?.[0]; } catch { return undefined; } })();
  return (changed.length ? ` · changes a value the intent's wording states: ${changed.map(valueWords).join("; ")}; the human's: put it back, or propose the new value and reword every place that states it; the wording for them: pal-cli approve ${slug ? shellWord(`!${slug}`) : "."} --wording` : "") +
    (moved.length ? ` · moves ${moved.map(({ value, movedTo }) => `${value} to ${movedTo}`).join(", ")}, outside the governed code: review does not watch it there; put the intent's marker on that line so a later change to it is reviewed` : "");
}

/** The neutral tokens of a condition's shape that compare. */
const COMPARING = new Set(["lt", "le", "gt", "ge", "eq", "ne"]);

/**
 * "[valid_title] states 200, and app/main.py:29 has it outside the marker's span (line 28)": the marker most likely
 * governs the statement before the real check. Status says so before any edit.
 */
function missedValues(mapping: Parameters<typeof draftPal>[0], files: readonly string[] | null, said: ReadonlySet<string> = new Set()): { text: string; file: string; slug: string }[] {
  const out: { text: string; file: string; slug: string }[] = [];
  // A single digit (the 2 in `2**53`, a revision 2) is too common in code to say where a rule's value moved.
  const longer = (values: readonly string[]) => values.filter((value) => value.length > 1);
  for (const intent of mapping.intents.intents) {
    const stated = new Set(longer(plainNumbers(intent.intent.text.replace(/pal-(?:intent|proof|anchor):.*$/, ""))));
    // A module constant the marked code reads may hold a value the words name as code would (`max_len`, `RS256`).
    const named = new Set(codeLikeWords(intent.intent.text));
    if (!stated.size && !named.size) continue;
    const spans = intent.spans.filter(({ from }) => from === "marker");
    for (const span of spans) {
      // A line of the span's code, read through its language's plugin: its numbers, literals and names.
      const adapter = mapping.index.adapterFor(span.file);
      const numbers = (text: string) => longer(numbersOn(adapter, text.replace(/pal-(?:intent|proof|anchor):.*$/, ""), false).map(({ value }) => value));
      if (files && !files.includes(span.file)) continue;
      const symbols = mapping.catalog.get(span.file)?.scan.symbols ?? [];
      const routine = enclosingSymbol(symbols, span.start, ROUTINES);
      if (!routine) continue;
      let text: string[];
      try { text = readFileSync(join(mapping.workspace.root, span.file), "utf8").split("\n"); } catch { continue; }
      const inSpan = (line: number) => spans.some((other) => other.file === span.file && other.start <= line && line <= other.end);
      // A line another rule's marker governs is that rule's check (two rules both answer 409): not this one's to move.
      const othersSpan = (line: number) => mapping.intents.intents.some((other) => other !== intent && other.spans.some((one) =>
        one.from === "marker" && one.file === span.file && one.start <= line && line <= one.end));
      // A marker's own comment runs from its line to the line before the code it governs: its continuation lines
      // ("is rejected with 401 ...") are the rule's words, not code holding the value.
      const markerLines = new Set((mapping.catalog.get(span.file)?.scan.markers ?? []).flatMap((marker) => marker.span
        ? Array.from({ length: Math.max(1, marker.span.start.line - marker.line) }, (_, i) => marker.line + i) : [marker.line]));
      // A module constant the marked code reads (len(kid) > MAX_KID), holding the stated value on an unmarked line:
      // a change there is reviewed by nothing.
      const token = adapter?.lineComment;
      const used = new Set(text.slice(span.start - 1, span.end).flatMap((line) => namesIn(adapter, token && line.includes(token) ? line.slice(0, line.indexOf(token)) : line).map(({ text: name }) => name)));
      // A name the scan says the line binds at module level, which the marked code uses.
      const constantOf = (i: number) => bindingsAt(mapping.catalog.get(span.file)?.scan, i + 1).find(({ name, module }) => module && used.has(name))?.name;
      const constant = text.findIndex((source, i) => !inSpan(i + 1) && !markerLines.has(i + 1) && (() => {
        if (constantOf(i) === undefined) return false;
        return numbers(source).some((value) => stated.has(value)) || literalsOn(adapter, source).some(({ text, interpolating }) => !interpolating && text !== "" && named.has(text));
      })());
      // A value bound at module level that the marked code reads by name is followed: a change there is the human's item.
      const followed = constant >= 0 && rulesReading(mapping, span.file, constantOf(constant)!).some(({ slug }) => slug === intent.slug);
      if (constant >= 0 && !followed) {
        const name = constantOf(constant);
        out.push({ file: span.file, slug: intent.slug, text: `[${intent.slug}]'s value is held by ${name} at ${span.file}:${constant + 1}, which its marked code reads and no marker covers: a change there is reviewed by nothing. Mark that line (pal-intent: ${intent.slug} @module ...) so it is: the intent is then marked in two places of this file, so both markers say @module, and its PAL line moves to the file's top level: move the [${intent.slug}] block there in ${intent.file} yourself (capture does not move an intent PAL already writes), then capture. How: pal-cli docs writing/markers` });
        continue;
      }
      if (followed) continue;
      // Only a line that refuses (the lang plugin's refusals) or compares can be the rule's check: a 10 in a
      // token length is not "10 minutes".
      const raiseLines = new Map(refusalsOf(mapping.catalog.get(span.file)?.scan).map(({ line, kind }) => [line, kind] as const));
      // Its kind only where its source refuses in more than one way, as every line naming a refusal says it.
      const several = sourceRefusalKinds(mapping, mapping.catalog.get(span.file)?.source ?? "").length > 1;
      const refuses = (line: number) => `refuses${several ? ` (${REFUSAL_KIND_WORDS[raiseLines.get(line)!]})` : ""}`;
      // A line that compares: a condition written there (a clause, a returned value) whose shape holds a comparison.
      const compares = (line: number) => conditionsOn(mapping.catalog.get(span.file)?.scan, line, true).some((site) => (site.shape ?? []).some((token) => COMPARING.has(token)));
      for (let line = routine.range.start.line; line <= lastLine(routine.range); line++) {
        const values = numbers(text[line - 1] ?? "").filter((value) => stated.has(value));
        // A line whose message the rule does not name is another check that answers the same code (409 for
        // "operation_target_changed" under a rule about connectors being online).
        const messages = literalsOn(adapter, text[line - 1] ?? "").filter(({ text: written }) => written.length >= 3).map(({ text: written }) => written.toLowerCase());
        const otherMessage = messages.length > 0 && !messages.some((message) => intent.intent.text.toLowerCase().includes(message));
        if (said.has(`${span.file}\u0000${intent.slug}`)) break;
        if (values.length && !otherMessage && (raiseLines.has(line) || compares(line)) && !inSpan(line) && !othersSpan(line) && !markerLines.has(line) && !/pal-(?:intent|proof|anchor):/.test(text[line - 1] ?? "")) {
          out.push({ file: span.file, slug: intent.slug, text: `[${intent.slug}]'s words name ${values.join(", ")}; the code also has ${values.length === 1 ? "it" : "them"} at ${span.file}:${line}, on a line that ${raiseLines.has(line) ? refuses(line) : "compares"}, outside that intent's marked lines (${span.start === span.end ? `line ${span.start}` : `lines ${span.start}-${span.end}`}).\n  If that line is this intent's check, move the marker above it or close a region; if it is another intent's, leave it.\n  See (the intents marked around that line): pal-cli context ${shellWord(`${span.file}:${line}`)}\n  How: pal-cli docs writing/markers` });
          break;
        }
      }
    }
  }
  return [...new Map(out.map((miss) => [miss.text, miss])).values()];
}

/**
 * Other rules and cases whose wording has a word this change brought in (one few rules use): plain text, no code
 * analysis. `csv_shape/escaping (newline)` for a rule that now forbids newlines in titles.
 */
function relatedWording(mapping: Parameters<typeof draftPal>[0], changes: readonly DecisionChange[], nothingAgreed = false): string[] {
  const COMMON = new Set(["about", "after", "another", "agreed", "always", "before", "being", "cannot", "could", "every", "other", "their", "there", "these", "those", "under", "until", "which", "while", "would", "should", "within", "without",
    "valid", "invalid", "change", "follow", "contain", "allow", "return", "value", "given", "using", "still", "exist", "succes", "successful", "respons", "response", "request", "result", "match", "same",
    // Ordinals and counting words (second, first, later) say when, not what: two rules sharing them share no subject.
    "first", "second", "third", "later", "earlier", "again", "already", "anyone", "someone", "everyone", "where", "whose", "inside", "range"]);
  // Stems compared, the words themselves shown ("themselves", not "themselve"); a contraction's stem ("doesn") is no word.
  const shown = new Map<string, string>();
  // Each text's words are found once per run, however many changes compare against it.
  const seen = new Map<string, Set<string>>();
  const words = (text: string) => {
    let found = seen.get(text);
    if (!found) seen.set(text, found = new Set((text.toLowerCase().replace(/[a-z]+['’][a-z]+/g, " ").match(/[a-z]{5,}/g) ?? []).map((word) => {
      const stem = word.replace(/ies$/, "y").replace(/s$/, "");
      if (!shown.has(stem)) shown.set(stem, word);
      return stem;
    }).filter((word) => !COMMON.has(word))));
    return found;
  };
  // Words many rules use say little: only words at most a few rules share count.
  const df = new Map<string, number>();
  for (const intent of mapping.intents.intents) {
    for (const word of words([intent.intent.text, ...intent.intent.cases.map(({ text }) => text)].join(" "))) df.set(word, (df.get(word) ?? 0) + 1);
  }
  const rare = (word: string) => (df.get(word) ?? 0) <= 3;
  const out: string[] = [];
  // A pair is said once: [a] shares wording with [b] needs no [b] shares wording with [a].
  const paired = new Set<string>();
  // During adoption nothing is agreed yet, and every rule is new: rules written together share words by design.
  const adopting = changes.every((change) => !change.before) && mapping.intents.intents.every((intent) => changes.some((change) => (JSON.parse(change.key) as unknown[])[3] === intent.slug));
  // A first adoption, previewed a scope at a time: nothing is agreed yet, so there is nothing to disagree with.
  if (adopting || (nothingAgreed && changes.every((change) => !change.before))) return [];
  const slice = changes.filter((change) => !change.before && change.after).length >= 5;
  for (const { key, before, after } of changes) {
    if (!after) continue;
    const slug = (JSON.parse(key) as unknown[])[3] as string;
    const own = mapping.intents.intents.find((intent) => intent.slug === slug);
    if (!own) continue;
    // The words this change brought in (all of a new rule's): what the change is about.
    // The record keeps no earlier words: a changed rule's words all count, as a new rule's do.
    const earlier = new Set<string>();
    const mine = new Set([...words([own.intent.text, ...own.intent.cases.map(({ text }) => text)].join(" "))].filter((word) => !earlier.has(word) && rare(word)));
    // A source's PAL folder (pal/backend): one shared word links rules of the same source only.
    const home = (file: string) => file.split("/").slice(0, 2).join("/");
    // A rule and its reason share words by design, and a reworded reason has its own item on the rule under it.
    const linked = (other: MappedIntent) => own.reasons.includes(other.slug) || other.reasons.includes(slug);
    const hits = mapping.intents.intents.filter((other) => other.slug !== slug && !paired.has(`${other.slug}\0${slug}`) && !linked(other)).flatMap((other) =>
      [{ name: `[${other.slug}]`, text: other.intent.text }, ...other.intent.cases.map(({ name, text }) => ({ name: `${other.slug}/${name}`, text }))]
        .flatMap(({ name, text }) => {
          const shared = [...words(text)].filter((word) => mine.has(word));
          // A changed rule: one word it brought in is enough. A brand-new rule: two, or every shared word is a hit.
          // ...or one word no other rule text or case uses (newline): a strong enough link on its own.
          // A changed rule: a word it brought in. A new rule: only a word no other rule text or case uses (newline).
          // Two shared words, or one strong word in a rule of the same source (newline in the CSV rule next to titles).
          // A rule of another source (a frontend copy of a backend rule) needs three: two common stems (signed, clear) link nothing.
          const near = home(other.file) === home(own.file);
          // One shared word, however rare (creation, spreadsheet), links nothing: two in a source, three across.
          // Many brand-new rules at once beside agreed ones (a later slice of an adoption) share words by design: three there too.
          return (near && (before || !slice) ? shared.length >= 2 : shared.length >= 3) ? [`${name} (${shared.slice(0, 3).map((word) => shown.get(word) ?? word).join(", ")})`] : [];
        }));
    for (const other of mapping.intents.intents) if (hits.some((hit) => hit.startsWith(`[${other.slug}]`) || hit.startsWith(`${other.slug}/`))) paired.add(`${slug}\0${other.slug}`);
    if (hits.length) out.push(`[${slug}] shares wording with ${hits.join(", ")}: check they still agree (plain text match; PAL does not read meaning; shown until this wording is agreed).`);
  }
  return out.slice(0, 3);
}

const ROUTINES = new Set(["function", "method"]);
/**
 * Other intents whose markers sit in the same routine as this governed code: a change there may break them even
 * though their markers govern other lines, so the agent checks them too. ` · also in this routine: [valid_title]`.
 */
function alsoHere(mapping: Parameters<typeof draftPal>[0], row: DecisionChange): string {
  if (!row.after) return "";
  try {
    const facts = JSON.parse(row.after.wording) as CodeFacts;
    const own = new Set(facts.slugs ?? []);
    const found = new Set<string>();
    // Only the routines whose code changed: a rule marked in many routines is not "also" every rule of all of them.
    const before = row.before ? (JSON.parse(row.before.wording) as CodeFacts).ranges ?? [] : [];
    const changed = (facts.ranges ?? []).map((range) => !before.some((old) => old.file === range.file && shortHash(old.hash) === shortHash(range.hash)));
    const some = changed.some(Boolean);
    (facts.ranges ?? []).forEach((range, index) => {
      if (some && !changed[index]) return;
      const at = row.after!.locations?.[index];
      const symbols = mapping.catalog.get(range.file)?.scan.symbols ?? [];
      const routine = at ? enclosingSymbol(symbols, at.start, ROUTINES) : null;
      if (!routine) return;
      for (const intent of mapping.intents.intents) {
        if (own.has(intent.slug)) continue;
        if (intent.spans.some((span) => span.from === "marker" && span.file === range.file &&
          span.start >= routine.range.start.line && span.end <= lastLine(routine.range))) found.add(intent.slug);
      }
    });
    return found.size ? ` · also in this routine: ${[...found].sort().map((slug) => `[${slug}]`).join(", ")}` : "";
  } catch { return ""; }
}

/** Intents whose markers sit in a routine that also holds a marker of one of `slugs`. */
function sameRoutine(mapping: Parameters<typeof draftPal>[0], slugs: ReadonlySet<string>): string[] {
  const routines = new Set<string>();
  const routineOf = (file: string, line: number) => {
    const found = enclosingSymbol(mapping.catalog.get(file)?.scan.symbols ?? [], line, ROUTINES);
    return found ? `${file}:${found.id}` : null;
  };
  for (const intent of mapping.intents.intents) if (slugs.has(intent.slug)) {
    for (const span of intent.spans) if (span.from === "marker") { const at = routineOf(span.file, span.start); if (at) routines.add(at); }
  }
  return mapping.intents.intents.filter(({ slug, spans }) => !slugs.has(slug) &&
    spans.some((span) => span.from === "marker" && routines.has(routineOf(span.file, span.start) ?? ""))).map(({ slug }) => slug).sort();
}

/**
 * Records the silent baselines (routine code, signatures) the record lacks, as existing behavior: what
 * `init` does on a project that predates them, so an edit next to a marker is reviewed from now on.
 * Returns how many it recorded; nothing when PAL does not load cleanly.
 */
export async function recordBaselines(options: CommandOptions): Promise<number> {
  try {
    const projected = await portableProjection(["."], options);
    if (!projected.seeds.length && !projected.recordUpgrade && !projected.readersUpgrade) return 0;
    // Only on a settled map: a half-done edit (a rename on one side, a stale marker) would record the edited code as agreed.
    // A value bound at module level is recorded by its file and name alone, whichever rule reads it, so a map problem
    // cannot file it under the wrong rule: it is recorded on an unsettled map too (else every status would try again).
    const settled = !(projected.status.errors.length || projected.mapping.intents.stale.length ||
      projected.status.implement.some(({ kind }) => kind === "decl_missing" || kind === "signature_mismatch"));
    const seeds = settled ? projected.seeds : projected.seeds.filter(({ key, before, after }) => !before && !!impactParts(key)?.slug && readsValue(after));
    // Facts an older pal-cli's readers made are re-read on any map: only their reading changes, never what is open.
    if (!seeds.length && !(settled && projected.recordUpgrade) && !projected.readersUpgrade) return 0;
    await updateCodeEvidence(options.root, projected.revision, async (accepted) => applyAgreement(accepted, seeds));
    return seeds.length;
  } catch { return 0; }
}

/**
 * A rule's reasons in the full decisions form: the chain above it, one line each, nearest first; and the rules under
 * it, counted, or with `details` each with where it is enforced.
 */
function reasonLines(mapping: Parameters<typeof draftPal>[0], slug: string, details: boolean, shown = new Map<string, string>()): string[] {
  const above = reasonsAbove(mapping, slug);
  const chain = JSON.stringify(above.map((link) => [link.slug, link.depth, link.depth > 1 ? link.of : null]));
  const first = above.length ? shown.get(chain) : undefined;
  if (above.length && !first) shown.set(chain, slug);
  const below = rulesUnder(mapping, slug);
  const where = (link: ReasonLink) => {
    const intent = mapping.intents.intents.find((one) => one.slug === link.slug);
    const marked = intent?.spans.filter(({ from }) => from === "marker").map(({ file, start, end }) => `${file}:${start}${end > start ? `-${end}` : ""}`) ?? [];
    return marked.length ? `marked at ${marked.slice(0, 3).join(", ")}${marked.length > 3 ? `, +${marked.length - 3}` : ""}` : intent?.under.length ? "not marked, held by the intents that serve it" : "not marked";
  };
  return [
    ...(first ? [`  Serves: as for [${first}] above (${above.map((link) => `[${link.slug}]`).join(", ")})`] : []),
    ...(above.length && !first ? ["  Serves, nearest first:", ...above.flatMap((link) => {
      const under = rulesUnder(mapping, link.slug).length;
      return [`    [${link.slug}] ${words(link.text)} at ${link.file}:${link.line}${link.depth > 1 ? ` (what [${link.of}] serves)` : ""} · served by ${under === 1 ? "1 intent" : `${under} intents`}`,
        `      List (the intents that serve it): pal-cli decisions '!${link.slug}' --details`];
    })] : []),
    ...(below.length && !details ? [`  Served by: ${below.length}: ${below.slice(0, 3).map((link) => `[${link.slug}]`).join(", ")}${below.length > 3 ? ` and ${below.length - 3} more` : ""}; each with where it is enforced: pal-cli decisions ${shellWord(`!${slug}`)} --details`] : []),
    ...(below.length && details ? ["  Served by:", ...below.map((link) => `    [${link.slug}] ${words(link.text)} · ${where(link)}${link.depth > 1 ? ` (serves [${link.of}])` : ""}`)] : []),
  ];
}

/** Intents with no proof case and no :prove: only their markers are checked. */
function unprovenCount(mapping: Parameters<typeof draftPal>[0]): number {
  return mapping.intents.intents.filter(({ cases, intent, under }) => !cases.length && !intent.prove && !under.length).length;
}

function unprovenSlugs(mapping: Parameters<typeof draftPal>[0]): string {
  const slugs = mapping.intents.intents.filter(({ cases, intent, under }) => !cases.length && !intent.prove && !under.length).map(({ slug }) => `[${slug}]`);
  // Every one by name: the line says how many, and a command that lists them would print far more than these.
  return slugs.join(", ");
}

/** "new routine create_app.clear_done in app/main.py: check [auth_required], [csrf_required] apply to it". */
function newRoutines(change: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): string {
  try {
    const lists = routineLists(change);
    const { known, had } = lists;
    const now = lists.now as LiveRoutines & { uses: Record<string, string[]>; holds: Record<string, string[]>; calledBy: Record<string, string[]> };
    const added = now.routines.filter((id) => !known(id));
    // A routine kept but no longer using code that enforces a rule: name what it lost.
    const lost = now.routines.filter(known).flatMap((id) => {
      const gone = now.slugs.filter((slug) => had("uses", id, slug) && !(now.uses?.[id] ?? []).includes(slug));
      return gone.length ? [`${id} no longer uses code that enforces ${gone.map((slug) => `[${slug}]`).join(", ")}: check the intent still holds there, or that dropping it is the human's decision`] : [];
    });
    // A routine that no longer holds a rule's marker: the rule may no longer be enforced there.
    const unmarked = now.routines.filter(known).flatMap((id) => {
      const dropped = now.slugs.filter((slug) => had("holds", id, slug) && !(now.holds?.[id] ?? []).includes(slug));
      // The marker moved into code the routine now calls (a helper extracted): still enforced there, the agent checks it.
      const moved = dropped.filter((slug) => (now!.uses?.[id] ?? []).includes(slug));
      const gone = dropped.filter((slug) => !moved.includes(slug));
      return [
        ...(gone.length ? [`${id} no longer holds the marker of ${gone.map((slug) => `[${slug}]`).join(", ")}: the intent may no longer be enforced there; put the marker back, or dropping it is the human's decision`] : []),
        ...(moved.length ? [`${id} moved the marker of ${moved.map((slug) => `[${slug}]`).join(", ")} into code it calls: check that code still enforces it for every caller, and that its proof tests reach it`] : []),
      ];
    });
    lost.unshift(...unmarked);
    if (lost.length && !added.length) return `${now!.file}: ${lost.join("; ")}`;
    // Each new routine with the rules whose code it uses; those that use none are checked against the file's rules.
    // A new routine that holds a rule's marker enforces it itself: its proof tests must reach it.
    const enforcing = added.filter((id) => (now!.holds?.[id] ?? []).length);
    const using = added.filter((id) => !enforcing.includes(id) && (now!.uses?.[id] ?? []).length);
    // A helper the governed code calls: it serves those rules (its Dependency impact row shows the path).
    const called = added.filter((id) => !enforcing.includes(id) && !using.includes(id) && (now!.calledBy?.[id] ?? []).length);
    const gates = mapping ? skippedGates(mapping, now!.file, added, now!.routines.filter((id) => !added.includes(id))) : new Map<string, string[]>();
    const plain = added.filter((id) => !enforcing.includes(id) && !using.includes(id) && !called.includes(id) && !gates.has(id));
    const named = (slugs: readonly string[]) => slugs.map((slug) => `[${slug}]`).join(", ");
    // A rule whose marker most methods of the same class hold (owner isolation on every store method): a new method
    // without it most likely needs it, so say so by name rather than among all the file's rules.
    const siblingRules = added.flatMap((id) => {
      const container = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null;
      if (!container) return [];
      const siblings = now!.routines.filter((other) => !added.includes(other) && other.startsWith(`${container}.`) && !other.slice(container.length + 1).includes("."));
      const missing = now!.slugs.filter((slug) => !(now!.holds?.[id] ?? []).includes(slug))
        .map((slug) => [slug, siblings.filter((other) => (now!.holds?.[other] ?? []).includes(slug)).length] as const)
        .filter(([, count]) => count >= 2);
      // A rule most sibling routines rely on through code that enforces it (guard(required_session) on every route):
      // a new routine that skips it may be a hole; whether it may is the human's call.
      const skipped = now!.slugs.filter((slug) => !(now!.holds?.[id] ?? []).includes(slug) && !(now!.uses?.[id] ?? []).includes(slug) &&
          !missing.some(([held]) => held === slug))
        .map((slug) => [slug, siblings.filter((other) => (now!.uses?.[other] ?? []).includes(slug)).length] as const)
        .filter(([, count]) => count >= 2 && count * 2 >= siblings.length);
      return [...missing.map(([slug, count]) => `${id} has no marker of [${slug}], which ${count} other ${container} methods hold: add it if the intent applies here (and extend its proof test); leaving it out is the human's decision`),
        ...skipped.map(([slug, count]) => `${id} does not use code that enforces [${slug}], which ${count} other ${container} routines use: use it, or skipping it is the human's decision`)];
    });
    return `new ${added.length === 1 ? "routine" : "routines"} in ${now!.file}: ` + [
      ...lost,
      ...siblingRules,
      ...[...gates.values()].flat(),
      // The marker is a claim, not a verdict: PAL does not read whether the code does what the rule says.
      ...enforcing.map((id) => `${id} carries the marker of ${named(now!.holds![id]!)} (a claim; its code is unchecked): read that it does what the intent says, and check its proof tests exercise it, or extend one`),
      ...using.map((id) => `${id} uses code that enforces ${named([...now!.uses![id]!].sort())}: check those hold for it`),
      ...called.map((id) => `${id} is called by code that enforces ${named(now!.calledBy![id]!)}: check it keeps ${now!.calledBy![id]!.length === 1 ? "that intent" : "those intents"} (if it does not, refer this item to the human as well: review resolve --select <its id> --disposition needs-human-review)`),
      ...(plain.length ? [`${plain.join(", ")} ${plain.length === 1 ? "uses" : "use"} no governed code: check whether an intent of this file (${named(now!.slugs)}) should apply`] : []),
    ].join("; ");
  } catch { return change.key; }
}

/**
 * A new route of a file under a rule whose marker covers it (a file-level or source-wide rule marked at the top of the
 * file), that does not run a gate the file's other routes run (the framework's guards, as the plugin reports them):
 * the area's rule may not hold there, and whether it may skip the gate is the human's call. A gate counts when at
 * least two of the other routes run it, and at least half of them.
 */
function skippedGates(mapping: Parameters<typeof draftPal>[0], file: string, added: readonly string[], known: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const entries = entryPoints(mapping).entries.filter((entry) => entry.handler?.file === file);
  if (!entries.length) return out;
  const symbols = mapping.catalog.get(file)?.scan.symbols ?? [];
  const guardsOf = (id: string) => new Set(entries.filter((entry) => entry.handler!.id === id).flatMap((entry) => entry.guards.map((guard) => `${guard.file}\0${guard.id}`)));
  const routes = known.filter((id) => entries.some((entry) => entry.handler!.id === id));
  if (routes.length < 2) return out;
  const counts = new Map<string, number>();
  for (const id of routes) for (const guard of guardsOf(id)) counts.set(guard, (counts.get(guard) ?? 0) + 1);
  for (const id of added) {
    const entry = entries.find((one) => one.handler!.id === id);
    const symbol = symbols.find((one) => one.id === id);
    if (!entry || !symbol) continue;
    // The rules whose marker in this file covers the new route.
    const over = mapping.intents.intents.filter(({ spans }) => spans.some((span) => span.from === "marker" && span.file === file &&
      span.start <= symbol.range.start.line && lastLine(symbol.range) <= span.end)).map(({ slug }) => slug).sort();
    if (!over.length) continue;
    const own = guardsOf(id);
    const skipped = [...counts].filter(([guard, count]) => !own.has(guard) && count >= 2 && count * 2 >= routes.length);
    if (!skipped.length) continue;
    const names = skipped.map(([guard]) => guard.split("\0")[1]!);
    const fewest = Math.min(...skipped.map(([, count]) => count));
    out.set(id, [`${id} (${entry.label}) does not run ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}, which ${fewest === routes.length ? `the ${routes.length}` : `${fewest} of the ${routes.length}`} other routes of this file run, under ${over.map((slug) => `[${slug}]`).join(", ")}: run ${names.length > 1 ? "them" : "it"}, or skipping ${names.length > 1 ? "them" : "it"} is the human's decision`]);
  }
  return out;
}

/**
 * Undo a code review closed by mistake: drop the recorded assessments of the named intents' code and tests,
 * so their items show again in review. The human's agreements are untouched.
 */
export async function reopenReview(inputs: readonly string[], options: CommandOptions): Promise<CommandResult> {
  const command = "review reopen";
  const slugs = new Set(inputs.filter((input) => input.startsWith("!")).map((input) => input.slice(1).split("/")[0]!));
  if (!inputs.length || slugs.size !== inputs.length) return stopped(command, ["Name the intents to reopen as '!slug' targets."]);
  let removed = 0;
  try {
    const { revision } = readProjectRecord(options.root);
    await updateCodeEvidence(options.root, revision, async (accepted) => accepted.filter((entry) => {
      if (entry.key.startsWith("routine:") || entry.key.startsWith("routines:")) return true;
      let entrySlugs: string[] = [];
      try { entrySlugs = (JSON.parse(entry.wording) as { slugs?: string[] }).slugs ?? []; } catch { return true; }
      const drop = entrySlugs.some((slug) => slugs.has(slug));
      if (drop) removed++;
      return !drop;
    }));
    // A helper is recorded once for every rule: it stays, and its items for these rules open again with their code.
    if (removed) {
      const loaded = await loadMapping({ ...options, readOnly: true });
      const recorded = new Set(readProjectRecord(options.root).record.evidence.map(({ key }) => key));
      if ("mapping" in loaded) removed += codeEvidence(loaded.mapping).filter(({ key }) => {
        const parts = impactParts(key);
        return !!parts?.slug && slugs.has(parts.slug) && recorded.has(helperKey(parts.file, parts.id));
      }).length;
    }
  } catch (error) {
    return stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
  return { command, base: null, fields: { reopened: removed }, errors: [], warnings: [], stderr: [], exitCode: 0,
    text: removed ? `Reopened ${count(removed, "code review item")} of ${[...slugs].map((slug) => `[${slug}]`).join(", ")}: review lists them again.\n`
      : `No closed code review of ${[...slugs].map((slug) => `[${slug}]`).join(", ")} to reopen.\n` };
}

/** The numbers on a line of a file, through the plugin that reads it (core's default for a file none reads: a README). */
const numbersIn = (mapping: Parameters<typeof draftPal>[0], file: string, line: string): string[] | null => {
  const found = numbersOn(mapping.index.adapterFor(file), line, false).map(({ value }) => value);
  return found.length ? found : null;
};

/**
 * Every line of the code, then the README, then the tests that holds a number and that the value search reads (not a
 * marker line, not one the file's language adapter says holds incidental numbers), in that order, with its numbers;
 * and the lines each number's value hash is on. One pass of the tree, however many changes ask.
 */
function numberLines(mapping: Parameters<typeof draftPal>[0]) {
  countWork("tree passes");
  const patterns = new Map<string, RegExp[]>();
  const incidental = (file: string): RegExp[] => {
    const adapter = mapping.index.adapterFor(file);
    const source = adapter ? `${mapping.catalog.get(file)?.source}:${adapter.languageId}` : undefined;
    if (!source) return [];
    if (!patterns.has(source)) patterns.set(source, (adapter?.incidentalNumbers ?? []).flatMap((text) => {
      try { return [new RegExp(text, "i")]; } catch { return []; }
    }));
    return patterns.get(source)!;
  };
  // Code first, then the README, then tests (a test's 200 is often an HTTP status, not the rule's value).
  const catalog = [...mapping.catalog.values()];
  const files = [...catalog.filter(({ test }) => !test).map(({ path }) => path), ...["README.md", "readme.md"].filter((name) => mapping.workspace.tree.read(name)).slice(0, 1),
    ...catalog.filter(({ test }) => test).map(({ path }) => path)];
  const lines: { at: string; text: string; values: string[] }[] = [];
  const byHash = new Map<string, Map<string, number[]>>();
  for (const file of files) {
    const text = mapping.workspace.tree.read(file)?.toString("utf8");
    if (!text) continue;
    text.split("\n").forEach((line, index) => {
      const values = numbersIn(mapping, file, line);
      // Lines the file's language adapter says hold incidental numbers (an HTTP status in a test) are not copies.
      if (!values || /pal-(intent|proof):/.test(line) || incidental(file).some((pattern) => pattern.test(line))) return;
      const at = lines.push({ at: `${file}:${index + 1}`, text: line, values }) - 1;
      for (const value of new Set(values)) {
        const hash = valueHash(value);
        let byValue = byHash.get(hash);
        if (!byValue) byHash.set(hash, byValue = new Map());
        let list = byValue.get(value);
        if (!list) byValue.set(value, list = []);
        list.push(at);
      }
    });
  }
  return { lines, byHash };
}

/**
 * Every line holding a number in the text files under the sources' folders that no language reads (a template, a
 * config file): not PAL files, not hidden, ignored or excluded files, not binary or over 1 MB, no line over 300
 * characters. One pass, only when a
 * stated value changed. Plain text, so a copy there is found as a code file's is, and nothing is linked.
 */
function unscannedNumberLines(mapping: Parameters<typeof draftPal>[0]) {
  const lines: { file: string; line: number; text: string; values: string[] }[] = [];
  const hidden = (path: string) => posix.basename(path).startsWith(".");
  const seen = new Set<string>();
  for (const source of mapping.workspace.config?.sources ?? []) {
    for (const path of mapping.workspace.tree.walkAll(source.path, hidden).files) {
      if (seen.has(path) || hidden(path) || mapping.catalog.has(path) || path.endsWith(".pal") || posix.basename(path) === "pal.toml"
        || source.exclude.some((glob) => excludedBy(path, glob))) continue;
      seen.add(path);
      const bytes = mapping.workspace.tree.read(path);
      if (!bytes || bytes.length > 1_000_000 || bytes.includes(0)) continue;
      bytes.toString("utf8").split("\n").forEach((text, index) => {
        const values = numbersIn(mapping, path, text);
        // A line over 300 characters is minified (a bundled stylesheet): a number and a word on it are no copy.
        if (values && text.length <= 300 && !/pal-(intent|proof):/.test(text)) lines.push({ file: path, line: index + 1, text, values });
      });
    }
  }
  return lines;
}

/** Most files PAL does not scan that the old-value notice names; the rest are counted. */
const UNSCANNED_NAMED = 3;

export function oldValues(mapping: Parameters<typeof draftPal>[0], changes: readonly DecisionChange[]): string[] {
  const out: string[] = [];
  let tree: ReturnType<typeof numberLines> | undefined;
  let unscanned: ReturnType<typeof unscannedNumberLines> | undefined;
  // Every other rule's text and cases with the numbers each states, read once for all changes.
  let texts: { slug: string; file: string; name: string; values: string[] }[] | undefined;
  for (const { key, before, after } of changes) {
    if (!before || !after) continue;
    let now = "";
    try { now = (JSON.parse(after.wording) as { text?: string }).text ?? ""; } catch { continue; }
    // The agreed wording is kept as hashes of its stated values: an old value is a number found that it stated
    // and the new wording does not. The old value itself is named only where it is found.
    const stated = agreedValues(before.wording, now);
    const numbers = (text: string) => new Set(wordNumbers(text).map(({ value }) => value));
    const nowValues = numbers(now);
    const isGone = (value: string, line?: string) => !nowValues.has(value) && wasStated(stated, value, line);
    const fresh = [...nowValues].filter((value) => !wasStated(stated, value)).join(", ") || "other words";
    // The rule's own cases still stating the old value (or its boundary): PAL disagrees with itself.
    const slugOf = (JSON.parse(key) as unknown[])[3] as string;
    const own = mapping.intents.intents.find(({ slug }) => slug === slugOf);
    const near = (value: string) => /^\d+$/.test(value) ? [value, String(Number(value) + 1), String(Number(value) - 1)] : [value];
    const goneIn = (text: string) => [...numbers(text)].flatMap((value) => near(value).filter((n) => isGone(n)));
    const stale = (own?.intent.cases ?? []).filter(({ text }) => goneIn(text).length);
    if (stale.length) out.push(`[${slugOf}] now states ${fresh}, but ${stale.map(({ name }) => `its case [${name}]`).join(", ")} still ${stale.length === 1 ? "states" : "state"} the old value (${own!.file}): reword ${stale.length === 1 ? "it" : "them"}, ${stale.length === 1 ? "its" : "their"} proof tags and tests with the intent.`);
    // Other rules' text or cases stating the old value: copies inside PAL itself (an over-200 case of a rename rule).
    texts ??= mapping.intents.intents.flatMap(({ slug, file, intent }) =>
      [{ name: `[${slug}]`, text: intent.text }, ...intent.cases.map(({ name, text }) => ({ name: `${slug}/${name}`, text }))]
        .map(({ name, text }) => ({ slug, file, name, values: plainNumbers(text) })));
    const othersGone = new Set<string>();
    const others = stated.size === 0 ? [] : texts.filter(({ slug, values }) => {
      if (slug === slugOf) return false;
      const hit = values.filter((value) => isGone(value));
      hit.forEach((value) => othersGone.add(value));
      return hit.length > 0;
    }).map(({ name, file }) => `${name} (${file})`);
    if (others.length) out.push(`Other intents still state ${[...othersGone].join(", ")}: ${others.join(", ")}. Check they still agree with [${slugOf}]; rewording them is the human's too.`);
    // A one- or two-digit value (7 days) is in every file as something else (a slice, a weekday): its line must also
    // hold the word the rule put after it ("7 days" -> day). A longer value, or one with no word, stands alone.
    // Only a line holding a value whose hash the agreed wording stated can hold an old value: those lines, in order.
    const found: string[] = [];
    const goneValues = new Set<string>();
    if (stated.size) {
      tree ??= numberLines(mapping);
      const at = new Set<number>();
      for (const hash of stated) for (const [value, lines] of tree.byHash.get(hash) ?? []) if (!nowValues.has(value)) for (const line of lines) at.add(line);
      for (const index of [...at].sort((a, b) => a - b)) {
        if (found.length >= 6) break;
        const line = tree.lines[index]!;
        const hit = line.values.filter((value) => isGone(value, line.text));
        if (hit.length) { found.push(line.at); hit.forEach((value) => goneValues.add(value)); }
      }
    }
    const slug = (JSON.parse(key) as unknown[])[3];
    if (found.length) out.push(`[${slug}] changed ${[...goneValues].join(", ")} to ${fresh}: the old value still appears at ${found.join(", ")}${found.length >= 6 ? ", ..." : ""}. Check each (a copy PAL does not link).`);
    // The same search in the sources' files no language reads (a form's max, a help text): one place per file.
    if (stated.size) {
      unscanned ??= unscannedNumberLines(mapping);
      const files = new Map<string, { line: number; more: number }>();
      const gone = new Set<string>();
      for (const line of unscanned) {
        const hit = line.values.filter((value) => isGone(value, line.text));
        if (!hit.length) continue;
        hit.forEach((value) => gone.add(value));
        const entry = files.get(line.file);
        if (entry) entry.more += 1; else files.set(line.file, { line: line.line, more: 0 });
      }
      // A handful of files by name, the rest counted: a value common in such files (a 0 in stylesheets) is no list.
      const places = [...files].map(([file, { line, more }]) => `${file}:${line}${more ? ` (+${more} ${more === 1 ? "line" : "lines"})` : ""}`);
      const rest = places.length - UNSCANNED_NAMED;
      const named = rest > 0 ? `${places.slice(0, UNSCANNED_NAMED).join(", ")} and ${rest} more ${rest === 1 ? "file" : "files"}` : places.join(", ");
      const searched = [...new Set((mapping.workspace.config?.sources ?? []).map(({ path }) => `${path}/`))].join(", ");
      if (places.length) out.push(`[${slug}] changed ${[...gone].join(", ")} to ${fresh}: the old value also appears in files PAL does not scan: ${named}. Check each; outside ${searched} only the tests and the README are searched.`);
    }
  }
  return out;
}

/**
 * A new helper its callers call with different arguments (change=False at one route, change=True at two): a rule its
 * callers enforce may now apply differently per caller. A fact from the call sites; what it means is read in the code,
 * and a change of meaning is the human's to decide.
 */
function differingCallers(mapping: Parameters<typeof draftPal>[0], change: DecisionChange): string {
  if (!change.key.startsWith("routines:") || !change.after) return "";
  try {
    const file = change.key.slice("routines:".length);
    const now = JSON.parse(change.after.wording) as { routines: string[] };
    const known = change.before ? routineLists(change).known : () => false;
    const added = now.routines.filter((id) => !known(id));
    for (const id of added) {
      const name = id.split(".").at(-1)!;
      const calls = (mapping.catalog.get(file)?.scan.referenceSites ?? []).filter((site) => site.call && site.in && site.text.split(".").at(-1) === name);
      const byArgs = new Map<string, string[]>();
      for (const site of calls) byArgs.set(site.args.join(", "), [...new Set([...byArgs.get(site.args.join(", ")) ?? [], site.in!])]);
      if (byArgs.size >= 2) return ` · its callers pass different arguments (${[...byArgs].slice(0, 3).map(([args, callers]) => `${callers.slice(0, 3).join(", ")}: ${name}(${args})`).join("; ")}): if an intent now applies differently per caller, that change of meaning is the human's decision`;
    }
    return "";
  } catch { return ""; }
}

/**
 * The call a rule's governed code decides with, swapped for another (`canUpdateEntity(…)` replaced by
 * `canManageShare(…)`): what the rule allows may have changed with it. From the record's hashes of the calls its
 * conditions make: a call gone is named by the project's routine names (one defined nowhere any more is a rename),
 * a call that came by the code as it is. `null` when none.
 */
function swappedCall(row: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): { from: string; to: string } | null {
  if (!mapping || !row.before || !row.after || row.key.startsWith("proof:") || row.key.startsWith("routines:") || row.key.startsWith("routine:") || row.key.startsWith('["impact"')) return null;
  try {
    // Counted: one of two `can_manage(…)` calls swapped for `above(…)` is a swap.
    const { gone: goneHashes, came } = factDiff(spanOf(row.before).calls, spanOf(row.after).calls);
    const cameHashes = new Set(came);
    if (!goneHashes.length || !cameHashes.size) return null;
    const defined = new Map<string, string>();
    for (const file of mapping.catalog.values()) for (const symbol of file.scan.symbols) defined.set(factHash(symbol.name), symbol.name);
    const gone = [...new Set(goneHashes.flatMap((hash) => defined.has(hash) ? [defined.get(hash)!] : []))];
    const added = [...new Set(currentLines(mapping, row).flatMap(({ file, line }) => callsAtLine(mapping, file, line)).filter((name) => cameHashes.has(factHash(name))))];
    // The calls a routine of the changed files makes, by its name: a check moved into a new helper is folded, not swapped.
    const paths = new Set(((JSON.parse(row.after.wording) as CodeFacts).ranges ?? []).map(({ file }) => file));
    const callsOf = (name: string) => [...paths].flatMap((path) => {
      const scan = mapping.catalog.get(path)?.scan;
      const ids = new Set((scan?.symbols ?? []).filter((symbol) => symbol.name === name).map(({ id }) => id));
      return (scan?.referenceSites ?? []).filter((site) => site.call && site.in !== null && ids.has(site.in)).map((site) => site.text.split(".").at(-1)!);
    });
    const folded = new Set(added.flatMap(callsOf));
    // A helper that took over checks is the old check under a new name.
    const helpers = new Set(added.filter((name) => callsOf(name).some((one) => gone.includes(one))));
    const from = gone.filter((name) => !folded.has(name));
    const to = added.filter((name) => !helpers.has(name));
    return from.length && to.length && from.length <= 3 && to.length <= 3 ? { from: from.join(", "), to: to.join(", ") } : null;
  } catch { return null; }
}







/**
 * A condition in a rule's governed code changed its shape in place (`if a:` to `if a and b:`, `>=` to `>`) since its
 * last review or agreement: what the rule allows may have changed, so the item is the human's to judge. A repair
 * inside the same shape (a value trimmed before the same comparison) stays the agent's, and so does a condition only
 * added or only taken out; one moved into a helper is movedGuard's. From the record's hashes of condition shapes; the
 * condition is quoted as it is now.
 */
export function changedGuard(row: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): { after: string | null; around?: true } | null {
  if (!row.before || !row.after || row.key.startsWith("proof:") || row.key.startsWith("routines:") || row.key.startsWith('["impact"')) return null;
  try {
    const { gone, came } = factDiff(spanOf(row.before).conds, spanOf(row.after).conds);
    if (!gone.length && came.length && mapping) {
      const around = addedAround(mapping, row, came);
      return around ? { after: around, around: true } : insideChangedHelper(row, mapping);
    }
    if (!gone.length || !came.length) return mapping ? insideChangedHelper(row, mapping) : null;
    const ctx = mapping ? mappingFacts(mapping) : null;
    const now = mapping && ctx ? currentLines(mapping, row).flatMap(({ file, line }) => lineConditions(ctx, file, line, true)) : [];
    return { after: now.find(({ shape }) => came.includes(factHash(shape)))?.text ?? null };
  } catch { return null; }
}

/** The open rows of the run that mapped this tree: a rule's own code is read against its helpers' rows. */
const openRows = new WeakMap<object, readonly DecisionChange[]>();
const changedHelpers_ = new WeakMap<object, Map<string, { quote: string | null; inPlace: boolean; at: readonly number[] }>>();

/**
 * A rule marked inside a function other rules' code calls (a helper), a condition of which changed in place since its
 * last review (`return has_role(a)` became `return has_role(a) or has_role(b)`): the record keeps the helper's
 * condition hashes, and the rule's own span keeps only its guard lines, so the change is read from the helper's rows.
 * What the rule allows may have changed, as for the rules that call it: the human's, the condition that came quoted.
 * So is a condition that came on the rule's own marked lines (`return a` became `return a or b` there). A condition
 * only added to the helper elsewhere, or only taken out of it, is not, as in the rule's own code (`changedGuard`): a
 * new check beside the rule's own, under a marker of its own, is that marker's new intent. The cost: a condition added
 * to the helper outside the rule's marked lines with no marker of its own, or one taken out, no longer reaches the
 * rules marked in it (their items stay the agent's); the rules that call the helper still get theirs (`changedHelper`,
 * any difference). A helper recorded with one fingerprint of its conditions cannot tell which changed (`whole`): the
 * human's, nothing quoted, until the helper is recorded again.
 */
function insideChangedHelper(row: DecisionChange, mapping: Parameters<typeof draftPal>[0]): { after: string | null } | null {
  if (!row.key.startsWith("intent:") || !row.before || !row.after) return null;
  let helpers = changedHelpers_.get(mapping);
  if (!helpers) {
    helpers = new Map();
    for (const one of openRows.get(mapping) ?? []) {
      const parts = impactParts(one.key);
      const changed = parts ? changedHelper(one, mapping) : null;
      if (!parts || !changed?.conditions || changed.older) continue;
      helpers.set(`${parts.file}\0${parts.id}`, changed.whole ? { quote: null, inPlace: true, at: [] }
        : { quote: changed.unsure ? null : changed.conditions[0] ?? null, inPlace: !!changed.gone && !!changed.came, at: changed.at ?? [] });
    }
    changedHelpers_.set(mapping, helpers);
  }
  if (!helpers.size) return null;
  // The rule's own marked lines: a condition that came on one of them is a change to what it decides with.
  const slug = row.key.slice("intent:".length);
  const marked = (mapping.intents.intents.find((one) => one.slug === slug)?.spans ?? []).filter(({ from }) => from === "marker");
  for (const { file, line } of currentLines(mapping, row)) {
    const symbols = mapping.catalog.get(file)?.scan.symbols ?? [];
    const symbol = symbols.find((one) => one.range.start.line <= line && line <= one.range.end.line && helpers.has(`${file}\0${one.id}`));
    const changed = symbol ? helpers.get(`${file}\0${symbol.id}`)! : null;
    const mine = !!changed && changed.at.some((at) => marked.some((span) => span.file === file && span.start <= at && at <= span.end));
    if (changed && (mine || changed.inPlace)) return { after: changed.quote };
  }
  return null;
}

/**
 * A condition only added to a rule's governed code that now encloses one of its refusals (`if assignment and active:`
 * split into `if active:` around `if count: raise`): the refusal now happens only when it holds, so what the rule
 * refuses may have narrowed. A condition added as a refusal's own guard (the line above it, a new check) is not this.
 * Enclosing is read from indentation, the lines between indented deeper; the condition is quoted as it is now.
 */
function addedAround(mapping: Parameters<typeof draftPal>[0], row: DecisionChange, came: readonly string[]): string | null {
  const lines = currentLines(mapping, row);
  for (const file of new Set(lines.map(({ file }) => file))) {
    const own = new Set(lines.filter((one) => one.file === file).map(({ line }) => line));
    const scan = mapping.catalog.get(file)?.scan;
    const adapter = mapping.index.adapterFor(file);
    for (const refusal of refusalsOf(scan)) {
      if (!own.has(refusal.line)) continue;
      // The clauses of this code around the refusal, innermost first, by what each encloses (the scan's conditions): the
      // innermost is its own guard; one further out whose shape only came now encloses it.
      const around = (scan?.conditions ?? []).filter((one) => !one.kind && !one.other && own.has(one.line) && one.line < refusal.line &&
        one.body.start.line <= refusal.line && refusal.line <= one.body.end.line).sort((a, b) => b.line - a.line);
      const added = around.slice(1).find((one) => came.includes(factHash(readCondition(one, adapter).shape)));
      if (added) return added.test ?? added.text;
    }
  }
  return null;
}

/** Whether current helper facts hold any condition (the list form; the older fingerprint of none too). */
const NO_CONDITIONS = helperFacts([], new Set()).print;
const holdsConditions = (facts: HelperFacts): boolean => typeof facts.conds === "string" ? facts.conds !== NO_CONDITIONS : facts.conds.length > 0;

/** Whether a dependency item's current entry is a value bound at module level that the rule's code reads by name. */
function readsValue(entry: AgreementEntry | null | undefined): boolean {
  try { return !!entry && (JSON.parse(entry.wording) as { value?: unknown }).value === true; } catch { return false; }
}

/**
 * A function an agreed rule's code reaches (a helper) whose conditions or whose values the rule states are not the
 * ones recorded: what the rule allows may have changed, so the item is the human's, as a changed condition in the
 * rule's own code is. Any difference counts (a condition added, taken out or changed in place), since the rule has no
 * marker in the helper to compare with. From the record's entries of the helper's conditions, one per condition (its
 * shape's hash and its text's), and hashes of its stated values: the shapes, counted with their repeats, say what
 * changed; `gone` and `came` count what was taken out and what came, so a condition changed in place (some of each)
 * is told from one only added or only taken out. `conditions` quotes those that came, as they are now (none for a
 * condition only taken out): of several conditions of a shape that came, those whose text the record does not hold.
 * A list from before the texts were kept cannot tell which of several of one shape came: all of that shape are quoted
 * (`unsure`). A helper recorded with one fingerprint of all its conditions (before the list) is compared whole
 * (`whole`): any difference, with every condition it holds now quoted.
 * A helper recorded before its hashes were kept, whose code changed, has nothing to compare (`older`): it is the
 * human's when it holds a condition now, or a value the rule states (quoted as they are now, "cannot be compared");
 * with neither, nothing it holds can change what the rule allows, and it stays the agent's.
 */
export function changedHelper(row: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): { helper: string; conditions: string[] | null; values: string[]; now: string[]; older?: true; value?: true; gone?: number; came?: number; whole?: true; at?: number[]; unsure?: true } | null {
  const parts = impactParts(row.key);
  if (!parts?.slug || !row.before || !row.after) return null;
  // A value bound at module level that the rule's code reads (an allow list, a limit): any change to its definition
  // may change what the rule allows, as a changed condition does. The record keeps its fingerprint only.
  if (readsValue(row.after)) {
    const code = helperCode(row.before.wording);
    return code === undefined || code === helperCode(row.after.wording) ? null : { helper: parts.id, conditions: null, values: [], now: [], value: true };
  }
  const [was, now] = [helperFactsOf(row.before.wording), helperFactsOf(row.after.wording)];
  if (!now) return null;
  // Only the values this rule states: the record keeps those any rule stated when it was written.
  const { byHash } = mapping ? statedValues(mapping, [parts.slug]) : { byHash: new Map<string, { value: string }>() };
  const own = (list: readonly string[]) => list.filter((hash) => byHash.has(hash));
  if (!was) {
    // Only an edit: a helper whose code is as recorded gains its hashes quietly on the next write (`recordSeeds`).
    const code = helperCode(row.before.wording);
    if (code === undefined || code === helperCode(row.after.wording)) return null;
    const holds = [...new Set(own(now.values).map((hash) => byHash.get(hash)!.value))];
    const decides = holdsConditions(now);
    const lines = mapping ? helperLines(mapping, parts.file, parts.id) : [];
    // A number held now where the rule states one (`401` in place of a stated `403`): the old value is not known.
    const states = mapping ? [...new Set(statedValues(mapping, [parts.slug]).stated.map(({ value }) => value).filter((value) => /^\d/.test(value)))] : [];
    const adapter = mapping?.index.adapterFor(parts.file) ?? null;
    const numbers = states.length ? [...new Set(lines.flatMap(({ text }) => lineValues(text, adapter)).map(({ value }) => value).filter((value) => /^\d/.test(value) && !holds.includes(value)))] : [];
    if (!decides && !holds.length && !numbers.length) return null;
    const ctx = mapping ? mappingFacts(mapping) : null;
    const quoted = ctx ? [...new Set(lines.flatMap(({ line }) => lineConditions(ctx, parts.file, line, true, true)).map(({ text }) => text))] : [];
    return { helper: parts.id, conditions: decides ? quoted : null, values: holds, now: numbers.length ? [`${numbers.slice(0, 3).join(", ")} now, where [${parts.slug}] states ${states.slice(0, 3).join(", ")}`] : [], older: true };
  }
  const values = factDiff(own(was.values), own(now.values));
  const stated = [...new Set([...values.gone, ...values.came].map((hash) => byHash.get(hash)!.value))];
  // One fingerprint of all its conditions (a record from before the list): compared whole with today's in that form.
  // Facts of today's not in the list form (never this build's) are compared whole too, never as a list of none.
  const whole = fingerprintedConds(was) || typeof now.conds === "string";
  const shapeOf = (list: readonly string[]) => list.map((entry) => conditionParts(entry).shape);
  const shapes = whole ? null : factDiff(shapeOf(was.conds as readonly string[]), shapeOf(now.conds as readonly string[]));
  const conditionChanged = whole ? typeof was.conds !== "string" || was.conds !== (now.print ?? now.conds) : shapes!.gone.length + shapes!.came.length > 0;
  if (!conditionChanged && !stated.length) return null;
  const lines = mapping ? helperLines(mapping, parts.file, parts.id) : [];
  // The conditions as they are now (Git has the old): those that came, or every one when the record cannot tell.
  const ctx = mapping ? mappingFacts(mapping) : null;
  const found = ctx ? lines.flatMap(({ line }) => lineConditions(ctx, parts.file, line, true, true).map((one) => ({ ...one, line }))) : [];
  const { came, unsure } = whole ? { came: found, unsure: false } : cameConditions(found, was.conds as readonly string[], shapes!.came);
  const quoted = [...new Set(came.map(({ text }) => text))];
  // `at`: the lines the conditions that came are on (a rule marked there decides with them).
  return { helper: parts.id, conditions: conditionChanged ? quoted : null, values: stated, now: stated.map((value) => helperValueNow(value, values, byHash, lines, parts, mapping)),
    ...(conditionChanged ? whole ? { whole: true as const } : { gone: shapes!.gone.length, came: shapes!.came.length, at: [...new Set(came.map(({ line }) => line))], ...(unsure ? { unsure: true as const } : {}) } : {}) };
}

/**
 * Of a helper's conditions now, those that came since the record: for each shape that came (`came`, one hash per
 * occurrence), the conditions of that shape whose text's hash the record does not hold, counted with their repeats (a
 * text written once more than recorded came as well; any of its copies is the same text). The record's shapes alone
 * (a list from before the texts were kept) cannot tell which of several of one shape came: every one of that shape
 * is given, `unsure`.
 */
function cameConditions<T extends { shape: string; text: string }>(found: readonly T[], recorded: readonly string[], came: readonly string[]): { came: T[]; unsure: boolean } {
  const picked: T[] = [];
  let unsure = false;
  for (const shape of new Set(came)) {
    const now = found.filter((one) => factHash(one.shape) === shape);
    const was = recorded.map(conditionParts).filter((one) => one.shape === shape);
    if (was.some(({ text }) => text === null)) {
      if (now.length > came.filter((one) => one === shape).length) unsure = true;
      picked.push(...now);
      continue;
    }
    const held = new Map<string, number>();
    for (const { text } of was) held.set(text!, (held.get(text!) ?? 0) + 1);
    picked.push(...now.filter((one) => {
      const text = factHash(one.text).slice(0, 4);
      const left = held.get(text) ?? 0;
      if (left) held.set(text, left - 1);
      return !left;
    }));
  }
  return { came: found.filter((one) => picked.includes(one)), unsure };
}

/**
 * What a helper holds now in place of a stated value it changed. The record keeps only the helper's stated values, not
 * its others, so a new value cannot be told from one that was there before: no "is now" pairing. A stated value still
 * written (its comparison changed) or newly written is named with its line; one taken out names the helper's lines
 * that now hold a value of the same kind and comparison (quoted when there is one), or says none does.
 */
function helperValueNow(value: string, diff: { gone: string[]; came: string[] }, byHash: ReadonlyMap<string, { value: string; op?: string }>,
  lines: readonly { text: string; line: number }[], parts: { file: string; id: string }, mapping?: Parameters<typeof draftPal>[0]): string {
  const name = parts.id.split(".").at(-1)!;
  const where = (line: number) => `${parts.file}:${line}`;
  const adapter = mapping?.index.adapterFor(parts.file) ?? null;
  const holds = lines.filter(({ text }) => lineValues(text, adapter).some((item) => item.value === value));
  const came = diff.came.some((hash) => byHash.get(hash)!.value === value);
  if (came && holds.length) return `${value} ${diff.gone.some((hash) => byHash.get(hash)!.value === value) ? "with another comparison" : "now written"} at ${holds.slice(0, 2).map(({ line }) => where(line)).join(", ")}`;
  const number = /^\d/.test(value);
  const ops = new Set(diff.gone.filter((hash) => byHash.get(hash)!.value === value).map((hash) => (byHash.get(hash)!.op ?? "").replace("<-", "")));
  const kind = number ? "number" : "quoted value";
  const like = lines.filter(({ text }) => lineValues(text, adapter).some((item) => /^\d/.test(item.value) === number && ops.has(item.op.replace("<-", ""))));
  const quote = (text: string) => `\`${text.trim().length > 80 ? `${text.trim().slice(0, 77)}...` : text.trim()}\``;
  if (like.length === 1) return `${name} no longer holds ${value}; its one line with a ${kind} now: ${quote(like[0]!.text)} at ${where(like[0]!.line)}`;
  if (like.length) return `${name} no longer holds ${value}; its lines with a ${kind} now: ${like.map(({ line }) => where(line)).join(", ")}`;
  return `${name} no longer holds ${value}`;
}

/** A stated value a helper changed, in the words review's label and status's line share. */
function helperValueWords(changed: NonNullable<ReturnType<typeof changedHelper>>, slug: string): string {
  return `changes ${changed.values.slice(0, 3).join(", ")}, a value [${slug}] states (${changed.now.slice(0, 3).join("; ")})`;
}

/** The label of a helper item that is the human's: the helper's new condition and the stated value it changed. */
function helperText(row: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): string {
  const changed = changedHelper(row, mapping);
  if (!changed) return "";
  const quote = (text: string) => `\`${text.length > 100 ? `${text.slice(0, 97)}…` : text}\``;
  const slug = impactParts(row.key)!.slug!;
  if (changed.value) {
    const symbol = mapping?.catalog.get(impactParts(row.key)!.file)?.scan.symbols.find(({ id }) => id === changed.helper);
    return ` · a value its code reads changed since its last review${symbol ? ` (${impactParts(row.key)!.file}:${symbol.range.start.line})` : ""}: what [${slug}] allows may have changed (the human's to judge)`;
  }
  if (changed.older) return (changed.conditions ? ` · its conditions cannot be compared with its last review (recorded before PAL kept them), now ${changed.conditions.length ? changed.conditions.slice(0, 2).map(quote).join(", ") + (changed.conditions.length > 2 ? ", ..." : "") : "none"}` : "") +
    [...(changed.values.length ? [`${changed.values.slice(0, 3).join(", ")}, a value [${slug}] states`] : []), ...changed.now]
      .map((held, index) => `${index ? "; it holds " : changed.conditions ? "; it holds " : " · its values cannot be compared with its last review (recorded before PAL kept them); it holds "}${held}`).join("") +
    `: what [${slug}] allows may have changed (the human's to judge)`;
  const listed = (conditions: readonly string[]) => conditions.slice(0, 2).map(quote).join(", ") + (conditions.length > 2 ? ", ..." : "");
  // The conditions that came, as they are now; only taken out, how many (their text is gone).
  const how = !changed.conditions ? "" : changed.whole ? `, now ${changed.conditions.length ? listed(changed.conditions) : "none"}`
    : changed.came ? `, now ${listed(changed.conditions)}${changed.unsure ? ` (which ${changed.came === 1 ? "one" : changed.came} of these came, the record does not say)` : ""}`
    : `: ${changed.gone === 1 ? "one" : changed.gone} taken out`;
  return (changed.conditions ? ` · its conditions changed since its last review${how}` : "") +
    (changed.values.length ? ` · ${helperValueWords(changed, slug)}` : "") +
    `: what [${slug}] allows may have changed (the human's to judge)`;
}

/**
 * A refusal's condition taken out of the governed code while it now calls a helper whose own condition names more
 * (`not self.user.admin` became `require_author_or_admin(…)`, which refuses unless `user.admin and user.can_manage`):
 * the helper's condition as written and the names it adds, looked up against the record's hashes of the names the
 * span's conditions used. Whether the rule still allows the same is the human's to judge.
 */
export function movedGuard(row: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): { helper: string; after: string; gained: string[] } | null {
  // A routine row keeps no calls: the rule's own code row says whether a condition moved out of it.
  if (!mapping || !row.before || !row.after || /^(proof|routines?):/.test(row.key) || row.key.startsWith('["impact"')) return null;
  try {
    const [was, now] = [spanOf(row.before), spanOf(row.after)];
    // A condition taken out: its shape gone, or a name it used (`user.admin` became `is_site_admin(user)`).
    const nowNames = new Set(now.names ?? []);
    if (!factDiff(was.conds, now.conds).gone.length && !(was.names ?? []).some((name) => !nowNames.has(name))) return null;
    const oldNames = new Set(was.names ?? []);
    const current = currentLines(mapping, row);
    const lines = current.map(({ text }) => text);
    // Only a call the code did not make when last checked: a condition changed beside an old call did not move.
    const calledBefore = new Set(was.calls ?? []);
    const called = [...new Set(current.flatMap(({ file, line }) => callsAtLine(mapping, file, line)))].filter((name) => !calledBefore.has(factHash(name)));
    for (const name of called) {
      // The helper: one routine of that name in the catalog that refuses, its condition the line above its refusal.
      const found = [...mapping.catalog.values()].flatMap((file) => file.scan.symbols.filter((symbol) => symbol.name === name).map((symbol) => ({ file, symbol })));
      if (found.length !== 1) continue;
      const { file, symbol } = found[0]!;
      const adapter = mapping.index.adapterFor(file.path);
      // Its guards, by the scan: the clause on the line above each of its refusals.
      const declared = new Map(file.scan.symbols.map((one) => [one.id, one]));
      const raised = refusalsOf(file.scan).filter((one) => one.in === symbol.id).flatMap((one) => conditionsOn(file.scan, one.line - 1)).map((site) => readCondition(site, adapter, declared));
      // A helper that answers the question instead (`def is_site_admin(user): return user.admin and user.can_manage`),
      // called in a condition: its returned condition is the one the code now decides with.
      const inGuard = current.some((at) => conditionsOn(mapping.catalog.get(at.file)?.scan, at.line).some((site) => (site.names ?? []).some((one) => one.split(".").at(-1) === name)));
      const returned = !raised.length && inGuard ? (file.scan.conditions ?? []).filter((one) => one.kind === "return" && one.line > symbol.range.start.line && one.line <= symbol.range.end.line)
        .map((site) => readCondition(site, adapter, declared)).filter(({ text }) => /[\p{L}_]/u.test(text)) : [];
      const conditions = raised.length ? raised : returned.length === 1 ? returned : [];
      if (!conditions.length) continue;
      const params = new Set(symbol.params.map((param) => param.name));
      const gained = [...new Set(conditions.flatMap((one) => one.names))].filter((one) => !oldNames.has(factHash(one)) && !params.has(one));
      if (gained.length) return { helper: name, after: conditions[0]!.text, gained };
    }
    return null;
  } catch { return null; }
}





function swapText(row: DecisionChange, mapping?: Parameters<typeof draftPal>[0]): string {
  const swap = swappedCall(row, mapping);
  const moved = swap ? null : movedGuard(row, mapping);
  const changed = swap || moved ? null : changedGuard(row, mapping);
  const quote = (text: string) => `\`${text.length > 100 ? `${text.slice(0, 97)}…` : text}\``;
  if (changed?.around) return ` · a condition added around its refusal since its last review, now ${quote(changed.after!)}: the refusal happens only when it holds (the human's to judge)`;
  if (changed) return ` · condition changed since its last review${changed.after ? `, now ${quote(changed.after)}` : ""} (the human's to judge)`;
  if (moved) return ` · the condition it refuses on moved into ${moved.helper}(…), which also names ${moved.gained.slice(0, 3).join(", ")}: now \`${moved.after.length > 140 ? `${moved.after.slice(0, 137)}…` : moved.after}\`: compare what each allows; if what the intent allows changed, that is the human's decision`;
  return swap ? ` · the call${/, /.test(swap.from + swap.to) ? "s" : ""} it decides with changed: ${swap.from.split(", ").map((name) => `${name}(…)`).join(", ")} → ${swap.to.split(", ").map((name) => `${name}(…)`).join(", ")}: compare what each allows; if what the intent allows changed, that is the human's decision` : "";
}

/**
 * One helper many rules reach (`parseShareToken` behind every signed-in route): its dependency-impact rows, one per rule,
 * fold into one line naming the rules; --details keeps every row and its Select id.
 */
function foldImpact(lines: string[], details: boolean): string[] {
  if (details) return lines;
  // Blocks: a root line (two spaces, then text) and the indented lines under it.
  const blocks: { lines: string[]; helper: string | null; slug: string | null; fact?: string }[] = [];
  for (const line of lines) {
    if (/^ {2}\S/.test(line) || !blocks.length) blocks.push({ lines: [line], helper: null, slug: null });
    else blocks.at(-1)!.lines.push(line);
  }
  // A helper's changed condition or stated value, the human's: the same fact under each rule folds the same way.
  const HUMAN = /^ {4}- Dependency impact · \[([\w-]+)\] (\S+) · (.*): what \[[\w-]+\] allows may have changed \(the human's to judge\)$/;
  for (const block of blocks) {
    const rows = block.lines.filter((line) => /^ {4}- /.test(line));
    const found = rows.map((line) => /^ {4}- Dependency impact · \[([\w-]+)\] (\S+)$/.exec(line) ?? HUMAN.exec(line));
    if (!rows.length || !found.every(Boolean) || new Set(found.map((one) => one![2])).size !== 1) continue;
    // The rule's slug in a stated-value fact differs per rule; the fact is the same.
    const facts = new Set(found.map((one) => (one![3] ?? "").replace(/a value \[[\w-]+\] states/, "a value the intents state")));
    if (facts.size !== 1) continue;
    block.helper = found[0]![2]!; block.slug = found[0]![1]!;
    const fact = [...facts][0]!;
    if (fact) { block.fact = fact; block.helper = `${block.helper}\0${fact}`; }
  }
  // One rule whose governed code calls many helpers (seeders, hash_password, …): its dependency rows fold into one
  // line under the rule; --details keeps each.
  for (const block of blocks) {
    const rows = block.lines.map((line, index) => ({ line, index, found: /^ {4}- Dependency impact · \[([\w-]+)\] (\S+)$/.exec(line) })).filter(({ found }) => found);
    if (rows.length <= 4 || block.helper) continue;
    const slug = rows[0]!.found![1]!;
    if (!rows.every(({ found }) => found![1] === slug)) continue;
    const names = rows.map(({ found }) => found![2]!);
    const first = rows[0]!.index;
    // Each row's own Location line goes with it.
    const drop = new Set(rows.flatMap(({ index }) => [index, ...(/^ {6}Location: /.test(block.lines[index + 1] ?? "") ? [index + 1] : [])]));
    block.lines = block.lines.flatMap((line, index) => index === first
      ? [`    - Dependency impact · [${slug}] · ${names.length} helpers its code calls (${names.slice(0, 3).join(", ")}, …): each must still hold for the new wording; every one: pal-cli review ${shellWord(`!${slug}`)} --details`]
      : drop.has(index) ? [] : [line]);
  }
  const counts = new Map<string, string[]>();
  for (const block of blocks) if (block.helper) counts.set(block.helper, [...counts.get(block.helper) ?? [], block.slug!]);
  const shown = new Set<string>();
  return blocks.flatMap((block) => {
    if (!block.helper || (counts.get(block.helper)?.length ?? 0) <= 3) return block.lines;
    if (shown.has(block.helper)) return [];
    shown.add(block.helper);
    const slugs = counts.get(block.helper)!;
    const rules = slugs.map((slug) => `[${slug}]`).join(", ");
    if (block.fact) {
      const at = block.lines.find((line) => /^ {6}Location: /.test(line))?.trim().slice("Location: ".length);
      return [`  Dependency impact · ${block.helper.split("\0")[0]}${at ? ` (${at})` : ""} · ${slugs.length} intents reach it: ${rules}`,
        `    ${block.fact.replace(/^ · /, "")}: what each allows may have changed (the human's to judge)`,
        `    one item per intent; each with its item id: pal-cli review . --details`];
    }
    return [`  Dependency impact · ${block.helper} · ${slugs.length} intents reach it: ${rules}`,
      `    one item per intent; their proof tests passing closes them; each with its item id: pal-cli review . --details`];
  });
}

/** What waits on a rule, in the words of the open-items sentence: `new case [x]`, `wording changed`, `new rule`. */
export function ruleChange(change: DecisionChange): string | null {
  if (!change.before && change.after) return "new intent";
  if (change.before && !change.after) return "removed from PAL";
  try {
    const [was, now] = [change.before, change.after].map((entry) => JSON.parse(reducedWording(entry!.wording)) as { text?: string; cases?: { name: string }[] });
    if (was!.text !== now!.text) return "wording changed";
    const names = (value: typeof was) => new Set((value!.cases ?? []).map(({ name }) => name));
    const added = [...names(now)].filter((name) => !names(was).has(name));
    const dropped = [...names(was)].filter((name) => !names(now).has(name));
    const list = (items: string[]) => items.map((name) => `[${name}]`).join(", ");
    return [...(added.length ? [`new ${added.length === 1 ? "case" : "cases"} ${list(added)}`] : []),
      ...(dropped.length ? [`${dropped.length === 1 ? "case" : "cases"} ${list(dropped)} dropped`] : [])].join(", ") || "what it serves changed";
  } catch { return null; }
}

/** A rule the human's items are on, named with what waits on it: `[slug] (new case [x])`; a case is never a rule. */
export function ruleLabel(slug: string, changes: readonly DecisionChange[]): string {
  const change = changes.find(({ key }) => { try { return (JSON.parse(key) as unknown[])[3] === slug; } catch { return false; } });
  const what = change ? ruleChange(change) : null;
  return `[${slug}]${what ? ` (${what})` : ""}`;
}

/**
 * Who has what to do next, one block each (status and verify): for you, the repair each open diagnostic names with
 * its place, the rest counted by kind, then the check that closes them; for the human, their items by rule and the
 * command that shows them. "nothing" when one has nothing open.
 */
export function forYouLines(input: {
  diagnostics: readonly Located[];
  /** Implementation steps (not diagnostics) the map still needs, by kind. */
  steps: readonly string[];
  /** Your open review items that close on the check. */
  yours: number;
  human: number;
  humanRules: readonly string[];
  scope: readonly string[];
  runner: boolean;
  /** The line of the valid tag a malformed proof tag copies: that tag is deleted, not renamed. */
  copies?: (diagnostic: Located) => number | null;
  /** The notes left for the human (`44 open questions (43 doubts, 1 security note)`), named in the report. */
  questions?: string;
}): string[] {
  const at = (input.scope.length ? input.scope : ["."]).map(shellWord).join(" ");
  const you: string[] = [];
  const byFile = new Map<string, Located[]>();
  for (const diagnostic of input.diagnostics) {
    const file = diagnostic.file ?? "";
    byFile.set(`${diagnostic.code}\0${file}`, [...(byFile.get(`${diagnostic.code}\0${file}`) ?? []), diagnostic]);
  }
  for (let [key, group] of byFile) {
    const [code, file] = key.split("\0") as [string, string];
    const copied = group.flatMap((one) => { const valid = input.copies?.(one); return valid ? [{ line: one.line, valid }] : []; });
    if (copied.length) {
      const and = (list: string[]) => `${list.slice(0, -1).join(", ")}${list.length > 1 ? " and " : ""}${list.at(-1)}`;
      // Each place whole (path:line), one a line under the sentence, with the valid tag that stays beside it.
      void and;
      you.push([`delete ${copied.length === 1 ? "this duplicate proof tag; its valid tag stays:" : `these ${copied.length} duplicate proof tags; each valid tag stays:`}`,
        ...copied.map(({ line, valid }) => `  ${file}:${line} (the valid tag: ${file}:${valid})`)].join("\n"));
      group = group.filter((one) => !input.copies?.(one));
      if (!group.length) continue;
    }
    const repairs = group.map((one) => ({ line: one.line, repair: diagnosticRepair(one) }));
    const kind = diagnosticKind(code, group).replace(/^\d+ (invalid )?/, "");
    if (repairs.every(({ repair }) => repair)) {
      you.push([`fix the ${group.length === 1 ? "" : `${group.length} `}${kind}${file ? ` in ${file}` : ""}:`,
        ...repairs.map(({ line, repair }) => `  ${file}:${line}  \`${repair![0]}\` -> \`${repair![1]}\``)].join("\n"));
    } else you.push(`fix ${diagnosticKind(code, group)}${file ? ` in ${file}` : ""} (${code}), listed above`);
  }
  if (input.steps.length) {
    const kinds = [...new Set(input.steps)];
    you.push(count(input.steps.length, "implementation step") + " the map needs (" + kinds.join(", ") + "), listed above");
  }
  if (input.yours) you.push(`${count(input.yours, "open item")} of yours, which the check closes once the map agrees`);
  const check = `pal-cli verify ${at}${input.runner ? " --run" : ""}`;
  const pad = " ".repeat("For you: ".length);
  const theirs = " ".repeat("For the human: ".length);
  const human = input.human
    ? [`For the human: ${count(input.human, "item")}${input.humanRules.length ? ` on ${input.humanRules.length === 1 ? "intent" : "intents"} ${input.humanRules.length > 3 ? `${input.humanRules.slice(0, 3).join(", ")} and ${input.humanRules.length - 3} more`
        : `${input.humanRules.slice(0, -1).join(", ")}${input.humanRules.length > 1 ? " and " : ""}${input.humanRules.at(-1)}`}` : ""}`,
      // Under the human's own line, as For you's steps sit under its line.
      `${theirs}See: pal-cli review ${at}`, ...(input.questions ? [`${theirs}also ${input.questions}; name them in your report`] : [])]
    : [input.questions ? `For the human: ${input.questions}; name ${/^1 /.test(input.questions) ? "it" : "them"} in your report` : "For the human: nothing"];
  // A step of several lines keeps its lines under its own first word.
  const padded = (step: string, first: boolean) => step.split("\n").map((line, index) => (first && index === 0 ? `For you: ${line}` : `${pad}${line}`));
  return [...(you.length ? [...you.flatMap((step, index) => padded(step, index === 0)), `${pad}then: ${check}`] : ["For you: nothing"]), ...human];
}
