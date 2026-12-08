import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { type TestRunner } from "../config/config.js";
import { RUNNER_NAME } from "@pal-lang/sdk/lang";
import { junitCases, proofInputs, type ProofResult, type ProofSelection, runnerJoins, saveProofResult } from "../engine/proof-results.js";

const execute = promisify(execFile);
const MAX_REPORT = 8 * 1024 * 1024;
type PlannedResult = ProofResult | { outcome: "planned"; reason?: undefined };

/** How the selection's runner joins a grouped unit's groups and title: its language plugin's `runnerName`. */
const joins = (selection: ProofSelection): readonly string[] => runnerJoins.get(selection.file) ?? RUNNER_NAME;

/** The name a runner filters by: a grouped unit's group titles and title joined as the language plugin's `runnerName` says first. */
function runnerName(selection: ProofSelection): string {
  return selection.title !== undefined ? [...selection.groups ?? [], selection.title].join(joins(selection)[0] ?? " ") : selection.test;
}

type Reported = ReturnType<typeof junitCases>[number];

/**
 * How the report's case is this unit, in this file (file, else classname): `exact` by its name; `parameter` by its
 * name followed by what the language plugin says a runner appends per parameter (`parameterizedCase`).
 */
function caseMatch(item: Reported, selection: ProofSelection, cwd: string, file: string): "exact" | "parameter" | null {
  if (!item.name) return null;
  const names = new Set([selection.test, runnerName(selection), ...(selection.title !== undefined ? [selection.title, ...joins(selection).slice(1).map((join) => [...selection.groups ?? [], selection.title!].join(join))] : [])]);
  let how: "exact" | "parameter" | null = names.has(item.name) ? "exact" : null;
  if (!how && selection.parameterized) {
    let suffix: RegExp | null = null;
    try { suffix = new RegExp(selection.parameterized, "u"); } catch { suffix = null; }
    if (suffix && [...names].some((name) => item.name!.startsWith(name) && suffix!.test(item.name!.slice(name.length)))) how = "parameter";
  }
  if (!how) return null;
  // A runner that gives no file may give it as the classname; a dotted class name is no file and does not resolve.
  const where = item.file ?? item.classname;
  if (!where) return null;
  try { return realpathSync(resolve(cwd, where)) === realpathSync(file) ? how : null; } catch { return null; }
}

function matchesCase(item: Reported, selection: ProofSelection, cwd: string, file: string): boolean {
  return caseMatch(item, selection, cwd, file) !== null;
}

/**
 * One result for a proof test's reported cases: its one case, or every case of a parametrized test (failed when
 * one fails, passed when every one passes, unverified when one was skipped); `null` for anything else.
 */
function resultOf(found: readonly Reported[], selection: ProofSelection, cwd: string, file: string): ProofResult | null {
  if (found.length === 1) return { outcome: found[0]!.outcome, ...(found[0]!.reason ? { reason: found[0]!.reason } : {}) };
  if (found.length < 2 || !found.every((item) => caseMatch(item, selection, cwd, file) === "parameter")) return null;
  const failed = found.find((item) => item.outcome === "failed");
  if (failed) return { outcome: "failed", reason: `${failed.name}${failed.reason ? `: ${failed.reason}` : ""} (1 of ${found.length} parameter cases)` };
  if (found.some((item) => item.outcome !== "passed")) return { outcome: "unverified", reason: `A parameter case of ${found.length} was skipped: a pass needs every one.` };
  return { outcome: "passed", reason: `${found.length} parameter cases passed.` };
}

function argumentsFor(selection: ProofSelection, runner: TestRunner, file: string, report: string): string[] {
  const pattern = runnerName(selection).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const replacements = new Map([["file", file], ["test", selection.test], ["test_pattern", `^${pattern}$`], ["report", report]]);
  return runner.command.slice(1).map((arg) => arg.replaceAll(/\{(\w+)\}/g, (_, key: string) => replacements.get(key)!));
}

/** Lines of a runner's own output shown when it reported nothing: the last ones, where its error usually is. */
const TAIL = 15;
/**
 * Why a run reported nothing, in the runner's own words: its exit code and the last lines it printed (stderr, else
 * stdout), each cut at 200 characters. The test is not counted as passed.
 */
