/**
 * `pal-cli log`: the state of the two local logs and counts of what they hold; `log show`: one flow or one request in
 * time order across both; `log off` and `log on`: the switch for this checkout. They list and count; they never say
 * what a record means, and they contact nothing. (`log export` is in export.ts.)
 */
import { existsSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { columns, count, type CommandResult, stopped } from "../cli/output.js";
import { verbatim } from "../cli/render.js";
import { HUB_LOG, HUB_LOG_CAPS } from "../hub/trace.js";
import { currentTrace } from "./ids.js";
import { byTime, type Entry, type Flow, flowsOf, type LogRecord, type Logs, readLogs, type Run, sinceOf, taskCorr, taskOf } from "./read.js";
import { capsOf, COMMAND_LOG, LOG_SWITCH, logging, prune } from "./writer.js";

export interface LogOptions { root: string; env?: NodeJS.ProcessEnv }

/** How many flows `pal-cli log` lists before `--flows`. */
const FLOWS_SHOWN = 5;

/** The run reading the logs is left out of what it reads (its own file holds only a `begin` yet). */
function own(): Set<string> {
  const rid = currentTrace()?.rid;
  return new Set(rid ? [rid] : []);
}

const result = (command: string, fields: Record<string, unknown>, text: string, exitCode: 0 | 1 | 2 = 0): CommandResult =>
  ({ command, base: null, fields, errors: [], warnings: [], text, stderr: [], exitCode });

/** Whether logging is on here and, when not, why: in the words the reader can act on. */
export function logState(root: string, env: NodeJS.ProcessEnv): { on: boolean; why: string | null } {
  if (env["PAL_LOG"] === "0") return { on: false, why: "PAL_LOG=0 is set" };
  if (!existsSync(join(root, "pal.toml"))) return { on: false, why: "not a PAL project (no pal.toml here)" };
  if (!logging(root, env)) return { on: false, why: `switched off in this checkout by ${LOG_SWITCH}` };
  return { on: true, why: null };
}

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : mb(bytes));
/** `2026-12-05 09:02` (UTC), or the time of day alone. */
const when = (at: string | null | undefined, form: "minute" | "second" | "ms" = "minute") => {
  if (!at) return "?";
  const text = at.replace("T", " ").replace("Z", "");
  return form === "minute" ? text.slice(0, 16) : form === "second" ? text.slice(0, 19) : text.slice(0, 23);
};

/** Counts of the records in a window, each a count of records of one kind. */
export interface Counts {
  runs: { all: number; exits: Record<string, number>; unfinished: number };
  flows: { all: number; of_a_task: number; started_here: number };
  events_in: { all: number; acted: Record<string, number> };
  answers_out: { all: number; sent: number; refused: number; kept: number; waiting: number };
  exchanges: { all: number; "2xx": number; "3xx": number; "4xx": number; "5xx": number; failed: number; retries: number; no_hub_rid: number };
  unreadable_lines: number;
}

/** The words `event.in` records use for what core did, always counted (others are added when they occur). */
const ACTED = ["stored", "older copy", "seen before", "ignored: unknown kind", "ignored: unreadable", "snapshot wanted"];

export function countsOf(logs: Logs, flows: readonly Flow[]): Counts {
  const exits: Record<string, number> = {};
  let unfinished = 0;
  for (const run of logs.runs) {
    if (!run.end) unfinished++;
    else {
      const key = run.end["exit"] === null || run.end["exit"] === undefined ? "none" : String(run.end["exit"]);
      exits[key] = (exits[key] ?? 0) + 1;
    }
  }
  const acted: Record<string, number> = Object.fromEntries(ACTED.map((word) => [word, 0]));
  const hub = logs.entries.filter((entry) => entry.log === "hub").map((entry) => entry.record);
  for (const one of hub.filter((record) => record.t === "event.in")) acted[String(one["acted"])] = (acted[String(one["acted"])] ?? 0) + 1;
  const outbox = hub.filter((record) => record.t === "outbox");
  const settled = new Set(outbox.filter((record) => record["result"] === "sent" || record["result"] === "refused").map((record) => record["event"]));
  const out = hub.filter((record) => record.t === "event.out");
  const exchanges = hub.filter((record) => record.t === "exchange");
  const klass = (outcome: unknown) => (typeof outcome === "string" && /^[2-5]\d\d$/.test(outcome) ? `${outcome[0]}xx` : "failed");
  const byClass = (name: string) => exchanges.filter((record) => klass(record["outcome"]) === name).length;
  return {
    runs: { all: logs.runs.length, exits, unfinished },
    flows: { all: flows.length, of_a_task: flows.filter((flow) => flow.task !== null).length, started_here: flows.filter((flow) => flow.task === null).length },
    events_in: { all: hub.filter((record) => record.t === "event.in").length, acted },
    answers_out: {
      all: out.length,
      sent: outbox.filter((record) => record["result"] === "sent").length,
      refused: outbox.filter((record) => record["result"] === "refused").length,
      kept: outbox.filter((record) => record["result"] === "kept").length,
      waiting: out.filter((record) => !settled.has(record["envelope"]?.id)).length,
    },
    exchanges: {
      all: exchanges.length, "2xx": byClass("2xx"), "3xx": byClass("3xx"), "4xx": byClass("4xx"), "5xx": byClass("5xx"), failed: byClass("failed"),
      retries: exchanges.filter((record) => typeof record["attempt"] === "number" && record["attempt"] > 1).length,
      no_hub_rid: exchanges.filter((record) => !record["hubRid"]).length,
    },
    unreadable_lines: logs.unreadable,
  };
}

