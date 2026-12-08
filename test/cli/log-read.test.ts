import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { ulid } from "@pal-lang/sdk/hub";
import { pluginTrust } from "../../src/cli/plugins.js";
import { timelineHead, timelineLines } from "../../src/log/commands.js";
import { saidNext } from "../../src/log/export.js";
import { readLogs } from "../../src/log/read.js";
import { stubPlugin, stubSettings, stubTask, taskEvent } from "../hub-fixture.js";
import { ENV, git, toml } from "../repository.js";

// Reading the logs: pal-cli log, log show, log export (names replaced, --no-output, --sqlite), log off and on. The logs
// are made by really running pal-cli against the stub hub plugin, in temporary folders with their own PAL_HOME: no
// test writes a log into the repository or the user's home.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");
const TOKEN = "t-log-read-secret-4711";
const CORR = "01LOGREADC0RRE1AT10N0000AA";
/** The names in named fields: the task's author, its thread, who agreed on the hub, and git's user.name here. */
const AUTHOR = "Amina Kowalski";
const THREAD = "Bob Tanaka";
const AGREED = "Chidi Okafor";
const GROUND = "Dara Lindqvist";
const NAMES = [AUTHOR, THREAD, AGREED, GROUND];
/** An e-mail-shaped string, built here so no address is written in the source. */
const MAIL = ["amina.k", "example.invalid"].join("@");

interface Fixture {
  root: string;
  home: string;
  hubDir: string;
  env: Record<string, string>;
  /** What one run printed, to compare with what the log kept. */
  printed: { context: string; contextRid: string; task: string; taskRid: string };
  cli(args: string[], extra?: Record<string, string>, cwd?: string): { code: number | null; stdout: string; stderr: string };
}

let fx: Fixture;
const temps: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