function silentRun(exit: number, stdout: string, stderr: string, what: string): string {
  const text = (stderr.trim() ? stderr : stdout).replace(/\r\n?/g, "\n").split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
  const tail = text.slice(-TAIL).map((line) => line.length > 200 ? `${line.slice(0, 199)}…` : line);
  return `The runner exited ${exit} and ${what}.${tail.length ? ` The last ${tail.length === 1 ? "line" : `${tail.length} lines`} it printed${text.length > tail.length ? ` (of ${text.length})` : ""}:\n${tail.map((line) => `  ${line}`).join("\n")}` : " It printed nothing."}`;
}


/**
 * A runner that never started, said with what was missing: the command as pal.toml names it and where it was looked
 * for (`within`: the runner's folder from the project root). `null` for any other failure.
 */
function startProblem(error: NodeJS.ErrnoException, command: string, within: string): string | null {
  const where = isAbsolute(command) ? "" : command.includes("/") || command.includes("\\") ? ` (from the folder ${within || "."})` : " (on PATH)";
  if (error.code === "ENOENT") return `Runner could not start: ${command} was not found${where}.`;
  if (error.code === "EACCES") return `Runner could not start: ${command} is not executable${where}.`;
  return null;
}
/**
 * Why a runner cannot start, looked up before any test runs: its program (the first word of its command) is not found,
 * from its folder when the word names a path, else on PATH, or is not executable. `null` when it is there, and on
 * Windows (where a program's name may leave out its extension): a failure to start is then said by each run.
 */
export function runnerStartProblem(root: string, runner: TestRunner, env: NodeJS.ProcessEnv = process.env): string | null {
  const command = runner.command[0];
  if (!command || process.platform === "win32") return null;
  let cwd: string;
  try { cwd = realpathSync(join(root, runner.cwd)); } catch { return `its folder ${runner.cwd} was not found`; }
  const within = relative(realpathSync(root), cwd) || ".";
  const runnable = (path: string) => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } };
  if (isAbsolute(command) || command.includes("/")) {
    const path = resolve(cwd, command);
    const where = isAbsolute(command) ? "" : ` (from the folder ${within})`;
    if (!existsSync(path)) return `${command} was not found${where}`;
    return runnable(path) ? null : `${command} is not executable${where}`;
  }
  const dirs = (env["PATH"] ?? "").split(delimiter).filter(Boolean);
  return dirs.some((dir) => runnable(join(dir, command))) ? null : `${command} was not found on PATH`;
}

