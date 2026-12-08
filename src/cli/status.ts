/**
 * `pal-cli status [<target>] [--base <ref>]`: the worklist against
 * the base ref, filtered by an optional target. Exits `0` unless it cannot
 * compute (`2`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { impactsByIntent } from "../engine/impact-view.js";
import { impactLines } from "./impact-view.js";
import { loadBase, type Base } from "../engine/base.js";
import { fileOfSymbol } from "../engine/ids.js";
import type { Mapping } from "../engine/mapping.js";
import { scanCoverage } from "./coverage.js";
import { statusOf, type StatusResult } from "../engine/status.js";
import { refSide } from "../engine/ref-graph.js";
import { resolveRefSymbol } from "../engine/targets.js";
import { type PalChange, type WorkItem } from "../engine/worklist.js";
import { auditTargets } from "./review-scope.js";
import { type CommandOptions, loadMapping } from "./load.js";
import { detailView, diagnosticGroups, groupReport, reportCommand, reportLines, reportNavigation, navigationLines, reportPath, reportProblem, reportRoot, type ReportOptions } from "./reporting.js";
import { type CommandResult, count, stopped } from "./output.js";
import { execFileSync } from "node:child_process";
import { repoFile } from "../engine/ids.js";
import { copiedTags, diagnosticBlock, secondCopy } from "./diagnostic-block.js";
import { forYouLines } from "../workflows/portable-review.js";
import { shellWord } from "./reporting.js";
import { RECORD_NAME } from "../workflows/record-lines.js";
import { placeLines, placeSplits, type Split, testPlace } from "../workflows/test-place.js";
import { repoLocations, VERBATIM, WIDTH } from "./render.js";
import { waitingParts, waitingWords } from "../workflows/agreement.js";

export interface ImpactReportOptions {
  byIntent?: boolean;
  impactOffset?: number;
}

export type StatusOptions = ReportOptions & ImpactReportOptions & { base?: string };

export async function audit(target: string | readonly string[] | undefined, options: CommandOptions & StatusOptions & { base: string }): Promise<CommandResult> {
  const readOnly = { ...options, installedOnly: true, readOnly: true };
  const base = await loadBase(options.root, { ...readOnly, ref: options.base });
  if (!base.commit) return stopped("audit", [`Cannot resolve Git audit base ${JSON.stringify(options.base)} to a commit (a branch, a tag or a commit of this repository).\n  Run (the latest commits, to pick one): git log --oneline -10`], base.diagnostics);
  const baselineErrors = base.mapping?.diagnostics.filter(({ code }) => /^E0\d\d$/.test(code)) ?? [];
  if (baselineErrors.length) return stopped("audit", [`Could not map Git audit base ${JSON.stringify(options.base)}.`], baselineErrors);
  const loaded = await loadMapping(readOnly);
  if ("errors" in loaded) return stopped("audit", [], loaded.errors);
  return auditReport(loaded.mapping, base, target, options);
}

/** Each audit kind in plain words (docs workflow/audit lists them). */
export const AUDIT_KINDS: Record<string, string> = {
  span_changed: "A marked line changed", dependency_impact: "A value an intent's code reads changed", anchor_orphaned: "An anchor lost its stage",
  stage_pending: "A flow stage is not in the code yet", unresolved: "A stage names nothing in the code", decl_missing: "A PAL declaration has no code",
  module_missing: "A PAL file has no code file", signature_mismatch: "A routine's parameters differ from PAL", members_mismatch: "A member PAL names is missing",
  value_mismatch: "A value differs from PAL", surface_exceeded: "Code outside what PAL declares", intent_unplaced: "An intent has no marker in the code",
  marker_stale: "A marker's words differ from PAL", proof_missing: "A case has no proof test",
  changed: "An intent's words or a declaration changed in PAL",
};

/** An audit item's place: its code lines, else its PAL line. */
function itemPlace(mapping: Mapping, item: WorkItem): string {
  return item.code?.file ? `${repoFile(mapping, item.code.file)}${item.code.range ? span(item.code.range) : ""}` : item.pal ? `${item.pal.file}:${item.pal.line ?? 1}` : "";
}

/** A flow stage by its code's symbol (`app/x.py::name`), else as PAL writes it, without a bare leading `::`. */
function stageName(item: WorkItem): string {
  return item.stage?.target?.id ?? item.stage?.text.replace(/^::/, "") ?? "";
}

/**
 * What an audit item is about, the same in every view (G22), as its parts: a flow stage by its symbol; a marked
 * line's role; a changed value's symbol, then its intents; else the intents it names. Empty when it names none.
 */
function itemSubject(item: WorkItem, mapping?: Mapping): string[] {
  if (item.stage) return [`stage ${stageName(item)}`];
  // The words --details uses for the same item: a marked line's role, a changed value's symbol and its intents.
  if (mapping && item.kind === "span_changed" && item.intent) return [changedWhat(mapping, item)];
  if (item.kind === "dependency_impact" && item.impacts?.length) {
    const slugs = [...new Set(item.impacts.map(({ slug }) => slug))];
    return [...(item.code?.symbol ? [item.code.symbol] : []), `potentially affected ${slugs.length === 1 ? "intent" : "intents"}: ${slugs.map((slug) => `[${slug}]`).join(", ")}`];
  }
  const slugs = [...new Set([...(item.impacts ?? []).map(({ slug }) => slug), ...(item.intent ? [item.intent.slug] : []), ...(item.impacts?.length || item.intent ? [] : item.governing_intents.slice(-1))])];
  return slugs.length ? [`${slugs.length === 1 ? "intent" : "intents"} ${slugs.map((slug) => `[${slug}]`).join(", ")}`] : [];
}

