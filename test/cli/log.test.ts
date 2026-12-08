import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginTrust } from "../../src/cli/plugins.js";
import { HubState } from "../../src/hub/state.js";
import { refreshFlows, saveTask, storedTasks } from "../../src/hub/tasks.js";
import { Captured } from "../../src/log/capture.js";
import { bind, type Flows, flowsOf } from "../../src/log/flows.js";
import { wellFormed } from "../../src/log/ids.js";
import { commandWords, optionValue } from "../../src/log/run.js";
import { prune } from "../../src/log/writer.js";
import { stubPlugin, stubSettings, stubTask, taskEvent } from "../hub-fixture.js";
import { ENV, repository, toml } from "../repository.js";

// The command log: every run in a PAL project leaves `.pal/log/<day>/<rid>.jsonl` with `begin` and `end`. Every
// project here is a temporary folder, and every run has its own PAL_HOME: no test writes a log into the repository
// or into the user's home.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");
const SNAPSHOTS = fileURLToPath(new URL("../../../test/snapshots/command-log/", import.meta.url));
/** `PAL_UPDATE_SNAPSHOTS=1` pins the outputs anew; `PAL_SNAPSHOT_MAIN` names the pal-cli build that prints them. */
const UPDATE = process.env["PAL_UPDATE_SNAPSHOTS"] === "1";

const MAP = `!! [kept] the app keeps what it is given
!! [rounded] amounts are rounded to whole cents
`;
const FILES = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python" }),
  "pal/_map.pal": MAP,
  "app/main.py": "def keep(value):\n    # pal-intent: kept the app keeps what it is given\n    return value\n",
};

/** A scratch home for the plugin store; removed after the test. */
function scratchHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

interface Ran { code: number | null; stdout: string; stderr: string; signal: NodeJS.Signals | null }

/** pal-cli as typed, with the git identity of the tests, a scratch home and no colour; `PAL_LOG` only when given. */
function cli(cwd: string, home: string, args: string[], env: Record<string, string | undefined> = {}, main = MAIN): Ran {
  const base: Record<string, string | undefined> = { ...ENV, PAL_HOME: home, NO_COLOR: "1", TZ: "UTC", PAL_LOG: undefined, PAL_CORRELATION_ID: undefined, PAL_PARENT_REQUEST_ID: undefined };
  const merged = Object.fromEntries(Object.entries({ ...base, ...env }).filter(([, value]) => value !== undefined)) as Record<string, string>;
  const ran = spawnSync(process.execPath, [main, ...args], { cwd, env: merged, encoding: "utf8" });
  return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr, signal: ran.signal };
}

/** Every log file of a project, oldest first (file names are ULIDs: they sort by time). */
function logFiles(root: string): string[] {
  const folder = join(root, ".pal", "log");
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((day) => /^\d{4}-\d\d-\d\d$/.test(day)).sort()
    .flatMap((day) => readdirSync(join(folder, day)).sort().map((name) => join(folder, day, name)));
}

const records = (file: string): Json[] => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Json);

/** The one run a command left: its file and its two records. */
function onlyRun(root: string, before: string[] = []): { file: string; begin: Json; end: Json } {
  const added = logFiles(root).filter((file) => !before.includes(file));
  assert.equal(added.length, 1, `one file per run: ${added.join(", ")}`);
  const [begin, end] = records(added[0]!);
  return { file: added[0]!, begin, end };
}

function project(t: TestContext, files: Record<string, string> = FILES): { root: string; home: string } {
  return { root: repository(t, files), home: scratchHome(t) };
}

// ---- One run, two lines ---------------------------------------------------------------------------------------------