async function runProof(root: string, selection: ProofSelection, runner: TestRunner): Promise<ProofResult> {
  const temp = mkdtempSync(join(tmpdir(), "pal-proof-"));
  try {
    const cwd = realpathSync(join(root, runner.cwd));
    const within = relative(realpathSync(root), cwd);
    if (within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) return { outcome: "unverified", reason: "Runner cwd resolves outside the workspace." };
    const file = resolve(root, selection.file);
    const report = join(temp, "junit.xml");
    const args = argumentsFor(selection, runner, file, report);
    const reportFile = runner.command.slice(1).some((arg) => arg.includes("{report}"));
    let stdout: string;
    let stderr = "";
    let exit = 0;
    try {
      ({ stdout, stderr } = await execute(runner.command[0]!, args, { cwd, timeout: runner.timeoutMs, killSignal: "SIGKILL", maxBuffer: MAX_REPORT, windowsHide: true }));
    } catch (error) {
      const processError = error as NodeJS.ErrnoException & { killed?: boolean; stdout?: string; stderr?: string; signal?: string };
      if (typeof processError.code !== "number" || processError.killed || processError.signal) {
        return { outcome: "unverified", reason: processError.killed ? "Runner timed out." : startProblem(processError, runner.command[0]!, within) ?? `Runner could not finish (${processError.code ?? processError.signal ?? "unknown error"}).` };
      }
      exit = processError.code;
      stdout = processError.stdout ?? "";
      stderr = processError.stderr ?? "";
    }
    // No report at all (the runner stopped before its tests: a missing setting, an import error): its own words.
    if (reportFile && !statSync(report, { throwIfNoEntry: false })?.isFile()) return { outcome: "unverified", reason: silentRun(exit, stdout, stderr, "wrote no report") };
    if (reportFile && statSync(report).size > MAX_REPORT) return { outcome: "unverified", reason: "Invalid or oversized report file." };
    const all = junitCases(reportFile ? readFileSync(report, "utf8") : stdout);
    if (!all.length && exit !== 0) return { outcome: "unverified", reason: silentRun(exit, stdout, stderr, "reported no test") };
    // Reporters that list every test of the file mark the unselected ones skipped: only the rest count.
    const cases = all.filter((item) => item.outcome !== "skipped" || matchesCase(item, selection, cwd, file));
    const matched = cases.filter((item) => matchesCase(item, selection, cwd, file));
    const match = matched.length === cases.length ? resultOf(matched, selection, cwd, file) : null;
    if (!match) {
      // One other case, usually failed: the file did not import or collect. Show it instead of a count.
      const other = cases.length === 1 && !matched.length ? cases[0]! : null;
      return { outcome: "unverified", reason: other
        ? `The runner reported ${other.name ?? "another case"} instead of this test${other.reason ? `: ${other.reason}` : ""}. Most often the test file failed to import or collect: run it directly to see the error.`
        : `JUnit must report exactly the selected file and test name once; it reported ${cases.length} cases.${cases.length > 1 && !selection.parameterized ? " A parametrized test reports one per parameter, and this language's plugin does not say how its runner names them (parameterizedCase): tag a test that runs once." : ""}` };
    }
    if (match.outcome === "passed" && exit !== 0) return { outcome: "unverified", reason: `Runner exited ${exit} despite a passing case.` };
    return match;
  } catch (error) {
    return { outcome: "unverified", reason: error instanceof Error ? error.message : String(error) };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

/** The configured runner is shared by core and workflow verification. A null input identity requests preview. */
/**
 * Runs proof tests: one process per test, as configured. Tests in one file run one after another (they may
 * share fixtures); different files run at the same time, unless the runner sets parallel = false.
 */
async function runAll(root: string, runners: Record<string, TestRunner>, tests: readonly ProofSelection[]): Promise<Map<ProofSelection, ProofResult>> {
  const out = new Map<ProofSelection, ProofResult>();
  const groups = new Map<string, ProofSelection[]>();
  const serial: ProofSelection[] = [];
  for (const selection of tests) {
    if (selection.problem || !runners[selection.source]) continue;
    if (runners[selection.source]!.parallel === false) serial.push(selection);
    else groups.set(`${selection.source}\0${selection.file}`, [...(groups.get(`${selection.source}\0${selection.file}`) ?? []), selection]);
  }
  const queue = [...groups.values()];
  const worker = async () => {
    for (let group = queue.shift(); group; group = queue.shift()) {
      // One process for a file's tests when the runner can select several; any test the batch cannot
      // report exactly runs again alone, so a batch never weakens the evidence.
      const batched = group.length > 1 ? await runBatch(root, group, runners[group[0]!.source]!) : new Map<ProofSelection, ProofResult>();
      for (const selection of group) out.set(selection, batched.get(selection) ?? await runProof(root, selection, runners[selection.source]!));
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(1, availableParallelism())) }, worker));
  for (const selection of serial) out.set(selection, await runProof(root, selection, runners[selection.source]!));
  return out;
}