/**
 * A row: its place, then what it is about. When the two do not fit one line, the place stands alone and each part of
 * the subject goes on its own line two columns in (wrapping two more), so no slug is left alone far to the right.
 */
function placedRow(lead: string, place: string, parts: readonly string[], gap = "  "): string[] {
  const one = `${lead}${place}${parts.length ? `${gap}${parts.join(" · ")}` : ""}`;
  if (!parts.length || repoLocations(one).length <= WIDTH) return [one];
  return [`${lead}${place}`, ...parts.map((part) => `${lead}  ${part}`)];
}

/** The status of a mapping against its base, as `status` reports it; the language server's `pal/status` too. */
function auditReport(mapping: Mapping, base: Base, target: string | readonly string[] | undefined, options: CommandOptions & StatusOptions): CommandResult {
  const name = "audit";
  const problem = reportProblem(options);
  if (problem) return stopped(name, [problem]);
  const impactOffset = options.impactOffset ?? 0;
  if (options.impactOffset !== undefined && (!options.byIntent || !Number.isSafeInteger(impactOffset) || impactOffset < 0)) {
    return stopped(name, ["--impact-offset requires --by-intent and a nonnegative whole number."]);
  }
  const baseErrors = base.diagnostics.filter((item) => item.code === "E005");
  if (baseErrors.length) return stopped(name, [], baseErrors);
  const inputs = typeof target === "string" ? [target] : target;
  if (inputs?.length === 0) return stopped(name, ["Give at least one target or omit the scope."]);
  const batch = (inputs?.length ?? 0) > 1;
  const targets = inputs ? auditTargets(mapping, base.mapping, inputs, options) : null;
  // A Git ref given as a target: the base belongs in --base.
  const ref = inputs?.find((input) => /^(HEAD([~^]\d*)*|origin\/\S+|main|master|[0-9a-f]{7,40})$/.test(input) && !mapping.catalog.has(input));
  if (targets && "problem" in targets) return stopped(name, [ref ? `${targets.problem} ${ref} looks like a Git ref: give it as --base ${ref}.` : targets.problem]);
  const first = targets?.[0];
  const resolved = batch ? null : first ?? null;
  const result = statusOf(mapping, base.mapping, targets);
  result.warnings.unshift(...base.diagnostics);
  result.summary.warnings = result.warnings.length;
  const { errors, warnings, ...fields } = result;
  const detail = batch ? targets!.every((target) => detailView(target, options)) : detailView(resolved, options);
  if (detail) {
    fields.implement = fields.implement.map((item) => withRefs(mapping, item));
    fields.review = fields.review.map((item) => withRefs(mapping, item));
  }
  const command = reportCommand(name, options, batch ? inputs : undefined);
  const root = reportRoot(mapping, resolved);
  const workGroups = (items: WorkItem[]) => groupReport(items, (item) => item.kind,
    (item) => reportPath(mapping, resolved?.kind === "pal" ? item.pal?.file ?? item.code?.file : item.code?.file ?? item.pal?.file, resolved), root, options, command);
  const implement = detail ? [] : workGroups(result.implement);
  const review = detail ? [] : workGroups(result.review);
  if (review.length) {
    const slugs = new Map<string, Set<string>>();
    for (const item of result.review) for (const { slug } of item.impacts ?? []) {
      let group = slugs.get(item.kind);
      if (!group) slugs.set(item.kind, group = new Set());
      group.add(slug);
    }
    for (const group of review) {
      const total = slugs.get(group.kind)?.size;
      if (total) group.message = `${count(total, "potentially affected intent")}`;
    }
  }
  const changes = detail ? [] : groupReport(result.pal_changes, () => "changed", (item) => reportPath(mapping, item.pal.file, resolved), root, options, command);
  const errorGroups = detail ? [] : diagnosticGroups(mapping, errors, resolved, options, command);
  const warningGroups = detail ? [] : diagnosticGroups(mapping, warnings, resolved, options, command);
  const requested = batch ? inputs! : inputs?.[0] ?? ".";
  const scope = typeof requested === "string" ? { target: requested } : { targets: requested };
  const scopeText = typeof requested === "string" ? requested : requested.join(", ");
  const navigation = detail ? null : reportNavigation(
    [...implement, ...review, ...changes, ...errorGroups, ...warningGroups], command, batch ? inputs : inputs?.[0]);
  const groups = options.byIntent ? impactsByIntent(result.review) : null;
  const impactPage = groups ? {
    total: groups.length, offset: impactOffset, limit: 10, items: groups.slice(impactOffset, impactOffset + 10),
    next_offset: impactOffset + 10 < groups.length ? impactOffset + 10 : null,
  } : null;
  const displayedReview = impactPage ? result.review.filter((item) => item.kind !== "dependency_impact").map(({ impacts, ...item }) => item) : result.review;
  // The title, then what changed since the base and what that leaves, then each kind of finding; errors in one form
  // with status and verify (docs workflow/reading); the next step a whole command with a relative path.
  const shortCommit = base.commit ? base.commit.slice(0, 7) : null;
  const against = `${base.ref}${shortCommit && shortCommit !== base.ref ? ` (${shortCommit})` : ""}`;
  // The flags asked for, in the title; one that adds nothing here says so, so the same text twice is not a puzzle.
  const flagged = [options.details ? "--details" : "", options.files ? "--files" : "", options.byIntent ? "--by-intent" : ""].filter(Boolean);
  const nothingToList = !result.summary.implement && !result.summary.review;
  // Why the exit is 0 with errors: audit lists and never fails; verify is the check that fails on them.
  const presentAtBase = (() => { const known = base.mapping ? new Set(base.mapping.diagnostics.map((one) => `${one.code}\0${one.file}\0${one.message}`)) : null; return !!known && errors.length > 0 && errors.every((one) => known.has(`${one.code}\0${one.file}\0${one.message}`)); })();
  const lines = [`audit: ${scopeText}${flagged.length ? ` ${flagged.join(" ")}` : ""} against ${against}`, "", "Summary", ...changedSince(mapping, base).map((line) => `  ${line}`),
    `  To implement: ${result.summary.implement} · For the human to review: ${result.summary.review} · Errors: ${result.summary.errors}${errors.length ? ` (${presentAtBase ? `already present at ${base.ref}; ` : ""}audit lists ${errors.length === 1 ? "it" : "them"} and exits 0, verify exits 1 on ${errors.length === 1 ? "it" : "them"})` : ""}`,
    ...(nothingToList ? ["  No intent's words or cases and no marked line changed, so there is nothing to implement or review."] : []),
    ...(nothingToList ? flagged.filter((flag) => flag !== "--by-intent").map((flag) => `  ${flag} adds nothing here: no item to implement or review.`) : [])];
  const coverageAt = lines.length;
  if (detail) {
    const body = statusText(mapping, base, { ...result, review: displayedReview }, impactPage !== null).split("\n").slice(1);
    lines.push(...body.filter((line, index) => !(index === body.length - 1 && line === "")));
  } else if (options.files || options.depth !== undefined || options.offset !== undefined || options.limit !== undefined) {
    // --files and the paging flags: the same items grouped by file, each file by its repository path.
    const byFile = (items: readonly { code?: { file: string } | null | undefined; pal?: { file: string } | null | undefined; kind: string }[]) => {
      const files = new Map<string, string[]>();
      for (const item of items) {
        const file = item.code?.file ? repoFile(mapping, item.code.file) : item.pal ? item.pal.file : "the workspace";
        files.set(file, [...(files.get(file) ?? []), item.kind]);
      }
      // Each kind in plain words, as the plain view heads it (its code is in JSON).
      const said = (kind: string) => { const words = AUDIT_KINDS[kind]; return words ? words.replace(/^(A|An) /, "").replace(/^./, (c) => c.toLowerCase()) : kind.replace(/_/g, " "); };
      return [...files].map(([file, kinds]) => `  ${file}  ${[...new Set(kinds)].map((kind) => { const n = kinds.filter((one) => one === kind).length; return `${n} ${n === 1 ? "item" : "items"}: ${said(kind)}`; }).join("; ")}`);
    };
    // --files only adds: under each file's count, each item with its line and its intents, as the plain view gives them.
    const withItems = (items: readonly WorkItem[]) => {
      const rows = byFile(items);
      const fileOf = (item: WorkItem) => item.code?.file ? repoFile(mapping, item.code.file) : item.pal ? item.pal.file : "the workspace";
      return rows.flatMap((row) => {
        const file = row.trim().split("  ")[0]!;
        const here = items.filter((item) => fileOf(item) === file);
        // The file's row names its kind when it has one: its items do not say it again.
        const oneKind = new Set(here.map(({ kind }) => kind)).size === 1;
        return [row, ...here.flatMap((item) => placedRow("    ", itemPlace(mapping, item), [...(oneKind ? [] : [AUDIT_KINDS[item.kind] ?? item.kind.replace(/_/g, " ")]), ...itemSubject(item, mapping)]))];
      });
    };
    const changeRows = () => {
      const rows = byFile(result.pal_changes.map((change) => ({ ...change, kind: "changed" })));
      return rows.flatMap((row) => {
        const file = row.trim().split("  ")[0]!;
        return [row, ...result.pal_changes.filter((change) => change.pal.file === file).map((change) => {
          const { first, slugs } = palChangeAt(mapping, change);
          return [...placedRow("    ", `${change.pal.file}:${first ?? change.pal.line ?? 1}`, [...(slugs.length ? [`${slugs.length === 1 ? "intent" : "intents"} ${slugs.map((slug) => `[${slug}]`).join(", ")}`] : [])]),
            ...palChangeLines(mapping, base, change, "      ")];
        }).flat()];
      });
    };
    const listed = [...(result.implement.length ? ["", "To implement, by file", ...withItems(result.implement)] : []), ...(displayedReview.length ? ["", "For the human to review, by file", ...withItems(displayedReview)] : []),
      ...(result.pal_changes.length ? ["", "PAL changes, by file", ...changeRows()] : [])];
    // Nothing to list: the summary has said so for --files already.
    lines.push(...(listed.length ? listed : nothingToList ? [] : ["", "--files adds nothing here: no item to implement or review."]));
  } else {
    // Each kind in plain words (its code is in JSON), then each item by its place and intents (docs workflow/audit).
    const kinds = (items: readonly WorkItem[]) => {
      const out: string[] = [];
      for (const kind of [...new Set(items.map((item) => item.kind))]) {
        const group = items.filter((item) => item.kind === kind);
        out.push(`  ${AUDIT_KINDS[kind] ?? kind.replace(/_/g, " ")}`);
        for (const item of group.slice(0, 20)) {
          out.push(...placedRow("    ", itemPlace(mapping, item), itemSubject(item, mapping)));
        }
        if (group.length > 20) out.push(`    … ${group.length - 20} more.`, `    List: pal-cli audit --base ${shellWord(base.ref)} --details`);
      }
      return out;
    };
    if (result.implement.length) lines.push("", "To implement", ...kinds(result.implement));
    if (displayedReview.length) lines.push("", "For the human to review", ...kinds(displayedReview));
    if (result.pal_changes.length) lines.push("", "PAL changes", `  ${AUDIT_KINDS.changed}`,
      ...result.pal_changes.map((change) => {
        const name = change.pal.decl.includes("::") ? change.pal.decl.slice(change.pal.decl.indexOf("::") + 2) : "";
        // The first changed line and the intents whose own lines changed, as --details prints them.
        const { first, slugs: own } = palChangeAt(mapping, change);
        const slugs = own.map((slug) => `[${slug}]`);
        // The subject as one part: the declaration and its intents read together.
        return [...placedRow("    ", `${change.pal.file}:${first ?? change.pal.line ?? 1}`, [[name, slugs.length ? `${slugs.length === 1 ? "intent" : "intents"} ${slugs.join(", ")}` : ""].filter(Boolean).join(" · ")].filter(Boolean)),
          ...palChangeLines(mapping, base, change, "      ")];
      }).flat());
    if (result.implement.length || displayedReview.length || result.pal_changes.length) lines.push(`  List (each item in full): pal-cli audit --base ${shellWord(base.ref)}${inputs?.length ? ` ${inputs.map(shellWord).join(" ")}` : ""} --details`);
    if (warningGroups.length) lines.push("", "Warnings", ...reportLines(warningGroups));
  }
  if (errors.length && detail) {
    // --details keeps what the plain view says of them (a view flag only adds).
    const baseErrors = base.mapping ? new Set(base.mapping.diagnostics.map((one) => `${one.code}\0${one.file}\0${one.message}`)) : null;
    const old = baseErrors ? errors.filter((one) => baseErrors.has(`${one.code}\0${one.file}\0${one.message}`)) : [];
    if (baseErrors && old.length === errors.length) lines.push(`  ${errors.length === 1 ? "This one was" : `These ${errors.length} were`} already present at ${against}.`);
  }
  if (errors.length && !detail) {
    // At most twenty in full; a larger set by folder, as before.
    // --files: the errors by file too, each file's block under its path.
    const byFile = () => [...new Set(errors.map(({ file }) => (file ? repoFile(mapping, file) : "the workspace")))].flatMap((file) => {
      const here = errors.filter((one) => (one.file ? repoFile(mapping, one.file) : "the workspace") === file);
      return [`  ${file}  ${count(here.length, "error")}`, ...diagnosticBlock(here, "    ", copiedTags(mapping))];
    });
    lines.push("", options.files && errors.length <= 20 ? "Errors, by file" : "Errors", ...(errors.length <= 20 ? (options.files ? byFile() : diagnosticBlock(errors, "  ", copiedTags(mapping))) : reportLines(errorGroups)));
    const baseErrors = base.mapping ? new Set(base.mapping.diagnostics.map((one) => `${one.code}\0${one.file}\0${one.message}`)) : null;
    if (baseErrors && errors.length <= 20) {
      const old = errors.filter((one) => baseErrors.has(`${one.code}\0${one.file}\0${one.message}`));
      if (old.length === errors.length) lines.push(`  ${errors.length === 1 ? "This one was" : `These ${errors.length} were`} already present at ${against}.`);
      else if (old.length) lines.push(`  ${old.length} of these ${old.length === 1 ? "was" : "were"} already present at ${against}; the other ${errors.length - old.length} ${errors.length - old.length === 1 ? "is" : "are"} new since.`);
      else lines.push(`  ${errors.length === 1 ? "It is" : "All are"} new since ${against}.`);
    }
  }
  // One next step: the first file with a finding, in full.
  const firstFile = [...errors.map(({ file }) => file), ...result.implement.map((item) => item.code?.file ?? item.pal?.file), ...result.review.map((item) => item.code?.file ?? item.pal?.file)].find(Boolean);
  const nextFile = firstFile ? repoFile(mapping, firstFile) : null;
  // Next step last, after every section (the rules affected indirectly included).
  const summaryOf = `pal-cli audit --base ${shellWord(base.ref)}${inputs?.length ? ` ${inputs.map(shellWord).join(" ")}` : ""}`;
  // Who has what, with the command that shows it (G13): the human's items, then the agent's work and errors.
  const pad = " ".repeat("  For the human: ".length);
  const errorFile = errors.map(({ file }) => file).find(Boolean);
  const oldAll = (() => { const known = base.mapping ? new Set(base.mapping.diagnostics.map((one) => `${one.code}\0${one.file}\0${one.message}`)) : null; return !!known && errors.length > 0 && errors.every((one) => known.has(`${one.code}\0${one.file}\0${one.message}`)); })();
  // The repair each error names, as status gives it (delete a misspelt second tag, fix a name), then the check.
  const runner = Object.keys(mapping.workspace.config?.testRunners ?? {}).length > 0;
  const repairs = errors.length ? forYouLines({ diagnostics: errors.map((one) => ({ code: one.code, message: one.message, file: one.file ? repoFile(mapping, one.file) : null, line: one.line })),
    steps: [], yours: 0, human: 0, humanRules: [], scope: inputs?.length ? inputs : ["."], runner, copies: secondCopy(mapping) }).filter((line) => !line.startsWith("For the human")) : [];
  const youPad = " ".repeat("  For you: ".length);
  const whose = [
    ...(result.summary.review ? [`  For the human: ${count(result.summary.review, "item")} to review${detail ? " (listed above, under For the human to review)" : ""}`,
      ...(detail ? [`${pad}See (what still waits for the human's agreement in PAL's record): pal-cli review ${(inputs?.length ? inputs : ["."]).map(shellWord).join(" ")}`]
        : [`${pad}See: pal-cli audit --base ${shellWord(base.ref)}${inputs?.length ? ` ${inputs.map(shellWord).join(" ")}` : ""} --details`])] : []),
    ...(result.summary.implement ? [`  For you: ${count(result.summary.implement, "item")} to implement`,
      ...(detail ? [] : [`${youPad}See: pal-cli audit --base ${shellWord(base.ref)} ${shellWord(nextFile ?? ".")} --details`])] : []),
    ...(errors.length ? [`  ${result.summary.implement ? " ".repeat("For you: ".length) : "For you: "}${count(errors.length, "error")}${oldAll ? ` already present at ${against}` : ""}; ${repairs[0]?.replace(/^For you: /, "") ?? "listed above"}`,
      ...repairs.slice(1).map((line) => `  ${line.trimStart().length === line.length ? line : `${" ".repeat("For you: ".length)}${line.trimStart()}`}`)] : []),
  ];
  void errorFile;
  const next = whose.length ? ["", "Next step", ...whose, "  More (commands and flags): pal-cli docs workflow/cli"]
    : navigation || detail ? ["", "Next step", "  More (commands and flags): pal-cli docs workflow/cli"] : [];
  void summaryOf; void nothingToList;
  if (!detail && !errors.length && !result.summary.implement && !result.summary.review && !changes.length && !warningGroups.length && !impactPage) lines.push("", "Nothing to do");
  let text = `${lines.join("\n")}\n`;
  if (impactPage) {
    const lines = impactPage.total ? [`INDIRECT IMPACT BY INTENT · ${count(impactPage.total, "intent")}`, ...impactLines(impactPage.items, { place: (file, test) => testPlace(mapping, file, test), unproven: (slug) => { const one = mapping.intents.intents.find((intent) => intent.slug === slug); return !!one && !one.cases.length && !one.intent.prove && !one.under.length; } })]
      : ["--by-intent adds nothing here: no intent is affected through the code it calls."];
    if (impactPage.next_offset !== null) lines.push(`Next impact page: pal-cli audit --base ${shellWord(base.ref)}${inputs?.length ? ` ${inputs.map(shellWord).join(" ")}` : ""} --by-intent --impact-offset ${impactPage.next_offset}`);
    text = `${text.trimEnd()}\n\n${lines.join("\n")}\n`;
  }
  if (result.impact_limited) {
    const named = result.impact_limited_at ?? [];
    const list = named.length ? `: ${named.slice(0, 5).join(", ")}${named.length > 5 ? ` and ${named.length - 5} more` : ""} (more callers than it follows)` : "";
    text = text.trimEnd() + `\n\nDependency impact search reached a limit for ${count(result.impact_limited, "changed symbol")} in the workspace${list}.\n${named.length ? `  Every caller of one: pal-cli refs ${shellWord(named[0]!)} --up 30\n` : ""}`;
  }
  if (next.length) text = `${text.trimEnd()}\n${next.join("\n")}\n`;
  const coverage = scanCoverage(mapping);
  if (coverage.fields.code_files === 0) text = text.replace(/\nNothing to do\n/, "\n");
  // The coverage lines in the summary, after the counts.
  const all = text.split("\n");
  all.splice(coverageAt, 0, ...coverage.lines.map((line) => `  ${line}`));
  text = all.join("\n");
  return {
    command: name,
    base: { ref: base.ref, commit: base.commit },
    fields: { ...fields, coverage: coverage.fields, ...(base.mapping === null ? { impact_baseline: "unavailable" } : {}), ...(impactPage ? { impact_by_intent: impactPage } : {}), view: detail ? "detail" : "summary", scope, ...(detail ? {} : { implement, review, pal_changes: changes, navigation }) },
    ...(detail ? {} : { jsonErrors: errorGroups, jsonWarnings: warningGroups }),
    errors,
    warnings,
    text,
    stderr: [],
    exitCode: 0,
  };
}