test("a command writes one file with begin then end; the file is named by its rid; outside a flow corr is its own rid", (t) => {
  const { root, home } = project(t);
  const ran = cli(root, home, ["status"]);
  assert.equal(ran.code, 0, ran.stderr);
  const { file, begin, end } = onlyRun(root);
  assert.equal(readFileSync(join(root, ".pal", "log", ".gitignore"), "utf8"), "*\n");
  assert.ok(wellFormed(begin.rid) && begin.rid.length === 26, begin.rid);
  assert.equal(file.endsWith(`${begin.rid}.jsonl`), true);
  assert.equal(dirname(file).endsWith(begin.at.slice(0, 10)), true, "the folder is the UTC day the run began");
  assert.deepEqual([begin.v, begin.t, begin.schema, begin.log, begin.corr, begin.corr_by, begin.parent], [1, "begin", "pal-log/1", "command", begin.rid, "own", null]);
  assert.deepEqual(begin.argv, ["status"]);
  assert.equal(begin.cwd, ".");
  assert.equal(begin.flows, undefined, "no hub files, no flows");
  assert.ok(begin.set.includes("NO_COLOR") && begin.set.includes("PAL_HOME"), begin.set);
  // A pipe is no terminal; a stream the run never opened is null.
  assert.equal(end.tty.out, false);
  assert.ok(end.tty.err === false || end.tty.err === null, `${end.tty.err}`);
  assert.deepEqual([end.v, end.t, end.rid, end.corr, end.exit, end.command, end.json, end.signal], [1, "end", begin.rid, begin.rid, 0, "status", false, null]);
  assert.equal(end.out.text, ran.stdout);
  assert.equal(end.out.bytes, Buffer.byteLength(ran.stdout));
  assert.equal(end.out.lines, ran.stdout.split("\n").length - 1);
  assert.equal(end.err.bytes, 0);
  assert.equal(end.out.cut, null);
  assert.ok(end.ms > 0 && end.ms === end.mono, `${end.ms}`);
  assert.deepEqual(end.argv, ["status"]);
});

test("the stored text is what the process wrote: text, --json, a usage error, --help, bare pal-cli", (t) => {
  const { root, home } = project(t);
  const cases: [string[], number, string | null][] = [[["status"], 0, "status"], [["status", "--json"], 0, "status"], [["stauts"], 2, null], [["--help"], 0, null], [[], 0, null], [["hub", "status"], 0, "hub status"]];
  for (const [args, code, command] of cases) {
    const before = logFiles(root);
    const ran = cli(root, home, args);
    assert.equal(ran.code, code, `${args.join(" ")}: ${ran.stderr}`);
    const { end } = onlyRun(root, before);
    assert.equal(end.out.text, ran.stdout, args.join(" "));
    assert.equal(end.err.text, ran.stderr, args.join(" "));
    assert.equal(end.exit, code);
    assert.equal(end.command, command, args.join(" "));
    assert.equal(end.json, args.includes("--json"));
  }
  const usage = records(logFiles(root)[2]!)[1];
  assert.match(usage.err.text, /unknown command 'stauts'/);
});

