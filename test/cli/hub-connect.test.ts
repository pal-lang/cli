import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginTrust } from "../../src/cli/plugins.js";
import { Backoff, type Clock, Debouncer, MAX_BACKOFF_MS, openConnect, type WatchFactory } from "../../src/hub/connect.js";
import { hubPush } from "../../src/hub/commands.js";
import { HubState } from "../../src/hub/state.js";
import { stubPlugin, stubSettings } from "../hub-fixture.js";
import { ENV, repository, toml } from "../repository.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");

/** A clock that moves only when told; timers run in time order as it moves. */
class FakeClock implements Clock {
  time = Date.parse("2026-03-01T10:00:00Z");
  #timers: { at: number; run: () => void; id: number }[] = [];
  #id = 0;
  randomValue = 0.5;
  now(): number { return this.time; }
  setTimeout(run: () => void, ms: number): unknown {
    const id = ++this.#id;
    this.#timers.push({ at: this.time + ms, run, id });
    return id;
  }
  clearTimeout(handle: unknown): void { this.#timers = this.#timers.filter((one) => one.id !== handle); }
  random(): number { return this.randomValue; }
  /** Moves by `ms`, running each timer due on the way at its own time. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      this.#timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.#timers[0];
      if (!next || next.at > end) break;
      this.#timers.shift();
      this.time = Math.max(this.time, next.at);
      next.run();
      await settle();
    }
    this.time = end;
    await settle();
  }
  /** Jumps without running the timers on the way (the machine slept). */
  jump(ms: number): void { this.time += ms; }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

test("changes close together sync once: 0.6 s after the last when nothing synced for 10 s, else two seconds after the last", async () => {
  const clock = new FakeClock();
  const fired: number[] = [];
  const debounce = new Debouncer(clock, () => fired.push(clock.now()));
  const start = clock.now();
  for (let i = 0; i < 3; i++) {
    debounce.change();
    await clock.advance(500);
  }
  await clock.advance(5000);
  assert.deepEqual(fired.map((at) => at - start), [1000 + 600], "after a quiet spell: soon after the last");
  // Saves again within ten seconds of that sync: a run of saves, sent as one, two seconds after the last.
  const again = clock.now();
  for (let i = 0; i < 3; i++) {
    debounce.change();
    await clock.advance(500);
  }
  await clock.advance(5000);
  assert.deepEqual(fired.slice(1).map((at) => at - again), [1000 + 2000]);
  // Ten seconds after the last sync, a lone save is sent 0.6 s later again.
  await clock.advance(10_000);
  const lone = clock.now();
  debounce.change();
  await clock.advance(5000);
  assert.deepEqual(fired.slice(2).map((at) => at - lone), [600]);
});

test("a burst of changes longer than ten seconds syncs at ten seconds, and again after it ends", async () => {
  const clock = new FakeClock();
  const fired: number[] = [];
  const debounce = new Debouncer(clock, () => fired.push(clock.now()));
  const start = clock.now();
  for (let i = 0; i < 24; i++) {
    debounce.change();
    await clock.advance(500);
  }
  await clock.advance(5000);
  assert.deepEqual(fired.map((at) => at - start), [10_000, 11_500 + 2000]);
});

test("the waits after a lost connection grow from one second to a minute, jittered within half of each step", () => {
  const clock = new FakeClock();
  const low = new Backoff(clock);
  clock.randomValue = 0;
  assert.deepEqual(Array.from({ length: 8 }, () => low.next()), [500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
  const high = new Backoff(clock);
  clock.randomValue = 1;
  assert.deepEqual(Array.from({ length: 8 }, () => high.next()), [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, MAX_BACKOFF_MS]);
  assert.equal(high.next(90_000), 90_000, "a longer Retry-After wins");
  high.held(59_000);
  assert.equal(high.step, MAX_BACKOFF_MS);
  high.held(60_000);
  assert.equal(high.next(), 1000);
});

/** A project with the stub hub, trusted, with a token. */
async function connectProject(t: TestContext) {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python" }),
    "pal/_map.pal": "!! [kept] the app keeps what it is given\n",
    "app/main.py": "def keep(value):\n    return value\n",
  });
  const hubDir = mkdtempSync(join(tmpdir(), "pal-stub-hub-"));
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => { rmSync(hubDir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  stubPlugin(root);
  writeFileSync(join(root, "pal-hub.toml"), stubSettings(hubDir));
  writeFileSync(join(root, ".pal", "hub.toml"), "token = \"t-123\"\n");
  assert.equal((await pluginTrust(root, "hub", "stub", { home, cwd: root })).exitCode, 0);
  const env = { ...ENV, PAL_HOME: home, PAL_HUB: "", PAL_HUB_URL: "", PAL_HUB_TOKEN: "" };
  const calls = () => existsSync(join(hubDir, "calls.log")) ? readFileSync(join(hubDir, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { call: string; detail: Json }) : [];
  const setHub = (change: Record<string, unknown>) => {
    const path = join(hubDir, "hub.json");
    const hub = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { version: 0, digest: null, items: {}, events: [], sent: [], acked: null, refuse: null, down: false };
    writeFileSync(path, JSON.stringify({ ...hub, ...change }));
  };
  return { root, env, home, calls, setHub, options: { root, cwd: root, home, env } };
}

/** Watchers the test fires by hand. */
function fakeWatch(): { factory: WatchFactory; fire: (path: string) => void } {
  let onChange: ((path: string) => void) | null = null;
  return { factory: (_targets, change) => { onChange = change; return { close() { onChange = null; } }; }, fire: (path) => onChange?.(path) };
}

test("connect syncs at start, once after a burst of saves, and stops with no lock left", async (t) => {
  const project = await connectProject(t);
  const clock = new FakeClock();
  const watch = fakeWatch();
  const lines: string[] = [];
  const started = await openConnect(project.options, { clock, watch: watch.factory, print: (line) => lines.push(line), signals: false });
  assert.ok("connection" in started, JSON.stringify(started));
  await clock.advance(100);
  const syncs = () => project.calls().filter((one) => one.call === "sync").length;
  assert.equal(syncs(), 1);
  assert.ok(existsSync(join(project.root, ".pal/hub/connect.lock")));

  writeFileSync(join(project.root, "pal/_map.pal"), "!! [kept] the app keeps every value it is given\n");
  for (let i = 0; i < 3; i++) {
    watch.fire(join(project.root, "pal/_map.pal"));
    await clock.advance(400);
  }
  assert.equal(syncs(), 1, "nothing is sent while saves keep coming");
  await clock.advance(2500);
  assert.equal(syncs(), 2);

  // A second process is refused while this one holds the lock.
  const second = spawnSync(process.execPath, [MAIN, "hub", "connect", "--once"], { cwd: project.root, env: project.env, encoding: "utf8" });
  assert.equal(second.status, 1);
  assert.match(second.stderr, new RegExp(`pal-cli hub connect already runs for this project \\(pid ${process.pid}, since \\d\\d:\\d\\d:\\d\\d\\)`));

  await started.connection.stop(0);
  assert.equal(await started.connection.done, 0);
  assert.ok(!existsSync(join(project.root, ".pal/hub/connect.lock")));
  assert.match(lines.join("\n"), /stopped/);
});

test("a lost connection reconnects after a wait; a clock that jumped reopens at once from the cursor", async (t) => {
  const project = await connectProject(t);
  project.setHub({ events: [{ seq: 1, id: "01J000000000000000000000AA", kind: "snapshot.wanted", at: "2026-03-01T10:00:00Z", body: {} }] });
  const clock = new FakeClock();
  const lines: string[] = [];
  const started = await openConnect(project.options, { clock, watch: fakeWatch().factory, print: (line) => lines.push(line), signals: false });
  assert.ok("connection" in started);
  await clock.advance(100);
  const opens = () => project.calls().filter((one) => one.call === "open");
  assert.equal(opens().length, 1);
  assert.equal(new HubState(project.root).cursor()?.after, 1);

  clock.jump(120_000);
  await clock.advance(5000);
  assert.equal(opens().length, 2);
  assert.match(lines.join("\n"), /the clock jumped/);
  assert.equal(opens()[1]!.detail.after, 1, "it reopens from the cursor");

  await started.connection.stop(0);
});

test("reconnected to a hub that lost its data: connect says so in one line and sends the whole snapshot again", async (t) => {
  const project = await connectProject(t);
  const clock = new FakeClock();
  const lines: string[] = [];
  const started = await openConnect(project.options, { clock, watch: fakeWatch().factory, print: (line) => lines.push(line), signals: false });
  assert.ok("connection" in started);
  await clock.advance(100);
  const syncs = () => project.calls().filter((one) => one.call === "sync").length;
  assert.equal(syncs(), 1);
  // The hub loses what it held; the connection is made again (here after the machine slept).
  project.setHub({ version: 0, digest: null, items: {} });
  clock.jump(120_000);
  await clock.advance(5000);
  const said = lines.join("\n");
  assert.match(said, /the hub no longer holds version 1 \(it holds no snapshot\): sending the whole snapshot again\n.*synced version 1: the whole, 1 intent$/m);
  assert.equal(syncs(), 2);
  assert.equal(said.match(/no longer holds/g)?.length, 1, "said once");
  await started.connection.stop(0);
});

test("hub connect --once and hub push to a hub that lost its data: each says so in one line, in the same words, and sends the whole", async (t) => {
  const project = await connectProject(t);
  const once = async () => {
    const lines: string[] = [];
    const started = await openConnect({ ...project.options, once: true }, { clock: new FakeClock(), print: (line) => lines.push(line), signals: false });
    assert.ok("connection" in started);
    assert.equal(await started.connection.done, 0);
    return lines.join("\n");
  };
  assert.doesNotMatch(await once(), /no longer holds/);
  project.setHub({ version: 0, digest: null, items: {} });
  assert.match(await once(), /the hub no longer holds version 1 \(it holds no snapshot\): sending the whole snapshot again\n.*synced version 1: the whole, 1 intent$/m);
  project.setHub({ version: 0, digest: null, items: {} });
  const pushed = await hubPush(project.options);
  assert.equal(pushed.exitCode, 0, pushed.stderr.join("\n"));
  assert.match(pushed.text, /^the hub no longer holds version 1 \(it holds no snapshot\): sending the whole snapshot again\nPushed version 1: 1 intent \(whole\)\.\n/);
  assert.doesNotMatch((await hubPush(project.options)).text, /no longer holds/, "said only when it is so");
});

test("connected is said only once the hub answers: a hub that is down gives connection lost and no connected line", async (t) => {
  const project = await connectProject(t);
  project.setHub({ down: true });
  const clock = new FakeClock();
  const lines: string[] = [];
  const started = await openConnect(project.options, { clock, watch: fakeWatch().factory, print: (line) => lines.push(line), signals: false });
  assert.ok("connection" in started);
  await clock.advance(100);
  assert.doesNotMatch(lines.join("\n"), /connected/);
  assert.match(lines.join("\n"), /connection lost \(no answer from the hub\): retrying in \d+ s/);
  project.setHub({ down: false });
  await clock.advance(2000);
  assert.match(lines.join("\n"), /connected, from the hub's current state/);
  await started.connection.stop(0);
});

test("hub connect --once syncs, drains the events and ends", async (t) => {
  const project = await connectProject(t);
  const clock = new FakeClock();
  const lines: string[] = [];
  const started = await openConnect({ ...project.options, once: true }, { clock, print: (line) => lines.push(line), signals: false });
  assert.ok("connection" in started);
  assert.equal(await started.connection.done, 0);
  assert.deepEqual(project.calls().map((one) => one.call).filter((call) => call !== "check"), ["sync", "open"]);
  assert.ok(!existsSync(join(project.root, ".pal/hub/connect.lock")));
});