/**
 * "Changed since 2a7afb2: 10 files (9 PAL record files, AGENTS.md)": the files Git has changed (and the untracked ones),
 * by the kinds PAL knows, each named when five or fewer.
 */
function changedSince(mapping: Mapping, base: Base): string[] {
  if (!base.commit) return [];
  const git = (args: string[]) => { try { return execFileSync("git", args, { cwd: mapping.workspace.root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean); } catch { return null; } };
  const changed = git(["diff", "--name-only", base.commit]);
  const added = git(["ls-files", "--others", "--exclude-standard"]);
  if (changed === null) return [];
  const files = [...new Set([...changed, ...(added ?? [])])].sort();
  if (!files.length) return [`Changed since ${base.ref}: nothing`];
  // One kind a line, each file named (several of a kind: one a line under it); more than twenty of a kind are
  // counted, and the command that lists every one follows.
  const kinds: [string, string[]][] = [["code PAL maps", []], ["code PAL does not map", []], ["tests", []], ["PAL files (.pal)", []],
    ["PAL record files (the agreement record)", []], ["other files", []]];
  for (const file of files) {
    const known = mapping.catalog.get(file);
    const kind = file.endsWith(`/${RECORD_NAME}`) || file === RECORD_NAME || file.endsWith("pal-record.json") ? 4 : file.endsWith(".pal") ? 3 : known?.test ? 2
      : known ? (mapping.index.coveringPal.has(file) ? 0 : 1) : 5;
    kinds[kind]![1].push(file);
  }
  const NAMED = 20;
  const used = kinds.filter(([, list]) => list.length);
  // The short labels line up their files; a long one is followed by one space.
  const width = Math.max(0, ...used.map(([label, list]) => (list.length === 1 && label.length < 18 ? label.length + 1 : 0)));
  const rows = used.flatMap(([label, list]) => list.length > NAMED ? [`  ${label}: ${list.length} files`]
    : list.length === 1 ? [`  ${`${label}:`.padEnd(width)} ${list[0]}`] : [`  ${label}:`, ...list.map((file) => `    ${file}`)]);
  const counted = used.some(([, list]) => list.length > NAMED);
  // The working tree against the base: uncommitted and untracked files are in the count (Git's diff of the base).
  const at = base.commit.slice(0, 7) !== base.ref ? `${base.ref} (${base.commit.slice(0, 7)})` : base.ref;
  const included = "uncommitted and untracked files included";
  return [`Changed since ${at}, ${included}: ${count(files.length, "file")}`, ...rows,
    ...(counted ? [`  Run (every changed file): git diff --name-only ${base.commit.slice(0, 7)}; git ls-files --others --exclude-standard`] : [])];
}

/** The header, then the IMPLEMENT, REVIEW, PAL CHANGES, ERRORS and WARNINGS sections that have entries. */
function statusText(mapping: Mapping, base: Base, result: StatusResult, hasImpactPage = false): string {
  const out = [statusHeader(base, result)];
  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push("", title, ...lines);
  };
  // The same headings as the plain view (one name per section).
  section("To implement", result.implement.flatMap((item) => itemLines(mapping, item)));
  section("For the human to review", result.review.flatMap((item) => itemLines(mapping, item)));
  const changeRows = result.pal_changes.map((change) => [changeLine(mapping, change), ...palChangeLines(mapping, base, change, "    ")].join("\n"));
  // Only when a rule or case line itself changed: a renamed routine line changes no wording.
  const wordingChanged = result.pal_changes.some((change) => change.pal_diff.split("\n").some((line) => /^[+-](?![+-])\s*(!!|\?\?)/.test(line)));
  // Only the intents whose words or cases are not agreed yet are named as waiting (the others are agreed already).
  const waiting = waitingParts(mapping, mapping.workspace.root);
  const changedSlugs = [...new Set(result.pal_changes.flatMap((change) => palChangeAt(mapping, change).slugs))];
  const open = changedSlugs.filter((slug) => waiting.has(slug));
  section("PAL changes", [...changeRows, ...(wordingChanged && open.length
    ? [`  Not agreed yet: ${open.map((slug) => `[${slug}] (${waitingWords(waiting.get(slug))})`).join(", ")}; verify --require-agreed fails until the human agrees.`,
      "  See (what is not agreed yet): pal-cli review ."] : [])]);
  section("Errors", diagnosticBlock(result.errors, "  ", copiedTags(mapping)));
  section("Warnings", diagnosticBlock(result.warnings, "  "));
  if (out.length === 1 && !hasImpactPage) out.push("", "Nothing to do");
  return `${out.join("\n")}\n`;
}