test("a killed run leaves a begin and no end; the next run is unaffected; SIGTERM is recorded as the signal", async (t) => {
  const { root, home } = project(t);
  const env = { ...ENV, PAL_HOME: home, NO_COLOR: "1" } as Record<string, string>;
  delete env["PAL_LOG"];
  const serve = async (signal: NodeJS.Signals) => {
    const before = logFiles(root);
    const child = spawn(process.execPath, [MAIN, "lsp", "serve", "--stdio"], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
    const exited = new Promise((resolve) => child.on("exit", resolve));
    for (let tries = 0; tries < 200 && logFiles(root).length === before.length; tries++) await new Promise((resolve) => setTimeout(resolve, 25));
    child.kill(signal);
    await exited;
    const added = logFiles(root).filter((file) => !before.includes(file));
    assert.equal(added.length, 1);
    return records(added[0]!);
  };
  const killed = await serve("SIGKILL");
  assert.deepEqual(killed.map((one) => one.t), ["begin"]);
  assert.equal(killed[0].out_skipped, "protocol");
  const termed = await serve("SIGTERM");
  assert.deepEqual(termed.map((one) => one.t), ["begin", "end"]);
  assert.equal(termed[1].signal, "SIGTERM");
  assert.equal(termed[1].out, null, "lsp serve records no output");
  assert.equal(termed[1].out_skipped, "protocol");
  const before = logFiles(root);
  assert.equal(cli(root, home, ["status"]).code, 0);
  assert.deepEqual(onlyRun(root, before).end.t, "end");
});

test("no log folder outside a PAL project; init leaves a file whose last line is end", (t) => {
  const root = repository(t, { "app/main.py": "def keep(value):\n    return value\n" });
  const home = scratchHome(t);
  assert.equal(cli(root, home, ["status"]).code, 2);
  assert.equal(cli(root, home, ["--help"]).code, 0);
  assert.equal(existsSync(join(root, ".pal")), false, "nothing written where no pal.toml is");
  const ran = cli(root, home, ["init", "--yes"]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.ok(existsSync(join(root, "pal.toml")));
  const { begin, end } = onlyRun(root);
  assert.equal(begin.late, true, "begin written at exit, when the project exists");
  assert.equal(end.command, "init");
  assert.equal(end.out.text, ran.stdout);
});

test("PAL_LOG=0 and .pal/log.json each switch it off: no file is written", (t) => {
  const { root, home } = project(t);
  assert.equal(cli(root, home, ["status"], { PAL_LOG: "0" }).code, 0);
  assert.equal(existsSync(join(root, ".pal", "log")), false);
  mkdirSync(join(root, ".pal"), { recursive: true });
  writeFileSync(join(root, ".pal", "log.json"), "{ \"enabled\": false }\n");
  assert.equal(cli(root, home, ["status"]).code, 0);
  assert.equal(existsSync(join(root, ".pal", "log")), false);
  // An unreadable switch means on.
  writeFileSync(join(root, ".pal", "log.json"), "not json");
  assert.equal(cli(root, home, ["status"]).code, 0);
  assert.equal(logFiles(root).length, 1);
});

test("an unwritable .pal/log changes nothing a command prints or returns, and says nothing about logging", (t) => {
  const { root, home } = project(t);
  const off = cli(root, home, ["status"], { PAL_LOG: "0" });
  mkdirSync(join(root, ".pal"), { recursive: true });
  writeFileSync(join(root, ".pal", "log"), "a file in the folder's place\n");
  const on = cli(root, home, ["status"]);
  assert.deepEqual(on, off);
  const usageOff = cli(root, home, ["stauts"], { PAL_LOG: "0" });
  assert.deepEqual(cli(root, home, ["stauts"]), usageOff);
  assert.equal(readFileSync(join(root, ".pal", "log"), "utf8"), "a file in the folder's place\n");
});

// ---- What is kept ---------------------------------------------------------------------------------------------------

test("a stream of 600 KB is stored as its first 150 KB, its last 50 KB and a hash; bytes and lines are exact", async () => {
  const { createHash } = await import("node:crypto");
  const captured = new Captured();
  const line = `${"x".repeat(99)}\n`;
  let whole = "";
  for (let at = 0; at < 6144; at++) {
    const chunk = at % 2 ? line : Buffer.from(line);
    captured.take(chunk);
    whole += line;
  }
  captured.take("end without newline");
  whole += "end without newline";
  const record = captured.record();
  assert.equal(record.bytes, Buffer.byteLength(whole));
  assert.equal(record.lines, 6145);
  assert.deepEqual(record.cut, { kept_head: 150 * 1024, kept_tail: 50 * 1024, sha256: createHash("sha256").update(whole).digest("hex") });
  assert.equal(record.text, whole.slice(0, 150 * 1024));
  assert.equal(record.tail, whole.slice(-50 * 1024));
  // Within the cap: whole, no hash; escape codes removed.
  const small = new Captured();
  small.take("\u001b[1mbold\u001b[0m and plain\n");
  assert.deepEqual(small.record(), { bytes: 23, lines: 1, text: "bold and plain\n", cut: null });
});

test("a cut stream in a real run: PAL_LOG_STREAM_KB lowers the cap; the record says what was kept", (t) => {
  const { root, home } = project(t);
  const ran = cli(root, home, ["docs", "workflow/start"], { PAL_LOG_STREAM_KB: "1" });
  const { end } = onlyRun(root);
  assert.equal(end.out.bytes, Buffer.byteLength(ran.stdout));
  assert.ok(end.out.bytes > 1024);
  assert.deepEqual([end.out.cut.kept_head, end.out.cut.kept_tail], [768, 256]);
  assert.equal(end.out.text, Buffer.from(ran.stdout).subarray(0, 768).toString("utf8"));
});

test("nothing secret: no token, no home or project path, no user or host name in any log file", (t) => {
  const home = scratchHome(t);
  const fakeHome = mkdtempSync(join(tmpdir(), "pal-user-home-"));
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }));
  const root = join(fakeHome, "work", "shop");
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const token = "tok-SECRET-4f1a9c";
  const env = { HOME: fakeHome, PAL_HUB_TOKEN: token, PAL_HUB_URL: "http://localhost:9/hub" };
  for (const args of [["status"], ["context", join(root, "app", "main.py:2")], ["hub", "status"], ["status", "--json"], ["nope", root]]) {
    cli(join(root, "app"), home, args, env);
  }
  const files = logFiles(root);
  assert.equal(files.length, 5);
  const all = files.map((file) => readFileSync(file, "utf8")).join("");
  assert.ok(!all.includes(token), "the token");
  for (const path of [fakeHome, root, tmpdir(), home]) assert.ok(!all.includes(path), path);
  assert.ok(!/"\/(Users|home|private|var|tmp)\//.test(all) && !/[^.~\w-]\/(Users|home|private|var)\//.test(all), "an absolute path");
  const user = userInfo().username;
  if (user.length >= 4) assert.ok(!all.includes(user), "the user's name");
  assert.ok(!all.includes(hostname()), "the host name");
  const context = records(files[1]!);
  assert.deepEqual(context[0].argv, ["context", "./app/main.py:2"]);
  assert.equal(context[0].cwd, "app");
  assert.ok(context[0].set.includes("PAL_HUB_TOKEN"), "the name only");
});