/** Every record of one log, file by file, read here without pal-cli's reader. */
function rawRecords(root: string, folder: string): { file: string; record: Json }[] {
  const dir = join(root, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((day) => /^\d{4}-\d\d-\d\d$/.test(day)).sort().flatMap((day) => readdirSync(join(dir, day)).sort()
    .flatMap((name) => readFileSync(join(dir, day, name), "utf8").split("\n").filter((line) => line.trim())
      .flatMap((line) => { try { return [{ file: `${day}/${name}`, record: JSON.parse(line) }]; } catch { return []; } })));
}

/** The request id of the last run of these words. */
const ridOf = (root: string, args: string[]) => rawRecords(root, ".pal/log").map((one) => one.record)
  .filter((one) => one.t === "begin" && JSON.stringify(one.argv) === JSON.stringify(args)).at(-1)!.rid as string;

before(async () => {
  const root = temp("pal-log-read-");
  const home = temp("pal-log-home-");
  const hubDir = temp("pal-log-hub-");
  for (const [path, text] of Object.entries({
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python" }),
    "pal/_map.pal": "!! [kept] the app keeps what it is given\n",
    "app/main.py": "def keep(value):\n    # pal-intent: kept the app keeps what it is given\n    return value\n",
    ".gitignore": ".pal/\n",
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  stubPlugin(root);
  writeFileSync(join(root, "pal-hub.toml"), stubSettings(hubDir));
  writeFileSync(join(root, ".pal", "hub.toml"), `token = "${TOKEN}"\n`);
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "config", "user.name", GROUND);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "start");
  const trust = await pluginTrust(root, "hub", "stub", { home, cwd: root });
  assert.equal(trust.exitCode, 0);
  const env: Record<string, string> = Object.fromEntries(Object.entries({ ...ENV, PAL_HOME: home, PAL_HUB: "", PAL_HUB_URL: "", PAL_HUB_TOKEN: "", NO_COLOR: "1" })
    .filter(([name, value]) => value !== undefined && !["PAL_LOG", "PAL_CORRELATION_ID", "PAL_PARENT_REQUEST_ID", "PAL_LOG_DAYS", "PAL_LOG_MB"].includes(name))) as Record<string, string>;
  const hubFile = join(hubDir, "hub.json");
  const hub = (): Json => existsSync(hubFile) ? JSON.parse(readFileSync(hubFile, "utf8")) : {};
  const setHub = (change: Record<string, unknown>) => writeFileSync(hubFile, JSON.stringify({ version: 0, digest: null, items: {}, events: [], sent: [], received: [], acked: null, refuse: null, down: false, ...hub(), ...change }));
  const cli = (args: string[], extra: Record<string, string> = {}, cwd = root) => {
    const ran = spawnSync(process.execPath, [MAIN, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8" });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  const task = stubTask({
    author: { name: AUTHOR, role: "product owner" },
    brief: `Keep what customers give for a day. Ask amina kowalski, or write to ${MAIL}. The Bob Tanakas of this world agree.`,
    thread: [{ at: "2026-03-01T09:00:00Z", from: "hub", who: THREAD, text: `${AUTHOR} asked for a day.` }],
    agreed: [{ slug: "kept", digest: "e".repeat(64), words: "the app keeps what it is given", by: AGREED, at: "2026-03-01T09:00:00Z" }],
  });
  setHub({ events: [{ ...taskEvent(1, task), trace: { rid: ulid(), corr: CORR } }] });
  fx = { root, home, hubDir, env, printed: { context: "", contextRid: "", task: "", taskRid: "" }, cli };
  const steps: [string[], number][] = [
    [["hub", "connect", "--once"], 0],
    [["hub", "task", "T-1"], 0],
    [["context", "app/main.py:2"], 0],
    [["hub", "task", "T-1", "--ask", `Does ${THREAD} agree?`], 0],
    [["hub", "task", "T-1", "--accept"], 0],
    [["hub", "task", "T-1", "--start"], 0],
    [["context", "app/main.py:2", "--brief"], 0],
    [["hub", "task"], 2],
  ];
  for (const [args, code] of steps) {
    // The author answers the question on the hub before the next answer.
    if (args.includes("--accept")) {
      const answered = { ...task, state: "sent", thread: [...(task["thread"] as unknown[]), { at: "2026-03-01T10:00:00Z", from: "hub", who: AUTHOR, text: "Yes, he does." }] };
      setHub({ events: [...hub().events, { ...taskEvent(2, answered, "01J000000000000000000000A2"), trace: { rid: ulid(), corr: CORR } }] });
    }
    const ran = cli(args);
    assert.equal(ran.code, code, `${args.join(" ")}: ${ran.stderr}`);
    if (args[0] === "context" && args.length === 2) fx.printed.context = ran.stdout;
    if (args.join(" ") === "hub task T-1") fx.printed.task = ran.stdout;
  }
  // A refusal: the hub refuses the next answer.
  setHub({ refuseMoves: true });
  assert.equal(cli(["hub", "task", "T-1", "--done", "Values are kept for a day."]).code, 1);
  setHub({ refuseMoves: false });
  fx.printed.contextRid = ridOf(root, ["context", "app/main.py:2"]);
  fx.printed.taskRid = ridOf(root, ["hub", "task", "T-1"]);
});

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** The bundle's two files as records, and its whole text (for searching). */
function bundle(dir: string): { commands: Json[]; hub: Json[]; manifest: Json; text: string } {
  const lines = (name: string) => gunzipSync(readFileSync(join(dir, name))).toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const commands = lines("commands.jsonl.gz");
  const hub = lines("hub.jsonl.gz");
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const text = [readFileSync(join(dir, "manifest.json"), "utf8"), readFileSync(join(dir, "timeline.txt"), "utf8"), ...[...commands, ...hub].map((one) => JSON.stringify(one))].join("\n");
  return { commands, hub, manifest, text };
}

const wholeWord = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu");

// ---- Reading --------------------------------------------------------------------------------------------------------

test("reading: a truncated last line, an unknown record type and an unknown field are skipped or kept; a begin with no end is unfinished", () => {
  const copy = temp("pal-log-copy-");
  cpSync(join(fx.root, ".pal"), join(copy, ".pal"), { recursive: true });
  const before = readLogs(copy);
  const day = readdirSync(join(copy, ".pal/log")).filter((name) => /^\d{4}/.test(name)).sort().at(-1)!;
  const file = readdirSync(join(copy, ".pal/log", day)).sort().at(-1)!;
  appendFileSync(join(copy, ".pal/log", day, file), '{"v":1,"t":"later","rid":"X1234567","corr":"X1234567","at":"2026-03-01T09:00:00.000Z","new_field":1}\n{"v":1,"t":"end","rid":');
  const killed = rawRecords(fx.root, ".pal/log").find((one) => one.record.t === "begin")!.record;
  writeFileSync(join(copy, ".pal/log", day, "01KILLED0000000000000000AA.jsonl"), `${JSON.stringify({ ...killed, rid: "01KILLED0000000000000000AA", corr: "01KILLED0000000000000000AA", unknown: { kept: true } })}\n`);
  const logs = readLogs(copy);
  assert.equal(logs.unreadable, before.unreadable + 1, "the cut line is skipped and counted");
  const later = logs.entries.find((one) => one.record.t === "later");
  assert.equal(later?.record["new_field"], 1, "an unknown type is kept with its fields");
  const run = logs.runs.find((one) => one.rid === "01KILLED0000000000000000AA")!;
  assert.equal(run.end, null, "a begin with no end");
  assert.deepEqual(run.begin["unknown"], { kept: true }, "an unknown field is kept");
  assert.equal(logs.runs.length, before.runs.length + 1);
});

// ---- pal-cli log ----------------------------------------------------------------------------------------------------

test("pal-cli log: its counts equal a count made here from the same files; --since; --flows; nothing is contacted", () => {
  const callsBefore = existsSync(join(fx.hubDir, "calls.log")) ? readFileSync(join(fx.hubDir, "calls.log"), "utf8") : "";
  const commandRaw = rawRecords(fx.root, ".pal/log").map((one) => one.record);
  const hubRaw = rawRecords(fx.root, ".pal/hub/log").map((one) => one.record);
  const ran = fx.cli(["log", "--json"]);
  assert.equal(ran.code, 0, ran.stderr);
  const json = JSON.parse(ran.stdout);
  const begins = commandRaw.filter((one) => one.t === "begin");
  const ends = commandRaw.filter((one) => one.t === "end");
  assert.equal(json.counts.runs.all, begins.length);
  assert.equal(json.counts.runs.unfinished, begins.filter((one) => !ends.some((end) => end.rid === one.rid)).length);
  const exits: Record<string, number> = {};
  for (const end of ends) exits[String(end.exit)] = (exits[String(end.exit)] ?? 0) + 1;
  assert.deepEqual(json.counts.runs.exits, exits);
  assert.equal(json.counts.events_in.all, hubRaw.filter((one) => one.t === "event.in").length);
  assert.equal(json.counts.events_in.acted.stored, hubRaw.filter((one) => one.t === "event.in" && one.acted === "stored").length);
  assert.equal(json.counts.answers_out.all, hubRaw.filter((one) => one.t === "event.out").length);
  assert.equal(json.counts.answers_out.refused, hubRaw.filter((one) => one.t === "outbox" && one.result === "refused").length);
  assert.equal(json.counts.answers_out.refused, 1);
  assert.equal(json.counts.exchanges.all, hubRaw.filter((one) => one.t === "exchange").length);
  const corrs = new Set([...commandRaw, ...hubRaw.filter((one) => one.t !== "run")].map((one) => one.corr));
  assert.equal(json.counts.flows.all, corrs.size);
  assert.equal(json.counts.flows.of_a_task, 1);
  // Text: the same numbers, labelled.
  const text = fx.cli(["log"]).stdout;
  assert.match(text, /^log: on; local files only, nothing is sent anywhere/);
  assert.match(text, new RegExp(`runs +${begins.length + 1} +`), "the earlier log run is counted, this one is not");
  assert.match(text, /See \(one flow in order\): pal-cli log show [0-9A-Z]{26}/);
  // --since: a time after every record keeps none; one before all keeps all.
  const later = JSON.parse(fx.cli(["log", "--json", "--since", "2999-01-01"]).stdout);
  assert.equal(later.counts.runs.all, 0);
  const earlier = JSON.parse(fx.cli(["log", "--json", "--since", "2000-01-01"]).stdout);
  assert.ok(earlier.counts.runs.all >= begins.length);
  const bad = fx.cli(["log", "--since", "soon"]);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /^error: --since takes/);
  // --flows: every flow.
  const flows = JSON.parse(fx.cli(["log", "--flows", "--json"]).stdout);
  assert.equal(flows.flows.length, flows.counts.flows.all);
  assert.equal(flows.flows.filter((one: Json) => one.task === "T-1").length, 1);
  // No log form contacts the hub.
  assert.equal(existsSync(join(fx.hubDir, "calls.log")) ? readFileSync(join(fx.hubDir, "calls.log"), "utf8") : "", callsBefore);
});

test("pal-cli log off and on: off says so and still lists what is kept; PAL_LOG=0 says off too", () => {
  const off = fx.cli(["log", "off"]);
  assert.equal(off.code, 0, off.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(fx.root, ".pal", "log.json"), "utf8")), { enabled: false });
  assert.match(off.stdout, /deleting \.pal\/log\/ and \.pal\/hub\/log\/ removes them/);
  const files = rawRecords(fx.root, ".pal/log").length;
  const state = JSON.parse(fx.cli(["log", "--json"]).stdout);
  assert.equal(state.logging, "off");
  assert.ok(state.kept.command.files > 0 && state.counts.runs.all > 0, "what is kept is still listed");
  assert.equal(rawRecords(fx.root, ".pal/log").length, files, "nothing more is recorded");
  assert.match(fx.cli(["log"]).stdout, /Run \(switch it on again in this checkout\): pal-cli log on/);
  assert.equal(fx.cli(["log", "on"]).code, 0);
  assert.equal(existsSync(join(fx.root, ".pal", "log.json")), false);
  assert.equal(JSON.parse(fx.cli(["log", "--json"], { PAL_LOG: "0" }).stdout).why_off, "PAL_LOG=0 is set");
  assert.equal(JSON.parse(fx.cli(["log", "--json"]).stdout).logging, "on");
});