/** The configured runner is shared by core and workflow verification. A null input identity requests preview. */
export async function runSelectedProofs(root: string, runners: Record<string, TestRunner>, tests: readonly ProofSelection[], before: string | null) {
  // A runner that cannot start runs none of its tests: said once (`notStarted`), and no result is recorded for them.
  const blocked = new Map<string, string>();
  if (before !== null) {
    for (const source of new Set(tests.filter((test) => !test.problem).map((test) => test.source))) {
      const runner = runners[source];
      const problem = runner ? runnerStartProblem(root, runner) : null;
      if (problem) blocked.set(source, problem);
    }
  }
  const ran = before !== null ? await runAll(root, runners, tests.filter((test) => !blocked.has(test.source))) : new Map<ProofSelection, ProofResult>();
  const results = [];
  for (const selection of tests) {
    const runner = runners[selection.source];
    const reason = selection.problem ?? (!runner ? `Configure [test_runners.${selection.source}].` : undefined);
    const unstarted = !reason && blocked.get(selection.source);
    const result: PlannedResult & { notStarted?: true } = reason ? { outcome: "unverified", reason } :
      unstarted ? { outcome: "unverified", reason: `Runner could not start: ${unstarted}.`, notStarted: true } :
      (before !== null) ? ran.get(selection)! : { outcome: "planned" };
    results.push({ ...selection, ...result, ...(runner && before === null ? { command: [runner.command[0], ...argumentsFor(selection, runner, resolve(root, selection.file), "<fresh report>")], cwd: runner.cwd } : {}) });
  }
  const notStarted = [...blocked].map(([source, problem]) => ({ source, problem, tests: tests.filter((one) => one.source === source && !one.problem).length }));
  if (before !== null) {
    if (proofInputs(root, runners) !== before) {
      return { problem: "Workspace inputs changed during verification. Inspect the current changes and run again." };
    }
    for (const result of results) if (result.outcome !== "planned" && !result.problem && runners[result.source] && !("notStarted" in result)) {
      saveProofResult(root, result, before, { outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}) });
    }
  }
  return { results, notStarted } as const;
}

/**
 * Runs several tests of one file in one process: a `{file}::{test}`-style argument is repeated per test, or
 * `{test_pattern}` becomes an alternation. Returns only the tests the report names exactly once; a runner
 * that takes neither form, or an exit that contradicts the report, returns nothing (each test runs alone).
 */
async function runBatch(root: string, group: readonly ProofSelection[], runner: TestRunner): Promise<Map<ProofSelection, ProofResult>> {
  const none = new Map<ProofSelection, ProofResult>();
  const template = runner.command.slice(1);
  const perTest = template.findIndex((arg) => arg.includes("{file}") && /\{test(?:_pattern)?\}/.test(arg));
  const pattern = template.findIndex((arg) => arg.includes("{test_pattern}"));
  if (perTest < 0 && (pattern < 0 || template.some((arg) => arg.includes("{test}")))) return none;
  const temp = mkdtempSync(join(tmpdir(), "pal-proof-"));
  try {
    const cwd = realpathSync(join(root, runner.cwd));
    const within = relative(realpathSync(root), cwd);
    if (within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) return none;
    const file = resolve(root, group[0]!.file);
    const report = join(temp, "junit.xml");
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const fill = (arg: string, selection: ProofSelection) => arg.replaceAll(/\{(\w+)\}/g, (_, key: string) =>
      ({ file, test: selection.test, test_pattern: `^${escape(runnerName(selection))}$`, report } as Record<string, string>)[key]!);
    const args = perTest >= 0
      ? template.flatMap((arg, index) => index === perTest ? group.map((selection) => fill(arg, selection)) : [fill(arg, group[0]!)])
      : template.map((arg) => arg.replaceAll(/\{(\w+)\}/g, (_, key: string) =>
        ({ file, test_pattern: `^(?:${group.map((selection) => escape(runnerName(selection))).join("|")})$`, report } as Record<string, string>)[key]!));
    let stdout = "";
    let exit = 0;
    try {
      ({ stdout } = await execute(runner.command[0]!, args, { cwd, timeout: runner.timeoutMs, killSignal: "SIGKILL", maxBuffer: MAX_REPORT, windowsHide: true }));
    } catch (error) {
      const processError = error as NodeJS.ErrnoException & { killed?: boolean; stdout?: string; signal?: string };
      if (typeof processError.code !== "number" || processError.killed || processError.signal) return none;
      exit = processError.code;
      stdout = processError.stdout ?? "";
    }
    const reportFile = template.some((arg) => arg.includes("{report}"));
    if (reportFile && (!statSync(report, { throwIfNoEntry: false })?.isFile() || statSync(report).size > MAX_REPORT)) return none;
    const cases = junitCases(reportFile ? readFileSync(report, "utf8") : stdout);
    const out = new Map<ProofSelection, ProofResult>();
    for (const selection of group) {
      const result = resultOf(cases.filter((item) => matchesCase(item, selection, cwd, file)), selection, cwd, file);
      if (result) out.set(selection, result);
    }
    // A failing exit with every reported case passing: trust nothing from this run.
    if (exit !== 0 && [...out.values()].every(({ outcome }) => outcome === "passed")) return none;
    return out;
  } catch {
    return none;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