// ---- Which flow -----------------------------------------------------------------------------------------------------

const AT = "2026-12-05T09:00:00.000Z";
const flowsFile = (open: Flows["open"], near: Flows["near"] = null, ended: Flows["ended"] = {}): Flows => ({ v: 1, open, ended, near });
const CORR_12 = "01JEB6Z0C4N7R1V3D5F8H2J4K6";
const CORR_14 = "01JEB70Q000000000000000014";

function withFlows(t: TestContext, flows: Flows): { root: string; home: string } {
  const made = project(t);
  mkdirSync(join(made.root, ".pal", "hub"), { recursive: true });
  writeFileSync(join(made.root, ".pal", "hub", "flows.json"), JSON.stringify(flows));
  return made;
}

test("the binding rules: named, flag, env, active, own; two in progress bind nothing; unknown --for and a bad id are named", (t) => {
  const recent = new Date(Date.now() - 60_000).toISOString();
  const one = withFlows(t, flowsFile({
    "task-12": { number: "T-12", corr: CORR_12, state: "in progress", since: AT },
    "task-14": { number: "T-14", corr: CORR_14, state: "received", since: AT },
  }, { task: "task-14", number: "T-14", corr: CORR_14, rid: "01JEB7K9000000000000000000", at: recent }));
  const begin = (args: string[], env: Record<string, string> = {}) => {
    const before = logFiles(one.root);
    cli(one.root, one.home, args, env);
    return onlyRun(one.root, before).begin;
  };
  const named = begin(["hub", "task", "t-14", "--offline"]);
  assert.deepEqual([named.corr, named.corr_by], [CORR_14, "named"]);
  const flag = begin(["status", "--for", "T-14"]);
  assert.deepEqual([flag.corr, flag.corr_by], [CORR_14, "flag"]);
  const env = begin(["status"], { PAL_CORRELATION_ID: "harness-flow-0001", PAL_PARENT_REQUEST_ID: "harness-step-0007" });
  assert.deepEqual([env.corr, env.corr_by, env.parent], ["harness-flow-0001", "env", "harness-step-0007"]);
  const active = begin(["status"]);
  assert.deepEqual([active.corr, active.corr_by], [CORR_12, "active"]);
  assert.deepEqual(active.flows.active, ["T-12"]);
  assert.equal(active.flows.near.task, "T-14");
  assert.equal(active.flows.near.corr, CORR_14);
  assert.ok(active.flows.near.ago_ms >= 60_000 && active.flows.near.ago_ms < 3_600_000, `${active.flows.near.ago_ms}`);
  const unknown = begin(["status", "--for", "T-99"]);
  assert.deepEqual([unknown.corr_by, unknown.for_unknown], ["active", "T-99"]);
  const bad = begin(["status"], { PAL_CORRELATION_ID: "not an id!" });
  assert.deepEqual([bad.corr_by, bad.env_invalid], ["active", ["PAL_CORRELATION_ID"]]);

  const two = withFlows(t, flowsFile({
    "task-12": { number: "T-12", corr: CORR_12, state: "in progress", since: AT },
    "task-14": { number: "T-14", corr: CORR_14, state: "in progress", since: AT },
  }));
  cli(two.root, two.home, ["status", "--for", "T-99"]);
  const own = onlyRun(two.root).begin;
  assert.deepEqual([own.corr, own.corr_by, own.for_unknown], [own.rid, "own", "T-99"]);
  assert.deepEqual(own.flows.active, ["T-12", "T-14"], "both candidates listed; PAL does not pick");
  assert.equal(own.flows.near, undefined);
});

