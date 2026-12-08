import { doubtLines, unattachedDoubts } from "./doubts.js";
import { noteWords, words } from "../cli/render.js";
import { decisionEntries, decisionRevision, type PreparedAgreement, prepareAgreement, reasonChangeText, recordAgreement, rewordedSlugs } from "./agreement.js";
import { latestPreparation, prunePreparations, readAgreementPreparation, saveAgreementPreparation } from "./agreement-preparation.js";
import { shellWord } from "../cli/reporting.js";
import { type CommandOptions, loadMapping, ProjectionDiagnostics } from "../cli/load.js";
import { type CommandResult, stopped } from "../cli/output.js";
import { scopedAgreementChanges } from "./evidence.js";
import { adoptionBaseline, recordSeeds } from "./portable-evidence.js";
import { checkedAgainst, isFingerprint, readProjectRecord, reducedWording } from "./project-record.js";
import { humanCodeItems, oldValues, referredItems, scopeState, wordingLines } from "./portable-review.js";
import type { DecisionChange } from "./agreement.js";
import { count } from "../cli/output.js";

function savedTargets(prepared: PreparedAgreement): string[] {
  return prepared.scope.map((key) => {
    const [kind, value, detail] = JSON.parse(key) as [string, string, string | number | boolean];
    switch (kind) {
      case "workspace": return ".";
      case "intent": return `!${value}`;
      case "symbol": return `${value}::${detail}`;
      case "line": return `${value}:${detail}`;
      default: return `./${value}`;
    }
  });
}

function readApproval(inputs: readonly string[], options: CommandOptions, includeStructure: boolean) {
  return async (agreed: Parameters<typeof scopedAgreementChanges>[2]) => {
    const view = await scopedAgreementChanges(inputs, options, agreed);
    return { scope: view.scope, changes: includeStructure ? [...view.changes, ...view.structure] : view.changes, linked: view.linked, mapping: view.mapping };
  };
}

/** An intent removed and one added with the same wording in the same owner: the preview shows a rename. */
function renames(changes: readonly DecisionChange[]): Map<string, string> {
  const owner = (key: string) => JSON.stringify((JSON.parse(key) as unknown[]).slice(0, 3));
  const added = changes.filter(({ before, after }) => !before && after);
  const out = new Map<string, string>();
  for (const removed of changes.filter(({ before, after }) => before && !after)) {
    const same = added.filter(({ key, after }) => owner(key) === owner(removed.key) && reducedWording(after!.wording) === reducedWording(removed.before!.wording));
    if (same.length === 1 && ![...out.values()].includes(same[0]!.key)) out.set(removed.key, same[0]!.key);
  }
  // A routine renamed while its rule's wording also changed: the same slug in the same file, moved to another owner.
  const slugFile = (key: string) => { const [, file, , slug] = JSON.parse(key) as [unknown, string, unknown, string]; return `${file}\0${slug}`; };
  for (const removed of changes.filter(({ before, after }) => before && !after)) {
    if (out.has(removed.key)) continue;
    const same = added.filter(({ key }) => slugFile(key) === slugFile(removed.key) && ![...out.values()].includes(key));
    if (same.length === 1) out.set(removed.key, same[0]!.key);
  }
  return out;
}