function statusHeader(base: Base, result: StatusResult): string {
  const at = base.commit ? `base ${base.ref} (${base.commit.slice(0, 7)})` : base.diagnostics.some((item) => item.code === "W001") ? "base none (not a git repository)" : `base ${base.ref} (no commit)`;
  const counts = `implement ${result.summary.implement} · review ${result.summary.review} · errors ${result.summary.errors}`;
  return `${at.padEnd(52)}   ${counts}`;
}

/** Enrich selected detail rows only; review snapshots and summary groups use the original worklist. */
export function withRefs(mapping: Mapping, item: WorkItem): WorkItem {
  const id = item.kind === "stage_pending" || item.kind === "span_changed"
    ? item.stage?.target?.id
    : item.kind === "signature_mismatch" || item.kind === "members_mismatch" ? item.code?.symbol : null;
  if (!id) return item;
  const target = resolveRefSymbol(mapping, id);
  if ("problem" in target) return item;
  return { ...item, refs: refSide(mapping, { file: target.path, id: target.symbol.id }, "up", Infinity) };
}

/**
 * One item as a block, laid out as review lays its items out: what happened in plain words (the code stays in JSON),
 * then where and what, each fact and the Next step two columns in, each proof test as its `path:line` with its name
 * on the next line when the two do not fit one.
 */
