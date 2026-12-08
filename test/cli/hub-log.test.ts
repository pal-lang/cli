import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HUB_CONTRACT, ulid } from "@pal-lang/sdk/hub";
import { pluginTrust } from "../../src/cli/plugins.js";
import { type Clock, openConnect, type WatchFactory } from "../../src/hub/connect.js";
import { HubState } from "../../src/hub/state.js";
import { storedTask } from "../../src/hub/tasks.js";
import { stubPlugin, stubSettings, stubTask, taskEvent } from "../hub-fixture.js";
import { ENV, git, repository, toml } from "../repository.js";

// The hub log (.pal/hub/log/) and the ids on the wire, against the stub hub plugin. Every project is a temporary folder
// with its own PAL_HOME: no test writes a log into the repository or the user's home.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");
const TOKEN = "t-hub-log-secret-123";
const CORR = "01HUBC0RRE1AT10N00000000AA";

const MAP = `!! [kept] the app keeps what it is given
!! [rounded] amounts are rounded to whole cents
`;

/** A git project with the stub hub, trusted, with a token; `reports` makes the stub report one exchange per call. */
async function project(t: TestContext, { reports = false } = {}) {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python" }),
    "pal/_map.pal": MAP,
    "app/main.py": "def keep(value):\n    # pal-intent: kept the app keeps what it is given\n    return value\n",
    ".gitignore": ".pal/\n",
  });
  const hubDir = mkdtempSync(join(tmpdir(), "pal-stub-hub-"));
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => { rmSync(hubDir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  stubPlugin(root);
  writeFileSync(join(root, "pal-hub.toml"), `${stubSettings(hubDir)}${reports ? "reports = true\n" : ""}`);
  writeFileSync(join(root, ".pal", "hub.toml"), `token = "${TOKEN}"\n`);
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "start");
  assert.equal((await pluginTrust(root, "hub", "stub", { home, cwd: root })).exitCode, 0);
  const env: Record<string, string> = Object.fromEntries(Object.entries({ ...ENV, PAL_HOME: home, PAL_HUB: "", PAL_HUB_URL: "", PAL_HUB_TOKEN: "", NO_COLOR: "1" })
    .filter(([name, value]) => value !== undefined && !["PAL_LOG", "PAL_CORRELATION_ID", "PAL_PARENT_REQUEST_ID"].includes(name))) as Record<string, string>;
  const hubFile = join(hubDir, "hub.json");
  const hub = (): Json => existsSync(hubFile) ? JSON.parse(readFileSync(hubFile, "utf8")) : { events: [], sent: [], received: [] };
  const setHub = (change: Record<string, unknown>) => writeFileSync(hubFile, JSON.stringify({ version: 0, digest: null, items: {}, events: [], sent: [], received: [], acked: null, refuse: null, down: false, ...hub(), ...change }));
  const calls = (): { call: string; detail: Json; ids: { rid: string; corr: string } | null }[] => existsSync(join(hubDir, "calls.log"))
    ? readFileSync(join(hubDir, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  const cli = (args: string[], extra: Record<string, string> = {}) => {
    const ran = spawnSync(process.execPath, [MAIN, ...args], { cwd: root, env: { ...env, ...extra }, encoding: "utf8" });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  return { root, home, env, hub, setHub, calls, cli, state: new HubState(root), options: { root, cwd: root, home, env } };
}

/** Every record of a log folder (`.pal/log` or `.pal/hub/log`), file by file in name order. */
function records(root: string, folder: string): Json[] {
  const dir = join(root, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((day) => /^\d{4}-\d\d-\d\d$/.test(day)).sort()
    .flatMap((day) => readdirSync(join(dir, day)).sort().flatMap((name) => readFileSync(join(dir, day, name), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Json)));
}
const hubRecords = (root: string) => records(root, ".pal/hub/log");
const commandRuns = (root: string) => records(root, ".pal/log").filter((one) => one.t === "begin");

/** A task event whose envelope carries the hub's ids. */
const traced = (seq: number, task: Record<string, unknown>, corr = CORR) => ({ ...taskEvent(seq, task), trace: { rid: ulid(), corr } });

// ---- A task's flow --------------------------------------------------------------------------------------------------

test("a task's correlation id from the hub is stored, carried by every answer and every call made for it, and joins both logs", async (t) => {
  const p = await project(t);
  p.setHub({ events: [traced(1, stubTask())] });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  assert.equal(storedTask(p.state, "task-1")!.corr, CORR, "stored on the task");
  assert.equal(p.state.flows()!.open["task-1"]!.corr, CORR, "flows.json holds the hub's id");
  for (const args of [["hub", "task", "T-1", "--accept"], ["hub", "task", "T-1", "--start"], ["context", "app/main.py:2"], ["hub", "task", "T-1", "--done", "Values are kept."]]) {
    const ran = p.cli(args);
    assert.equal(ran.code, 0, `${args.join(" ")}: ${ran.stderr}`);
  }
  // Every answer's envelope.
  const received = p.hub().received as Json[];
  assert.deepEqual(received.map((one) => one.data.event.type), ["received", "accept", "start", "done"]);
  for (const one of received) assert.equal(one.trace.corr, CORR, `${one.data.event.type} carries the task's correlation id`);
  // Every call the stub was handed for the answers, and the sync done made.
  const runs = commandRuns(p.root);
  const answers = runs.filter((one) => one.argv[0] === "hub" && one.argv[1] === "task");
  assert.equal(answers.length, 3);
  for (const run of answers) {
    assert.equal(run.corr, CORR, `${run.argv.join(" ")} is bound to the task`);
    assert.equal(run.corr_by, "named");
  }
  const context = runs.find((one) => one.argv[0] === "context")!;
  assert.deepEqual([context.corr, context.corr_by], [CORR, "active"], "a plain command while the task is in progress");
  const done = answers.find((one) => one.argv.includes("--done"))!;
  const doneCalls = p.calls().filter((one) => one.ids?.rid === done.rid).map((one) => `${one.call} ${one.ids!.corr === CORR}`);
  assert.deepEqual(doneCalls.filter((one) => !one.startsWith("open")), ["check true", "sync true"], "--done checks and syncs in the task's flow");
  const doneEvent = received.find((one) => one.data.event.type === "done");
  assert.equal(doneEvent.trace.rid, done.rid, "the answer names the run that made it");
  // Its send is a request of its own (the outbox's), in the same flow, caused by that run.
  const send = hubRecords(p.root).find((one) => one.t === "outbox" && one.event === doneEvent.id)!;
  assert.deepEqual([send.result, send.corr, send.parent], ["sent", CORR, done.rid]);
  assert.equal(p.calls().find((one) => one.call === "send" && one.detail === doneEvent.id)!.ids!.corr, CORR);
  // The hub log: the delivery, each answer queued and sent, the sync, all under one id.
  const flow = hubRecords(p.root).filter((one) => one.corr === CORR);
  const kinds = flow.map((one) => `${one.t}${one.t === "event.out" ? ` ${one.envelope.data.event.type}` : one.t === "sync" ? ` ${one.why}` : ""}`);
  for (const kind of ["event.in", "event.out received", "event.out accept", "event.out start", "event.out done", "outbox", "sync done", "call"]) assert.ok(kinds.includes(kind), `${kind} in ${kinds.join(", ")}`);
  const delivery = flow.find((one) => one.t === "event.in")!;
  assert.equal(delivery.acted, "stored");
  assert.equal(delivery.envelope.trace.corr, CORR);
  assert.equal(delivery.queued, received[0].id, "the automatic received it queued");
});

test("a task from a hub that sends no ids takes its first delivery's request id, kept on later copies; a hub's new id replaces it with a note", async (t) => {
  const p = await project(t);
  p.setHub({ events: [taskEvent(1, stubTask())] });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  const delivery = hubRecords(p.root).find((one) => one.t === "event.in")!;
  const corr = storedTask(p.state, "task-1")!.corr!;
  assert.equal(corr, delivery.rid, "the first delivery's request id");
  assert.equal(delivery.corr, corr);
  assert.ok(hubRecords(p.root).some((one) => one.t === "note" && one.code === "hub sends no ids"), "said once in the run that asked the hub");
  p.setHub({ events: [taskEvent(1, stubTask()), taskEvent(2, stubTask({ title: "Keep values for two days" }))] });
  assert.equal(p.cli(["hub", "tasks"]).code, 0);
  assert.equal(storedTask(p.state, "task-1")!.corr, corr, "a later copy without ids keeps it");
  p.setHub({ events: [taskEvent(1, stubTask()), taskEvent(2, stubTask()), traced(3, stubTask({ title: "Keep values for three days" }))] });
  assert.equal(p.cli(["hub", "tasks"]).code, 0);
  assert.equal(storedTask(p.state, "task-1")!.corr, CORR, "the hub is the origin of a task's flow");
  const note = hubRecords(p.root).find((one) => one.t === "note" && one.code === "corr replaced")!;
  assert.deepEqual([note.from, note.to, note.task.number], [corr, CORR, "T-1"]);
  // Every record carries a correlation id, ids or not.
  for (const one of hubRecords(p.root)) assert.equal(typeof one.corr, "string", JSON.stringify(one));
});

test("--needs carries starts, the run's own request id; a resend from the outbox sends the same bytes", async (t) => {
  const p = await project(t);
  p.setHub({ events: [traced(1, stubTask())] });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  assert.equal(p.cli(["hub", "task", "T-1", "--accept"]).code, 0);
  p.setHub({ down: true });
  const needs = p.cli(["hub", "task", "T-1", "--needs", "A reminder worker", "--brief", "Reminders need their own worker."]);
  assert.equal(needs.code, 0, needs.stderr);
  const queued = p.state.outbox()[0]!.event;
  const run = commandRuns(p.root).find((one) => one.argv.includes("--needs"))!;
  assert.deepEqual(queued.trace, { rid: run.rid, corr: CORR, starts: run.rid }, "the further flow starts at this run");
  p.setHub({ down: false });
  assert.equal(p.cli(["hub", "tasks"]).code, 0);
  const sent = (p.hub().received as Json[]).find((one) => one.id === queued.id);
  assert.equal(JSON.stringify(sent), JSON.stringify(queued), "the outbox keeps the whole envelope: the same bytes, the same ids");
  const outbox = hubRecords(p.root).filter((one) => one.t === "outbox" && one.event === queued.id).map((one) => [one.result, one.attempts]);
  assert.deepEqual(outbox, [["kept", 1], ["sent", 2]]);
});

// ---- connect: the active rule, records ------------------------------------------------------------------------------

class StepClock implements Clock {
  time = Date.parse("2026-03-01T10:00:00Z");
  #timers: { at: number; run: () => void; id: number }[] = [];
  #id = 0;
  now(): number { return this.time; }
  setTimeout(run: () => void, ms: number): unknown { const id = ++this.#id; this.#timers.push({ at: this.time + ms, run, id }); return id; }
  clearTimeout(handle: unknown): void { this.#timers = this.#timers.filter((one) => one.id !== handle); }
  random(): number { return 0.5; }
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      this.#timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.#timers[0];
      if (!next || next.at > end) break;
      this.#timers.shift();
      this.time = Math.max(this.time, next.at);
      next.run();
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    }
    this.time = end;
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  }
}

function fakeWatch(): { factory: WatchFactory; fire: (path: string) => void } {
  let onChange: ((path: string) => void) | null = null;
  return { factory: (_targets, change) => { onChange = change; return { close() { onChange = null; } }; }, fire: (path) => onChange?.(path) };
}

/** The `sync` call the stub got after a save, as connect made it: its correlation id. */
async function syncAfterSave(p: Awaited<ReturnType<typeof project>>, words: string): Promise<{ corr: string; record: Json }> {
  const clock = new StepClock();
  const watch = fakeWatch();
  const started = await openConnect(p.options, { clock, watch: watch.factory, print: () => {}, signals: false });
  assert.ok("connection" in started, JSON.stringify(started));
  await clock.advance(100);
  const before = p.calls().filter((one) => one.call === "sync").length;
  writeFileSync(join(p.root, "pal/_map.pal"), `!! [kept] ${words}\n`);
  watch.fire(join(p.root, "pal/_map.pal"));
  await clock.advance(2500);
  const syncs = p.calls().filter((one) => one.call === "sync");
  assert.equal(syncs.length, before + 1, "one sync after the save");
  await started.connection.stop(0);
  const record = hubRecords(p.root).filter((one) => one.t === "sync" && one.why === "files changed").at(-1);
  return { corr: syncs.at(-1)!.ids!.corr, record };
}

test("with one task in progress connect's sync carries its correlation id; with two, neither (PAL does not pick)", async (t) => {
  const p = await project(t);
  p.setHub({ events: [traced(1, stubTask()), traced(2, stubTask({ id: "task-2", number: "T-2" }), "01HUBC0RRE1AT10N00000000BB")] });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  for (const args of [["hub", "task", "T-1", "--accept"], ["hub", "task", "T-1", "--start"]]) assert.equal(p.cli(args).code, 0);
  const one = await syncAfterSave(p, "the app keeps every value");
  assert.equal(one.corr, CORR);
  assert.equal(one.record.corr, CORR);
  assert.deepEqual(one.record.files, ["pal/_map.pal"]);
  assert.equal(one.record.result, "synced");
  assert.equal(one.record.waited_ms, 2000);
  for (const args of [["hub", "task", "T-2", "--accept"], ["hub", "task", "T-2", "--start"]]) assert.equal(p.cli(args).code, 0);
  const two = await syncAfterSave(p, "the app keeps each value");
  assert.ok(two.corr !== CORR && two.corr !== "01HUBC0RRE1AT10N00000000BB", "its own flow");
  assert.equal(two.record.corr, two.record.rid, "a sync of its own: corr is its own request id");
  const context = p.cli(["context", "app/main.py:2"]);
  assert.equal(context.code, 0);
  const run = commandRuns(p.root).at(-1)!;
  assert.deepEqual([run.corr_by, run.flows.active.sort()], ["own", ["T-1", "T-2"]]);
});

test("every record type is written where it happens, with its fields; each acted word; a refusal; the plugin's reports kept to the contract", async (t) => {
  const p = await project(t, { reports: true });
  p.setHub({
    events: [
      traced(1, stubTask()),
      { v: 1, id: "01J000000000000000000000Q2", seq: 2, kind: "query", ts: "2026-03-01T09:01:00Z", data: { question: "?" } },
      taskEvent(3, { ...stubTask({ id: "task-9" }), schema: "pal-hub-task/9" }),
      traced(4, stubTask({ title: "Keep values for two days" })),
      traced(1, stubTask({ title: "An older copy" }), CORR),
    ].map((one, at) => (at === 4 ? { ...one, id: "01J00000000000000000000OLD", seq: 1 } : one)),
  });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  // Delivered again: seen before; and an older copy under a new id.
  p.setHub({ events: [traced(4, stubTask({ title: "Keep values for two days" })), { ...traced(1, stubTask({ title: "Older" })), id: "01J00000000000000000000OL2", seq: 5 }] });
  p.state.setCursor(3, new Date());
  assert.equal(p.cli(["hub", "tasks"]).code, 0);
  const all = hubRecords(p.root);
  const acted = all.filter((one) => one.t === "event.in").map((one) => one.acted);
  for (const word of ["stored", "ignored: unknown kind", "ignored: unreadable", "seen before"]) assert.ok(acted.includes(word), `${word} in ${acted.join(", ")}`);
  assert.match(all.find((one) => one.acted === "ignored: unreadable")!.problem, /pal-hub-task\/9/);
  // A refusal.
  p.setHub({ refuseMoves: true });
  assert.equal(p.cli(["hub", "task", "T-1", "--ask", "Which values?"]).code, 1);
  const refused = hubRecords(p.root).find((one) => one.t === "outbox" && one.result === "refused")!;
  assert.match(refused.message, /409, move_refused/);
  // Each type, with the fields every line has.
  const types = new Set(hubRecords(p.root).map((one) => one.t));
  for (const type of ["run", "call", "exchange", "event.in", "event.out", "outbox", "sync", "conn"]) assert.ok(types.has(type), `${type} in ${[...types].join(", ")}`);
  for (const one of hubRecords(p.root)) {
    assert.equal(one.v, 1);
    assert.ok(typeof one.at === "string" && typeof one.mono === "number" && typeof one.rid === "string" && typeof one.corr === "string", JSON.stringify(one));
  }
  const run = hubRecords(p.root).find((one) => one.t === "run")!;
  assert.deepEqual([run.schema, run.log, run.contract, run.plugin.id, run.project, run.command], ["pal-log/1", "hub", HUB_CONTRACT, "stub", "acme", "hub connect"]);
  assert.equal(run.client, p.state.clientId());
  // The plugin's reports: the contract's fields only; parent is the call's request.
  const exchange = hubRecords(p.root).find((one) => one.t === "exchange" && one.what === "sync")!;
  assert.deepEqual(Object.keys(exchange).filter((key) => !["v", "t", "rid", "parent", "corr", "at", "mono"].includes(key)).sort(),
    ["attempt", "hubAt", "hubRid", "ms", "note", "outcome", "receivedBytes", "sentBytes", "what"]);
  const syncCall = hubRecords(p.root).find((one) => one.t === "call" && one.method === "sync")!;
  assert.equal(exchange.parent, syncCall.rid);
  assert.ok(!hubRecords(p.root).some((one) => one.t === "note" && one.code === "plugin reports nothing"));
  // No token anywhere in either log.
  for (const folder of [".pal/hub/log", ".pal/log"]) {
    for (const one of records(p.root, folder)) assert.ok(!JSON.stringify(one).includes(TOKEN), `no token in ${folder}: ${JSON.stringify(one).slice(0, 200)}`);
  }
});

test("a plugin that reports nothing is said once per run; with PAL_LOG=0 no hub log is written, and the ids still travel", async (t) => {
  const p = await project(t);
  p.setHub({ events: [traced(1, stubTask())] });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  assert.equal(hubRecords(p.root).filter((one) => one.t === "note" && one.code === "plugin reports nothing").length, 1);
  rmSync(join(p.root, ".pal/hub/log"), { recursive: true, force: true });
  rmSync(join(p.root, ".pal/log"), { recursive: true, force: true });
  assert.equal(p.cli(["hub", "task", "T-1", "--accept"], { PAL_LOG: "0" }).code, 0);
  assert.ok(!existsSync(join(p.root, ".pal/hub/log")) && !existsSync(join(p.root, ".pal/log")));
  const accept = (p.hub().received as Json[]).find((one) => one.data.event.type === "accept");
  assert.equal(accept.trace.corr, CORR, "the task's id travels whether or not the machine logs");
});

test("a hub log that cannot be written changes no command's output, exit code or state", async (t) => {
  const run = async (block: boolean) => {
    const p = await project(t);
    p.setHub({ events: [traced(1, stubTask())] });
    if (block) {
      mkdirSync(join(p.root, ".pal/hub"), { recursive: true });
      writeFileSync(join(p.root, ".pal/hub/log"), "not a folder\n");
    }
    const env = block ? {} : { PAL_LOG: "0" };
    const outs = [["hub", "connect", "--once"], ["hub", "task", "T-1", "--accept"], ["hub", "task", "T-1"], ["hub", "push"]].map((args) => p.cli(args, env));
    const files = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => !name.startsWith("log") && !name.endsWith(".lock")).sort() : [];
    return { outs: outs.map((one) => ({ code: one.code, stdout: one.stdout.replace(/\d\d:\d\d(:\d\d)?/g, "<t>"), stderr: one.stderr })), files: files(join(p.root, ".pal/hub")), state: storedTask(p.state, "task-1")!.answered!.type };
  };
  const blocked = await run(true);
  const off = await run(false);
  assert.deepEqual(blocked.outs, off.outs);
  assert.deepEqual(blocked.files, off.files);
  assert.equal(blocked.state, off.state);
  for (const one of blocked.outs) assert.equal(one.code, 0, one.stderr);
});

test("hub log folders ignore themselves and start with the run record", async (t) => {
  const p = await project(t);
  p.setHub({ events: [] });
  assert.equal(p.cli(["hub", "push"]).code, 0);
  assert.equal(readFileSync(join(p.root, ".pal/hub/log/.gitignore"), "utf8"), "*\n");
  const [first, ...rest] = hubRecords(p.root);
  assert.equal(first.t, "run");
  const pushRun = commandRuns(p.root).find((one) => one.argv[1] === "push")!;
  assert.equal(first.rid, pushRun.rid, "the hub log's file and run record are the command run's request");
  const sync = rest.find((one) => one.t === "sync")!;
  assert.deepEqual([sync.why, sync.result, sync.rid, sync.corr], ["push", "synced", pushRun.rid, pushRun.corr]);
  assert.equal(typeof sync.snapshot.digest, "string");
  // A command that never touches a hub writes no hub log file.
  const before = hubRecords(p.root).length;
  assert.equal(p.cli(["hub", "status"]).code, 0);
  assert.equal(hubRecords(p.root).length, before);
});

test("a push or a --done whose hub cannot be reached before the sync still writes a sync record, failed, with the error's kind", async (t) => {
  const p = await project(t);
  p.setHub({ down: true });
  assert.equal(p.cli(["hub", "push"]).code, 1);
  const failedPush = hubRecords(p.root).filter((one) => one.t === "sync");
  assert.deepEqual(failedPush.map((one) => [one.why, one.result, one.error, one.version]), [["push", "failed", "unreachable", null]]);
  assert.equal(typeof failedPush[0].snapshot?.digest, "string", "the snapshot it would have sent is named");
  p.setHub({ down: false, events: [traced(1, stubTask())] });
  assert.equal(p.cli(["hub", "connect", "--once"]).code, 0);
  for (const step of [["--accept"], ["--start"]]) assert.equal(p.cli(["hub", "task", "T-1", ...step]).code, 0);
  rmSync(join(p.root, ".pal/hub/log"), { recursive: true, force: true });
  p.setHub({ down: true });
  assert.notEqual(p.cli(["hub", "task", "T-1", "--done", "Values are kept for a day."]).code, 0);
  const failedDone = hubRecords(p.root).filter((one) => one.t === "sync");
  assert.deepEqual(failedDone.map((one) => [one.why, one.result, one.error, one.corr]), [["done", "failed", "unreachable", CORR]]);
});

test("hub status after failed syncs: how many failed since the last sync, the last one's time, command and words; last contact from the hub's last answer", async (t) => {
  const p = await project(t, { reports: true });
  assert.equal(p.cli(["hub", "push"]).code, 0);
  const before = p.cli(["hub", "status"]).stdout;
  assert.doesNotMatch(before, /failed/);
  writeFileSync(join(p.root, "pal/_map.pal"), `${MAP}!! [kept_long] the app keeps what it is given for a day\n`);
  // What the dry run says the push sends: hub status counts the same, by the same code.
  const dry = /the push sends (\d+ items?: [^\n]+)/.exec(p.cli(["hub", "push", "--dry-run"]).stdout)![1]!;
  // The hub answers the check, then the sync breaks off; then it is not reached at all.
  p.setHub({ syncBreaks: true });
  assert.equal(p.cli(["hub", "push"]).code, 1);
  const answered = hubRecords(p.root).filter((one) => one.t === "exchange" && one.outcome === "200").at(-1)!.at as string;
  p.setHub({ syncBreaks: false, down: true });
  assert.equal(p.cli(["hub", "push"]).code, 1);
  const status = p.cli(["hub", "status"]).stdout;
  // Times in local time to the second, the date only when not today (here: today).
  const local = (iso: string) => { const at = new Date(iso); return [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":"); };
  assert.match(status, /\n {2}2 syncs failed since; the last at (\d{4}-\d\d-\d\d )?\d\d:\d\d:\d\d \(hub push\):\n {4}no answer from the hub\n/);
  assert.ok(status.replace(/\n +/g, " ").includes(`; last contact ${local(answered)}\n`), status);
  assert.ok(status.replace(/\n +/g, " ").includes(`the map has changed since: ${dry.replace(/^(\d+ items?): /, "$1 to send: ")}; pal-cli hub push sends them`), status);
  const json = JSON.parse(p.cli(["hub", "status", "--json"]).stdout) as Json;
  assert.equal(json.fields?.lastContact ?? json.lastContact, answered);
  // A sync that reaches the hub ends the count.
  p.setHub({ down: false });
  assert.equal(p.cli(["hub", "push"]).code, 0);
  assert.doesNotMatch(p.cli(["hub", "status"]).stdout, /failed/);
});