/** One decision of a preview in plain words: what it is, where it lives, and its previous and proposed wording. */
function previewLines({ key, before, after }: DecisionChange, renamedTo?: string, renamedFrom?: string, previous?: DecisionChange["before"], changes: ReadonlySet<string> = new Set(), quoted = false): string {
  const [, file, block, slug] = JSON.parse(key) as [unknown, string, string, string | null];
  const owner = block.includes("::") ? block.slice(block.indexOf("::") + 2) : "the module";
  const indent = "            ";
  const slugOf = (other: string) => (JSON.parse(other) as unknown[])[3];
  if (renamedTo) return slugOf(renamedTo) !== slug
    ? `Intent [${slug}] renamed to [${slugOf(renamedTo)}] in ${owner} · ${file}: ${changes.has(renamedTo) ? "wording changed too (shown under the new name)" : "wording unchanged (shown under the new name)"}`
    : `Intent [${slug}] in ${owner} · ${file}: its routine was renamed (shown under the new routine)`;
  // The wording before the rename, when it changed too: the human sees the real Previous.
  if (renamedFrom && previous && after && reducedWording(previous.wording) !== reducedWording(after.wording)) before = previous;
  const title = slug ? `Intent [${slug}]${renamedFrom ? `, renamed from [${slugOf(renamedFrom)}],` : ""} in ${owner} · ${file}` : `Structure of ${owner} · ${file}`;
  // Name what changed, so a case added under unchanged text does not read as "no change".
  const what = (() => {
    try {
      const [was, now] = [before, after].map((entry) => entry ? JSON.parse(reducedWording(entry.wording)) as { text?: string; cases?: { name: string }[] } : null);
      if (!was || !now) return [];
      const names = (value: typeof was) => new Set((value!.cases ?? []).map(({ name }) => name));
      const added = [...names(now)].filter((name) => !names(was).has(name));
      const dropped = [...names(was)].filter((name) => !names(now).has(name));
      const reasons = reasonChangeText(before, after);
      return [...(was.text !== now.text ? ["the intent's text"] : []), ...(reasons ? [reasons] : []), ...(added.length ? [`adds case ${added.map((name) => `[${name}]`).join(", ")}`] : []),
        ...(dropped.length ? [`drops case ${dropped.map((name) => `[${name}]`).join(", ")}`] : [])];
    } catch { return []; }
  })();
  // The text the human reads: each line the human is asked about with its state (docs workflow/reading).
  if (quoted && slug && !renamedFrom) return [title,
    ...(what.length ? [`  Changes: ${what.join("; ")}`] : []), ...stateLines(before, after, file, "  ")].join("\n");
  return [
    title,
    ...(what.length ? [`  Changes: ${what.join("; ")}`] : []),
    `  Previous: ${renamedFrom && before === null ? `the same wording, under [${slugOf(renamedFrom)}]` : wordingLines(before, "(none)", "", true, quoted).split("\n").join(`\n${indent}`)}`,
    `  Proposed: ${wordingLines(after, "(remove intent)", "", true, quoted).split("\n").join(`\n${indent}`)}`,
  ].join("\n");
}

/**
 * The rule and each case with its state for the human: `Rule (agreed before, unchanged)`, `Case (NEW: needs their
 * yes)`, `CHANGED: needs their yes` with where the words agreed before are (the record keeps only their fingerprint).
 */
export function stateLines(before: DecisionChange["before"], after: DecisionChange["after"], file: string, indent: string, forHuman = false): string[] {
  type Stored = { text?: string; cases?: { name: string; text: string }[]; reasons?: { slug: string; text: string | null }[] };
  const read = (entry: DecisionChange["before"], reduce: boolean): Stored | null => { try { return entry ? JSON.parse(reduce ? reducedWording(entry.wording) : entry.wording) as Stored : null; } catch { return null; } };
  const [was, now, current] = [read(before, true), read(after, true), read(after, false)];
  const earlier = [`${indent}Agreed before: not kept as text; see it with`, `${indent}  git log -p -- ${shellWord(file)}`];
  if (!current) return [`${indent}Intent (removed: not agreed yet)`, ...earlier];
  const changed = !!was && was.text !== now?.text;
  // One phrase per state (G30): what waits for the human's yes is "not agreed yet", with what kind of wait it is.
  const rule = !was ? "new: not agreed yet" : changed ? "changed: not agreed yet" : "agreed before, unchanged";
  const oldCases = new Map((was?.cases ?? []).map(({ name, text }) => [name, text]));
  const cases = (current.cases ?? []).flatMap(({ name, text }, index) => {
    const state = !was || !oldCases.has(name) ? "new: not agreed yet" : oldCases.get(name) !== now?.cases?.[index]?.text ? "changed: not agreed yet" : "agreed before";
    return [`${indent}Case${forHuman ? "" : ` [${name}]`} (${state}) ${words(text.replace(/\s+/g, " ").trim())}`];
  });
  const dropped = [...oldCases.keys()].filter((name) => !(current.cases ?? []).some((one) => one.name === name))
    .map((name) => `${indent}Case [${name}] (dropped: not agreed yet; its words as agreed are not kept as text)`);
  const said = words((current.text ?? "").replace(/\s+/g, " ").trim());
  // The decisions it exists because of, with their words, as the human agrees them with it.
  const reasons = (current.reasons ?? []).map(({ slug, text }) => `${indent}Serves [${slug}] ${text === null ? "(no such intent)" : isFingerprint(text) ? "(its words as agreed earlier)" : words(String(text).replace(/\s+/g, " ").trim())}`);
  return [...(forHuman ? [`${indent}Intent (${rule})`, `${indent}${said}`] : [`${indent}Intent (${rule}) ${said}`]), ...(changed ? earlier : []), ...reasons, ...cases, ...dropped];
}