export function itemLines(mapping: Mapping, item: WorkItem, passing: ReadonlySet<string> = new Set()): string[] {
  const needsRun = ({ file, test }: { file: string; test: string }) => !passing.has(JSON.stringify([file, test]));
  const code = item.code ? `${item.code.file}${span(item.code.range)}` : null;
  const review = item.kind === "anchor_orphaned" || item.kind === "span_changed" || item.kind === "dependency_impact";
  const where = review || !item.pal ? (code ?? "") : `${item.pal.file}:${item.pal.line ?? "?"}`;
  const what = item.kind === "span_changed" ? changedWhat(mapping, item) : item.kind === "dependency_impact" ? item.code?.symbol ?? "" : review ? `anchor ${item.accept_id?.slice(item.accept_id.lastIndexOf("&") + 1)}` : item.pal ? declName(item.pal.decl) : "";
  const I = "    ";
  const tests = (list: readonly { file: string; test: string }[], indent: string) => {
    // One form for the block: when one name goes under its place, every name does.
    const split = Math.max(0, ...list.map(({ file, test }) => placeSplits(indent, testPlace(mapping, file, test)))) as Split;
    return list.flatMap(({ file, test }) => placeLines(indent, testPlace(mapping, file, test), "", 0, split).map((line) => `${VERBATIM}${line}`));
  };
  const row = `${I}${[where, what].filter(Boolean).join("   ")}`;
  // Where and what on one row; two locations too long for one go one under the other.
  const placed = row.length <= WIDTH || !where || !what ? [row] : [`${I}${where}`, `${I}  ${what}`];
  const lines = [`  ${AUDIT_KINDS[item.kind] ?? item.kind.replace(/_/g, " ")}`, ...placed];
  const detail = item.kind === "span_changed" || item.kind === "dependency_impact" ? null : detailOf(item, code, review);
  if (detail) lines.push(`${I}${detail}`);
  // The stage's code, unless it is the place already named above (then only its signature is new).
  const target = item.stage?.target;
  const targetPlace = target ? `${fileOfSymbol(mapping, target.id) ? repoFile(mapping, fileOfSymbol(mapping, target.id)!) : target.id}${span(target.range)}` : "";
  if (target && (!item.code || targetPlace !== `${repoFile(mapping, item.code.file)}${span(item.code.range)}`)) lines.push(`${I}target ${targetPlace}   ${target.signature}`);
  if (item.impacts?.length) {
    lines.push(`${I}potentially affected intents (${item.impacts.length}):`);
    for (const { slug, path, proof_tests: allTests } of item.impacts) {
      const proof_tests = allTests.filter(needsRun);
      const chain = path.map(({ caller, file, line }) => `${caller} (${file}:${line})`);
      if (item.code?.symbol) chain.push(item.code.symbol);
      lines.push(`${I}  [${slug}] via ${chain.join(" -> ")}`);
      if (proof_tests.length) lines.push(`${I}    proof tests:`, ...tests(proof_tests, `${I}      `));
    }
    if (item.kind === "span_changed") lines.push(...impactSteps(item.impacts, needsRun, I));
  }
  // What to do, as a sentence; the command that does it on its own labelled line (docs workflow/reading).
  if (item.proof_tests?.length) {
    const pending = item.proof_tests.filter(needsRun);
    const head = item.action.slice(0, Math.max(0, item.action.indexOf(RUN))).replace(/\.$/, "");
    if (pending.length) lines.push(`${I}${head} by running its proof ${pending.length === 1 ? "test" : "tests"}:`, ...tests(pending, `${I}  `),
      ...(item.intent ? [`${I}For you (before the human looks): pal-cli verify ${shellWord(`!${item.intent.slug}`)} --run`] : []));
    else lines.push(`${I}${head}: its proof tests have passed since the change.`);
  } else if (item.kind === "dependency_impact" && item.impacts) {
    lines.push(...impactSteps(item.impacts, needsRun, I));
  } else {
    lines.push(`${I}${item.action.replace(/^[a-z]/, (letter) => letter.toUpperCase())}`);
    // A stage to confirm: where its PAL and its code are read together.
    if (item.stage && item.code?.range) lines.push(`${I}See (its PAL and code): pal-cli context ${repoFile(mapping, item.code.file)}:${item.code.range[0]}`);
  }
  return lines;
}