// ---- pal-cli log show -----------------------------------------------------------------------------------------------

test("log show: a task's number lists both logs' records of its flow in time order; a request id prints the output byte for byte", () => {
  // What the logs hold before this run: the run reading them records itself too, and leaves itself out.
  const expected = [...rawRecords(fx.root, ".pal/log"), ...rawRecords(fx.root, ".pal/hub/log").filter((one) => one.record.t !== "run")].filter((one) => one.record.corr === CORR);
  const ran = fx.cli(["log", "show", "t-1", "--json"]);
  assert.equal(ran.code, 0, ran.stderr);
  const json = JSON.parse(ran.stdout);
  assert.deepEqual([json.kind, json.corr, json.task], ["flow", CORR, "T-1"]);
  assert.equal(json.records.length, expected.length, "every record of the flow, from both logs");
  assert.ok(json.records.some((one: Json) => one.log === "command") && json.records.some((one: Json) => one.log === "hub"));
  for (let at = 1; at < json.records.length; at++) assert.ok(json.records[at - 1].at <= json.records[at].at, `time order at ${at}`);
  // Inside one run's file, ties in time go by mono.
  for (let at = 1; at < json.records.length; at++) {
    const [a, b] = [json.records[at - 1], json.records[at]];
    if (a.at === b.at && a.log === b.log && a.rid === b.rid && a.log === "command") assert.ok(a.mono <= b.mono);
  }
  const text = fx.cli(["log", "show", "T-1"]).stdout;
  assert.match(text, new RegExp(`^log show: flow ${CORR}, task T-1`));
  // One line per run: time, short id, exit, took, what was typed, then the facts of the hub records it caused.
  assert.match(text, /\n {2}time +id +exit +took {2}typed {2}· facts from the hub log\n/);
  // A fact of the whole flow is said once above the lines (this stub plugin reports no exchange), never on each line.
  assert.match(text, /\n {2}the hub plugin reported no exchange for \d+ runs\n\n {2}time/);
  assert.doesNotMatch(text, /plugin reports nothing|hub sends no ids|no hub request id/);
  // A run whose hub records say nothing new: its line alone.
  assert.match(text, new RegExp(`\\n {2}\\d\\d:\\d\\d:\\d\\d {2}${fx.printed.taskRid.slice(-6)} {2}0 +\\d+ ms {2}hub task T-1\\n`));
  // One fact beside what was typed; several, one a line under it, in the words hub connect and the task commands use.
  assert.match(text, /\n {2}\d\d:\d\d:\d\d {2}[0-9A-Z]{6} {2}0 +\d+ ms {2}hub task T-1 --start {2}· sent your answer \(start\)\n/);
  assert.match(text, /\n {2}\d\d:\d\d:\d\d {2}[0-9A-Z]{6} {2}0 +\d+ ms {2}hub task T-1 --accept\n {35}· the task changed: the author answered your question\n {35}· told the hub it was received\n {35}· sent your answer \(accept\)\n/);
  assert.match(text, /\n {2}\d\d:\d\d:\d\d {2}[0-9A-Z]{6} {2}0 +\d+ ms {2}hub connect --once\n {35}· the task arrived\n {35}· told the hub it was received\n/);
  const brief = ridOf(fx.root, ["context", "app/main.py:2", "--brief"]);
  assert.match(text, new RegExp(`\\n {2}\\d\\d:\\d\\d:\\d\\d {2}${brief.slice(-6)} {2}0 +\\d+ ms {2}context app/main\\.py:2 --brief\\n`));
  // A failed run says its failure once: the hub log's fact; what it printed is left to log show <id>.
  const done = /\n( {2}\d\d:\d\d:\d\d {2}[0-9A-Z]{6} {2}1 +\d+ ms {2}hub task T-1 --done [^\n]*\n(?: {35}[^\n]*\n)*)/.exec(text)![1]!;
  assert.match(done, /· the hub refused your answer \(done\): conflict;\n {37}kept in \.pal\/hub\/failed\/\n/);
  assert.doesNotMatch(done, /said:|send failed/);
  // A failed run with no hub fact: the first error it printed, on one line.
  assert.match(text, /\n {2}\d\d:\d\d:\d\d {2}[0-9A-Z]{6} {2}2 +\d+ ms {2}hub task {2}· said: missing required argument 'task'\n/);
  for (const line of text.split("\n")) assert.ok(line.length <= 100, `at most 100 columns: ${line}`);
  assert.ok(!text.includes("as printed"), "no output in the timeline");
  // The short id names the run: its line whole, with what it printed and how it was bound to the flow.
  const short = fx.cli(["log", "show", brief.slice(-6)]);
  assert.equal(short.code, 0, short.stderr);
  assert.match(short.stdout, new RegExp(`^log show: run ${brief}, flow ${CORR} \\(bound: active\\)`));
  // One run whole: its output between two rule lines, as it was printed.
  for (const [id, printed] of [[fx.printed.contextRid, fx.printed.context], [fx.printed.taskRid, fx.printed.task]] as const) {
    const one = fx.cli(["log", "show", id]);
    assert.equal(one.code, 0, one.stderr);
    const start = one.stdout.indexOf("as printed\n") + "as printed\n".length;
    const end = one.stdout.indexOf("---- end of stdout");
    assert.ok(start > 20 && end > start, one.stdout);
    assert.equal(one.stdout.slice(start, end), printed, "byte for byte");
  }
  // A prefix that names one id: a run of the task's flow is a request; a run that is its own flow is a flow.
  const inFlow = (json.records as Json[]).find((one) => one.t === "begin" && one.rid !== CORR)!.rid as string;
  const prefixed = JSON.parse(fx.cli(["log", "show", inFlow.slice(0, 22), "--json"]).stdout);
  assert.deepEqual([prefixed.kind, prefixed.rid], ["request", inFlow]);
  const alone = JSON.parse(fx.cli(["log", "show", fx.printed.contextRid.slice(0, 22), "--json"]).stdout);
  assert.deepEqual([alone.kind, alone.corr], ["flow", fx.printed.contextRid]);
});