export async function previewApproval(
  inputs: readonly string[],
  options: CommandOptions & { name?: string; select?: readonly string[]; record?: boolean; wording?: boolean },
): Promise<CommandResult> {
  const command = "approve preview";
  if (!inputs.length || inputs.includes("changed")) return stopped(command, ["`changed` moves with every edit, so a preview of it could not be recorded as shown: give the files, a folder, '!slug' or `.`; everything open: pal-cli approve ."]);
  try {
    const prepared = await prepareAgreement(options.root, readApproval(inputs, options, !!options.select?.length), options.select);
    const name = options.name ?? `review-${prepared.snapshot.slice(0, 20)}`;
    // --record after a preview of the same scope: the wording recorded is the wording last shown, or nothing.
    const shownLast = options.record ? latestPreparation(options.root, prepared.scope, prepared.revision) : null;
    if (shownLast && shownLast.snapshot !== prepared.snapshot) {
      return stopped(command, [`The wording changed since the last preview of this scope (${shownLast.name}). Nothing was recorded. ` +
        `Show the human the new wording, then record it after their yes. The new wording: pal-cli approve ${inputs.map(shellWord).join(" ")} --wording`]);
    }
    saveAgreementPreparation(options.root, name, prepared);
    const { record } = readProjectRecord(options.root);
    const reworded = rewordedSlugs(prepared.changes);
    const slugsIn = (entry: { wording: string } | null) => entry ? ((JSON.parse(entry.wording) as { slugs?: string[] }).slugs ?? []) : [];
    const approvalMapping = (await readApproval(inputs, options, false)(record.agreements)).mapping;
    const closing = adoptionBaseline(approvalMapping, prepared.changes, record.evidence, record.agreements)
      .filter(({ before, after }) => !slugsIn(after ?? before).some((slug) => reworded.has(slug)));
    const baseline = closing.length;
    // Only rules whose code was not yet checked against these words reopen.
    const newWording = new Map(prepared.changes.flatMap(({ key, after }) => after ? [[(JSON.parse(key) as unknown[])[3] as string, after.full ?? after.digest] as const] : []));
    const unchecked = [...reworded].filter((slug) => record.evidence.some((entry) => !entry.key.startsWith("routine:") && !entry.key.startsWith("routines:") &&
      slugsIn(entry).includes(slug) && !checkedAgainst(entry, newWording.get(slug))));
    const reopens = unchecked.length ? `Code review of ${unchecked.map((slug) => `[${slug}]`).join(", ")} is not yet checked against the new words, so recording now reopens it. Check the code and tests against the new words first; then recording keeps it reviewed. The check that closes it: pal-cli verify ${inputs.map(shellWord).join(" ")}\n` : "";
    const slugsOf = (changes: typeof closing) => [...new Set(changes.flatMap(({ before, after }) => {
      try { return (JSON.parse((after ?? before)!.wording) as { slugs?: string[] }).slugs ?? []; } catch { return []; }
    }))].sort();
    // Closed facts of intents still in PAL, apart from retired ones: an intent gone from PAL (an old slug) is not recorded.
    const closingSlugs = slugsOf(closing.filter(({ after }) => after));
    const retiredSlugs = slugsOf(closing.filter(({ after }) => !after)).filter((slug) => !closingSlugs.includes(slug));
    const renamed = renames(prepared.changes);
    const from = new Map([...renamed].map(([old, now]) => [now, old]));
    const byKey = new Map(prepared.changes.map((change) => [change.key, change]));
    const lines = (change: DecisionChange, quoted: boolean) => previewLines(change, renamed.get(change.key), from.get(change.key),
      from.has(change.key) ? byKey.get(from.get(change.key)!)?.before : undefined,
      new Set([...renamed].flatMap(([old, now]) => reducedWording(byKey.get(old)?.before?.wording ?? "") !== reducedWording(byKey.get(now)?.after?.wording ?? "") ? [now] : [])), quoted);
    const shown = prepared.changes.map((change) => ({ ...change, display: lines(change, false) }));
    // The text quotes the agreed words (cli/render.ts); the JSON's display keeps its form.
    const quotedDisplay = new Map(prepared.changes.map((change) => [change.key, lines(change, true)]));
    // Name the places, so the human and the agent see which code the agreement also covers.
    const placeOf = (key: string, after: (typeof closing)[number]["after"]): string | null => {
      try {
        const facts = JSON.parse(after!.wording) as { ranges?: { file: string }[]; file?: string; slugs?: string[] };
        if (key.startsWith('["impact"')) { const [, file, helper] = JSON.parse(key) as string[]; return `helper ${helper} (${file})`; }
        // A rule's proof tests are one entry: each test is named, not the first one alone.
        if (key.startsWith("proof:")) {
          const tests = (facts.ranges ?? []).map((range, index) => {
            const at = after!.locations?.[index];
            return `${range.file}${at?.start ? `:${at.start}${at.end && at.end > at.start ? `-${at.end}` : ""}` : ""}`;
          });
          return tests.length ? `test ${tests.join(", test ")}` : null;
        }
        const file = facts.ranges?.[0]?.file ?? facts.file;
        // The lines it governs, as a range: the marked span its marker writes (not a stage line inside it, nor the
        // routine around it); without a marker there, the narrowest range.
        // This entry's own rules' markers: another rule's marker in the same file is not where this one is agreed.
        const own = new Set(facts.slugs ?? []);
        const spans = file ? (approvalMapping?.catalog.get(file)?.scan.markers ?? []).filter((marker) => marker.kind === "intent" && marker.span && (!own.size || own.has(marker.name)))
          .map((marker) => ({ start: marker.span!.start.line, end: marker.span!.end.col === 1 && marker.span!.end.line > marker.span!.start.line ? marker.span!.end.line - 1 : marker.span!.end.line })) : [];
        const located = [...after!.locations ?? []];
        const inSpan = located.filter((one) => spans.some((span) => one.start >= span.start && one.end <= span.end)).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
        const marked = inSpan ?? spans.find((span) => located.some((one) => one.start <= span.start && span.end <= one.end) && located.every((one) => !(one.start >= span.start && one.end <= span.end)));
        const first = marked && !key.startsWith("proof:") && !key.startsWith("stage:") ? marked : located.sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
        const lines = first?.start ? `:${first.start}${first.end && first.end > first.start ? `-${first.end}` : ""}` : "";
        return file ? `${key.startsWith("proof:") ? "test " : ""}${file}${lines}` : null;
      } catch { return null; }
    };
    // A rule marked in two files is agreed in both: one place per file, not its first file only.
    const placesOf = (key: string, after: (typeof closing)[number]["after"]): string[] => {
      try {
        const facts = JSON.parse(after!.wording) as { ranges?: { file: string }[]; slugs?: string[] };
        // A rule's governed lines: one place per marker, so three markers read as three places.
        if (key.startsWith("intent:")) {
          const own = new Set(facts.slugs ?? []);
          const marked = [...new Set((facts.ranges ?? []).map(({ file }) => file))].flatMap((file) =>
            (approvalMapping?.catalog.get(file)?.scan.markers ?? []).filter((marker) => marker.kind === "intent" && marker.span && own.has(marker.name))
              .map((marker) => { const end = marker.span!.end.col === 1 && marker.span!.end.line > marker.span!.start.line ? marker.span!.end.line - 1 : marker.span!.end.line;
                return `${file}:${marker.span!.start.line}${end > marker.span!.start.line ? `-${end}` : ""}`; }));
          if (marked.length) return marked;
        }
        const files = [...new Set((facts.ranges ?? []).map(({ file }) => file))];
        if (key.startsWith("proof:") || key.startsWith('["impact"') || files.length < 2) return [placeOf(key, after)].flatMap((one) => one ?? []);
        return files.flatMap((file) => {
          const keep = (facts.ranges ?? []).map((range) => range.file === file);
          const one = { ...after!, wording: JSON.stringify({ ...facts, ranges: (facts.ranges ?? []).filter((_, index) => keep[index]) }),
            ...(after!.locations ? { locations: after!.locations.filter((_, index) => keep[index]) } : {}) };
          return [placeOf(key, one)].flatMap((place) => place ?? []);
        });
      } catch { return [placeOf(key, after)].flatMap((one) => one ?? []); }
    };
    // Per intent, in the text the human is shown: the code its agreement also records.
    const placesBySlug = new Map<string, string[]>();
    for (const { key, after } of closing) {
      try {
        const facts = JSON.parse(after!.wording) as { slugs?: string[] };
        const places = placesOf(key, after);
        if (!places.length) continue;
        for (const slug of facts.slugs ?? []) placesBySlug.set(slug, [...new Set([...placesBySlug.get(slug) ?? [], ...places])].filter((one, _, all) => !all.some((other) => other !== one && other.startsWith(`${one}:`))));
      } catch { /* unnamed */ }
    }
    // What the places are: the marked code is agreed; helpers and tests are only recorded as they are today, so a
    // later edit to one opens review against this baseline. Said apart, or 100 places read as 100 agreed rules.
    // A helper two rules depend on is one helper, recorded once per rule: counted once.
    const helperEntries = closing.filter(({ key }) => key.startsWith('["impact"')).length;
    const helpers = new Set(closing.filter(({ key }) => key.startsWith('["impact"')).map(({ key }) => { const [, file, helper] = JSON.parse(key) as string[]; return `${file}\0${helper}`; })).size;
    // Proof tests one by one: a rule's entry holds all of them.
    const tests = closing.filter(({ key }) => key.startsWith("proof:")).reduce((sum, { after }) => {
      try { return sum + Math.max(1, ((JSON.parse(after!.wording) as { ranges?: unknown[] }).ranges ?? []).length); } catch { return sum + 1; }
    }, 0);
    // What the rest are: each rule's governed lines, the stages its flow runs, and each file's list of routines.
    const spans = closing.filter(({ key }) => key.startsWith("intent:")).length;
    const stages = closing.filter(({ key }) => key.startsWith("stage:")).length;
    const marked = closing.length - helperEntries - closing.filter(({ key }) => key.startsWith("proof:")).length;
    const markedText = [spans ? count(spans, "intent's governed lines", "intents' governed lines") : "", stages ? count(stages, "stage its flow runs", "stages their flows run") : "",
      marked - spans - stages > 0 ? count(marked - spans - stages, "routine list") : ""].filter(Boolean).join(", ");
    // What is recorded besides the wording, counted (each proof test, each helper once) and named below per rule.
    const listedApart = closing.length === baseline && (helpers || tests);
    const what = listedApart ? [marked ? markedText : "", helpers ? count(helpers, "helper") + " its code calls" : "", tests ? count(tests, "proof test") : ""].filter(Boolean).join(", ")
      : count(baseline, "code place");
    const effect = baseline ? `Agreeing also records ${what} as ${!listedApart && baseline === 1 ? "it is" : "they are"} now${closingSlugs.length ? ` (${closingSlugs.length > 6 ? `${closingSlugs.length} intents` : closingSlugs.map((slug) => `[${slug}]`).join(", ")}, listed below)` : ""}\n` +
      (retiredSlugs.length ? `It also retires the code items of ${retiredSlugs.map((slug) => `[${slug}]`).join(", ")}, gone from PAL; nothing is recorded for ${retiredSlugs.length === 1 ? "it" : "them"}.\n` : "") : "";
    // A reworded rule whose cases kept their text: the cases may still prove the old rule.
    const keptCases = prepared.changes.flatMap(({ key, before, after }) => {
      try {
        const [was, now] = [before, after].map((entry) => entry ? JSON.parse(reducedWording(entry.wording)) as { text?: string; cases?: unknown[] } : null);
        return was && now && was.text !== now.text && (now.cases ?? []).length && JSON.stringify(was.cases ?? []) === JSON.stringify(now.cases ?? [])
          ? [`[${(JSON.parse(key) as unknown[])[3]}]`] : [];
      } catch { return []; }
    });
    // A changed value still written elsewhere (a frontend maxlength, a README line): said before the human agrees,
    // since status, which also says it, may not run between capture and approve.
    const copies = approvalMapping ? oldValues(approvalMapping, prepared.changes) : [];
    const caution = (keptCases.length ? `Check first: ${keptCases.join(", ")} changed wording but kept the text of ${keptCases.length === 1 ? "its" : "their"} ?? cases; they may still prove the old intent.\n` : "")
      + copies.map((line) => `Check first: ${line}\n`).join("");
    // Code items the agent referred to the human: their questions go in the same message as the wording.
    const referred = await referredItems(inputs, options);
    const resolveAt = inputs.map(shellWord).join(" ");
    const asks = referred.length ? `\nAlso ask the human\n  (code items you referred; once they answer, close each as their answer says, kept or put back)\n` +
      // Items referred with one rationale (one question, several rows): the question once, its items beside it.
      [...referred.reduce((groups, item) => groups.set(item.rationale, [...groups.get(item.rationale) ?? [], item]), new Map<string, typeof referred>())]
        .map(([rationale, items]) => [`  ${items.map(({ id, slugs, at }) => `${slugs.map((slug) => `[${slug}]`).join(", ")}${at ? ` at ${at}` : ""} (${id})`).join("; ")}: ${rationale}`,
          ...items.flatMap(({ id }) => [`    Then (if they keep it as it is): pal-cli review resolve ${resolveAt} --select ${id} --disposition preserved`, `    Then (if it is put back): pal-cli review resolve ${resolveAt} --select ${id} --disposition fixed`])].join("\n")).join("\n") + "\n" : "";
    // An open change under these rules that only the human closes: recording the wording would agree it too.
    const agreedNow = [...new Set(prepared.changes.flatMap(({ key, after }) => { try { return after ? [(JSON.parse(key) as unknown[])[3] as string] : []; } catch { return []; } }))];
    const waiting = options.record ? [] : await humanCodeItems(agreedNow, options);
    const before = waiting.length ? `Wait: recording this wording would also agree ${waiting.length === 1 ? "a change" : "changes"} the human has not answered: ` +
      `${waiting.map(({ slug, what, at, id }) => `${what} under [${slug}]${at ? ` at ${at}` : ""} (${id})`).join("; ")}. ` +
      `Order: the human answers ${waiting.length === 1 ? "it" : "each"} first, then the wording is recorded. Their answer, recorded:\n` +
      waiting.flatMap(({ id }) => [`  Then (if they keep it as it is): pal-cli review resolve ${inputs.map(shellWord).join(" ")} --select ${id} --disposition preserved`,
        `  Then (if it is put back): pal-cli review resolve ${inputs.map(shellWord).join(" ")} --select ${id} --disposition fixed`]).join("\n") + "\n" : "";
    const helperSets = new Map<string, string>();
    const withPlaces = shown.map((change) => {
      const slug = (() => { try { return (JSON.parse(change.key) as unknown[])[3] as string; } catch { return ""; } })();
      const places = placesBySlug.get(slug);
      // The marked code is agreed with the wording; a helper it calls is only recorded as it is today.
      const own = places?.filter((place) => !place.startsWith("helper ")) ?? [];
      const helped = places?.filter((place) => place.startsWith("helper ")).map((place) => place.slice("helper ".length)) ?? [];
      const list = (items: string[]) => `${items.join(", ")}`;
      // The same helpers as an intent above (one routine holds both): named, not listed again.
      const signature = [...helped].sort().join("\n");
      const before = helped.length ? helperSets.get(signature) : undefined;
      if (helped.length && !before) helperSets.set(signature, slug);
      // Helpers are recorded, not agreed: a long list of their names is noise beside a two-line rule, so a count.
      const helperLine = before ? `\n  Records as they are today: the same ${count(helped.length, "helper")} as [${before}]` : helped.length > 3
        ? `\n  Records as they are today: ${count(helped.length, "helper")} its code calls (not for the human to agree; a later edit to one is reviewed)`
        : `\n  Records as they are today (a later edit is reviewed): helpers ${list(helped)}`;
      // A doubt written beside the rule goes to the human with its wording: agreeing it is their call, knowingly.
      const doubts = approvalMapping ? doubtLines(approvalMapping, slug, "  ") : [];
      // The rule's PAL file with its line, so the place is one copy away.
      const palLine = approvalMapping?.intents.intents.find((one) => one.slug === slug)?.intent.pos.line;
      const display = (quotedDisplay.get(change.key) ?? change.display).replace(/^(.* · )(\S+\.pal)$/m, (whole, head: string, file: string) => (palLine ? `${head}${file}:${palLine}` : whole));
      const shown = places?.length ? `${display}${own.length ? `\n  Also agrees its existing code: ${list(own)}` : ""}${helped.length ? helperLine : ""}` : display;
      return doubts.length ? `${shown}\n${doubts.join("\n")}` : shown;
    });
    // Doubts in the scope's code that sit beside no rule: the human hears of them in the same message, or never.
    const loose = (() => {
      if (!approvalMapping) return "";
      const paths = inputs.filter((input) => !input.startsWith("!")).map((input) => input.replace(/^\.\//, "").replace(/\/$/, ""));
      const files = [...approvalMapping.catalog.keys()].filter((file) => paths.some((path) => path === "." || file === path || file.startsWith(`${path}/`)));
      const found = unattachedDoubts(approvalMapping, files);
      // Why these go to the human here: a doubt beside an intent goes with that intent's wording; these have none.
      return found.length ? `\nAlso tell the human\n  ${found.length === 1 ? "This doubt sits" : `These ${found.length} doubts sit`} beside no intent, so no intent's wording carries ${found.length === 1 ? "it" : "them"} to the human: name ${found.length === 1 ? "it" : "them"} in the same message (a doubt beside an intent goes with that intent).\n${found.map(({ file, line, text }) => `  [doubt] ${noteWords(text)} at ${file}:${line}`).join("\n")}\n` : "";
    })();
    // --wording: the rules and their examples alone, numbered, for the message to the human (a large adoption's full
    // preview runs to hundreds of lines). Same review name: what it records is the same.
    if (options.wording && !options.record) {
      // Each line the human is asked about, with its state; the doubts noted beside the rule go with it.
      const rules = prepared.changes.flatMap((change) => {
        if (!change.after) return [];
        const [, file, , slug] = JSON.parse(change.key) as [unknown, string, unknown, string];
        const doubts = approvalMapping && typeof slug === "string" ? doubtLines(approvalMapping, slug, "     ") : [];
        const lines = stateLines(change.before, change.after, file, "     ", true);
        // An intent agreed before and unchanged is not to agree: only its new or changed cases are; the intent and its
        // agreed cases follow them, shown for context.
        if (!/\(agreed before, unchanged\)$/.test(lines[0]!)) return [{ lines, doubts }];
        const asked = lines.filter((line) => /^\s*Case.*\((?:new|changed|dropped): not agreed yet\b/.test(line));
        const known = lines.slice(2).filter((line) => !asked.includes(line));
        return [{ lines: [...asked, "     Already agreed, shown for context:", `       Intent ${lines[1]!.trimStart()}`, ...known.map((line) => `  ${line}`)], doubts }];
      });
      const removed = prepared.changes.filter((change) => !change.after).length;
      const at = inputs.map(shellWord).join(" ");
      return {
        command, base: null, fields: { reviewName: name, scope: prepared.scope, changes: shown, baseline, referred }, errors: [], warnings: [], stderr: [], exitCode: 0,
        text: [`approve: ${inputs.join(" ")} --wording`, "", "The wording for the human, each line with whether they agreed it.",
          `See (with each intent's name, file and what changed): pal-cli approve ${at}`, "",
          "To agree",
          ...rules.flatMap(({ lines, doubts }, index) => [`  ${index + 1}. ${lines[0]!.trimStart()}`, ...lines.slice(1), ...doubts]),
          ...(removed ? [`  ${count(removed, "intent")} removed; the full preview names ${removed === 1 ? "it" : "them"}: pal-cli approve ${at}`] : []),
          ...(loose ? [loose.trimEnd()] : []), ...(before ? ["", "Wait", ...before.trimEnd().split("\n").map((line) => `  ${line}`)] : []), "",
          "Next step",
          "  Show the human this wording, in one message.",
          `  Then (after the human agrees${before ? " and answers the change above" : ""}): pal-cli approve ${at} --record`].join("\n") + "\n",
      };
    }
    // The output grammar (cli/render.ts): the title, what agreeing also does, the rules to agree, what else to tell
    // the human, then the next step; each heading's lines indented under it.
    const indented = (text: string) => text.split("\n").map((line) => line ? `  ${line}` : line).join("\n");
    const preamble = `${effect}${reopens}${caution}${before}`;
    const extra = (text: string) => text ? `\n${text.trim().split("\n").map((line, index) => index === 0 ? line : line).join("\n")}\n` : "";
    const wording = `approve: ${inputs.join(" ")}${options.record ? " --record" : ""}\n${preamble ? `\nSummary\n${indented(preamble.trimEnd())}\n` : ""}\nTo agree\n${withPlaces.map(indented).join("\n\n")}\n${extra(asks)}${extra(loose)}`;
    // Wording the human wrote, edited or dictated is already theirs: preview and record in one step. PAL cannot know
    // who ran it, so the line says what was recorded, not whose words they are.
    if (options.record) {
      const recorded = await recordApproval(name, options);
      return { ...recorded, command, fields: { reviewName: name, scope: prepared.scope, changes: shown, baseline, recorded: recorded.fields },
        text: `${wording}\nRecorded\n${indented(`Recorded the wording above as agreed.\n${recorded.text}`.trimEnd())}\n` };
    }
    return {
      command, base: null, fields: { reviewName: name, scope: prepared.scope, changes: shown, baseline, referred },
      errors: [], warnings: [], stderr: [], exitCode: 0,
      text: `${wording}\nNext step\n` + (() => {
        const at = inputs.map(shellWord).join(" ");
        if (before) return `  Then (after the human answers about the change above): pal-cli approve ${at} --record\n`;
        // The three lines review prints for the human's items: theirs already, else ask, then record.
        const slugs = [...new Set(prepared.changes.flatMap(({ key }) => { try { return [(JSON.parse(key) as unknown[])[3] as string]; } catch { return []; } }))];
        const subject = agreedSubject(prepared.changes, slugs.length);
        // One --record, its two conditions said together (D13): after their yes, or now when they asked for it.
        return [`  See (the wording to show the human; ask once, in business terms): pal-cli approve ${at} --wording`,
          `  Run (after their yes, or now if the human's own request asked for ${subject}; if unsure, ask): pal-cli approve ${at} --record`,
          // Several rules in one preview: --record agrees all of them, so the stated one can be recorded by name.
          ...(slugs.length > 1 ? [`  Run (one intent alone; --record agrees all ${slugs.length} intents of this scope): pal-cli approve ${shellWord(`!${slugs[0]}`)} --record`] : []),
          "  How agreeing works: pal-cli docs workflow/feature"].join("\n") + "\n";
      })(),
    };
  } catch (error) {
    // Nothing to agree is a clean state, not a failure.
    if (error instanceof Error && error.message === "There are no intent changes to prepare.") {
      const referred = await referredItems(inputs, options);
      return {
        command, base: null, fields: { reviewName: null, changes: [], referred }, errors: [], warnings: [], stderr: [], exitCode: 0,
        // The finding first (the editor shows this line), then the next step on its own line.
        text: `Nothing to prepare: every intent in this scope is agreed as worded.\n  Code changed under an agreed intent is not listed here; an item there under Needs human decision is a question for the human, with nothing to record until they answer.\n  Next, the list: ${["pal-cli", "review", ...inputs.map(shellWord)].join(" ")}\n` + (referred.length ? `Still ask the human (code items you referred; once they answer, close each as their answer says):\n` +
          referred.map(({ id, slugs, at, rationale }) => [`  ${slugs.map((slug) => `[${slug}]`).join(", ")}${at ? ` at ${at}` : ""} (${id}): ${rationale}`,
            `    Then (if they keep it as it is): pal-cli review resolve ${inputs.map(shellWord).join(" ")} --select ${id} --disposition preserved`,
            `    Then (if it is put back): pal-cli review resolve ${inputs.map(shellWord).join(" ")} --select ${id} --disposition fixed`].join("\n")).join("\n") + "\n" : ""),
      };
    }
    return error instanceof ProjectionDiagnostics ? stopped(command, [], error.diagnostics) :
      stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}

export async function recordApproval(name: string, options: CommandOptions): Promise<CommandResult> {
  const command = "approve record";
  try {
    const prepared = readAgreementPreparation(options.root, name);
    const read = readApproval(savedTargets(prepared), { ...options, cwd: options.root }, true);
    const baseline = await recordAgreement(options.root, prepared, read, (view, changes, evidence, agreements) => adoptionBaseline(view.mapping, changes, evidence, agreements),
      (view, evidence) => recordSeeds(view.mapping, evidence));
    prunePreparations(options.root, decisionRevision(readProjectRecord(options.root).record.agreements), name);
    const state = await scopeState(savedTargets(prepared), options);
    return {
      command, base: null, fields: { recorded: prepared.keys, baseline }, errors: [], warnings: [], stderr: [], exitCode: 0,
      text: `Recorded agreement for ${prepared.keys.length} intent(s): ${(() => {
        // A whole adoption agreed at once: a few names and a count, not a paragraph of slugs (decisions . --all lists them).
        const slugs = [...new Set(prepared.keys.map((key) => `[${(JSON.parse(key) as unknown[])[3]}]`))];
        return slugs.length > 8 ? `${slugs.slice(0, 5).join(", ")} and ${slugs.length - 5} more; all of them: pal-cli decisions . --all` : `${slugs.join(", ")}.`;
      })()}\n${baseline ? `Recorded ${count(baseline, "code place")} as ${baseline === 1 ? "it is" : "they are"} now: a later edit there is reviewed.\n` : ""}` +
        (state.length ? state.join("\n") + "\n" : `Items this does not close (changed or removed code) stay open for you to check and resolve; the list: pal-cli review ${savedTargets(prepared).map(shellWord).join(" ")}\n`),
    };
  } catch (error) {
    return error instanceof ProjectionDiagnostics ? stopped(command, [], error.diagnostics) :
      stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}

/** What waits for the human's yes, as review names it: "this case" when only cases were added, else "this rule". */
function agreedSubject(changes: readonly DecisionChange[], rules: number): string {
  const casesOnly = changes.length > 0 && changes.every(({ before, after }) => {
    try {
      if (!before || !after) return false;
      const [was, now] = [before, after].map((entry) => JSON.parse(reducedWording(entry.wording)) as { text?: string; cases?: { name: string }[] });
      return was!.text === now!.text && (now!.cases ?? []).length > (was!.cases ?? []).length;
    } catch { return false; }
  });
  const cases = changes.reduce((sum, { before, after }) => {
    try {
      const names = (entry: typeof before) => new Set(((entry ? JSON.parse(reducedWording(entry.wording)) : {}) as { cases?: { name: string }[] }).cases?.map(({ name }) => name) ?? []);
      const was = names(before);
      return sum + [...names(after)].filter((name) => !was.has(name)).length;
    } catch { return sum; }
  }, 0);
  return casesOnly ? (cases === 1 ? "this case" : "these cases") : rules === 1 ? "this intent" : "these intents";
}

/** A rule whose words wait for the human's yes, for an example that names a real one; `null` when none waits. */
export async function openRule(options: CommandOptions): Promise<string | null> {
  try {
    const loaded = await loadMapping(options);
    if ("errors" in loaded) return null;
    const agreed = new Map(readProjectRecord(options.root).record.agreements.map(({ key, digest }) => [key, digest]));
    const open = decisionEntries(loaded.mapping).find(({ key, digest }) => agreed.get(key) !== digest);
    return open ? (JSON.parse(open.key) as unknown[])[3] as string : null;
  } catch { return null; }
}
