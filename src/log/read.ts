/**
 * Reads PAL's two local logs, the command log (`.pal/log/`) and the hub log (`.pal/hub/log/`), for `pal-cli log`.
 * Tolerant: a line that does not parse (a run killed mid-write) is skipped and counted; a record type or a field this
 * version does not know is kept as it is (records change by addition, schema `pal-log/1`). Nothing here writes, judges
 * or sends anything: it lists records, pairs a run's `begin` with its `end`, and groups records by correlation id.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HUB_LOG } from "../hub/trace.js";
import { COMMAND_LOG } from "./writer.js";

/** One record as written: every line has `v` and `t`; most have `rid`, `corr`, `at` and `mono`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LogRecord = { t: string; rid?: string; corr?: string; parent?: string | null; at?: string; mono?: number; [field: string]: any };

/** A record and where it was read. */
export interface Entry {
  log: "command" | "hub";
  /** `<UTC day>/<file name>` under the log's folder: one file per run. */
  file: string;
  /** Its line in that file, from 0. */
  line: number;
  record: LogRecord;
}

/** One run of pal-cli in the command log: its `begin` and, unless it was killed or is still running, its `end`. */
export interface Run {
  rid: string;
  corr: string;
  begin: LogRecord;
  end: LogRecord | null;
  file: string;
}

/** What one log folder holds. */
export interface FolderFacts {
  /** The folder, relative to the root. */
  path: string;
  /** Day folders and run files kept, their bytes, the oldest day; logging failures counted in its `errors.json`. */
  days: number;
  files: number;
  bytes: number;
  oldest: string | null;
  errors: number;
}

/** A window of time: records at or after `since`, before `until`. */
export interface Window { since?: Date | null; until?: Date | null }