test("bind: a done task binds for a day; an ended task is still found by name; the order of the rules", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const flows = flowsFile({
    a: { number: "T-1", corr: "CORR-A-000001", state: "done", since: "2026-12-04T11:00:00Z" },
    b: { number: "T-2", corr: "CORR-B-000002", state: "done", since: "2026-12-05T11:00:00Z" },
  }, null, { c: { number: "T-3", corr: "CORR-C-000003", state: "rejected", since: AT } });
  const env = {};
  assert.deepEqual(bind({ rid: "RID-0000000001", named: null, forRef: null, env, flows, now }).flows, { active: [] });
  assert.equal(bind({ rid: "RID-0000000001", named: "T-3", forRef: null, env, flows, now }).corr, "CORR-C-000003");
  assert.equal(bind({ rid: "RID-0000000001", named: "T-3", forRef: "T-2", env: { PAL_CORRELATION_ID: "ENV-000000001" }, flows, now }).corrBy, "named");
  assert.equal(bind({ rid: "RID-0000000001", named: null, forRef: "T-2", env: { PAL_CORRELATION_ID: "ENV-000000001" }, flows, now }).corrBy, "flag");
  assert.equal(bind({ rid: "RID-0000000001", named: "T-404", forRef: null, env, flows, now }).corrBy, "own");
  assert.equal(bind({ rid: "RID-0000000001", named: null, forRef: null, env, flows: null, now }).flows, undefined);
});

test("flows.json: a task keeps the corr it was first given; a state change moves since; rejected and day-old done tasks end", () => {
  const t0 = new Date("2026-12-05T09:00:00Z");
  const t1 = new Date("2026-12-05T10:00:00Z");
  let next = 0;
  const corr = () => `RID-${String(++next).padStart(10, "0")}`;
  const first = flowsOf([{ id: "a", number: "T-1", state: "received" }, { id: "b", number: "T-2", state: "in progress" }], null, t0, corr);
  assert.deepEqual(first.open["a"], { number: "T-1", corr: "RID-0000000001", state: "received", since: t0.toISOString() });
  const second = flowsOf([{ id: "a", number: "T-1", state: "in progress" }, { id: "b", number: "T-2", state: "in progress" }, { id: "c", number: "T-3", state: "rejected" }], first, t1, corr);
  assert.deepEqual(second.open["a"], { number: "T-1", corr: "RID-0000000001", state: "in progress", since: t1.toISOString() });
  assert.equal(second.open["b"]!.since, t0.toISOString());
  assert.deepEqual(Object.keys(second.ended), ["c"]);
  const third = flowsOf([{ id: "b", number: "T-2", state: "done" }], second, t1, corr);
  const later = flowsOf([{ id: "b", number: "T-2", state: "done" }], third, new Date(t1.getTime() + 25 * 3600 * 1000), corr);
  assert.ok(third.open["b"] && !later.open["b"] && later.ended["b"]!.corr === "RID-0000000002");
});

test("the hub code keeps flows.json: saveTask refreshes it, it is rebuilt when missing, and hub task records near", async (t) => {
  const root = repository(t, FILES);
  const state = new HubState(root);
  saveTask(state, { task: stubTask({ id: "task-1", number: "T-1" }) as Json, seq: 1, receivedAt: AT, answered: null });
  const flows = state.flows()!;
  assert.equal(flows.open["task-1"]!.state, "sent");
  assert.ok(wellFormed(flows.open["task-1"]!.corr));
  rmSync(join(root, ".pal", "hub", "flows.json"));
  const rebuilt = refreshFlows(state);
  assert.equal(rebuilt.open["task-1"]!.number, "T-1");
  assert.equal(storedTasks(state).length, 1);
  // A spawned `hub task` names the task: it is bound to it and leaves near with its own rid.
  const home = scratchHome(t);
  const corr = rebuilt.open["task-1"]!.corr;
  cli(root, home, ["hub", "task", "T-1", "--offline"]);
  const { begin } = onlyRun(root);
  assert.deepEqual([begin.corr, begin.corr_by], [corr, "named"]);
  const near = state.flows()!.near;
  // No hub is named here: hub task stops before reading the store, and near is written only when a task was found.
  assert.equal(near, null);
});

