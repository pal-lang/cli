import { buildWorklist } from "../engine/worklist.js";
import { type CommandOptions, ProjectionDiagnostics } from "../cli/load.js";
import { changedRuleValues, closeOnVerify, portableProjection, portableReview, type VerifyClose } from "./portable-review.js";
import { unboundHandlers } from "./template-handlers.js";
import { conformanceReport } from "../cli/conformance-report.js";
import { type ReportGroup, reportLines } from "../cli/reporting.js";
import { waitingParts } from "./agreement.js";
import { caseProblem } from "../engine/targets.js";
import type { ReportOptions } from "../cli/reporting.js";
import { scanCoverage } from "../cli/coverage.js";
import { CODES } from "../model/codes.js";
import { loadConfig } from "../config/config.js";
import { type CommandResult, count, diagnosticLine, outputSection, isBlocking, REPRESENTATIVE, stopped } from "../cli/output.js";
import { runnerStartProblem, runSelectedProofs } from "../cli/verify.js";
import { checkMapping } from "../engine/check.js";
import { proofInputs, readProofResult, selectProofs } from "../engine/proof-results.js";
import { diagnosticTouches } from "../engine/targets.js";
import { workflowIntentSlugs } from "./decisions.js";
import { openItemsLine, reportAction } from "./worklist-report.js";
import { shellWord } from "../cli/reporting.js";
import { VERBATIM } from "../cli/render.js";
import { copiedTags, diagnosticBlock, secondCopy } from "../cli/diagnostic-block.js";
import { placeLines, placeSplits, type Split, testPlace } from "./test-place.js";
import { forYouLines, ruleLabel } from "./portable-review.js";

export interface VerifyOptions extends CommandOptions, ReportOptions {
  design?: boolean;
  requireCode?: boolean;
  /** Fail (exit 1) while any decision in scope is not agreed: proposed, reworded or removed. A gate for CI. */
  requireAgreed?: boolean;
  run?: boolean;
  code?: string;
  /** Called with one line before the proof tests start, so a long run is not silent (the CLI writes it to stderr). */
  progress?: (line: string) => void;
}