export interface Logs {
  /** Every record in the window, both logs, in time order. */
  entries: Entry[];
  runs: Run[];
  /** Lines that did not parse as a record. */
  unreadable: number;
  folders: { command: FolderFacts; hub: FolderFacts };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What a folder holds on disk (every file, whatever the window). */
function factsOf(root: string, folder: string): FolderFacts {
  const dir = join(root, folder);
  const facts: FolderFacts = { path: `${folder}/`, days: 0, files: 0, bytes: 0, oldest: null, errors: 0 };
  if (!existsSync(dir)) return facts;
  const days = readdirSync(dir).filter((name) => DAY.test(name)).sort();
  facts.days = days.length;
  facts.oldest = days[0] ?? null;
  for (const day of days) {
    for (const name of readdirSync(join(dir, day))) {
      try {
        facts.bytes += statSync(join(dir, day, name)).size;
        facts.files++;
      } catch {
        // Removed meanwhile (a prune in another run).
      }
    }
  }
  try {
    const count = (JSON.parse(readFileSync(join(dir, "errors.json"), "utf8")) as { count?: unknown }).count;
    if (typeof count === "number") facts.errors = count;
  } catch {
    // No failure counted.
  }
  return facts;
}

/** Every parsed record of one log in the day folders the window touches, file by file. */
function readFolder(root: string, folder: string, log: "command" | "hub", window: Window, exclude: ReadonlySet<string>): { entries: Entry[]; unreadable: number } {
  const dir = join(root, folder);
  const entries: Entry[] = [];
  let unreadable = 0;
  if (!existsSync(dir)) return { entries, unreadable };
  const first = window.since ? window.since.toISOString().slice(0, 10) : null;
  const last = window.until ? window.until.toISOString().slice(0, 10) : null;
  for (const day of readdirSync(dir).filter((name) => DAY.test(name)).sort()) {
    if ((first && day < first) || (last && day > last)) continue;
    for (const name of readdirSync(join(dir, day)).filter((one) => one.endsWith(".jsonl")).sort()) {
      if (exclude.has(name.slice(0, -".jsonl".length))) continue;
      let text: string;
      try {
        text = readFileSync(join(dir, day, name), "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      lines.forEach((line, index) => {
        if (!line.trim()) return;
        try {
          const record = JSON.parse(line) as unknown;
          if (!record || typeof record !== "object" || Array.isArray(record) || typeof (record as LogRecord).t !== "string") throw new Error("not a record");
          entries.push({ log, file: `${day}/${name}`, line: index, record: record as LogRecord });
        } catch {
          unreadable++;
        }
      });
    }
  }
  return { entries, unreadable };
}

const within = (at: unknown, window: Window): boolean => {
  if (typeof at !== "string") return true;
  const time = Date.parse(at);
  if (Number.isNaN(time)) return true;
  return (!window.since || time >= window.since.getTime()) && (!window.until || time < window.until.getTime());
};

/** Time order: by `at`, then by `mono` inside one run's file, then as written. */
export function byTime(a: Entry, b: Entry): number {
  const at = (a.record.at ?? "").localeCompare(b.record.at ?? "");
  if (at !== 0) return at;
  if (a.file === b.file && a.log === b.log) return (a.record.mono ?? 0) - (b.record.mono ?? 0) || a.line - b.line;
  // The same millisecond in two files: the command log's run first, then by file.
  return a.log === b.log ? a.file.localeCompare(b.file) || a.line - b.line : a.log === "command" ? -1 : 1;
}

/**
 * Both logs of a checkout in a window. A run is in the window when its `begin` is (its `end` comes with it); a hub
 * record when its own time is, and a hub file's `run` line when any record of that file is. `exclude` names runs to
 * leave out by request id (the `pal-cli log` run reading them).
 */
export function readLogs(root: string, window: Window = {}, exclude: ReadonlySet<string> = new Set()): Logs {
  const command = readFolder(root, COMMAND_LOG, "command", window, exclude);
  const hub = readFolder(root, HUB_LOG, "hub", window, exclude);
  // The command log, run by run: a file starts with `begin`.
  const inRun = new Map<string, boolean>();
  const kept: Entry[] = [];
  for (const entry of command.entries) {
    if (entry.record.t === "begin") inRun.set(entry.file, within(entry.record.at, window));
    const keep = inRun.get(entry.file) ?? within(entry.record.at, window);
    if (keep) kept.push(entry);
  }
  // The hub log, record by record; a file's `run` line with any record of its file.
  const hubKept = hub.entries.filter((entry) => entry.record.t !== "run" && within(entry.record.at, window));
  const files = new Set(hubKept.map((entry) => entry.file));
  const runLines = hub.entries.filter((entry) => entry.record.t === "run" && files.has(entry.file));
  const entries = [...kept, ...runLines, ...hubKept].sort(byTime);
  const runs: Run[] = [];
  const byFile = new Map<string, Run>();
  for (const entry of kept) {
    const record = entry.record;
    if (record.t === "begin" && typeof record.rid === "string") {
      const run: Run = { rid: record.rid, corr: typeof record.corr === "string" ? record.corr : record.rid, begin: record, end: null, file: entry.file };
      byFile.set(entry.file, run);
      runs.push(run);
    } else if (record.t === "end") {
      const run = byFile.get(entry.file);
      if (run) run.end = record;
    }
  }
  runs.sort((a, b) => (a.begin.at ?? "").localeCompare(b.begin.at ?? "") || a.rid.localeCompare(b.rid));
  return { entries, runs, unreadable: command.unreadable + hub.unreadable, folders: { command: factsOf(root, COMMAND_LOG), hub: factsOf(root, HUB_LOG) } };
}

/** The task a hub record names, by its number (`T-12`), when it names one. */
export function taskOf(record: LogRecord): string | null {
  const number = record["task"]?.number;
  return typeof number === "string" ? number : null;
}

/** A flow: every record sharing one correlation id, with its counts. */
export interface Flow {
  corr: string;
  first_at: string | null;
  last_at: string | null;
  /** pal-cli runs (`begin` records) in it, and the bytes their standard output held. */
  runs: number;
  out_bytes: number;
  exchanges: number;
  events_in: number;
  events_out: number;
  /** `outbox` records whose result is `refused`. */
  refused: number;
  /** The task number a hub record of the flow names (the first one), else `null`. */
  task: string | null;
}

/** The flows of the entries, oldest first (by their first record). */
export function flowsOf(entries: readonly Entry[]): Flow[] {
  const flows = new Map<string, Flow>();
  for (const { record } of entries) {
    // A hub file's `run` line describes the file; the run itself is counted from the command log.
    if (typeof record.corr !== "string" || record.t === "run") continue;
    let flow = flows.get(record.corr);
    if (!flow) {
      flow = { corr: record.corr, first_at: null, last_at: null, runs: 0, out_bytes: 0, exchanges: 0, events_in: 0, events_out: 0, refused: 0, task: null };
      flows.set(record.corr, flow);
    }
    if (typeof record.at === "string") {
      if (flow.first_at === null || record.at < flow.first_at) flow.first_at = record.at;
      if (flow.last_at === null || record.at > flow.last_at) flow.last_at = record.at;
    }
    if (record.t === "begin") flow.runs++;
    else if (record.t === "end" && typeof record["out"]?.bytes === "number") flow.out_bytes += record["out"].bytes;
    else if (record.t === "exchange") flow.exchanges++;
    else if (record.t === "event.in") flow.events_in++;
    else if (record.t === "event.out") flow.events_out++;
    else if (record.t === "outbox" && record["result"] === "refused") flow.refused++;
    flow.task ??= taskOf(record);
  }
  return [...flows.values()].sort((a, b) => (a.first_at ?? "").localeCompare(b.first_at ?? "") || a.corr.localeCompare(b.corr));
}

/** A task's correlation id from `.pal/hub/flows.json` (open or ended), by number in any case or by id. */
export function taskCorr(root: string, ref: string): { number: string; corr: string } | null {
  try {
    const flows = JSON.parse(readFileSync(join(root, ".pal", "hub", "flows.json"), "utf8")) as { open?: Record<string, { number?: unknown; corr?: unknown }>; ended?: Record<string, { number?: unknown; corr?: unknown }> };
    for (const group of [flows.open ?? {}, flows.ended ?? {}]) {
      for (const [id, task] of Object.entries(group)) {
        if (typeof task.corr === "string" && typeof task.number === "string" && (id === ref || task.number.toLowerCase() === ref.toLowerCase())) return { number: task.number, corr: task.corr };
      }
    }
  } catch {
    // No flows file: tasks are read from the records.
  }
  return null;
}

/** A time a reader gives: `2h`, `3d`, `30m` ago, or a date or time (`2026-12-05`, ISO 8601). `null` when unreadable. */
export function sinceOf(text: string, now = new Date()): Date | null {
  const relative = /^(\d+)\s*([mhd])$/.exec(text.trim());
  if (relative) return new Date(now.getTime() - Number(relative[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[relative[2] as "m" | "h" | "d"]);
  if (!/^\d{4}-\d{2}-\d{2}/.test(text.trim())) return null;
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text.trim()) ? `${text.trim()}T00:00:00Z` : text.trim());
  return Number.isNaN(time) ? null : new Date(time);
}