test("pruning removes the oldest day first, keeps within the size, and stops at its time budget", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "pal-log-prune-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const now = new Date("2026-12-20T12:00:00Z");
  const fill = (day: string, files: number, kb: number) => {
    mkdirSync(join(folder, day), { recursive: true });
    for (let at = 0; at < files; at++) writeFileSync(join(folder, day, `R${String(at).padStart(3, "0")}.jsonl`), "x".repeat(kb * 1024));
  };
  fill("2026-12-01", 2, 1);
  fill("2026-12-10", 3, 400);
  fill("2026-12-19", 3, 400);
  fill("2026-12-20", 1, 400);
  // Older than 14 days: the whole day; then over 2 MB: the oldest files of the oldest day left.
  const pruned = prune(folder, { days: 14, mb: 2, streamKb: 200 }, { now });
  assert.deepEqual(pruned, { removed: 3, done: true }, "the old day, then two files of 2026-12-10");
  assert.deepEqual(readdirSync(folder).sort(), ["2026-12-10", "2026-12-19", "2026-12-20", "pruned"]);
  assert.deepEqual(readdirSync(join(folder, "2026-12-10")), ["R002.jsonl"]);
  // Over the size by more than a day: the whole day goes, then the oldest files of the next.
  assert.deepEqual(prune(folder, { days: 14, mb: 1, streamKb: 200 }, { now }).removed, 3);
  assert.deepEqual(readdirSync(folder).sort(), ["2026-12-19", "2026-12-20", "pruned"]);
  assert.deepEqual(readdirSync(join(folder, "2026-12-19")), ["R002.jsonl"]);
  // With a budget: at most once a day (the marker), and a spent budget stops it; the marker stays as it was.
  fill("2026-11-01", 1, 1);
  fill("2026-11-02", 1, 1);
  assert.deepEqual(prune(folder, { days: 14, mb: 50, streamKb: 200 }, { now, budgetMs: 20 }), { removed: 0, done: true }, "pruned within a day");
  const marker = join(folder, "pruned");
  const old = new Date(now.getTime() - 2 * 24 * 3600 * 1000);
  utimesSync(marker, old, old);
  let ticks = 0;
  const cut = prune(folder, { days: 14, mb: 50, streamKb: 200 }, { now, budgetMs: 20, clock: () => (ticks++) * 15 });
  assert.deepEqual(cut, { removed: 1, done: false });
  assert.equal(statSync(marker).mtimeMs, old.getTime());
  assert.deepEqual(prune(folder, { days: 14, mb: 50, streamKb: 200 }, { now, budgetMs: 20 }), { removed: 1, done: true });
  assert.ok(!existsSync(join(folder, "2026-11-02")));
});

test("log runs record no output; the words of a command line are read as the parser reads them", (t) => {
  const { root, home } = project(t);
  const ran = cli(root, home, ["log"]);
  const { end } = onlyRun(root);
  assert.equal(end.out, null);
  assert.equal(end.err, null);
  assert.equal(end.out_skipped, "log command");
  assert.equal(end.exit, ran.code);
  const values = new Set(["--root", "--for", "--note"]);
  assert.deepEqual(commandWords(["--root", "x", "hub", "task", "--note", "a b", "T-1", "--accept"], values), ["hub", "task", "T-1"]);
  assert.deepEqual(commandWords(["hub", "task", "--note=a", "--", "-T"], values), ["hub", "task", "-T"]);
  assert.equal(optionValue(["status", "--for=T-1", "--for", "T-2"], "--for"), "T-2");
});

// ---- Byte for byte --------------------------------------------------------------------------------------------------

const PINNED = [
  [], ["--help"], ["version"], ["status"], ["status", "--json"], ["context", "app/main.py:3"], ["context", "app/main.py:3", "--brief"], ["decisions"], ["survey"],
  ["verify", "."], ["capture", "app/main.py"], ["docs", "workflow/start"], ["hub", "status"], ["hub", "tasks", "--offline"], ["hub", "task", "T-1", "--offline"],
  ["hub", "task", "T-1", "--offline", "--json"], ["stauts"], ["context"],
];