/** After the call paths above: what to confirm, as a sentence, then the one command that runs those proof tests. */
function impactSteps(impacts: NonNullable<WorkItem["impacts"]>, needsRun: (test: { file: string; test: string }) => boolean, I: string): string[] {
  const tested = [...new Set(impacts.filter(({ proof_tests }) => proof_tests.some(needsRun)).map(({ slug }) => slug))];
  return tested.length
    ? [`${I}Read each call path above and confirm each affected intent still holds by running its proof tests.`, `${I}For you (before the human looks): pal-cli verify ${tested.map((slug) => shellWord(`!${slug}`)).join(" ")} --run`]
    : [`${I}Read each call path above and confirm each affected intent still holds (none has a proof test left to run).`];
}

/** How a proven intent's `span_changed` action lists its tests. */
const RUN = "; run proof tests: ";

/** `enforcement point of [slug]` when the changed span is a marker's, `governed span of [slug]` when derived; `stage <text>` for a stage. */
function changedWhat(mapping: Mapping, item: WorkItem): string {
  if (item.stage) return `stage ${stageName(item)}`;
  const slug = item.intent?.slug ?? "";
  const range = item.code?.range;
  const intent = mapping.intents.intents.find((candidate) => candidate.slug === slug);
  const marked = range && intent?.spans.some((candidate) => candidate.from === "marker" && candidate.start === range[0] && candidate.end === range[1]);
  return `${marked ? "enforcement point" : "governed span"} of [${slug}]`;
}

