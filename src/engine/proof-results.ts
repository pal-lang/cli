import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SaxesParser } from "saxes";
import { loadConfig, type TestRunner } from "../config/config.js";
import { rewriteTitle } from "../language/names.js";
import { contentHash } from "./acceptance.js";
import type { Mapping } from "./mapping.js";
import type { WorkItem } from "./worklist.js";
import { workspaceFingerprint } from "./workspace-fingerprint.js";

export interface ProofSelection {
  file: string;
  /** The test unit's id: `TestCart::test_total`, `cart > charges once`. */
  test: string;
  /** A grouped unit (in describe(...) or a test class): its group titles and title, as runners name it. */
  title?: string;
  groups?: string[];
  source: string;
  cases: string[];
  problem?: string;
  /** The language plugin's `parameterizedCase`: what a runner appends to the name for each parameter. */
  parameterized?: string;
}

/**
 * Each selected test file's language plugin's `runnerName` (how its runners join a unit's groups and title), by file:
 * kept beside the selections, which the JSON prints as they are.
 */
export const runnerJoins = new Map<string, readonly string[]>();

export function selectProofs(mapping: Mapping, review: readonly WorkItem[], requested: ReadonlySet<string>) {
  const affected = new Set(review.flatMap((item) => [
    ...(item.kind === "span_changed" && item.intent ? [item.intent.slug] : []),
    ...(item.impacts ?? []).map(({ slug }) => slug),
  ]));
  const tests = new Map<string, ProofSelection>();
  const missing: string[] = [];
  for (const intent of mapping.intents.intents) {
    for (const proof of intent.cases) {
      const name = `${intent.slug}/${proof.name}`;
      if (!affected.has(intent.slug) && !requested.has(intent.slug) && !requested.has(name)) continue;
      if (!proof.tests.length) missing.push(name);
      for (const { file, test } of proof.tests) {
        const key = contentHash([file, test]);
        const existing = tests.get(key);
        if (existing) {
          if (!existing.cases.includes(name)) existing.cases.push(name);
          continue;
        }
        const found = mapping.catalog.get(file)!;
        const units = found.scan.testUnits.filter((unit) => unit.id === test);
        const unit = units.length === 1 ? units[0]! : null;
        // A unit inside groups (describe(...), a test class) runs by its full name: the groups' titles, then its own, each
        // as the language's runner spells it (`testId.rewrite`).
        const testId = mapping.index.adapterFor(file)?.testId;
        const groups = unit?.groups.map((id) => rewriteTitle(testId, found.scan.testGroups?.find((group) => group.id === id)?.title ?? id)) ?? [];
        const parameterized = mapping.index.adapterFor(file)?.parameterizedCase;
        const runnerName = mapping.index.adapterFor(file)?.runnerName;
        if (runnerName) runnerJoins.set(file, runnerName);
        tests.set(key, {
          file, test, source: found.source, cases: [name], ...(parameterized ? { parameterized } : {}),
          ...(unit && groups.length ? { title: rewriteTitle(testId, unit.title), groups } : {}),
          ...(!unit ? { problem: "Only unique test units are supported: this tag names none, or more than one." }
            // A title built at run time (a loop or table of roles): the runner's name for it is not this text.
            : unit.dynamicTitle ? { problem: "title built at run time (interpolated): no runner selects it by name; tag a test whose title is written out" } : {}),
        });
      }
    }
  }
  return { tests: [...tests.values()], missing };
}

export type ProofOutcome = "passed" | "failed" | "skipped" | "unverified";

export interface ProofResult {
  outcome: ProofOutcome;
  reason?: string;
}

interface JUnitCase {
  file: string | undefined;
  /** Some reporters (vitest) write no file attribute and name the file in classname. */
  classname?: string | undefined;
  name: string | undefined;
  outcome: "passed" | "failed" | "skipped";
  reason?: string;
}

/**
 * A runner's failure message, kept as its own lines (a pytest diff is about whitespace and alignment): at most
 * 8 lines of 160 characters, control characters other than tabs removed.
 */
function failureSummary(message: string): string {
  const lines = message.split(/\r?\n/).map((line) => line.replace(/[^\P{C}\t]/gu, "").trimEnd()).filter((line) => line.trim());
  const shown = lines.slice(0, 8).map((line) => line.length > 160 ? `${line.slice(0, 159)}…` : line);
  return [...shown, ...(lines.length > 8 ? [`… ${lines.length - 8} more lines`] : [])].join("\n");
}