/** A project with the stub hub and two stored tasks (read once with logging off), as the pinned outputs need it. */
async function pinnedProject(t: TestContext, main: string): Promise<{ root: string; home: string; env: Record<string, string> }> {
  const root = repository(t, FILES);
  const hubDir = mkdtempSync(join(tmpdir(), "pal-stub-hub-"));
  const home = scratchHome(t);
  t.after(() => rmSync(hubDir, { recursive: true, force: true }));
  stubPlugin(root);
  writeFileSync(join(root, "pal-hub.toml"), stubSettings(hubDir));
  writeFileSync(join(root, ".pal", "hub.toml"), "token = \"t-123\"\n");
  assert.equal((await pluginTrust(root, "hub", "stub", { home, cwd: root })).exitCode, 0);
  writeFileSync(join(hubDir, "hub.json"), JSON.stringify({ version: 0, digest: null, items: {}, sent: [], received: [], acked: null, refuse: null, down: false,
    events: [taskEvent(1, stubTask({ id: "task-1", number: "T-1", attached: [{ slug: "kept", words: "the app keeps what it is given", why: null }] })),
      taskEvent(2, stubTask({ id: "task-2", number: "T-2", title: "Round to cents" }))] }));
  const env = { PAL_HUB: "", PAL_HUB_URL: "", PAL_HUB_TOKEN: "" };
  const read = cli(root, home, ["hub", "tasks"], { ...env, PAL_LOG: "0" }, main);
  assert.equal(read.code, 0, read.stderr);
  return { root, home, env };
}

/** Each pinned command's output as printed: stdout, stderr, exit code; times of day and ids that change per run marked. */
function pinnedOutputs(made: { root: string; home: string; env: Record<string, string> }, env: Record<string, string>, main = MAIN): string {
  const mark = (text: string) => text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>").replace(/as stored at \d\d:\d\d/g, "as stored at <time>").replace(/as read from the hub [^:)]*ago/g, "as read from the hub <age>").replace(/; read from the hub [^:)]*ago/g, "; read from the hub <age>")
    .replace(/\d{4}-\d\d-\d\d \d\d:\d\d UTC/g, "<time> UTC").replace(/(last contact|at|since)(\s+)(\d{4}-\d\d-\d\d )?\d\d:\d\d:\d\d\b/g, "$1$2<time>")
    .replace(/"id": "[0-9A-Z]{26}"/g, "\"id\": \"<id>\"").replace(/build sha256:[0-9a-f]{64}/g, "build sha256:<the build's own hash>")
    // The capture token hashes the project's absolute path: each temporary project has its own.
    .replace(/--snapshot [0-9a-f]{64}/g, "--snapshot <token>").replace(/"snapshot": "[0-9a-f]{64}"/g, "\"snapshot\": \"<token>\"");
  return PINNED.map((args) => {
    const ran = cli(made.root, made.home, args, { ...made.env, ...env }, main);
    return `==== pal-cli ${args.join(" ")} (exit ${ran.code})\n---- stdout\n${mark(ran.stdout)}---- stderr\n${mark(ran.stderr)}`;
  }).join("\n");
}

test("every output is byte for byte the same with logging on, with PAL_LOG=0, and as pinned before the command log", async (t) => {
  const file = join(SNAPSHOTS, "pinned.txt");
  if (UPDATE) {
    const main = process.env["PAL_SNAPSHOT_MAIN"] ?? MAIN;
    mkdirSync(SNAPSHOTS, { recursive: true });
    writeFileSync(file, pinnedOutputs(await pinnedProject(t, main), {}, main));
  }
  const pinned = readFileSync(file, "utf8");
  const on = await pinnedProject(t, MAIN);
  const said = pinnedOutputs(on, {});
  if (process.env["PAL_PIN_DIFF"]) writeFileSync(process.env["PAL_PIN_DIFF"], said);
  assert.equal(said, pinned, "logging on");
  const runs = logFiles(on.root).map(records);
  assert.equal(runs.length, PINNED.length, "one log file per run");
  // The last hub task run is near, with its own rid and the task's corr; that run was bound to the task by name.
  const task = runs.filter((one) => one[0].argv[0] === "hub" && one[0].argv[1] === "task").at(-1)!;
  const near = new HubState(on.root).flows()!.near!;
  assert.deepEqual([near.number, near.rid, near.corr, task[0].corr_by], ["T-1", task[0].rid, task[0].corr, "named"]);
  const off = await pinnedProject(t, MAIN);
  assert.equal(pinnedOutputs(off, { PAL_LOG: "0" }), pinned, "PAL_LOG=0");
  assert.equal(logFiles(off.root).length, 0);
});