/** One flow on one line: its id, its task, its time, its counts. */
function flowRow(flow: Flow): string[] {
  const span = flow.first_at && flow.last_at && flow.first_at.slice(0, 10) === flow.last_at.slice(0, 10)
    ? `${when(flow.first_at)} to ${when(flow.last_at).slice(11)}` : `${when(flow.first_at)} to ${when(flow.last_at)}`;
  return [flow.corr, flow.task ?? "-", span, `${count(flow.runs, "run")}, ${count(flow.exchanges, "exchange")}${flow.refused ? `, ${flow.refused} refused` : ""}`];
}

/** `pal-cli log [--flows] [--since <when>]`. */
export function logStatus(options: LogOptions & { flows?: boolean; since?: string }): CommandResult {
  const env = options.env ?? process.env;
  const command = "log";
  const since = options.since === undefined ? null : sinceOf(options.since);
  if (options.since !== undefined && !since) return stopped(command, [`--since takes 30m, 2h, 3d or a date such as 2026-12-05; got ${options.since}.\n  More (its arguments and an example): pal-cli log --help`]);
  const state = logState(options.root, env);
  // Past the caps: pruned now, without the time limit an ordinary run has.
  const pruned = { command: 0, hub: 0 };
  try {
    if (existsSync(join(options.root, COMMAND_LOG))) pruned.command = prune(join(options.root, COMMAND_LOG), capsOf(env)).removed;
    if (existsSync(join(options.root, HUB_LOG))) pruned.hub = prune(join(options.root, HUB_LOG), capsOf(env, HUB_LOG_CAPS)).removed;
  } catch {
    // Nothing removed: the counts below say what is there.
  }
  const logs = readLogs(options.root, { since }, own());
  const flows = flowsOf(logs.entries);
  const counts = countsOf(logs, flows);
  const caps = { command: capsOf(env), hub: capsOf(env, HUB_LOG_CAPS) };
  const kept = { command: logs.folders.command, hub: logs.folders.hub };
  const newest = [...flows].reverse();
  const shown = options.flows ? newest : newest.slice(0, FLOWS_SHOWN);
  const fields = {
    logging: state.on ? "on" : "off", why_off: state.why, since: since?.toISOString() ?? null,
    kept: { command: { ...kept.command, cap_mb: caps.command.mb }, hub: { ...kept.hub, cap_mb: caps.hub.mb }, days: caps.command.days },
    pruned, counts, flows: shown,
  };
  const lines: string[] = [`log: ${state.on ? "on" : `off (${state.why})`}; local files only, nothing is sent anywhere`, ""];
  lines.push("KEPT");
  lines.push(...columns([
    ["command log", kept.command.path, `${count(kept.command.days, "day")}, ${count(kept.command.files, "run file")}, ${mb(kept.command.bytes)} of ${caps.command.mb} MB${kept.command.oldest ? `, oldest day ${kept.command.oldest}` : ""}`],
    ["hub log", kept.hub.path, `${count(kept.hub.days, "day")}, ${count(kept.hub.files, "run file")}, ${mb(kept.hub.bytes)} of ${caps.hub.mb} MB${kept.hub.oldest ? `, oldest day ${kept.hub.oldest}` : ""}`],
  ], "  "));
  lines.push(`  kept ${count(caps.command.days, "day")} at most${pruned.command + pruned.hub ? `; removed now, past the caps: ${pruned.command + pruned.hub}` : ""}; logging failures counted: ${kept.command.errors + kept.hub.errors}`);
  lines.push(`COUNTS (${since ? `since ${when(since.toISOString())} UTC` : "every record kept"})`);
  const exits = Object.entries(counts.runs.exits).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([code, n]) => `exit ${code}: ${n}`);
  const acted = Object.entries(counts.events_in.acted).map(([word, n]) => `${word}: ${n}`);
  lines.push(...columns([
    ["runs", String(counts.runs.all), [...exits, `unfinished: ${counts.runs.unfinished}`].join(", ")],
    ["flows", String(counts.flows.all), `of a hub task: ${counts.flows.of_a_task}, started here: ${counts.flows.started_here}`],
    ["hub events in", String(counts.events_in.all), acted.join(", ")],
    ["answers out", String(counts.answers_out.all), `sent: ${counts.answers_out.sent}, refused: ${counts.answers_out.refused}, kept to retry: ${counts.answers_out.kept}, waiting: ${counts.answers_out.waiting}`],
    ["exchanges", String(counts.exchanges.all), `2xx: ${counts.exchanges["2xx"]}, 3xx: ${counts.exchanges["3xx"]}, 4xx: ${counts.exchanges["4xx"]}, 5xx: ${counts.exchanges["5xx"]}, failed: ${counts.exchanges.failed}, retries: ${counts.exchanges.retries}, no hub request id: ${counts.exchanges.no_hub_rid}`],
    ["unreadable lines", String(counts.unreadable_lines), "skipped (a run killed while writing leaves one)"],
  ], "  "));
  if (shown.length) {
    lines.push(`FLOWS (newest first, ${shown.length === flows.length ? `all ${flows.length}` : `${shown.length} of ${flows.length}`})`);
    lines.push(...columns(shown.map(flowRow), "  "));
  } else lines.push("FLOWS", "  none in this window");
  lines.push("", "Next step");
  if (shown[0]) lines.push(`  See (one flow in order): pal-cli log show ${shown[0].corr}`);
  if (shown.length < flows.length) lines.push(`  List (every flow): pal-cli log --flows${options.since !== undefined ? ` --since ${options.since}` : ""}`);
  if (logs.runs.length || logs.entries.length) lines.push("  Run (a bundle to share, people's names replaced; nothing is sent): pal-cli log export");
  if (!state.on && existsSync(join(options.root, LOG_SWITCH))) lines.push("  Run (switch it on again in this checkout): pal-cli log on");
  lines.push("  More (what is recorded, what an export holds): pal-cli docs logs");
  return result(command, fields, `${lines.join("\n")}\n`);
}