/** Read the file and name attributes from JUnit. Reject DTDs and unknown report roots. */
export function junitCases(xml: string): JUnitCase[] {
  const parser = new SaxesParser();
  const cases: JUnitCase[] = [];
  const stack: string[] = [];
  let current: JUnitCase | undefined;
  parser.on("doctype", () => { throw new Error("JUnit DTDs are unsupported."); });
  parser.on("opentag", ({ name, attributes }) => {
    const parent = stack.at(-1);
    if (!parent && name !== "testsuite" && name !== "testsuites") throw new Error("Expected a JUnit report.");
    if (name === "testcase") {
      if (current || (parent !== "testsuite" && parent !== "testsuites")) throw new Error("Invalid JUnit testcase.");
      const status = attributes["status"]?.toLowerCase();
      const outcome = status === undefined || ["run", "passed", "success"].includes(status) ? "passed" : "skipped";
      current = { file: attributes["file"], classname: attributes["classname"], name: attributes["name"], outcome };
      cases.push(current);
    }
    if (current && parent === "testcase") {
      if (name === "failure" || name === "error") {
        current.outcome = "failed";
        const reason = failureSummary(attributes["message"] ?? "");
        if (reason) current.reason ??= reason;
      }
      if ((name === "skipped" || name === "disabled") && current.outcome !== "failed") current.outcome = "skipped";
    }
    stack.push(name);
  });
  const failureText = (text: string) => {
    if (!current || current.reason || stack.at(-2) !== "testcase" || !["failure", "error"].includes(stack.at(-1) ?? "")) return;
    const reason = failureSummary(text);
    if (reason) current.reason = reason;
  };
  parser.on("text", failureText);
  parser.on("cdata", failureText);
  parser.on("closetag", ({ name }) => {
    stack.pop();
    if (name === "testcase") current = undefined;
  });
  parser.write(xml).close();
  return cases;
}

const VERIFICATION_DIR = ".pal/verification";

/**
 * What each source's tests can depend on, hashed per source: its code directory, its test directories, its
 * runner's directory, files at the repository root (config) and the runner's declared inputs. An edit elsewhere
 * (the other source, a plan note) keeps the evidence; declare any other file in [test_runners.<alias>] inputs.
 * Local evidence is excluded. The result is one string: JSON of source alias to hash.
 */
export function proofInputs(root: string, runners: Record<string, TestRunner>): string {
  const sources = loadConfig(root).config?.sources ?? [];
  const hashes: Record<string, string> = {};
  for (const [alias, runner] of Object.entries(runners).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const source = sources.find((item) => item.alias === alias);
    const prefix = (glob: string) => glob.split("/").filter((part) => !/[*?[{]/.test(part)).join("/").split(/[*?[{]/)[0]!;
    const dirs = [source?.path, runner.cwd !== "." ? runner.cwd : undefined, ...(source?.tests ?? []).map((glob) => prefix(glob.replace(/\/[^/]*[*?][^/]*$/, "")))]
      .filter((dir): dir is string => !!dir && dir !== ".").map((dir) => dir.replace(/\/$/, ""));
    const within = source ? (path: string) => !path.includes("/") || dirs.some((dir) => path === dir || path.startsWith(`${dir}/`)) : undefined;
    hashes[alias] = workspaceFingerprint(root, runner.inputs, within);
  }
  return JSON.stringify(hashes);
}

/** The part of the inputs that covers one source (older receipts hold one workspace-wide hash). */
function inputsFor(inputs: string, source: string): string {
  try { const map = JSON.parse(inputs) as Record<string, string>; return typeof map === "object" && map && map[source] ? map[source]! : inputs; }
  catch { return inputs; }
}

function receiptPath(root: string, selection: ProofSelection): string {
  return join(root, VERIFICATION_DIR, `${contentHash([selection.file, selection.test])}.json`);
}

export function saveProofResult(root: string, selection: ProofSelection, inputs: string, result: ProofResult): void {
  const dir = join(root, VERIFICATION_DIR);
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(join(dir, ".gitignore"), "*\n", { flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const path = receiptPath(root, selection);
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ schema: "pal-proof-result/1", inputs: inputsFor(inputs, selection.source), outcome: result.outcome, reason: result.reason, recorded_at: new Date().toISOString() }), { flag: "wx" });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export function readProofResult(root: string, selection: ProofSelection, inputs: string) {
  try {
    const receipt = JSON.parse(readFileSync(receiptPath(root, selection), "utf8"));
    if (receipt.schema !== "pal-proof-result/1" || !["passed", "failed", "skipped", "unverified"].includes(receipt.outcome) ||
        typeof receipt.recorded_at !== "string" || typeof receipt.inputs !== "string") return { outcome: "unverified" };
    // Stale keeps what that run gave, so a failure before an edit is not hidden as "stale".
    if (receipt.inputs !== inputsFor(inputs, selection.source)) return { outcome: "stale", recorded_at: receipt.recorded_at as string, was: receipt.outcome as ProofOutcome };
    return { outcome: receipt.outcome as ProofOutcome, recorded_at: receipt.recorded_at as string, ...(typeof receipt.reason === "string" ? { reason: failureSummary(receipt.reason) } : {}) };
  } catch { return { outcome: "unverified" }; }
}

/** Present current receipts for the selection without running a project command. */
export function proofEvidence(mapping: Mapping, review: readonly WorkItem[], slugs: readonly string[], root: string) {
  const { tests, missing } = selectProofs(mapping, review, new Set(slugs));
  try {
    const inputs = tests.length ? proofInputs(root, mapping.workspace.config?.testRunners ?? {}) : "";
    return { tests: tests.map((test) => ({ ...test, ...(test.problem ? { outcome: "unverified" } : readProofResult(root, test, inputs)) })), missing };
  } catch (error) {
    return { tests: tests.map((test) => ({ ...test, outcome: "unverified" })), missing, problem: error instanceof Error ? error.message : String(error) };
  }
}