export async function verifyWorkflow(inputs: readonly string[], options: VerifyOptions): Promise<CommandResult> {
  const command = "verify";
  if (options.code !== undefined && !Object.hasOwn(CODES, options.code)) return stopped(command, [`Unknown diagnostic code ${options.code}.`]);
  // --design is the lighter check for PAL whose code does not exist yet; --run tests code that does.
  // Together they would report the design verdict for built code, so refuse rather than downgrade.
  if (options.run && options.design) {
    return stopped(command, ["--design checks draft PAL before code exists; --run tests built code against the complete check. Use verify --run once code exists, or verify --design without --run."]);
  }
  if (inputs.includes("changed")) {
    if (inputs.length !== 1 || options.run) {
      return stopped(command, ["Use changed alone to preview, then run an explicit stable test scope."]);
    }
    try {
      const changed = await portableProjection(inputs, options);
      if (!changed.slugs.length) {
        const { errors, warnings } = checkMapping(changed.mapping, !options.design);
        const missingCode = options.requireCode === true && scanCoverage(changed.mapping).missing;
        const blocking = errors.filter(({ code }) => isBlocking(code));
        if (blocking.length) return stopped(command, [], blocking);
        return {
          command, base: null, fields: { preview: true, tests: [], missing: [], proofComplete: false },
          errors, warnings, stderr: [],
          text: ["No tagged proof cases selected by changed.", ...errors.map(diagnosticLine), ...warnings.map(diagnosticLine), ""].join("\n"),
          exitCode: errors.length || missingCode ? 1 : 0,
        };
      }
      return verifyWorkflow(changed.slugs.map((slug) => `!${slug}`), options);
    } catch (error) {
      return error instanceof ProjectionDiagnostics ? stopped(command, [], error.diagnostics) :
        stopped(command, [error instanceof Error ? error.message : String(error)]);
    }
  }
  // No target means the workspace, as for status: the agent wants the whole change checked.
  if (options.run && !inputs.length) inputs = ["."];
  try {
    const configResult = options.run ? loadConfig(options.root) : null;
    if (configResult && (!configResult.config || configResult.diagnostics.length)) return stopped(command, [], configResult.diagnostics);
    const before = configResult ? proofInputs(options.root, configResult.config!.testRunners) : null;
    const explicitCases = new Set(inputs.filter((input) => input.startsWith("!") && input.includes("/")).map((input) => input.slice(1)));
    const scoped = inputs.map((input) => input.startsWith("!") ? input.split("/")[0]! : input);
    const projected = await portableProjection(scoped, options);
    const { mapping } = projected;
    const scope = projected.agreement.targets;
    const reporting = !options.run && (options.details || options.files || options.depth !== undefined || options.offset !== undefined || options.limit !== undefined)
      ? conformanceReport(mapping, { ...options, complete: !options.design, ...(scoped.length ? { target: scoped } : {}) })
      : null;
    if (reporting?.exitCode === 2) return reporting;
    const coverage = scanCoverage(mapping);
    // Each open decision at the level it waits (docs workflow/reading): a rule, or only a case of an agreed rule.
    const parts = waitingParts(mapping, options.root);
    const openSlugs = [...new Set(projected.agreement.changes.map(({ key }) => (JSON.parse(key) as unknown[])[3] as string))];
    // Intents whose words wait, and cases that wait under agreed words: counted apart (a case is never an intent).
    const openWords = openSlugs.filter((slug) => { const part = parts.get(slug); return !(part && !part.rule && part.cases.length); });
    const openCases = openSlugs.flatMap((slug) => { const part = parts.get(slug); return part && !part.rule && part.cases.length
      ? part.cases.map((name) => `[${slug}]/${name}${part.added?.includes(name) ? ", new" : ", reworded"}`) : []; });
    // Intents apart by commas; cases (each with its kind after a comma) apart by semicolons.
    const listOf = (items: readonly string[], gap = items.some((item) => item.includes(", ")) ? "; " : ", ") => items.length > 8 ? `${items.slice(0, 5).join(gap)} and ${items.length - 5} more` : items.join(gap);
    // "1 intent not agreed yet ([x]); 1 case not agreed yet ([y]/z, new)": the one phrase per state (G30).
    const agreementParts = [...(openWords.length ? [`${count(openWords.length, "intent")} not agreed yet (${listOf(openWords.map((slug) => `[${slug}]`))})`] : []),
      ...(openCases.length ? [`${count(openCases.length, "case")} not agreed yet (${listOf(openCases)})`] : [])];
    const openDecisions = agreementParts;
    const unagreed = options.requireAgreed ? openDecisions : [];
    // Without the flag the verdict ignores agreement: say so, so a gate on plain verify is not mistaken for one.
    const agreementNote = !options.requireAgreed && openDecisions.length
      ? [`Agreement: ${agreementParts.join("; ")}${openWords.length ? "" : "; every intent's words are agreed"} (plain verify does not check agreement; --require-agreed does)`] : [];
    const missingCode = (options.requireCode === true && coverage.missing) || unagreed.length > 0;
    const problems = [
      ...(options.requireCode === true && coverage.missing ? ["--require-code needs at least one scanned code file per registered source."] : []),
      ...(unagreed.length ? [`--require-agreed: ${unagreed.join("; ")}. With --require-agreed, verify fails while any intent or case in scope is not agreed (for a CI gate); without it, agreement is not checked. Show the human the wording: pal-cli approve ${(inputs.length ? inputs : ["."]).map(shellWord).join(" ")} --wording, then after their yes the same with --record.`] : []),
    ];
    // The same in the text, each command whole on its own line.
    const at = (inputs.length ? inputs : ["."]).map(shellWord).join(" ");
    const problemLines = [
      ...(options.requireCode === true && coverage.missing ? ["--require-code needs at least one scanned code file per registered source."] : []),
      // The first step first, then the one after it; each said once (the Summary does not repeat them).
      ...(unagreed.length ? [`--require-agreed: ${unagreed.join("; ")}: this check fails until the human agrees.`,
        `See (the wording to show the human): pal-cli approve ${at} --wording`, `Then (after their yes): pal-cli approve ${at} --record`] : []),
    ];
    const conformanceOk = (errors: readonly unknown[]) => !errors.length && !missingCode;
    const changedValues = [...new Set(projected.changes.filter((change) => change.before).flatMap((change) => changedRuleValues(mapping, change)))];
    const evidence = { mapping, scope, worklist: buildWorklist(mapping) };
    const runners = mapping.workspace.config!.testRunners;
    if (before !== null && (JSON.stringify(configResult!.config!.testRunners) !== JSON.stringify(runners) || proofInputs(options.root, runners) !== before)) {
      return stopped(command, ["Workspace inputs changed while selecting tests. Inspect the current changes and run again."]);
    }
    for (const name of explicitCases) if (!mapping.intents.intents.some(({ slug, cases }) => cases.some(({ name: id }) => name === `${slug}/${id}`))) {
      return stopped(command, [`!${name}: ${caseProblem(mapping, name.split("/")[0]!, name.slice(name.indexOf("/") + 1))}`]);
    }
    const conformance = checkMapping(mapping, !options.design);
    const inScope = (item: (typeof conformance.errors)[number]) => diagnosticInScope(mapping, scope, item);
    const errors = conformance.errors.filter(inScope);
    const blocking = errors.filter(({ code }) => isBlocking(code));
    if (blocking.length) return stopped(command, [], blocking);
    const warnings = conformance.warnings.filter(inScope);
    const diagnostics = [...errors, ...warnings];
    const listedDiagnostics = options.code === undefined ? diagnostics : diagnostics.filter(({ code }) => code === options.code);
    // A scoped verify speaks for its scope: its verdict, exit code and what it closes read only the scope's own findings
    // (diagnosticTouches). Map problems elsewhere in the workspace are counted on one line with the command that lists them.
    const shownDiagnostics = listedDiagnostics;
    const outsideDiagnostics = scope.workspace ? [] : conformance.errors.filter((item) => !inScope(item));
    const { explicitSlugs, governing, requested } = intentsInScope(projected, inputs, evidence.worklist);
    const { tests, missing } = plannedProofs(mapping, requested, inputs);
    const startable = options.run ? tests.filter((test) => runners[test.source] && !runnerStartProblem(options.root, runners[test.source]!)).length : 0;
    if (startable) options.progress?.(`Running ${startable} proof test${startable === 1 ? "" : "s"}…`);
    const selected = await runSelectedProofs(options.root, runners, tests, before);
    if ("problem" in selected) return stopped(command, [selected.problem]);
    // A runner that could not start: none of its tests ran. Said once (Summary, Next step), never per test.
    const notStarted = selected.notStarted;
    const unstartedWords = notStarted.map(({ source, problem, tests: n }) => `${n === 1 ? "the 1 proof test of" : `${notStarted.length > 1 ? "the" : "none of the"} ${n} proof tests of`} [test_runners.${source}] ${notStarted.length > 1 || n === 1 ? "did not run" : "ran"}: its command could not start, ${problem}`);
    let receiptInputs = before;
    let receiptProblem: string | null = null;
    if (receiptInputs === null && tests.length) {
      try { receiptInputs = proofInputs(options.root, runners); }
      catch (error) { receiptProblem = error instanceof Error ? error.message : String(error); }
    }
    const results = selected.results.map((test) => ({
      ...test,
      reasons: test.cases.map((name) => ({
        case: name,
        reason: explicitCases.has(name) || explicitSlugs.has(name.split("/")[0]!) ? "explicit" :
          governing.has(name.split("/")[0]!) ? "governing scope" : "affected by change",
      })),
      receipt: test.problem || receiptInputs === null ? null : readProofResult(options.root, test, receiptInputs),
    }));
    const proof = proofCounts(mapping, requested, results);
    const unproven = proof.unproven;
    const proofComplete = options.run === true && results.length > 0 && !missing.length && results.every(({ outcome }) => outcome === "passed");
    // The next step, as lines whose commands are whole and last (the JSON's `next` is the same in one sentence).
    // The next step: advice as a plain sentence, then each instruction a label and a whole command (docs
    // workflow/reading). The JSON's `next` is the same in one sentence.
    const again = `pal-cli verify ${at}${options.run || Object.keys(mapping.workspace.config!.testRunners).length ? " --run" : ""}`;
    const nextLines: string[] = !errors.length && unagreed.length && !(options.requireCode === true && coverage.missing) ? [`Bring the wording to the human: ${unagreed.join("; ")}.`, `See (the wording to show the human): pal-cli approve ${at} --wording`, `Then (after their yes): pal-cli approve ${at} --record`] :
      !conformanceOk(errors) ? ["Fix the findings above (one left by an edit still in progress clears when you finish it).", `Then: ${again}`] :
      options.design && !options.run && mapping.intents.intents.length === 0 ? ["No intent is written in PAL yet.", "Run (existing code, to start): pal-cli survey", "How (existing code): pal-cli docs workflow/adopt", "How (new code): pal-cli docs workflow/greenfield"] :
      options.design && !options.run ? ["The design holds. An intent the task states (new, or a change to an agreed one): build it, then verify and ask once at the end; an intent still open: ask first.", "How: pal-cli docs workflow/feature"] :
      !results.length ? ["No proof test covers this scope: choose application regression tests for the behavior this change affects, and name them in your report."] :
      // No runner for any planned test: --run cannot help, so say what can.
      !options.run && results.every((one) => /^Configure \[test_runners\./.test(one.reason ?? "")) ? ["Name these tests in your report as not run here.", "How (to run them): pal-cli docs test-runner"] :
      !options.run ? ["Select any application regression tests separately.", `Run (these proof tests): pal-cli verify ${at} --run`] :
      // Only tests whose runner could not start are left: the Next step's first lines say what to set up.
      notStarted.length && !missing.length && results.every((test) => test.outcome === "passed" || "notStarted" in test) ? [] :
      !proofComplete ? ["Look at each failed or missing proof test above, fix the code (or the test, if it is wrong), and run any application regression tests this change concerns.", `Then: pal-cli verify ${at} --run`] :
      ["Then report any application behavior outside these tests.", `See (what is left): ${reportAction("inspect", "review", ...(inputs.length ? inputs : ["."])).display}`];
    const runnerNext = notStarted.map(({ source }) => `Set up ${runners[source]?.command[0] ?? "the runner"}, which [test_runners.${source}] in pal.toml runs, or correct that command; then run pal-cli verify --run again.`).join(" ");
    const next = nextLines.map((line) => line.trim()).join(" ") || runnerNext;
    // The agent's own items close on this check: the map agrees and, where tests ran, they passed. Under a rule whose
    // proof test has no current pass (where a runner is set) they stay open. A CI gate (--require-agreed) only reads.
    const reviewScope = [...new Set(scoped.length ? scoped : ["."])];
    const runOk = !options.run || (!missing.length && results.every(({ outcome }) => outcome === "passed"));
    const closes = conformanceOk(errors) && runOk && !options.design && !options.requireAgreed;
    const closed = closes ? await closeOnVerify(reviewScope, options, options.run === true && results.length > 0) : null;
    const left = closed ? await portableReview("review", reviewScope, options) : null;
    const closeLines = closed && left?.exitCode === 0
      ? closeSummary(closed, left.fields as unknown as ReviewFields, reviewScope, { run: options.run === true, untested: !options.run && results.length > 0 && Object.keys(runners).length > 0,
        noRunner: results.some((one) => /^Configure \[test_runners\./.test(one.reason ?? "")) },
        (rule) => { const slug = rule.replace(/^\[|\]$/g, ""); return mapping.intents.intents.some((one) => one.slug === slug) ? ruleLabel(slug, projected.agreement.changes) : null; })
      : null;
    // A run that did not pass closes nothing: name the tests the agent's open items wait for, so "agrees with the
    // code" with items left open says why (an unrelated proof test of the scope that fails holds them too).
    const waitLines = !closed && conformanceOk(errors) && options.run && !runOk && !options.design && !options.requireAgreed
      ? await (async () => {
        const shown = await portableReview("review", reviewScope, { ...options, remember: false });
        const yours = shown.exitCode === 0 ? (shown.fields as unknown as ReviewFields).closable.filter(({ onAgreement }) => !onAgreement).length : 0;
        if (!yours) return [];
        const notPassed = results.filter((test) => test.outcome !== "passed" && !("notStarted" in test))
          .map((test) => `${testPlace(mapping, test.file, test.test)} ${test.outcome} (${test.cases.slice(0, 2).join(", ")}${test.cases.length > 2 ? ` and ${test.cases.length - 2} more` : ""})`);
        const holding = [...notPassed, ...missing.map((name) => `${name} has no proof test`)];
        if (!holding.length) return [`${count(yours, "open item")} of yours ${yours === 1 ? "stays" : "stay"} open until the proof tests of this scope run and pass.`];
        return [`${count(yours, "open item")} of yours ${yours === 1 ? "stays" : "stay"} open: nothing closes until every proof test of this scope passes, and ${holding.length === 1 ? "this one has" : "these have"} not:`,
          ...holding.slice(0, 3).map((line) => `  ${line}`), ...(holding.length > 3 ? [`  and ${holding.length - 3} more, under Proof test results above`] : [])];
      })()
      : [];
    // Map problems close nothing in the scope. When the agent's own items sit only in files those problems do not
    // touch (a malformed line in another file), name those files: a verify of them alone can close the items.
    // One review of the scope serves both readings below (map problems: what of yours sits apart; who has what).
    let reviewed: ReturnType<typeof portableReview> | null = null;
    const reviewOnce = () => (reviewed ??= portableReview("review", reviewScope, { ...options, remember: false }));
    const apart = !conformanceOk(errors) && errors.length && !missingCode && !options.design && !options.requireAgreed
      ? await (async () => {
        const shown = await reviewOnce();
        if (shown.exitCode !== 0) return [];
        const mine = (shown.fields as unknown as ReviewFields).closable.filter(({ onAgreement }) => !onAgreement);
        const files = [...new Set(mine.map(({ file }) => file))];
        if (!mine.length || files.some((file) => !file || errors.some((item) => diagnosticTouches(mapping, { kind: "path", path: file, dir: false }, item)))) return [];
        const again = ["pal-cli", "verify", ...(files as string[]).map(shellWord), ...(options.run ? ["--run"] : [])].join(" ");
        return [`${count(mine.length, "open item")} of yours ${mine.length === 1 ? "is" : "are"} in ${files.join(", ")}, which the findings above do not touch; to check ${mine.length === 1 ? "it" : "them"} on ${mine.length === 1 ? "its" : "their"} own: ${again}`];
      })()
      : [];
    // The command that shows every test, case and rule this view counts.
    const details = `pal-cli verify ${at} --details`;
    // With map problems: what is open for whom, from the review of the scope (the human's by rule, what waits on each).
    const owed = !conformanceOk(errors) && !(unagreed.length && !errors.length) ? await (async () => {
      // The CI gate reads only: the human's items are the wording it fails on, named without a second review.
      if (options.requireAgreed) {
        const slugs = openSlugs;
        return { yours: 0, human: slugs.length, rules: slugs.map((slug) => ruleLabel(slug, projected.agreement.changes)) };
      }
      const shown = await reviewOnce();
      if (shown.exitCode !== 0) return { yours: 0, human: 0, rules: [] as string[] };
      const fields = shown.fields as unknown as ReviewFields;
      const slugs = (fields.humanRules ?? []).map((rule) => rule.replace(/^\[|\]$/g, "")).filter((slug) => mapping.intents.intents.some((one) => one.slug === slug));
      return { yours: fields.closable.filter(({ onAgreement }) => !onAgreement).length, human: fields.waiting.human, rules: slugs.map((slug) => ruleLabel(slug, projected.agreement.changes)) };
    })() : { yours: 0, human: 0, rules: [] as string[] };
    const passed = results.filter(({ outcome }) => outcome === "passed").length;
    const listed = options.run ? results.filter((test) => test.outcome !== "passed" && !("notStarted" in test)) : results;
    // A preview of a narrow scope: tests that only rules in force over the whole source reach (bot filtering for a
    // share route) are counted, not listed; --details lists them.
    const paths = inputs.filter((input) => !input.startsWith("!")).map((input) => input.replace(/^\.\//, "").replace(/\/$/, ""));
    const markedHere = (slug: string) => mapping.intents.intents.find((intent) => intent.slug === slug)?.spans
      .some((span) => paths.some((path) => path === "." || span.file === path || span.file.startsWith(`${path}/`))) ?? false;
    const broadOnly = (test: (typeof results)[number]) => test.reasons.every(({ case: name, reason }) => reason === "governing scope" && !markedHere(name.split("/")[0]!));
    const folded = !options.run && !options.details && paths.length > 0 && !paths.includes(".") ? listed.filter(broadOnly) : [];
    // Tests that cannot run here (no runner for their source): the plan names those of rules whose code changed;
    // the rest are counted (--details lists them).
    const known = new Set(mapping.intents.intents.map(({ slug }) => slug));
    // A change names its rules in its key (wording) or in its code facts (`slugs`).
    const changedSlugs = new Set(projected.changes.flatMap(({ key, before, after }) => {
      const found: unknown[] = [];
      try { const parts = JSON.parse(key) as unknown; if (Array.isArray(parts)) found.push(...parts); } catch { /* not JSON */ }
      for (const side of [before, after]) {
        try { const facts = JSON.parse(side?.wording ?? "null") as { slugs?: unknown[] } | null; found.push(...(facts?.slugs ?? [])); } catch { /* plain wording */ }
      }
      return found.filter((part): part is string => typeof part === "string" && known.has(part));
    }));
    const pendingSlugs = new Set(projected.agreement.changes.map(({ key }) => (JSON.parse(key) as unknown[])[3] as string));
    const cannotRun = (test: (typeof results)[number]) => /^Configure \[test_runners\./.test(test.reason ?? "");
    const idle = !options.run && !options.details && !options.design
      ? listed.filter((test) => !folded.includes(test) && cannotRun(test) && !test.cases.some((name) => changedSlugs.has(name.split("/")[0]!))) : [];
    const shownTests = listed.filter((test) => !folded.includes(test) && !idle.includes(test));
    // Rules with no proof case, on a narrow scope: those marked here; source-wide ones marked elsewhere are counted.
    const narrow = !options.details && paths.length > 0 && !paths.includes(".");
    const unprovenHere = narrow ? unproven.filter(markedHere) : unproven;
    const unprovenElsewhere = unproven.length - unprovenHere.length;
    // Tests by their state, then by file: the state and the file said once per group (cli/render.ts).
    const stateOf = (shown: (typeof shownTests)[number]) => `${shown.outcome}${!options.run && shown.receipt && !(shown.receipt.outcome === "unverified" && shown.outcome === "unverified")
      // "unverified … last run unverified" says one thing twice: the last run only when it adds something.
      ? `, last run ${shown.receipt.outcome}${shown.receipt.outcome === "stale" && "was" in shown.receipt && shown.receipt.was !== "passed" ? ` (it ${shown.receipt.was}; files changed since)` : ""}` : ""}`;
    // Tests by their state: the state said once per group (cli/render.ts); each test by its whole id (file::test), the
    // form a runner takes.
    const planLines = (() => {
      const groups = new Map<string, typeof shownTests>();
      for (const shown of options.design && !options.run ? [] : shownTests) groups.set(stateOf(shown), [...(groups.get(stateOf(shown)) ?? []), shown]);
      let first = true;
      // One form for the plan's tests: when one name goes under its place, every name does.
      const split = Math.max(0, ...[...groups.values()].flat().map((shown) => placeSplits("    ", testPlace(mapping, shown.file, shown.test)))) as Split;
      return [...groups].flatMap(([state, tests]) => [`  ${state}: ${count(tests.length, "test")}`, ...tests.flatMap((shown) => {
        // The usual reason (a rule governing the scope) goes unsaid; only one that differs is named.
        // "affected by change" in JSON: an intent marked outside the scope that the scope reaches, by its own words.
        const why = (name: string, reason: string) => reason === "explicit" ? "named in the target" : reason !== "affected by change" ? reason
          : changedSlugs.has(name.split("/")[0]!) || pendingSlugs.has(name.split("/")[0]!) ? "its intent changed since it was last agreed or reviewed" : "its intent is marked outside this scope; its code calls code here";
        const cases = shown.reasons.map(({ case: name, reason }) => `${name}${reason === "governing scope" ? "" : ` (${why(name, reason)})`}`);
        // A test by its place and name (docs workflow/reading); the runner's own id only in the runner command.
        // What belongs to the test (its cases, why it failed, how it runs) sits two in from its name: under the
        // name's own line when the block puts names under their places.
        const sub = split ? "  " : "";
        const lines = [...placeLines("    ", testPlace(mapping, shown.file, shown.test), "", 0, split).map((line) => `${VERBATIM}${line}`), ...cases.map((name) => `${sub}      ${name}`),
          ...(shown.reason && !/^Configure \[test_runners\./.test(shown.reason) ? shown.reason.split("\n").map((line) => `${sub}      ${line}`) : []),
          // The runner command once, whole on its own line as it runs (never wrapped), its paths by the repository:
          // each test's own command only with --details; what the report placeholder is, once.
          ...("command" in shown && shown.command && (first || options.details) ? runnerLines(shown.command.filter((word): word is string => word !== undefined), shown.cwd ?? ".", options.root, first)
            .map((line) => line.startsWith(VERBATIM) ? `${VERBATIM}${sub}${line.slice(VERBATIM.length)}` : `${sub}${line}`) : [])];
        first = false;
        return lines;
      })]);
    })();
    // A view flag (--details, --files, --depth, --offset, --limit): the title names it, the findings once, then only
    // what the flag adds, then the next step.
    const viewFlags = [options.details ? "--details" : "", options.files ? "--files" : "", options.depth !== undefined ? `--depth ${options.depth}` : "",
      options.offset !== undefined ? `--offset ${options.offset}` : "", options.limit !== undefined ? `--limit ${options.limit}` : ""].filter(Boolean).join(" ");
    const viewed = reporting !== null && (reporting.exitCode as number) !== 2;
    const fileList = viewed && (options.files || options.depth !== undefined || options.offset !== undefined || options.limit !== undefined)
      ? reportLines([...(reporting!.jsonErrors ?? []), ...(reporting!.jsonWarnings ?? [])] as ReportGroup[], false) : [];
    const navigation = viewed ? (reporting!.fields as { navigation?: { next?: { cli: string } | null } }).navigation : undefined;
    const text = [
      `verify: ${inputs.join(", ") || "workspace"}${viewed && viewFlags ? ` ${viewFlags}` : ""}${options.requireAgreed ? " --require-agreed" : ""}${options.requireCode ? " --require-code" : ""}${options.design ? " --design" : ""}${options.run ? " --run" : ""}`,
      // A view flag only adds (G15): the summary is the plain view's; what the flag adds is said once, under the title.
      ...(options.details && !options.run ? ["", "--details adds each proof test's own runner command and every intent with no proof case, by name."] : []),
      "", "Summary",
      ...[`${options.design ? "Map (design check)" : "Map"}: ${conformanceOk(errors) ? "agrees with the code"
        : !errors.length && unagreed.length && !(options.requireCode === true && coverage.missing) ? `agrees with the code, but not agreed (--require-agreed): ${unagreed.join("; ")}` : "has problems (below)"}${changedValues.length ? `; a stated value changed (${changedValues[0]}): the human's` : ""}`,
      // Map problems elsewhere in the workspace: counted, not part of this verdict; the whole workspace's verify lists them.
      ...(outsideDiagnostics.length ? [`Elsewhere in the workspace: ${count(outsideDiagnostics.length, "map problem")} (${[...new Set(outsideDiagnostics.map(({ code }) => code))].join(", ")}), not part of this scope.`,
        "  See (them): pal-cli verify"] : []),
      ...([
      // What the tests are for: the rules with a proof case they prove, and the rules with none (one count per fact).
      // The intents of the scope in three groups that add up: with a proof case (and how many proof tests), with none,
      // and served by others (which need none of their own); a test is never counted as an intent.
      (() => {
        const { scoped, served, withCase, untagged } = proof;
        if (scoped.length === 1) {
          const [one] = scoped;
          return `Proof: [${one!.slug}] ${withCase.length ? (untagged ? "has a proof case, with no test tagged yet" : `has a proof case (${count(results.length, "proof test")})`) : served ? "is served by others: it needs no proof case of its own" : `has no proof case ${REPRESENTATIVE}; its marker is checked`}`;
        }
        const groups = [`${withCase.length} with a proof case (${count(proof.tests, "proof test")}${untagged ? `; ${untagged} of them with no test tagged yet` : ""})`,
          `${unproven.length} with no proof case${unproven.length ? ` ${REPRESENTATIVE}` : ""}`, ...(served ? [`${served} served by others (they need none)`] : [])];
        return `Proof: ${count(scoped.length, "intent")} in scope: ${groups.join(", ")}`;
      })() + `${options.run ? (() => {
        // Tests whose runner could not start did not run: not counted as not passed.
        const unstarted = notStarted.reduce((sum, { tests: n }) => sum + n, 0);
        const failed = results.length - passed - unstarted;
        return unstarted === results.length ? ` · ${unstartedWords.join("; ")}`
          : ` · ${passed} passed${failed ? ` · ${failed} not passed (below)` : ""}${unstarted ? ` · ${unstartedWords.join("; ")}` : ""}`;
      })() : ""}${(() => {
        // A source with no runner: said once here, not under each of its tests.
        const missing = [...new Set(results.flatMap((one) => /^Configure \[test_runners\.([^\]]+)\]\.$/.exec(one.reason ?? "")?.[1] ?? []))];
        return missing.length ? `, not run: no test runner for ${missing.map((alias) => `@${alias}`).join(", ")}; set one up: pal-cli docs test-runner` : "";
      })()}`,
      ...agreementNote,
      // A template event left on a name the script no longer has: the tests may still pass with a dead button.
      ...unboundHandlers(mapping, scope.workspace ? undefined : inputs.filter((input) => !input.startsWith("!")).map((input) => input.replace(/^\.\//, "")))
        .map(({ file, line, event, name }) => `Template handler ${file}:${line} ${event} calls ${name}, which nothing in its script names: fix it before closing.`),
      // The map passing is not the rule holding: a value the rule states changed in its code or tests.
      ...(() => {
        const values = [...new Set(projected.changes.flatMap((change) => changedRuleValues(mapping, change)))];
        return values.length ? [`Intent values: an edit changes a value the intent's wording states: ${values.slice(0, 3).join("; ")}; the map check does not cover it; the item is the human's.`] : [];
      })()]),
      ...(options.code === undefined ? [] : [`Diagnostics matching ${options.code}: ${shownDiagnostics.length} of ${diagnostics.length} (verdict covers the full scope)`]),
      // What this check closed of the agent's own items (the Next step says what is left).
      // What this check closed of the agent's own items: a count is said in the Next step; nothing closed, here.
      ...(options.design || closed?.closed ? [] : [closed?.open ? heldWords(closed, reviewScope, options.run === true) : closed ? "Nothing of yours was closed: none was open and ready to close in this scope."
        : options.requireAgreed ? "Nothing of yours was closed: with --require-agreed verify reads only and closes no item."
        : `Nothing of yours was closed: verify closes your items only when the map agrees${options.run ? " and the proof tests pass" : ""}.`]),
      // The gate's own verdict, always, then what the flag does, once.
      ...(options.requireAgreed ? (() => {
        const slugOf = ({ key }: { key: string }) => { try { return (JSON.parse(key) as unknown[])[3] as string; } catch { return key; } };
        const total = new Set([...projected.agreement.standing.map(slugOf), ...projected.agreement.changes.map(slugOf)]).size;
        // Intents and cases counted apart: an intent whose words are agreed is agreed, a case waiting under it is a case.
        const agreedWords = total - openWords.length;
        return [openSlugs.length ? `Agreement (--require-agreed): ${agreedWords} of ${count(total, "intent")}${total === 1 ? "'s" : "'"} words are agreed${openWords.length ? ` (${listOf(openWords.map((slug) => `[${slug}]`))} not yet)` : ""}${openCases.length ? `; ${count(openCases.length, "case")} ${openCases.length === 1 ? "is" : "are"} not agreed yet (${listOf(openCases)})` : ""}: this check fails.`
            : `Agreement (--require-agreed): all ${count(total, "intent")} in scope ${total === 1 ? "is" : "are"} agreed, with every case: this check passes.`,
          "  With --require-agreed, verify fails while any intent or case in scope is not agreed (for a CI gate); without it, agreement is not checked."];
      })() : []),
      // The scanned files are the whole workspace's, whatever the scope: said so on a narrower one.
      ...(scope.workspace ? coverage.lines : coverage.lines.map((line, index) => index === 0 && /^PAL maps /.test(line) ? `In the whole workspace, ${line}` : /^\d+ test files? scanned$/.test(line) ? `${line} in the whole workspace` : line)),
      ].map((line) => `  ${line}`),
      // One form for a diagnostic (status, verify and audit share it).
      ...outputSection("Diagnostics", [...problemLines.map((line) => `  ${line}`), ...diagnosticBlock(shownDiagnostics, "  ", copiedTags(mapping))]),
      // --files and the paging flags: the files the findings are in, by folder.
      ...outputSection("Files with findings", fileList.length ? fileList : viewed && options.files ? ["  --files adds nothing here: no finding in a file."] : []),
      ...([
      // A design check is about the PAL: its evidence gaps matter, the existing tests' plan does not (count above).
      ...outputSection(options.run ? "Proof test results" : "Proof test plan", planLines.concat(idle.length ? [`  … ${idle.length} ${shownTests.length ? "more " : ""}proof ${idle.length === 1 ? "test" : "tests"} of intents whose code did not change, not run here; every one: ${details}`] : [])),
      ...(shownTests.length > 1 && !options.details && "command" in shownTests[0]! ? [`  Each test runs the same way; every command: ${details}`] : []),
      ...(folded.length ? [`  … ${folded.length} more proof ${folded.length === 1 ? "test" : "tests"} of intents in force over this scope, not marked in it; every one: ${details}`] : []),
      // An intent with no proof case is a count, not a gap (proofs are representative); a written case with no test is one.
      ...outputSection("Proof coverage", [
        // A long list is the backlog, not this check: the first few and a count (--details names every one).
        ...(unprovenHere.length ? [`  No proof case: ${(unprovenHere.length > 6 && !options.details ? unprovenHere.slice(0, 5) : unprovenHere).map((slug) => `[${slug}]`).join(", ")}${unprovenHere.length > 6 && !options.details ? ` and ${unprovenHere.length - 5} more` : ""} ${REPRESENTATIVE}; ${unprovenHere.length === 1 ? "its marker is" : "their markers are"} checked.`,
          ...(unprovenHere.length > 6 && !options.details ? [`    every one: ${details}`] : []),
          // The list is openable (G29): one command takes any of them, the first filled in.
          `    See (${unprovenHere.length === 1 ? "it" : `one of them, [${unprovenHere[0]}] for example`}): pal-cli decisions ${shellWord(`!${unprovenHere[0]}`)}`,
          "    adding one: pal-cli docs writing/proofs"] : []),
        ...(unprovenElsewhere ? [`  … ${count(unprovenElsewhere, "more intent")} in force over this scope, not marked in it, ${unprovenElsewhere === 1 ? "has" : "have"} no proof case; every one: ${details}`] : []),
        ...(receiptProblem ? [`  Recorded test results unavailable: ${receiptProblem}`] : []),
        ...missing.map((name) => `  Unverified: ${name} has no proof test`),
      ])]),
      ...outputSection("Next step", [
        ...(navigation?.next ? [`More of the list: ${navigation.next.cli}`] : []),
        // A runner that could not start: first, since no proof test can pass until it does.
        ...notStarted.flatMap(({ source }) => [`For you: set up ${runners[source]?.command[0] ?? "the runner"}, which [test_runners.${source}] in pal.toml runs, or correct that command.`,
          `Then: ${["pal-cli", "verify", ...reviewScope.map(shellWord), "--run"].join(" ")}`]),
        // A narrow failing run: tests of other scopes may fail too (a helper reached through code with no marker).
        ...(options.run && !proofComplete && !(reviewScope.length === 1 && reviewScope[0] === ".")
          ? [`This run covered the proof tests of ${reviewScope.join(" ")} only: the change may break others too.`, "Run (all of them): pal-cli verify . --run"] : []),
        ...waitLines,
        ...apart,
        // Map problems: who has what to do (the repair each finding names), then the check.
        ...(closeLines?.lines ?? (waitLines.length > 1 ? [`Make the tests above pass (fix the code, or the test if it is wrong; a test of another intent here counts too).`, `Then: ${["pal-cli", "verify", ...reviewScope.map(shellWord), "--run"].join(" ")}`]
          : !conformanceOk(errors) && !(unagreed.length && !errors.length) ? forYouLines({ diagnostics: options.code === undefined ? errors : errors.filter(({ code }) => code === options.code), steps: [], yours: owed.yours, human: owed.human, humanRules: owed.rules, scope: inputs.length ? inputs : reviewScope, runner: Object.keys(runners).length > 0, copies: secondCopy(mapping) })
          : nextLines)),
      ].flatMap((line) => line.split("\n")).map((line) => line ? `  ${line}` : line)),
    ].join("\n").replace(/^\n+/, "") + "\n";
    return {
      command, base: null, fields: {
        ...reporting?.fields,
        scope: { ...(reporting?.fields.scope as object | undefined), requested: inputs, resolved: scope.targets.map(({ key }) => { try { return JSON.parse(key) as unknown; } catch { return key; } }) },
        conformance: { mode: options.design ? "design" : "complete", ok: conformanceOk(errors) },
        ...(outsideDiagnostics.length ? { elsewhere: { errors: outsideDiagnostics.length, codes: [...new Set(outsideDiagnostics.map(({ code }) => code))] } } : {}),
        ...(options.code === undefined ? {} : { diagnosticFilter: { code: options.code, matching: shownDiagnostics } }),
        intents: conformance.intents, preview: !options.run, tests: results, ...(notStarted.length ? { not_started: notStarted } : {}), missing, unproven, proofComplete, receiptProblem, ...(closed ? { closed } : {}), coverage: { ...coverage.fields, portable: true }, ...(problems.length ? { problems } : {}), next: closeLines?.next ?? next, ...(waitLines.length ? { waiting_on: results.filter(({ outcome }) => outcome !== "passed").map(({ file, test, outcome }) => ({ file, test, outcome })) } : {}),
      },
      ...(reporting?.jsonErrors ? { jsonErrors: reporting.jsonErrors } : {}),
      ...(reporting?.jsonWarnings ? { jsonWarnings: reporting.jsonWarnings } : {}),
      errors, warnings, stderr: [], text: reporting && !viewed ? reporting.text + text : text, exitCode: !conformanceOk(errors) || options.run && !proofComplete ? 1 : 0,
    };
  } catch (error) {
    return error instanceof ProjectionDiagnostics ? stopped(command, [], error.diagnostics) :
      stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}

interface ReviewFields {
  closable: { selectionId: string; root: string; file?: string; onAgreement?: boolean }[];
  waiting: { human: number; blocked: number };
  humanRules?: string[];
  proposedDecisions: { key: string; label?: string }[];
  valueChanges?: string[];
  movedValues?: string[];
  staleValues?: string[];
}

/**
 * Nothing closed while items of the agent's stay open in the scope (status counts them "for you"): what they need, in
 * one or two lines. Held by proof tests with no current pass: the intents whose tests, and the run that closes them.
 */
function heldWords(closed: VerifyClose, scope: readonly string[], ran: boolean): string {
  const items = `${count(closed.open, "item")} of yours ${closed.open === 1 ? "stays" : "stay"} open`;
  const slugs = closed.waitingOn ?? [];
  if (slugs.length && closed.held.every((reason) => reason.startsWith("their proof tests have no current pass"))) {
    const named = slugs.length > 3 ? `${slugs.slice(0, 2).map((slug) => `[${slug}]`).join(", ")} and ${slugs.length - 2} more` : slugs.map((slug) => `[${slug}]`).join(", ").replace(/, ([^,]*)$/, " and $1");
    return `Nothing of yours was closed: ${items} until the proof tests of ${named} pass${ran ? "" : " (plain verify runs none)"}.\n    Run (them; a pass closes ${closed.open === 1 ? "it" : "them"}): ${["pal-cli", "verify", ...scope.map(shellWord), "--run"].join(" ")}`;
  }
  return `Nothing of yours was closed: ${items}: ${closed.held[0] ?? "see what holds it: pal-cli review"}`;
}

/** What this check closed, what is left and for whom (the sentence status and review print), and the one next step. */
function closeSummary(closed: VerifyClose, fields: ReviewFields, scope: readonly string[], how: { run: boolean; untested: boolean; noRunner: boolean }, label: (rule: string) => string | null = (rule) => rule): { lines: string[]; next: string } {
  const at = scope.map(shellWord).join(" ");
  const human = fields.waiting.human;
  const yours = fields.closable.filter(({ onAgreement }) => !onAgreement).length;
  // The rules the human's items are on, each with what waits on it; a case is never counted as a rule.
  const rules = (fields.humanRules?.length ? fields.humanRules : [...new Set([...fields.proposedDecisions.map(({ key }) => { try { return `[${(JSON.parse(key) as unknown[])[3]}]`; } catch { return key; } }),
    ...(fields.valueChanges ?? []).map((slug) => `[${slug}]`)])]).flatMap((rule) => label(rule) ?? []);
  const wordings = fields.proposedDecisions.length > 0;
  const proposed = [...new Set(fields.proposedDecisions.flatMap(({ key }) => { try { return [`[${(JSON.parse(key) as unknown[])[3]}]`]; } catch { return []; } }))];
  const again = ["pal-cli", "verify", ...scope.map(shellWord), ...(how.run ? ["--run"] : [])].join(" ");
  const moved = fields.movedValues ?? [];
  const stale = fields.staleValues ?? [];
  // A value the rule states, moved or left behind by a reword: the fix is the agent's, before anything closes.
  // Each step a line whose command is whole and last; the JSON's `next` is the same in one sentence.
  const run = ["pal-cli", "verify", ...scope.map(shellWord), "--run"].join(" ");
  // Each step one line behind its label (docs workflow/reading); a command whole and last on it.
  const steps: string[] = stale.length ? [`Next: change the code to the reworded intent's value (${stale.slice(0, 2).join("; ")})`, `Then: ${again}`]
    : moved.length ? [`Next: put the intent's marker on ${moved.length === 1 ? "the line" : "each line"} a stated value moved to (${moved.slice(0, 3).join(", ")})`, `Then: ${again}`]
    // Held only for want of a run: the run is the step.
    : yours && closed.held.length && closed.held.every((reason) => reason.startsWith("their proof tests have no current pass"))
      ? [`Run (their proof tests; a pass closes ${yours === 1 ? "it" : "them"}): ${run}`]
    : yours && closed.held.length ? [`Next: fix what holds ${yours === 1 ? "it" : "them"}`, `Then: ${again}`]
    : yours ? [`See (what holds ${yours === 1 ? "it" : "them"}): pal-cli review ${at}`]
    // Several rules wait: --record on the scope would agree them all, the agent's own additions with the stated one.
    : human && wordings && proposed.length > 1
      ? [`Wait: ${proposed.length} intents wait for the human (${proposed.join(", ")})`,
        `Run (only the one the human asked for, alone; if unsure, ask them): pal-cli approve ${shellWord(`!${proposed[0]!.slice(1, -1)}`)} --record`,
        `See (the rest: the wording to show them; ask once, in business terms): pal-cli approve ${at} --wording`, "How (review works): pal-cli docs workflow/review"]
    // One --record, its two conditions in one label: after their yes, or now when their own request asked for it.
    : human && wordings ? [`See (the wording to show the human; ask once, in business terms): pal-cli approve ${at} --wording`,
      `Run (after their yes, or now if the human's own request asked for this; if unsure, ask): pal-cli approve ${at} --record`, "How (review works): pal-cli docs workflow/review"]
    : human ? [`See (the code ${human === 1 ? "item" : "items"} to ask the human about, in business terms): pal-cli review ${at}`, "How (review works): pal-cli docs workflow/review"]
    : how.untested ? [`Run (the proof tests, then report): ${run}`]
    : ["Report to the human, including any behavior outside these tests."];
  // The JSON's `next`: the same steps in one sentence, their labels left out.
  const next = steps.map((line) => line.replace(/^(?:Next|Then|Run|Wait|See|How)(?: \(([^)]*)\))?: /, (_, what?: string) => (what ? `${what}: ` : ""))).join("; ");
  return { next, lines: [
    ...(closed.closed ? [`Closed ${count(closed.closed, "open item")} of yours: the map agrees with the code${how.run ? " and the proof tests passed" : ""}.`] : []),
    ...(closed.notRun || how.noRunner ? ["Proof tests not run here: name them in your report."] : []),
    ...closed.held.map((reason) => `  still open: ${reason}`),
    openItemsLine({ human, yours, humanRules: rules, scope }),
    ...steps,
  ] };
}

/**
 * The runner command a test runs by, its paths by the repository, as the reader can copy and run it: the argument
 * that holds the report placeholder (and its flag, when that is a word of its own) is left out, and the line under
 * the first command says what --run adds.
 */
function runnerLines(command: readonly string[], cwd: string, root: string, first: boolean): string[] {
  const words = command.map((word) => word.split(`${root.replace(/\/+$/, "")}/`).join(""));
  const at = words.findIndex((word) => word.includes("<fresh report>"));
  const own = at >= 0 && words[at]!.includes("=") && !words[at]!.startsWith("<");
  const before = at > 0 && !own && /^-/.test(words[at - 1]!) ? at - 1 : at;
  const flag = at < 0 ? null : own ? words[at]!.slice(0, words[at]!.indexOf("=")) : before < at ? words[before]! : "a report argument";
  const shown = at < 0 ? words : [...words.slice(0, before), ...words.slice(at + 1)];
  // Each word as a shell takes it: a pattern with spaces is quoted, so the line can be copied and run.
  return [`      --run executes (in ${cwd}):`, `${VERBATIM}        ${shown.map(shellWord).join(" ")}`,
    ...(first && flag ? [`      (--run adds ${flag} with a new temporary file each time)`] : [])];
}

/** What a projection of the scope is: the targets and the intents its changes name (`portableProjection`). */
type Projected = Awaited<ReturnType<typeof portableProjection>>;

/**
 * Whether a finding is the scope's own, the findings a scoped verify's verdict reads (`diagnosticTouches`); the rest
 * of the workspace's are counted apart ("Elsewhere in the workspace").
 */
export function diagnosticInScope(mapping: Projected["mapping"], scope: Projected["agreement"]["targets"], item: Parameters<typeof diagnosticTouches>[2]): boolean {
  return scope.workspace || scope.targets.some(({ target }) => diagnosticTouches(mapping, target, item));
}

/**
 * The intents a verify of `inputs` speaks for, those its Proof line counts: the intents and cases named, when only those
 * are given; else every intent governing the scope and every one its projection names.
 */
export function intentsInScope(projected: Projected, inputs: readonly string[], worklist = buildWorklist(projected.mapping)): { explicitSlugs: Set<string>; governing: Set<string>; requested: Set<string> } {
  const explicitCases = inputs.filter((input) => input.startsWith("!") && input.includes("/")).map((input) => input.slice(1));
  const explicitSlugs = new Set(inputs.filter((input) => input.startsWith("!") && !input.includes("/")).map((input) => input.slice(1)));
  // Only intents and cases named: run exactly those, not every intent that governs the same code.
  const onlyNamed = inputs.length > 0 && inputs.every((input) => input.startsWith("!"));
  const governing = onlyNamed ? new Set<string>() : new Set(workflowIntentSlugs({ mapping: projected.mapping, scope: projected.agreement.targets, worklist }));
  const requested = onlyNamed ? new Set([...explicitSlugs, ...explicitCases.map((name) => name.split("/")[0]!)])
    : new Set([...governing, ...projected.slugs]);
  return { explicitSlugs, governing, requested };
}

/**
 * The counts of verify's Proof line, for the intents in scope: those with a proof case (and how many of them no test is
 * tagged to yet), those served by others (they need none of their own), those with no proof case (by slug), and the
 * proof tests found for them. `survey --view health` prints the same counts.
 */
export function proofCounts(mapping: Projected["mapping"], requested: ReadonlySet<string>, tests: readonly { cases: readonly string[] }[]) {
  const scoped = mapping.intents.intents.filter(({ slug }) => requested.has(slug));
  const served = scoped.filter(({ cases, intent, under }) => !cases.length && !intent.prove && under.length).length;
  const withCase = scoped.filter(({ cases, intent }) => cases.length || intent.prove);
  const tested = new Set(tests.flatMap(({ cases }) => cases.map((name) => name.split("/")[0]!)));
  const untagged = withCase.filter(({ slug }) => !tested.has(slug)).length;
  const unproven = [...new Set(scoped.filter(({ cases, intent, under }) => !cases.length && !intent.prove && !under.length).map(({ slug }) => slug))].sort();
  return { scoped, served, withCase, untagged, unproven, tests: tests.length };
}

/**
 * The proof tests a verify of the intents in scope plans, each with the cases it proves (a case named narrows its
 * intent to that case), and the cases no test is tagged to.
 */
export function plannedProofs(mapping: Projected["mapping"], requested: ReadonlySet<string>, inputs: readonly string[]) {
  const explicitCases = new Set(inputs.filter((input) => input.startsWith("!") && input.includes("/")).map((input) => input.slice(1)));
  const explicitSlugs = new Set(inputs.filter((input) => input.startsWith("!") && !input.includes("/")).map((input) => input.slice(1)));
  const narrowed = new Set([...explicitCases].map((name) => name.split("/")[0]!).filter((slug) => !explicitSlugs.has(slug)));
  const keepCase = (name: string) => !narrowed.has(name.split("/")[0]!) || explicitCases.has(name);
  const selections = selectProofs(mapping, [], new Set([...requested, ...explicitCases]));
  return { tests: selections.tests.map((test) => ({ ...test, cases: test.cases.filter(keepCase) })).filter(({ cases }) => cases.length), missing: selections.missing.filter(keepCase) };
}