// ---------------------------------------------------------------------------------------------------------------------

/** A word of a command line as it could be typed again: quoted when it holds a space or a shell character. */
function typed(word: string): string {
  return /^[\w./@:=,+%-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

const argvOf = (record: LogRecord | null | undefined): string => (Array.isArray(record?.["argv"]) ? (record!["argv"] as unknown[]).map((word) => typed(String(word))).join(" ") : "");

/** What a hub record says, in its own fields' words. */
function hubLine(record: LogRecord, outs: ReadonlyMap<string, LogRecord>): [string, string] {
  const task = taskOf(record);
  switch (record.t) {
    case "call": return ["call", `${record["method"]} ${ms(record["ms"])} ms${record["error"] ? `: ${record["error"].kind}: ${record["error"].message}` : ""}`];
    case "exchange": return ["exchange", exchangeWords(record)];
    case "event.in": {
      const envelope = record["envelope"] ?? {};
      const queued = typeof record["queued"] === "string" ? outs.get(record["queued"])?.["envelope"]?.data?.event?.type ?? "an answer" : null;
      const what = envelope.kind === "task" ? `task ${task ?? "?"}` : String(envelope.kind);
      return ["event in", `${what}, seq ${envelope.seq ?? "?"}: ${record["acted"]}${record["problem"] ? ` (${record["problem"]})` : ""}${queued ? `; queued ${queued}` : ""}`];
    }
    case "event.out": {
      const event = record["envelope"]?.data?.event ?? {};
      const said = event.note ?? event.reason ?? event.proposal ?? event.question ?? event.summary ?? event.title ?? null;
      return ["event out", `${task ?? "?"} ${event.type ?? "?"}, ${record["task"]?.from ?? "?"} to ${record["task"]?.to ?? "?"}${typeof said === "string" ? `: “${said}”` : ""}`];
    }
    case "outbox": {
      const sent = outs.get(String(record["event"]));
      const what = sent ? `${taskOf(sent) ?? "?"} ${sent["envelope"]?.data?.event?.type ?? "event"}` : `event ${record["event"]}`;
      return ["outbox", `${what} ${record["result"]}, attempt ${record["attempts"]}${record["message"] ? `: ${record["message"]}` : ""}`];
    }
    case "sync": return ["sync", `${record["why"]}: ${record["result"]}${record["version"] !== null && record["version"] !== undefined ? ` version ${record["version"]}` : ""}${record["sent"] ? ` (${record["sent"]} sent)` : ""}${record["blocked"] ? `: ${record["blocked"]}` : ""}`];
    case "conn": return ["conn", `${record["state"]}${record["mode"] ? ` (${record["mode"]})` : ""}${record["detail"] ? `: ${record["detail"]}` : ""}`];
    case "note": return ["note", `${record["code"]}${task ? ` (task ${task})` : ""}`];
    default: return [record.t, ""];
  }
}

/** A run's line: what was typed, how it ended, what it printed, and the rule that bound it (not `own`). */
function runLine(run: Run): string {
  const end = run.end;
  const bound = run.begin["corr_by"] && run.begin["corr_by"] !== "own" ? ` (${run.begin["corr_by"]})` : "";
  const how = end ? `exit ${end["exit"] ?? "none"}${end["signal"] ? ` ${end["signal"]}` : ""}, ${ms(end["ms"])} ms, ${size(end["out"]?.bytes ?? 0)} out${end["err"]?.bytes ? `, ${size(end["err"].bytes)} err` : ""}` : "no end record";
  return `${argvOf(run.begin) || "(no arguments)"}  ${how}${bound}`;
}

/** The stored output of a run, as printed, between two rule lines. */
function outputBlock(run: Run, stream: "out" | "err"): string[] {
  const kept = run.end?.[stream] as { bytes?: number; lines?: number; text?: string | null; tail?: string; cut?: { kept_head: number; kept_tail: number; sha256: string } | null } | null | undefined;
  const name = stream === "out" ? "stdout" : "stderr";
  if (!run.end) return [`---- ${name}: no end record, so nothing was kept`];
  if (run.end["out_skipped"]) return [`---- ${name}: not kept (${run.end["out_skipped"]})`];
  if (!kept || !kept.bytes) return [`---- ${name}: 0 bytes`];
  if (typeof kept.text !== "string") return [`---- ${name}: ${kept.bytes} bytes, ${kept.lines} lines; the text was left out`];
  const text = kept.cut ? `${kept.text}${kept.text.endsWith("\n") ? "" : "\n"}[${kept.bytes - kept.cut.kept_head - kept.cut.kept_tail} bytes not kept; the whole had sha256 ${kept.cut.sha256}]\n${kept.tail ?? ""}` : kept.text;
  const open = text.endsWith("\n") ? "" : " (it ends without a new line)";
  return [`---- ${name}: ${kept.bytes} bytes, ${kept.lines} lines, as printed${open}`, verbatim(text.endsWith("\n") ? text.slice(0, -1) : text), `---- end of ${name}`];
}

/** Every flow and request id the entries hold, and the task numbers they name with their flow. */
function idsOf(entries: readonly Entry[]): { corrs: Set<string>; rids: Set<string> } {
  const corrs = new Set<string>();
  const rids = new Set<string>();
  for (const { record } of entries) {
    if (typeof record.corr === "string") corrs.add(record.corr);
    if (typeof record.rid === "string") rids.add(record.rid);
  }
  return { corrs, rids };
}

/** What an id names: a task's flow, a flow, a request; a prefix that names exactly one. */
export function resolveId(root: string, entries: readonly Entry[], id: string): { kind: "flow"; corr: string; task: string | null } | { kind: "request"; rid: string } | { kind: "none" } | { kind: "many"; ids: string[] } {
  const task = taskCorr(root, id) ?? (() => {
    const named = entries.find(({ record }) => record.t === "event.in" && taskOf(record)?.toLowerCase() === id.toLowerCase());
    return named && typeof named.record.corr === "string" ? { number: taskOf(named.record)!, corr: named.record.corr } : null;
  })();
  if (task) return { kind: "flow", corr: task.corr, task: task.number };
  const { corrs, rids } = idsOf(entries);
  const exact = (one: string) => (corrs.has(one) ? { kind: "flow" as const, corr: one, task: null } : { kind: "request" as const, rid: one });
  if (corrs.has(id) || rids.has(id)) return exact(id);
  const upper = id.toUpperCase();
  // The start of an id, or its end (a timeline's short id: its last six characters).
  const found = [...new Set([...corrs, ...rids])].filter((one) => one.toUpperCase().startsWith(upper) || (upper.length >= 4 && one.toUpperCase().endsWith(upper)));
  if (found.length === 1) return exact(found[0]!);
  return found.length ? { kind: "many", ids: found.sort() } : { kind: "none" };
}

/** An exchange folded under its request: how it ended, with a retry, a missing hub id and a note when there are. */
function outcomeWords(record: LogRecord): string {
  const more = [record["attempt"] > 1 ? `attempt ${record["attempt"]}` : null, record["hubRid"] ? null : "no hub request id", record["note"]].filter(Boolean);
  return `${record["outcome"]}${more.length ? ` (${more.join(", ")})` : ""}`;
}

/** One exchange in a few words: what, how it ended, how long; a retry, a missing hub id and a note when there are. */
function exchangeWords(record: LogRecord): string {
  return [record["what"], record["outcome"], `${ms(record["ms"])} ms`, record["attempt"] > 1 ? `attempt ${record["attempt"]}` : null,
    record["hubRid"] ? null : "no hub request id", record["note"]].filter(Boolean).join(" ");
}

const ms = (value: unknown) => (typeof value === "number" ? Math.round(value) : "?");

/**
 * A flow's lines in time order. The wire under a request (its `call` records and the `exchange` records they made) is
 * folded under the line of that request (a run, an outbox send, a sync, a connection): each call on one line with its
 * exchanges. Nothing is left out; `--json` gives every record as written.
 */
function flowLines(entries: readonly Entry[], runs: ReadonlyMap<string, Run>, outs: ReadonlyMap<string, LogRecord>, time: (at: string | undefined) => string, withOutput: boolean): string[] {
  const wire = new Map<string, { calls: LogRecord[]; exchanges: LogRecord[] }>();
  const anchors = new Set<string>();
  for (const { log, record } of entries) {
    if (log === "hub" && (record.t === "call" || record.t === "exchange")) {
      const key = String(record.t === "call" ? record.rid : record.parent ?? record.rid);
      const group = wire.get(key) ?? { calls: [], exchanges: [] };
      (record.t === "call" ? group.calls : group.exchanges).push(record);
      wire.set(key, group);
    } else if (typeof record.rid === "string" && (log === "hub" || record.t === "begin")) anchors.add(record.rid);
  }
  const done = new Set<string>();
  /** The wire of one request: one line per call with the exchanges it made; exchanges outside any call last. */
  const wireOf = (rid: string, indent: string, withCalls: boolean): string[] => {
    const group = wire.get(rid);
    if (!group || done.has(rid)) return [];
    done.add(rid);
    const left = [...group.exchanges];
    const lines: string[] = [];
    for (const call of group.calls) {
      const mine = left.filter((one) => (one.at ?? "") <= (call.at ?? ""));
      for (const one of mine) left.splice(left.indexOf(one), 1);
      const outcomes = mine.length ? `${mine.length === 1 ? "exchange" : `${mine.length} exchanges`} ${mine.map(outcomeWords).join(", ")}` : "no exchange reported";
      lines.push(withCalls ? `${indent}call ${call["method"]} ${ms(call["ms"])} ms${call["error"] ? `, ${call["error"].kind}` : ""}; ${outcomes}` : `${indent}${outcomes}`);
    }
    if (left.length) lines.push(`${indent}${left.length === 1 ? "exchange" : `${left.length} exchanges`} ${left.map(outcomeWords).join(", ")}`);
    return lines;
  };
  const under = " ".repeat(4 + time(entries[0]?.record.at).length);
  const lines: string[] = [];
  for (const entry of entries) {
    const { record } = entry;
    if (entry.log === "command") {
      if (record.t !== "begin") continue;
      const run = runs.get(String(record.rid));
      lines.push(`  ${time(record.at)}  ${record.rid}  run        ${run ? runLine(run) : argvOf(record)}`);
      lines.push(...wireOf(String(record.rid), under, true));
      if (withOutput && run) lines.push(...outputBlock(run, "out"), ...outputBlock(run, "err"));
      continue;
    }
    if (record.t === "call" || record.t === "exchange") {
      const key = String(record.t === "call" ? record.rid : record.parent ?? record.rid);
      // Folded under its request's line, unless the flow holds no line for that request.
      if (anchors.has(key)) continue;
      lines.push(...wireOf(key, `  ${time(record.at)}  ${key}  wire       `, true));
      continue;
    }
    const [kind, said] = hubLine(record, outs);
    if (record.t === "outbox") {
      // A send's exchanges beside its outcome.
      const sent = wireOf(String(record.rid), "", false).join("; ");
      lines.push(`  ${time(record.at)}  ${record.rid}  ${kind.padEnd(9)}  ${said}${sent ? ` (${sent})` : ""}`);
      continue;
    }
    lines.push(`  ${time(record.at)}  ${record.rid}  ${kind.padEnd(9)}  ${said}`);
    if (typeof record.rid === "string") lines.push(...wireOf(record.rid, under, true));
  }
  return lines;
}

/** How much of what was typed a timeline line keeps; the whole is in the run's record. */
const TYPED_KEPT = 60;

/** The short id a timeline line names a request by: the last six characters, the random part of a request id. */
export const shortId = (rid: string): string => rid.slice(-6);

/** What was typed, cut to `TYPED_KEPT` characters. */
function typedShort(record: LogRecord): string {
  const text = argvOf(record) || "(no arguments)";
  return text.length > TYPED_KEPT ? `${text.slice(0, TYPED_KEPT - 1)}…` : text;
}

/** The first `error:` a run printed, its wrapped lines joined (up to the next instruction label); `null` when none. */
function errorLine(text: string): string | null {
  const lines = text.split("\n");
  const at = lines.findIndex((one) => one.startsWith("error:"));
  if (at < 0) return null;
  const joined = [lines[at]!];
  for (const one of lines.slice(at + 1)) {
    if (!/^\s+\S/.test(one) || /^\s+(?:Next|Then|Run|Wait|List|See|Open|How|More)\b/.test(one)) break;
    joined.push(one.trim());
  }
  return joined.join(" ");
}

/** Notes that hold for a whole run of the hub plugin: said once at the head of a timeline, not on each line. */
const RUN_NOTES = new Set(["hub sends no ids", "plugin reports nothing"]);

/** An answer's type as a task command names it, for a fact: `accept`, `start`, `done`. */
function answerType(out: LogRecord | undefined): string {
  return String(out?.["envelope"]?.data?.event?.type ?? "an answer");
}

/** What an arrival line of `hub connect` says, without its next step and the task's own words (title, author). */
function arrivalWords(line: string): string {
  return line.replace(/\. Next: .*$/, "").replace(/: “[^”]*” \([^)]*\)$/, "").replace(/^(task \S+ arrived, already \S+): .*$/, "$1")
    .replace(/^task \S+: /, "").replace(/^task \S+ /, "the task ");
}

/** How an exchange ended, after a colon: the hub's status code and its words, or the plugin's word when no answer came. */
function endedWords(one: LogRecord): string {
  const outcome = String(one["outcome"]);
  return `${one["what"]}: ${outcome}${one["note"] ? ` ${one["note"]}` : ""}`;
}

/**
 * The facts a reader needs about the hub records of one run (or of one delivery of a running hub connect), in the
 * words hub connect and the task commands print: what arrived, what was sent, what the hub recorded or refused, what
 * was synced. One failure is one fact: the exchange that failed is named in the fact it ended (a sync, an answer).
 * `ids` says which lines are marked for a missing hub request id (only when some exchanges had one). Facts only.
 */
function marks(records: readonly LogRecord[], outs: ReadonlyMap<string, LogRecord>, ids: "mark" | "none"): string[] {
  const said: string[] = [];
  const exchanges = records.filter((one) => one.t === "exchange");
  const failed = exchanges.filter((one) => !/^2\d\d$/.test(String(one["outcome"])));
  const used = new Set<LogRecord>();
  const ended = (pick: (one: LogRecord) => boolean): string | null => {
    const one = failed.find((each) => !used.has(each) && pick(each));
    if (!one) return null;
    used.add(one);
    return endedWords(one);
  };
  // A failed call's error kind, said once in the fact it ended (no exchange reported for it).
  const calls = new Set<LogRecord>();
  const callError = (rid: unknown): string | null => {
    const call = records.find((one) => one.t === "call" && one.rid === rid && one["error"] && !calls.has(one));
    if (!call) return null;
    calls.add(call);
    return String(call["error"].kind);
  };
  const sentOut = new Set(records.filter((one) => one.t === "outbox").map((one) => String(one["event"])));
  for (const record of records) {
    const task = taskOf(record);
    switch (record.t) {
      case "event.in": {
        const kind = record["envelope"]?.kind;
        const acted = String(record["acted"]);
        const state = record["task"]?.state;
        if (acted === "stored") {
          if (typeof record["line"] === "string") said.push(arrivalWords(record["line"]));
          else if (state === "received") said.push("the hub recorded it as received");
          else said.push("the hub sent its copy again, nothing new");
        } else if (acted === "older copy") said.push("an older copy of the task came, ignored");
        else if (acted === "seen before") said.push("an event already read came again, ignored");
        else if (acted === "snapshot wanted") said.push("the hub asked for the whole snapshot");
        else if (acted === "ignored: unknown kind") said.push(`an event of a kind this pal-cli does not know (${kind ?? "?"}), ignored`);
        else said.push(typeof record["line"] === "string" ? record["line"] : `${kind ?? "event"}: ${acted}${record["problem"] ? ` (${record["problem"]})` : ""}`);
        break;
      }
      case "event.out": {
        const id = String(record["envelope"]?.id);
        if (!sentOut.has(id) && answerType(record) !== "received") said.push(`your answer (${answerType(record)}) waits in the outbox`);
        break;
      }
      case "outbox": {
        const out = outs.get(String(record["event"]));
        const type = answerType(out);
        const result = String(record["result"]);
        if (result === "sent") said.push(type === "received" ? "told the hub it was received" : `sent your answer (${type})`);
        else if (result === "refused") {
          const how = ended((one) => one.parent === record.rid || one.rid === record.rid) ?? callError(record.rid);
          said.push(`the hub refused your answer (${type})${how ? `: ${how}` : ""}; kept in .pal/hub/failed/`);
        } else {
          const how = ended((one) => one.parent === record.rid || one.rid === record.rid) ?? callError(record.rid);
          said.push(`your answer (${type}) was not sent: ${how ?? result}; it waits in the outbox`);
        }
        break;
      }
      case "sync": {
        const result = String(record["result"]);
        if (result === "synced") said.push(`synced version ${record["version"]}`);
        else if (result === "in step") said.push(`in step with the hub: version ${record["version"]}`);
        else if (record["blocked"]) said.push(`not synced: ${record["blocked"]}`);
        else said.push(`not synced: ${ended(() => true) ?? (callError(record.rid) ?? record["error"] ?? result)}`);
        break;
      }
      case "conn":
        if (["lost", "refused", "cursor expired", "lock taken over"].includes(String(record["state"]))) said.push(`connection ${record["state"]}${record["detail"] ? `: ${record["detail"]}` : ""}`);
        break;
      case "note":
        if (!RUN_NOTES.has(String(record["code"]))) said.push(record["code"] === "corr replaced" ? "the hub's flow id for the task replaced the one kept here" : String(record["code"]));
        break;
      default:
        break;
    }
  }
  // A failed call or exchange no fact above named: said as the plugin reported it.
  for (const one of failed) if (!used.has(one)) said.push(endedWords(one));
  if (!failed.length) {
    for (const call of records) if (call.t === "call" && call["error"] && !calls.has(call)) said.push(`${call["method"]} failed: ${call["error"].kind}`);
  }
  for (const one of exchanges) if (/^2\d\d$/.test(String(one["outcome"])) && one["attempt"] > 1) said.push(`${one["what"]}: ${one["outcome"]} on attempt ${one["attempt"]}`);
  if (ids === "mark" && exchanges.some((one) => /^\d{3}$/.test(String(one["outcome"])) && !one["hubRid"])) said.push("no hub request id");
  return [...new Set(said)];
}

/** Whether a fact says that something failed (a run that failed then needs no line of what it printed). */
const FAILED_FACT = /^(not synced|the hub refused|your answer .* was not sent|connection (lost|refused)|\S+ failed:|(GET|POST|PUT|PATCH|DELETE) )/;

/**
 * The facts that hold for a whole timeline, said once above it: how many exchanges the hub answered without a request
 * id (when all, no line is marked; when some, each line with one is), and calls the plugin reported nothing for.
 */
export function timelineHead(entries: readonly Entry[]): { lines: string[]; ids: "mark" | "none" } {
  const answered = entries.filter(({ log, record }) => log === "hub" && record.t === "exchange" && /^\d{3}$/.test(String(record["outcome"])));
  const without = answered.filter(({ record }) => !record["hubRid"]).length;
  const lines: string[] = [];
  if (without && without === answered.length) lines.push(`  the hub sent no request id on any of its ${count(answered.length, "answer")}`);
  else if (without) lines.push(`  the hub sent no request id on ${without} of its ${count(answered.length, "answer")} (each line with one says so)`);
  const silent = entries.filter(({ log, record }) => log === "hub" && record.t === "note" && record["code"] === "plugin reports nothing").length;
  if (silent) lines.push(`  the hub plugin reported no exchange for ${count(silent, "run")}`);
  return { lines, ids: without && without < answered.length ? "mark" : "none" };
}

/** Facts words wrapped into lines of at most `width`, never leaving one word alone on the last line. */
function wrapFacts(text: string, width: number): string[] {
  if (text.length <= width) return [text];
  // Two parts at a "; " when both fit: a fact breaks where its sentence does.
  for (let at = text.lastIndexOf("; "); at > 0; at = text.lastIndexOf("; ", at - 1)) {
    if (at + 1 <= width && text.length - at - 2 <= width) return [text.slice(0, at + 1), text.slice(at + 2)];
  }
  const words = text.split(" ");
  const lines: string[][] = [[]];
  for (const word of words) {
    const line = lines.at(-1)!;
    if (line.length && [...line, word].join(" ").length > width) lines.push([word]);
    else line.push(word);
  }
  const last = lines.at(-1)!;
  const before = lines.at(-2);
  if (last.length === 1 && before && before.length > 2 && [before.at(-1), ...last].join(" ").length <= width) last.unshift(before.pop()!);
  return lines.map((line) => line.join(" "));
}

/**
 * One line per run, in time order: when, its short id, exit, how long, what was typed (cut), then the facts of the hub
 * records it caused, at most 100 columns: the facts beside what was typed when they fit, else on the lines under it,
 * aligned under what was typed. A delivery made in a run outside the timeline (another flow's hub tasks) is on that
 * run's line; one made by a hub connect that keeps running is a line of its own, typed `(hub connect)`. A failed run
 * says its failure once: the hub log's fact, else the first error it printed, cut to one line. A line whose records
 * say nothing is printed only for a run of the timeline. The whole of any line: pal-cli log show <id>.
 */
export function timelineLines(entries: readonly Entry[], runs: ReadonlyMap<string, Run>, outs: ReadonlyMap<string, LogRecord>, time: (at: string | undefined) => string, tag: (corr: string) => string = () => "", ids: "mark" | "none" = "none"): string[] {
  const hub = entries.filter(({ log, record }) => log === "hub" && record.t !== "run");
  // The parent of each hub request, so every record is traced up to the run that caused it.
  const parentOf = new Map<string, string>();
  for (const { record } of hub) if (typeof record.rid === "string" && typeof record.parent === "string" && !parentOf.has(record.rid)) parentOf.set(record.rid, record.parent);
  const running = (rid: string) => {
    const run = runs.get(rid);
    return run?.end?.["command"] === "hub connect" && !(run.begin["argv"] as string[] | undefined)?.includes("--once");
  };
  /** The run a request belongs to; under a running hub connect, the request just below it (one delivery, one sync). */
  const keyOf = (rid: string): string => {
    let at = rid;
    for (let hops = 0; hops < 20; hops++) {
      if (runs.has(at)) return at;
      const up = parentOf.get(at);
      if (up === undefined) return at;
      if (runs.has(up) && running(up)) return at;
      at = up;
    }
    return at;
  };
  const groups = new Map<string, { at: string | undefined; corr: unknown; records: LogRecord[] }>();
  for (const { record } of hub) {
    const key = keyOf(String(record.rid));
    const group = groups.get(key) ?? { at: record.at, corr: record.corr, records: [] };
    group.records.push(record);
    groups.set(key, group);
  }
  const width = 100;
  const lead = 2 + time(entries[0]?.record.at).length + 2 + 6 + 2 + 4 + 2 + 7 + 2;
  // Beside what was typed when every fact fits there; else one fact a line under it, a long one wrapped under itself.
  const line = (at: string | undefined, rid: string, exit: string, took: string, what: string, facts: string[], corr: unknown): string[] => {
    const head = `  ${time(at)}  ${shortId(rid)}  ${exit.padEnd(4)}  ${took.padStart(7)}  ${tag(String(corr ?? ""))}${what}`;
    if (!facts.length) return [head];
    const said = facts.join("; ");
    if (head.length + 4 + said.length <= width) return [`${head}  · ${said}`];
    return [head, ...facts.flatMap((fact) => wrapFacts(fact, width - lead - 2).map((one, at) => `${" ".repeat(lead)}${at === 0 ? "· " : "  "}${one}`))];
  };
  const lines: string[] = [];
  const done = new Set<string>();
  const order: { at: string | undefined; key: string; run: boolean }[] = [];
  for (const { log, record } of entries) {
    if (log === "command" && record.t === "begin" && typeof record.rid === "string" && !done.has(record.rid)) {
      done.add(record.rid);
      order.push({ at: record.at, key: record.rid, run: true });
    }
    if (log === "hub" && record.t !== "run") {
      const key = keyOf(String(record.rid));
      if (!done.has(key)) {
        done.add(key);
        order.push({ at: record.at, key, run: false });
      }
    }
  }
  for (const { at, key, run: ofTimeline } of order) {
    const run = runs.get(key);
    const group = groups.get(key);
    const facts = marks(group?.records ?? [], outs, ids);
    if (!ofTimeline && !facts.length) continue;
    if (!run) {
      lines.push(...line(at, key, "", "", "(hub connect)", facts, group?.corr));
      continue;
    }
    const end = run.end ?? null;
    const failedHere = facts.some((one) => FAILED_FACT.test(one));
    // A failed run with no failure in the hub log: the first error it printed, cut to fit beside or under its line.
    const error = end && end["exit"] !== 0 && !failedHere && typeof end["err"]?.text === "string" ? errorLine(end["err"].text as string) : null;
    const room = width - lead - 2 - "said: ".length;
    const printed = error?.replace(/^error: /, "") ?? null;
    const first = [...(end ? [] : ["no end record"]), ...(printed ? [`said: ${printed.length > room ? `${printed.slice(0, room - 1)}…` : printed}`] : [])];
    lines.push(...line(ofTimeline ? run.begin.at : at, key, end ? String(end["exit"] ?? "-") : "-", end ? `${ms(end["ms"])} ms` : "", typedShort(run.begin), [...first, ...facts], ofTimeline ? run.corr : group?.corr));
  }
  return lines;
}

/** The head of a timeline's columns. */
export const TIMELINE_HEAD = (time: string) => `  ${"time".padEnd(time.length)}  ${"id".padEnd(6)}  exit  ${"took".padStart(7)}  typed  · facts from the hub log`;

/** `pal-cli log show <id> [--output]`. */
export function logShow(options: LogOptions & { id: string; output?: boolean }): CommandResult {
  const command = "log show";
  const logs = readLogs(options.root, {}, own());
  const found = resolveId(options.root, logs.entries, options.id);
  if (found.kind === "none") return stopped(command, [`${options.id} names no flow, request or task in the logs kept here.\n  List (every flow): pal-cli log --flows`]);
  if (found.kind === "many") {
    return stopped(command, [`${options.id} names ${found.ids.length} ids: ${found.ids.slice(0, 5).join(", ")}${found.ids.length > 5 ? ", ..." : ""}; give more of one.\n  List (every flow): pal-cli log --flows`]);
  }
  const outs = new Map(logs.entries.filter(({ record }) => record.t === "event.out").map(({ record }) => [record["envelope"]?.id as string, record]));
  const runs = new Map(logs.runs.map((run) => [run.rid, run]));
  if (found.kind === "request") return showRequest(command, found.rid, logs, runs, outs);
  const entries = logs.entries.filter(({ record }) => record.corr === found.corr && record.t !== "run");
  const flow = flowsOf(entries)[0];
  const task = found.task ?? flow?.task ?? null;
  const flowRuns = logs.runs.filter((run) => run.corr === found.corr);
  // One run alone is shown with its output, as --output shows each.
  const withOutput = options.output === true || (flowRuns.length === 1 && entries.every(({ record }) => record.rid === flowRuns[0]!.rid || record.parent === flowRuns[0]!.rid));
  const days = new Set(entries.map(({ record }) => (record.at ?? "").slice(0, 10)));
  const time = (at: string | undefined) => (days.size > 1 ? when(at, "second") : when(at, "second").slice(11));
  const lines = [`log show: flow ${found.corr}${task ? `, task ${task}` : ""}`];
  lines.push(`  ${flow ? `${when(flow.first_at, "second")} to ${days.size > 1 ? when(flow.last_at, "second") : when(flow.last_at, "second").slice(11)} UTC: ` : ""}${count(flow?.runs ?? 0, "run")}, ${count(flow?.exchanges ?? 0, "exchange")}, ${flow?.events_in ?? 0} events in, ${flow?.events_out ?? 0} answers out, ${flow?.refused ?? 0} refused`, "");
  if (withOutput) lines.push(...flowLines(entries, runs, outs, time, withOutput));
  else {
    const head = timelineHead(entries);
    if (head.lines.length) lines.splice(lines.length - 1, 0, ...head.lines);
    lines.push(TIMELINE_HEAD(time(entries[0]?.record.at)), ...timelineLines(entries, runs, outs, time, undefined, head.ids));
  }
  lines.push("", "Next step");
  if (flowRuns[0] && !withOutput) lines.push(`  See (one line whole, with what it printed): pal-cli log show ${shortId(flowRuns[0].rid)}`);
  else if (flowRuns[0]) lines.push(`  See (this run and its records whole): pal-cli log show ${flowRuns[0].rid} --json`);
  lines.push("  List (every flow): pal-cli log --flows");
  const records = entries.map(({ log, record }) => ({ log, ...record }));
  return result(command, { kind: "flow", corr: found.corr, task, records }, `${lines.join("\n")}\n`);
}

function showRequest(command: string, rid: string, logs: Logs, runs: ReadonlyMap<string, Run>, outs: ReadonlyMap<string, LogRecord>): CommandResult {
  const entries = logs.entries.filter(({ record }) => record.rid === rid);
  const run = runs.get(rid);
  const corr = run?.corr ?? entries.find(({ record }) => typeof record.corr === "string")?.record.corr ?? null;
  const lines: string[] = [];
  if (run) {
    const begin = run.begin;
    const end = run.end;
    lines.push(`log show: run ${rid}, flow ${corr}${begin["corr_by"] ? ` (bound: ${begin["corr_by"]})` : ""}`, "");
    lines.push(...columns([
      ["typed", argvOf(begin) || "(no arguments)"],
      ["began", `${when(begin.at, "ms")} UTC in ${begin["cwd"] ?? "."}, pid ${begin["pid"] ?? "?"}${begin["parent"] ? `, parent request ${begin["parent"]}` : ""}`],
      ["ended", end ? `exit ${end["exit"] ?? "none"} after ${end["ms"]} ms${end["signal"] ? `, ${end["signal"]}` : ""}` : "no end record (killed, or still running)"],
      ["command", end ? `${end["command"] ?? "none (the words named no command)"}${end["json"] ? ", --json" : ""}` : "?"],
      ...(begin["flows"] ? [["flows", `in progress: ${(begin["flows"].active as string[] | undefined)?.join(", ") || "none"}${begin["flows"].near ? `; last task command: ${begin["flows"].near.task}, ${begin["flows"].near.ago_ms} ms before` : ""}`]] : []),
    ], "  "));
    lines.push("", ...outputBlock(run, "out"), ...outputBlock(run, "err"));
  } else lines.push(`log show: request ${rid}, flow ${corr ?? "?"}`);
  if (run) {
    // A run's hub records: its own request id, and the requests it caused (exchanges, deliveries, sends).
    const mine = new Set([rid]);
    const hub = logs.entries.filter(({ log, record }) => log === "hub" && record.t !== "run");
    // Parents come first in time, so one pass in order follows each chain (an outbox send, then its exchange).
    for (const { record } of hub) if (typeof record.parent === "string" && mine.has(record.parent) && typeof record.rid === "string") mine.add(record.rid);
    const caused = hub.filter(({ record }) => mine.has(String(record.rid)) || mine.has(String(record.parent)));
    if (caused.length) {
      lines.push("", `HUB LOG (${count(caused.length, "record")} of this run or caused by it)`);
      lines.push(...flowLines(caused, new Map(), outs, (at) => when(at, "second").slice(11), false));
    }
  } else {
    const hub = entries.filter((entry) => entry.log === "hub" && entry.record.t !== "run");
    lines.push("", `HUB LOG (${count(hub.length, "record")} of this request, as written)`);
    for (const { record } of hub) lines.push(verbatim(JSON.stringify(record, null, 2).split("\n").map((line) => `  ${line}`).join("\n")));
  }
  lines.push("", "Next step");
  if (corr && corr !== rid) lines.push(`  See (its whole flow): pal-cli log show ${corr}`);
  lines.push("  List (every flow): pal-cli log --flows");
  const records = [...entries].sort(byTime).map(({ log, record }) => ({ log, ...record }));
  return result(command, { kind: "request", rid, corr, records }, `${lines.join("\n")}\n`);
}

// ---------------------------------------------------------------------------------------------------------------------

/** `pal-cli log off` and `pal-cli log on`: `.pal/log.json` in this checkout. */
export function logSwitch(options: LogOptions & { on: boolean }): CommandResult {
  const env = options.env ?? process.env;
  const command = options.on ? "log on" : "log off";
  if (!existsSync(join(options.root, "pal.toml"))) {
    return stopped(command, [`no pal.toml here: pal-cli logs only in a PAL project, and there is nothing to switch.\n  More (what is recorded): pal-cli docs logs`]);
  }
  const file = join(options.root, LOG_SWITCH);
  if (options.on) rmSync(file, { force: true });
  else {
    mkdirSync(join(options.root, ".pal"), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ enabled: false })}\n`);
  }
  const state = logState(options.root, env);
  const logs = readLogs(options.root, {}, own());
  const kept = [logs.folders.command, logs.folders.hub];
  const lines = [`log ${options.on ? "on" : "off"}: ${options.on ? `${LOG_SWITCH} removed` : `${LOG_SWITCH} written`}; logging is now ${state.on ? "on in this checkout" : `off (${state.why})`}`, ""];
  lines.push("KEPT", ...columns(kept.map((one) => [one.path, `${count(one.files, "run file")}, ${mb(one.bytes)}`]), "  "));
  if (!options.on) lines.push("  deleting .pal/log/ and .pal/hub/log/ removes them; pal-cli never sends them anywhere");
  lines.push("", "Next step", options.on ? "  See (state and counts): pal-cli log" : "  Run (switch it on again): pal-cli log on");
  return result(command, { logging: state.on ? "on" : "off", why_off: state.why, switch: LOG_SWITCH, kept }, `${lines.join("\n")}\n`);
}