test("log show: an ambiguous prefix and an unknown id exit 2 in the error form", () => {
  const many = fx.cli(["log", "show", "01"]);
  assert.equal(many.code, 2);
  assert.match(many.stderr, /^error: 01 names \d+ ids: /);
  assert.match(many.stderr, /List \(every flow\): pal-cli log --flows/);
  const none = fx.cli(["log", "show", "NOTHING-HERE"]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /^error: NOTHING-HERE names no flow, request or task in the logs kept here\.\n {2}List \(every flow\): pal-cli log --flows\n$/);
  const json = fx.cli(["log", "show", "NOTHING-HERE", "--json"]);
  assert.equal(json.code, 2);
  assert.equal(JSON.parse(json.stdout).command, "log show");
});

// ---- pal-cli log export ---------------------------------------------------------------------------------------------

test("log export: every original name is gone from the bundle, whole words in any case; e-mail-shaped text, the token and absolute paths too", () => {
  const out = join(temp("pal-log-out-"), "bundle");
  const ran = fx.cli(["log", "export", "--out", out]);
  assert.equal(ran.code, 0, ran.stderr);
  const { text, manifest, hub } = bundle(out);
  // The names were in the logs.
  const logs = [...rawRecords(fx.root, ".pal/log"), ...rawRecords(fx.root, ".pal/hub/log")].map((one) => JSON.stringify(one.record)).join("\n");
  for (const name of NAMES) assert.ok(logs.includes(name), `${name} is in the logs`);
  assert.ok(logs.toLowerCase().includes("amina kowalski asked") && logs.includes("amina kowalski, or"), "in free text, in another case");
  // Gone from the bundle: as written, in any case, as whole words.
  for (const name of NAMES) {
    // As written, except inside the one longer word the brief holds on purpose (checked just below).
    assert.ok(!text.replaceAll("The Bob Tanakas of this world", "").includes(name), `${name} is not in the bundle`);
    assert.doesNotMatch(text, wholeWord(name), `${name} in no case`);
  }
  assert.ok(text.includes("The Bob Tanakas of this world"), "a name inside a longer word stays");
  assert.ok(!text.includes(MAIL) && text.includes("<e-mail>"), "e-mail-shaped text");
  assert.ok(!text.includes(TOKEN), "no token");
  for (const path of [fx.root, fx.home, homedir()]) assert.ok(!text.includes(path), `no absolute path: ${path}`);
  // The numbering: person-1.. in the named fields.
  const task = hub.find((one) => one.t === "event.in").envelope.data.task;
  assert.match(task.author.name, /^person-\d$/);
  assert.match(task.thread[0].who, /^person-\d$/);
  assert.match(task.agreed[0].by, /^person-\d$/);
  assert.equal(task.thread[0].text, `${task.author.name} asked for a day.`, "the same name, the same person");
  assert.deepEqual(manifest.names, { replaced: true, people: 4 });
  assert.match(ran.stdout, /4 people's names replaced by person-N/);
  assert.match(ran.stdout, /Nothing was sent\. Share the folder only with people who may read what it holds\.\n$/);
  // names.json is kept beside the command log and is in no bundle.
  assert.ok(existsSync(join(fx.root, ".pal", "log", "names.json")));
  assert.deepEqual(readdirSync(out).sort(), ["commands.jsonl.gz", "hub.jsonl.gz", "manifest.json", "timeline.txt"]);
  assert.doesNotMatch(text, /names\.json|"people":\s*\[/);
  // timeline.txt: one line per run in the bundle, under its head; the task's flow listed above it.
  const timeline = readFileSync(join(out, "timeline.txt"), "utf8");
  assert.match(timeline, /\nFLOWS OF HUB TASKS\n[^]*T-1[^]*\nTIMELINE\n/);
  const begins = bundle(out).commands.filter((one) => one.t === "begin");
  for (const one of begins) assert.ok(timeline.includes(`  ${String(one.rid).slice(-6)}  `), `a line for run ${one.rid}`);
  // A second export numbers them the same.
  const again = join(temp("pal-log-out-"), "bundle");
  assert.equal(fx.cli(["log", "export", "--out", again]).code, 0);
  const second = bundle(again).hub.find((one) => one.t === "event.in").envelope.data.task;
  assert.deepEqual([second.author.name, second.thread[0].who, second.agreed[0].by], [task.author.name, task.thread[0].who, task.agreed[0].by]);
  // --names keeps them as they are, and says so first.
  const kept = join(temp("pal-log-out-"), "bundle");
  const named = fx.cli(["log", "export", "--names", "--out", kept]);
  assert.match(named.stdout, /^log export: .*\n\nHOLDS\n {2}4 people's names and e-mail-shaped text as they are \(--names\)/);
  const keptText = bundle(kept).text;
  for (const name of NAMES) assert.ok(keptText.includes(name), `${name} kept`);
  assert.ok(keptText.includes(MAIL));
  assert.deepEqual(bundle(kept).manifest.names, { replaced: false, people: 4 }, "the people found are counted when kept too");
});

test("log export: both files hold exactly the records of the window; --flow filters both; the counts; nothing under .pal/", () => {
  const begins = rawRecords(fx.root, ".pal/log").filter((one) => one.record.t === "begin");
  // From the run that starts the task: hub runs, plain runs and log runs fall on both sides of it.
  const since = begins.find((one) => (one.record.argv as string[]).includes("--start"))!.record.at as string;
  // Counted here before the export runs, from the files as they are.
  const commandRaw = rawRecords(fx.root, ".pal/log");
  const hubRaw = rawRecords(fx.root, ".pal/hub/log");
  const runsIn = new Set(commandRaw.filter((one) => one.record.t === "begin" && one.record.at >= since).map((one) => one.file));
  const hubIn = hubRaw.filter((one) => one.record.t !== "run" && one.record.at >= since);
  const hubFiles = new Set(hubIn.map((one) => one.file));
  const expectedCommands = commandRaw.filter((one) => runsIn.has(one.file)).map((one) => `${one.record.t} ${one.record.rid}`).sort();
  const expectedHub = [...hubIn, ...hubRaw.filter((one) => one.record.t === "run" && hubFiles.has(one.file))].map((one) => `${one.record.t} ${one.record.rid} ${one.record.at}`).sort();
  const palBefore = readdirSync(join(fx.root, ".pal"), { recursive: true }).map(String).filter((one) => !one.startsWith("log")).sort();
  const out = join(temp("pal-log-out-"), "window");
  const ran = fx.cli(["log", "export", "--since", since, "--out", out]);
  assert.equal(ran.code, 0, ran.stderr);
  const { commands, hub, manifest } = bundle(out);
  assert.deepEqual(commands.map((one) => `${one.t} ${one.rid}`).sort(), expectedCommands);
  assert.deepEqual(hub.map((one) => `${one.t} ${one.rid} ${one.at}`).sort(), expectedHub);
  for (let at = 1; at < commands.length; at++) assert.ok(commands[at - 1].at <= commands[at].at || commands[at - 1].rid === commands[at].rid, "time order");
  assert.deepEqual(manifest.counts, {
    runs: commands.filter((one) => one.t === "begin").length, unfinished: commands.filter((one) => one.t === "begin" && !commands.some((end) => end.t === "end" && end.rid === one.rid)).length,
    hub_records: hub.length, exchanges: hub.filter((one) => one.t === "exchange").length, events_in: hub.filter((one) => one.t === "event.in").length,
    events_out: hub.filter((one) => one.t === "event.out").length,
  });
  assert.equal(manifest.window.since, new Date(since).toISOString());
  assert.equal(manifest.schema, "pal-log-export/1");
  assert.deepEqual(manifest.hub, { plugin: "stub", version: "1.0.0", features_trace: false });
  // Nothing written under .pal/ but the names map beside the command log.
  assert.deepEqual(readdirSync(join(fx.root, ".pal"), { recursive: true }).map(String).filter((one) => !one.startsWith("log")).sort(), palBefore);
  const inside = fx.cli(["log", "export", "--out", ".pal/bundle"]);
  assert.equal(inside.code, 2);
  assert.match(inside.stderr, /^error: the bundle goes outside \.pal\//);
  assert.equal(existsSync(join(fx.root, ".pal", "bundle")), false);
  // The default folder: here, named by the time.
  const here = temp("pal-log-here-");
  const made = fx.cli(["--root", fx.root, "log", "export"], {}, here);
  assert.equal(made.code, 0, made.stderr);
  assert.match(readdirSync(here).join(" "), /^pal-log-export-\d{8}T\d{6}Z$/);
  // --flow: only the task's flow, in both files.
  const flow = join(temp("pal-log-out-"), "flow");
  assert.equal(fx.cli(["log", "export", "--flow", "T-1", "--out", flow]).code, 0);
  const only = bundle(flow);
  assert.ok(only.commands.length > 0 && only.hub.length > 0);
  for (const one of [...only.commands, ...only.hub]) assert.equal(one.corr, CORR);
  assert.deepEqual(only.manifest.flows, [CORR]);
});

test("log export --no-output: no printed text, the sizes kept", () => {
  const out = join(temp("pal-log-out-"), "none");
  const ran = fx.cli(["log", "export", "--no-output", "--out", out]);
  assert.equal(ran.code, 0, ran.stderr);
  const { commands, manifest, text } = bundle(out);
  const ends = commands.filter((one) => one.t === "end");
  assert.ok(ends.length > 5);
  for (const end of ends) {
    for (const stream of [end.out, end.err]) if (stream) assert.equal(stream.text, null);
  }
  assert.ok(ends.some((end) => end.out?.bytes > 100), "sizes stay");
  assert.equal(manifest.outputs, "none");
  assert.ok(!text.includes("def keep(value)") && !text.includes("TARGET"), "no code line that context printed");
  assert.match(ran.stdout, /no printed text \(--no-output\)/);
});

test("log export --sqlite: each table's rows equal the records by type; the flows view agrees with pal-cli log --flows; said_next", async () => {
  const out = join(temp("pal-log-out-"), "sqlite");
  const ran = fx.cli(["log", "export", "--sqlite", "--out", out]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.doesNotMatch(ran.stderr, /warning/i);
  const { commands, hub } = bundle(out);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(out, "logs.sqlite"));
  const rows = (sql: string) => db.prepare(sql).all() as Json[];
  const n = (sql: string) => Number((db.prepare(sql).get() as Json).n);
  const by = (records: Json[], type: string) => records.filter((one) => one.t === type).length;
  assert.equal(n("SELECT count(*) AS n FROM runs"), by(commands, "begin"));
  assert.equal(n("SELECT count(*) AS n FROM runs WHERE finished = 1"), by(commands, "end"));
  assert.equal(n("SELECT count(*) AS n FROM calls"), by(hub, "call"));
  assert.equal(n("SELECT count(*) AS n FROM exchanges"), by(hub, "exchange"));
  assert.equal(n("SELECT count(*) AS n FROM events WHERE dir = 'in'"), by(hub, "event.in"));
  assert.equal(n("SELECT count(*) AS n FROM events WHERE dir = 'out'"), by(hub, "event.out"));
  assert.equal(n("SELECT count(*) AS n FROM outbox"), by(hub, "outbox"));
  assert.equal(n("SELECT count(*) AS n FROM syncs"), by(hub, "sync"));
  assert.equal(n("SELECT count(*) AS n FROM conns"), by(hub, "conn"));
  assert.equal(n("SELECT count(*) AS n FROM notes"), by(hub, "note"));
  assert.equal(n("SELECT count(*) AS n FROM hub_runs"), by(hub, "run"));
  assert.equal(n("SELECT count(*) AS n FROM others"), 0);
  // The view against pal-cli log --flows, flows of log runs aside (each run of log is a flow of its own).
  const listed = JSON.parse(fx.cli(["log", "--flows", "--json"]).stdout).flows as Json[];
  // Every run of log on disk, the export's own among them (it leaves itself out of its bundle).
  const logRuns = new Set(rawRecords(fx.root, ".pal/log").map((one) => one.record).filter((one) => one.t === "begin" && one.argv[0] === "log").map((one) => one.corr));
  const pick = (one: Json) => JSON.stringify([one.corr, one.first_at, one.last_at, Number(one.runs), Number(one.out_bytes), Number(one.exchanges), Number(one.events_in), Number(one.events_out), Number(one.refused), one.task ?? null]);
  const view = rows("SELECT * FROM flows").filter((one) => !logRuns.has(one.corr)).map(pick).sort();
  const cli = listed.filter((one) => !logRuns.has(one.corr)).map(pick).sort();
  assert.deepEqual(view, cli);
  assert.ok(view.length > 3);
  // said_next: the commands the output printed after a label, in order.
  const run = rows(`SELECT said_next, out_text FROM runs WHERE rid = '${fx.printed.taskRid}'`)[0];
  const labelled = [...(run.out_text as string).matchAll(/^\s*(?:Next|Then|Run|Wait|List|See|Open|How|More|For you|For the human)(?: \([^)]*\))?: (pal-cli .*)$/gm)].map((match) => match[1]);
  assert.ok(labelled.length >= 1, run.out_text);
  assert.deepEqual(JSON.parse(run.said_next), labelled);
  db.close();
});

test("said_next: a command on the label's line, or alone on the next line when both did not fit; a label with no command names none", () => {
  const text = [
    "Next step",
    "  Read the PAL diff above, then apply it.",
    "  Run (apply it):",
    "    pal-cli capture app/a.py --apply --snapshot 2934b4bf",
    "  How: pal-cli docs writing/markers",
    "  Next: Check url in pal-hub.toml, then try again.",
    "  See (it): pal-cli decisions '!x'",
  ].join("\n");
  assert.deepEqual(saidNext(text), ["pal-cli capture app/a.py --apply --snapshot 2934b4bf", "pal-cli docs writing/markers", "pal-cli decisions '!x'"]);
});

test("the timeline: a request id missing on some answers is marked on those lines only; a failed sync is one fact; a running hub connect's deliveries are lines of their own", () => {
  let at = 0;
  const time = () => `2026-01-02T10:00:${String(at++).padStart(2, "0")}.000Z`;
  const rid = (n: number) => `01TIMELINE0000000000000${String(n).padStart(3, "0")}`;
  const entries: { log: "command" | "hub"; file: string; line: number; record: Json }[] = [];
  const add = (log: "command" | "hub", record: Json) => entries.push({ log, file: "f", line: entries.length, record: { v: 1, corr: "C", at: time(), ...record } });
  const runs = new Map<string, Json>();
  const run = (n: number, argv: string[], exit: number, command: string, records: Json[]) => {
    const begin = { v: 1, t: "begin", rid: rid(n), corr: "C", at: time(), argv };
    entries.push({ log: "command", file: "f", line: entries.length, record: begin });
    for (const one of records) add("hub", one);
    runs.set(rid(n), { rid: rid(n), corr: "C", begin, end: { t: "end", exit, ms: 120, command, err: { text: "error: the hub could not be reached.\n" } }, file: "f" });
  };
  // A push whose sync broke off: the check answered with an id, the delta got no answer.
  run(1, ["hub", "push"], 1, "hub push", [
    { t: "exchange", rid: rid(11), parent: rid(1), what: "GET /v1/hello", outcome: "200", attempt: 1, hubRid: rid(90) },
    { t: "exchange", rid: rid(12), parent: rid(1), what: "POST /v1/delta", outcome: "network", attempt: 1, hubRid: null },
    { t: "call", rid: rid(1), method: "sync", error: { kind: "unreachable" } },
    { t: "sync", rid: rid(1), result: "failed", error: "unreachable" },
  ]);
  // A push that went through on its second attempt, answered without an id.
  run(2, ["hub", "push"], 0, "hub push", [
    { t: "exchange", rid: rid(21), parent: rid(2), what: "POST /v1/delta", outcome: "201", attempt: 2, hubRid: null },
    { t: "sync", rid: rid(2), result: "synced", version: 2 },
  ]);
  // A running hub connect: what it received is a line of its own.
  const connect = { v: 1, t: "begin", rid: rid(3), corr: "OTHER", at: time(), argv: ["hub", "connect"] };
  runs.set(rid(3), { rid: rid(3), corr: "OTHER", begin: connect, end: { t: "end", exit: 0, ms: 9000, command: "hub connect" }, file: "f" });
  add("hub", { t: "event.in", rid: rid(31), parent: rid(3), acted: "stored", envelope: { kind: "task" }, task: { number: "T-1", state: "withdrawn", before: "in progress" }, line: "task T-1 was withdrawn on the hub: stop any work on it" });
  const head = timelineHead(entries as never);
  assert.deepEqual(head, { lines: ["  the hub sent no request id on 1 of its 2 answers (each line with one says so)"], ids: "mark" });
  const lines = timelineLines(entries as never, runs as never, new Map(), (iso) => (iso ?? "").slice(11, 19), undefined, head.ids);
  assert.deepEqual(lines, [
    `  10:00:00  ${rid(1).slice(-6)}  1      120 ms  hub push  · not synced: POST /v1/delta: network`,
    `  10:00:05  ${rid(2).slice(-6)}  0      120 ms  hub push`,
    "                                   · synced version 2",
    "                                   · POST /v1/delta: 201 on attempt 2",
    "                                   · no hub request id",
    `  10:00:09  ${rid(31).slice(-6)}                 (hub connect)`,
    "                                   · the task was withdrawn on the hub: stop any work on it",
  ]);
});