function detailOf(item: WorkItem, code: string | null, review: boolean): string | null {
  const reason = item.reason ? item.reason.replace(/_/g, " ") : item.kind === "unresolved" ? "unresolved" : null;
  if (item.stage && reason) return `'${item.stage.text}' ${reason}${code ? ` in ${code}` : ""}`;
  const parts = [
    item.intent ? `[${item.intent.slug}] ${item.intent.state}` : null,
    item.proof_case ? `case ${item.proof_case.id}${item.proof_case.written ? "" : " (agent case)"}` : null,
    !review && code ? `in ${code}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function changeLine(mapping: Mapping, change: PalChange): string {
  const name = declName(change.pal.decl);
  const { first, slugs } = palChangeAt(mapping, change);
  const at = change.pal.line === null ? "" : `:${first ?? change.pal.line}`;
  return placedRow("  ", `${change.pal.file}${at}`, [`${name}${slugs.length ? ` · ${slugs.length === 1 ? "intent" : "intents"} ${slugs.map((slug) => `[${slug}]`).join(", ")}` : ""}${change.pal.line === null ? " (removed)" : ""}`], "   ").join("\n");
}

/**
 * Where a PAL change is, read from its diff: the first line that changed (a removed line counts at the line now in its
 * place), and the intents whose own lines changed (the `!!` line, its words, its `^^` and `??` lines), not every intent
 * of the routine. The default view and --details print the same place and intents.
 */
export function palChangeAt(mapping: Mapping, change: PalChange): { first: number | null; slugs: string[] } {
  const changed: number[] = [];
  let line = 0;
  for (const row of change.pal_diff.split("\n")) {
    const hunk = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (!line || row.startsWith("+++") || row.startsWith("---")) continue;
    if (row.startsWith("+")) { changed.push(line); line++; }
    else if (row.startsWith("-")) changed.push(line);
    else if (!row.startsWith("\\")) line++;
  }
  let text: string[] = [];
  try { text = readFileSync(join(mapping.workspace.root, change.pal.file), "utf8").split("\n"); } catch { /* removed file */ }
  const indent = (row: string) => row.length - row.trimStart().length;
  // A changed line is an intent's when it is its `!!` line or sits deeper than it (its text, its ?? cases).
  const owning = (line: number) => {
    for (let at = line - 1; at >= 0; at--) {
      const row = text[at] ?? "";
      const head = /^\s*!!\s*\[([^\]]+)\]/.exec(row);
      if (head) return text.slice(at + 1, line).every((next) => !next.trim() || indent(next) > indent(row)) ? head[1] : undefined;
    }
    return undefined;
  };
  const slugs = [...new Set(changed.map((at) => owning(at)).filter((slug): slug is string => !!slug))];
  return { first: changed.length ? Math.min(...changed) : null, slugs };
}

/**
 * What a PAL change changed, read from the intents at the base and now (their words, their cases, what they serve),
 * then the changed PAL lines themselves: `+ 47  ?? [x]` for a line now there, `-` for one gone.
 */
function palChangeLines(mapping: Mapping, base: Base, change: PalChange, indent: string): string[] {
  const { slugs } = palChangeAt(mapping, change);
  const then = new Map((base.mapping?.intents.intents ?? []).map((one) => [one.slug, one]));
  const what = slugs.flatMap((slug) => {
    const now = mapping.intents.intents.find((one) => one.slug === slug);
    const was = then.get(slug);
    if (!now) return [`[${slug}] was removed`];
    if (!was) return [`[${slug}] is new`];
    const cases = (one: typeof now) => new Map(one.intent.cases.map(({ name, text }) => [name, text.replace(/\s+/g, " ").trim()]));
    const [a, b] = [cases(was), cases(now)];
    const added = [...b.keys()].filter((name) => !a.has(name));
    const dropped = [...a.keys()].filter((name) => !b.has(name));
    const reworded = [...b.keys()].filter((name) => a.has(name) && a.get(name) !== b.get(name));
    const list = (names: string[]) => names.map((name) => `[${name}]`).join(", ");
    const parts = [...(was.intent.text.replace(/\s+/g, " ").trim() !== now.intent.text.replace(/\s+/g, " ").trim() ? ["the words changed"] : []),
      ...(added.length ? [`${added.length === 1 ? "a case was" : "cases were"} added: ${list(added)}`] : []),
      ...(dropped.length ? [`${dropped.length === 1 ? "a case was" : "cases were"} dropped: ${list(dropped)}`] : []),
      ...(reworded.length ? [`${reworded.length === 1 ? "a case's words" : "cases' words"} changed: ${list(reworded)}`] : []),
      ...(JSON.stringify(was.reasons) !== JSON.stringify(now.reasons) ? ["what it serves changed"] : [])];
    return parts.length ? [`[${slug}]: ${parts.join("; ")}`] : [];
  });
  const shown: string[] = [];
  let line = 0;
  for (const row of change.pal_diff.split("\n")) {
    const hunk = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (row.startsWith("+++") || row.startsWith("---")) continue;
    if (row.startsWith("+")) shown.push(`${VERBATIM}${indent}  + ${String(line++).padEnd(5)}${row.slice(1)}`);
    else if (row.startsWith("-")) shown.push(`${VERBATIM}${indent}  - ${"".padEnd(5)}${row.slice(1)}`);
  }
  return [...(what.length ? [`${indent}What changed: ${what.join("; ")}`] : []), ...(shown.length ? [`${indent}The changed PAL lines (+ now, - before):`, ...shown] : [])];
}

/** A declaration id's qualified name; `top level` for a PAL file's own lines. */
function declName(decl: string): string {
  const at = decl.indexOf("::");
  return at >= 0 ? decl.slice(at + 2) : "top level";
}

/** `:18-24`, `:18` for one line, or nothing. */
export function span(range: readonly [number, number] | null | undefined): string {
  if (!range) return "";
  return range[0] === range[1] ? `:${range[0]}` : `:${range[0]}-${range[1]}`;
}

/** An action as an instruction line: its first letter lower-case unless it starts an acronym, without its final period. */
function sentence(action: string): string {
  const text = action.replace(/\.$/, "");
  return /^[A-Z][a-z]/.test(text) ? `${text[0]!.toLowerCase()}${text.slice(1)}` : text;
}
