/**
 * `pal-cli log export`: a bundle of the two local logs the owner chooses to share, written to a folder outside `.pal/`;
 * nothing is sent. People's names are replaced by `person-N` unless `--names`: literally, from named fields only (a
 * task's author, its thread, who agreed on the hub, who answered from here), then every occurrence of the same string
 * in every text field, case-insensitive, at word boundaries. E-mail-shaped strings become `<e-mail>`. The numbering is
 * kept in `.pal/log/names.json` (never exported), so two exports of one checkout agree. `--sqlite` adds `logs.sqlite`
 * through the runtime's built-in SQLite module, loaded here only.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { count, type CommandResult, INSTRUCTION_LABELS, stopped } from "../cli/output.js";
import { CLI_VERSION } from "../hub/snapshot.js";
import { resolveId, TIMELINE_HEAD, timelineHead, timelineLines } from "./commands.js";
import { currentTrace } from "./ids.js";
import { type Entry, flowsOf, type LogRecord, readLogs, type Run, sinceOf, taskOf } from "./read.js";
import { COMMAND_LOG } from "./writer.js";

export const EXPORT_SCHEMA = "pal-log-export/1";
/** The map of names to `person-N`, kept beside the command log and never exported. */
export const NAMES_FILE = "names.json";
/** The name core answers with when Git names nobody (`groundName`): not a person. */
const NOBODY = "ground agent";

export interface ExportOptions {
  root: string;
  cwd: string;
  out?: string;
  since?: string;
  flows?: readonly string[];
  sqlite?: boolean;
  output?: boolean;
  names?: boolean;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

// ---- Names ----------------------------------------------------------------------------------------------------------

/** Names from the named fields of one record, in the order they appear. */
export function namesIn(record: LogRecord): string[] {
  const found: unknown[] = [];
  const data = record["envelope"]?.data;
  if (record.t === "event.in" && data?.task && typeof data.task === "object") {
    const task = data.task as { author?: { name?: unknown }; thread?: unknown; agreed?: unknown };
    found.push(task.author?.name);
    if (Array.isArray(task.thread)) for (const one of task.thread) found.push((one as { who?: unknown })?.who);
    if (Array.isArray(task.agreed)) for (const one of task.agreed) found.push((one as { by?: unknown })?.by);
  }
  if (record.t === "event.out") found.push(data?.who);
  return found.filter((name): name is string => typeof name === "string").map((name) => name.trim()).filter((name) => name.length >= 2 && name.toLowerCase() !== NOBODY);
}

interface NameMap { v: 1; people: { n: number; name: string }[] }

function readNames(root: string): NameMap {
  try {
    const known = JSON.parse(readFileSync(join(root, COMMAND_LOG, NAMES_FILE), "utf8")) as Partial<NameMap>;
    if (Array.isArray(known.people)) return { v: 1, people: known.people.filter((one) => typeof one?.name === "string" && Number.isInteger(one?.n)) };
  } catch {
    // None kept yet.
  }
  return { v: 1, people: [] };
}

/** The checkout's map with the names of `records` added in the order first seen; written back when it grew. */
export function numberNames(root: string, records: readonly LogRecord[]): NameMap {
  const map = readNames(root);
  const known = new Set(map.people.map((one) => one.name.toLowerCase()));
  let next = Math.max(0, ...map.people.map((one) => one.n)) + 1;
  let grew = false;
  for (const record of records) {
    for (const name of namesIn(record)) {
      if (known.has(name.toLowerCase())) continue;
      known.add(name.toLowerCase());
      map.people.push({ n: next++, name });
      grew = true;
    }
  }
  if (grew) {
    const dir = join(root, COMMAND_LOG);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*\n");
    writeFileSync(join(dir, NAMES_FILE), `${JSON.stringify(map, null, 2)}\n`);
  }
  return map;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** The replacement of one string: names by `person-N` (longest first, whole words, any case), e-mail-shaped by `<e-mail>`. */
export function nameReplacer(people: readonly { n: number; name: string }[]): (text: string) => string {
  const byName = new Map(people.map((one) => [one.name.toLowerCase(), `person-${one.n}`]));
  const names = [...people].sort((a, b) => b.name.length - a.name.length).map((one) => escape(one.name));
  const pattern = names.length ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${names.join("|")})(?![\\p{L}\\p{N}_])`, "giu") : null;
  return (text) => {
    const named = pattern ? text.replace(pattern, (found) => byName.get(found.toLowerCase()) ?? found) : text;
    return named.replace(EMAIL, "<e-mail>");
  };
}

/** Every string in a value, each through `change`; keys stay. */
export function mapStrings<T>(value: T, change: (text: string) => string): T {
  if (typeof value === "string") return change(value) as T;
  if (Array.isArray(value)) return value.map((one) => mapStrings(one, change)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, mapStrings(one, change)])) as T;
  return value;
}

/**
 * What no bundle may hold, whatever the logs hold: the checkout's and the home folder's absolute paths (as `.` and `~`)
 * and a token this checkout knows (`.pal/hub.toml`, `PAL_HUB_TOKEN`), as `<token>`. The logs hold neither; this is the
 * second guard.
 */
function guard(root: string, env: NodeJS.ProcessEnv): (text: string) => string {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const pairs: [string, string][] = [...new Set([root, real(root)])].map((path) => [path, "."]);
  pairs.push(...[...new Set([homedir(), real(homedir())])].map((path) => [path, "~"] as [string, string]));
  const tokens: string[] = [];
  try {
    const token = /^\s*token\s*=\s*"([^"]+)"/m.exec(readFileSync(join(root, ".pal", "hub.toml"), "utf8"))?.[1];
    if (token) tokens.push(token);
  } catch {
    // No token file.
  }
  if (env["PAL_HUB_TOKEN"]) tokens.push(env["PAL_HUB_TOKEN"]);
  const ordered = pairs.filter(([path]) => path.length > 1).sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let out = text;
    for (const token of tokens) if (token.length >= 4 && out.includes(token)) out = out.split(token).join("<token>");
    for (const [path, as] of ordered) if (out.includes(path)) out = out.split(path).join(as);
    return out;
  };
}

// ---- What an output named next --------------------------------------------------------------------------------------

// The command follows the label on its line, or alone on the next one when the line was too long for both.
const NEXT = new RegExp(`(?:^|\\s)(?:${INSTRUCTION_LABELS.join("|")})(?: \\([^)\\n]*\\))?:(?: |\\n[ \\t]+)(pal-cli[^\\n]*)`, "g");

/** The commands an output printed after an instruction label, in order: what it named, not a judgement. */
export function saidNext(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...text.matchAll(NEXT)].map((match) => match[1]!.trimEnd());
}

// ---- The bundle -----------------------------------------------------------------------------------------------------

const stamp = (at: Date) => at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** `pal-cli log export`. */
export async function logExport(options: ExportOptions): Promise<CommandResult> {
  const command = "log export";
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const since = options.since === undefined ? null : sinceOf(options.since, now);
  if (options.since !== undefined && !since) return stopped(command, [`--since takes 30m, 2h, 3d or a date such as 2026-12-05; got ${options.since}.\n  More (its arguments and an example): pal-cli log export --help`]);
  const folder = resolve(options.cwd, options.out ?? `pal-log-export-${stamp(now)}`);
  const inside = relative(join(options.root, ".pal"), folder);
  if (!inside.startsWith("..") && !isAbsolute(inside)) {
    return stopped(command, [`the bundle goes outside .pal/ (pal-cli's own files): ${options.out ?? folder} is inside it.\n  More (its arguments and an example): pal-cli log export --help`]);
  }
  if (existsSync(folder) && readdirSync(folder).length) {
    return stopped(command, [`${options.out ?? folder} already holds files; give an empty or new folder.\n  More (its arguments and an example): pal-cli log export --help`]);
  }
  const rid = currentTrace()?.rid;
  const exclude = new Set(rid ? [rid] : []);
  const all = readLogs(options.root, {}, exclude);
  // The flows asked for, by correlation id (a task's number, a flow, or a request's flow).
  let corrs: Set<string> | null = null;
  if (options.flows?.length) {
    corrs = new Set();
    for (const id of options.flows) {
      const found = resolveId(options.root, all.entries, id);
      if (found.kind === "flow") corrs.add(found.corr);
      else if (found.kind === "request") {
        const corr = all.entries.find(({ record }) => record.rid === found.rid && typeof record.corr === "string")?.record.corr;
        if (corr) corrs.add(corr);
      } else return stopped(command, [`--flow ${id} names ${found.kind === "many" ? `${found.ids.length} ids; give more of one` : "no flow, request or task in the logs kept here"}.\n  List (every flow): pal-cli log --flows`]);
    }
  }
  const window = since ? readLogs(options.root, { since, until: now }, exclude) : readLogs(options.root, { until: now }, exclude);
  const chosen = window.entries.filter(({ record }) => !corrs || (typeof record.corr === "string" && corrs.has(record.corr)));
  // Names: numbered from every record kept (not only the window), so a name is known wherever it appears.
  const replace = options.names === true ? null : numberNames(options.root, all.entries.map(({ record }) => record));
  const change = (() => {
    const second = guard(options.root, env);
    if (!replace) return second;
    const names = nameReplacer(replace.people);
    return (text: string) => names(second(text));
  })();
  const outputs = options.output !== false;
  const shape = (entry: Entry): LogRecord => {
    let record = entry.record;
    if (!outputs && record.t === "end") {
      const drop = (stream: unknown) => (stream && typeof stream === "object" ? { ...stream, text: null, ...("tail" in stream ? { tail: null } : {}) } : stream);
      record = { ...record, out: drop(record["out"]), err: drop(record["err"]) };
    }
    return mapStrings(record, change);
  };
  const commandRecords = chosen.filter((entry) => entry.log === "command").map(shape);
  const hubRecords = chosen.filter((entry) => entry.log === "hub").map(shape);
  // The people whose names are in named fields, replaced or (with --names) kept as they are.
  const people = new Set(chosen.flatMap(({ record }) => namesIn(record)).map((name) => name.toLowerCase())).size;
  const runs = commandRecords.filter((record) => record.t === "begin");
  const ends = new Set(commandRecords.filter((record) => record.t === "end").map((record) => record.rid));
  const tasks = new Set(hubRecords.filter((record) => record.t === "event.in" && record["envelope"]?.kind === "task").map((record) => record["envelope"]?.data?.task?.id ?? taskOf(record)));
  const hubRun = [...hubRecords].reverse().find((record) => record.t === "run");
  const check = [...hubRecords].reverse().find((record) => record.t === "call" && record["method"] === "check" && Array.isArray(record["got"]?.features));
  let client: string | null = null;
  try {
    const known = (JSON.parse(readFileSync(join(options.root, ".pal", "hub", "client.json"), "utf8")) as { clientId?: unknown }).clientId;
    client = typeof known === "string" ? known : null;
  } catch {
    client = null;
  }
  const counts = {
    runs: runs.length, unfinished: runs.filter((record) => !ends.has(record.rid)).length, hub_records: hubRecords.length,
    exchanges: hubRecords.filter((record) => record.t === "exchange").length, events_in: hubRecords.filter((record) => record.t === "event.in").length,
    events_out: hubRecords.filter((record) => record.t === "event.out").length,
  };
  const replacedLine = replace
    ? `${people === 0 ? "no person's name was found in a named field" : `${count(people, "person's name", "people's names")} replaced by person-N (the same N in every export of this checkout)`}, and e-mail-shaped text by <e-mail>; a name that appears only in free text and in no named field is not replaced, and business text, slugs, file paths and code lines are kept`
    : people === 0 ? "e-mail-shaped text as it is (--names); no person's name was found in a named field"
      : `${count(people, "person's name", "people's names")} and e-mail-shaped text as they are (--names)`;
  const holds = [
    ...(replace ? [] : [replacedLine]),
    outputs ? `what was typed and printed by ${count(runs.length, "pal-cli run")}, including lines of this project's code that context printed`
      : `what was typed by ${count(runs.length, "pal-cli run")} and the size of what each printed; no printed text (--no-output)`,
    tasks.size ? `the words of ${count(tasks.size, "hub task")} and the answers given to them` : "no hub task",
    ...(hubRun ? ["the address of the hub these runs talked to, in the hub log's run lines"] : []),
    "no token, no environment value, no absolute path",
    ...(replace ? [replacedLine] : []),
  ];
  const manifest = {
    schema: EXPORT_SCHEMA, made_at: now.toISOString(), cli: CLI_VERSION,
    project: typeof hubRun?.["project"] === "string" ? hubRun["project"] : null, client,
    hub: hubRun ? { plugin: hubRun["plugin"]?.id ?? null, version: hubRun["plugin"]?.version ?? null, features_trace: check ? (check["got"].features as unknown[]).includes("trace") : null } : null,
    window: { since: since?.toISOString() ?? null, until: now.toISOString() }, flows: corrs ? [...corrs] : null,
    counts, names: { replaced: replace !== null, people }, outputs: outputs ? "whole" : "none", holds,
    files: ["manifest.json", "timeline.txt", "commands.jsonl.gz", "hub.jsonl.gz"],
  };
  mkdirSync(folder, { recursive: true });
  const lines = (records: readonly LogRecord[]) => gzipSync(records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  writeFileSync(join(folder, "commands.jsonl.gz"), lines(commandRecords));
  writeFileSync(join(folder, "hub.jsonl.gz"), lines(hubRecords));
  writeFileSync(join(folder, "timeline.txt"), timelineText(chosen.map((entry) => ({ ...entry, record: shape(entry) })), { since, until: now }));
  let sqliteNote: string | null = null;
  if (options.sqlite) {
    sqliteNote = await writeSqlite(join(folder, "logs.sqlite"), commandRecords, hubRecords);
    if (sqliteNote === null) manifest.files.push("logs.sqlite");
  }
  writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const shown = relative(options.cwd, folder);
  const where = shown && !shown.startsWith("..") && !isAbsolute(shown) ? `${shown}/` : `${folder}/`;
  const text = [
    `log export: ${count(runs.length, "run")}, ${count(hubRecords.length, "hub record")}${since ? `, since ${since.toISOString().replace("T", " ").slice(0, 16)} UTC` : ""}${corrs ? `, ${count(corrs.size, "flow")}` : ""}`,
    "",
    "HOLDS",
    ...holds.map((one) => `  ${one}`),
    "WRITTEN",
    `  ${where} (${manifest.files.join(", ")})`,
    ...(sqliteNote ? [`  no logs.sqlite: ${sqliteNote}`] : []),
    "",
    "Nothing was sent. Share the folder only with people who may read what it holds.",
    "",
  ].join("\n");
  return { command, base: null, fields: { folder: where, manifest, sqlite: sqliteNote === null ? (options.sqlite ? "written" : "not asked") : sqliteNote }, errors: [], warnings: [], text, stderr: [], exitCode: 0 };
}

// ---- The timeline ----------------------------------------------------------------------------------------------------

/**
 * `timeline.txt`: what a reader reads first. The flows of hub tasks, then one line per run in time order (when, its
 * short id, exit, how long, what was typed, the facts from the hub log), as `pal-cli log show` prints a flow; every
 * other record is in the two record files, found by the id that ends with the short one. Facts only.
 */
function timelineText(entries: readonly Entry[], window: { since: Date | null; until: Date }): string {
  const runs = new Map<string, Run>();
  for (const { record, file } of entries) {
    if (record.t === "begin" && typeof record.rid === "string") runs.set(record.rid, { rid: record.rid, corr: String(record.corr ?? record.rid), begin: record, end: null, file });
  }
  for (const { record } of entries) if (record.t === "end" && typeof record.rid === "string" && runs.has(record.rid)) runs.get(record.rid)!.end = record;
  const outs = new Map(entries.filter(({ record }) => record.t === "event.out").map(({ record }) => [record["envelope"]?.id as string, record]));
  const flows = flowsOf(entries);
  const tasks = new Map(flows.filter((flow) => flow.task).map((flow) => [flow.corr, flow.task!]));
  const days = new Set(entries.map(({ record }) => (record.at ?? "").slice(0, 10)));
  const time = (at: string | undefined) => (days.size > 1 ? (at ?? "").replace("T", " ").slice(0, 19) : (at ?? "").slice(11, 19));
  const head = timelineHead(entries);
  const out = [
    "pal-cli log export: the timeline (read it first)",
    `${count(runs.size, "pal-cli run")}, ${count(flows.length, "flow")}, ${window.since ? `${window.since.toISOString().slice(0, 16).replace("T", " ")} to ` : "up to "}${window.until.toISOString().slice(0, 16).replace("T", " ")} UTC.`,
    "One line per run in time order: time (UTC), id (the last 6 characters of its request id), exit,",
    "how long, the task whose flow it is in, what was typed (cut), then facts from the hub log; a fact",
    "of the whole timeline is said once above it. What a running hub connect received or sent has a",
    "line of its own, typed (hub connect). A line's whole record: the request id ending with its id, in",
    "commands.jsonl.gz or hub.jsonl.gz (logs.sqlite: rid LIKE '%<id>'); where the logs are kept:",
    "pal-cli log show <id>.",
    "",
    "FLOWS OF HUB TASKS",
    ...(tasks.size ? flows.filter((flow) => flow.task).map((flow) => `  ${flow.task!.padEnd(6)}  ${flow.corr}  ${time(flow.first_at ?? undefined)} to ${time(flow.last_at ?? undefined)}  ${count(flow.runs, "run")}, ${flow.exchanges} exchanges, ${flow.refused} refused`) : ["  none"]),
    "",
    "TIMELINE",
    ...head.lines,
    TIMELINE_HEAD(time(entries[0]?.record.at)),
    ...timelineLines(entries, runs, outs, time, (corr) => (tasks.has(corr) ? `${tasks.get(corr)} ` : ""), head.ids),
  ];
  return `${out.join("\n")}\n`;
}

// ---- SQLite ---------------------------------------------------------------------------------------------------------

interface Sqlite { exec(sql: string): void; prepare(sql: string): { run(...values: unknown[]): unknown }; close(): void }

const TABLES = `
CREATE TABLE runs (rid TEXT, corr TEXT, corr_by TEXT, parent TEXT, at TEXT, end_at TEXT, ms REAL, exit INTEGER, command TEXT, argv TEXT,
  out_bytes INTEGER, out_lines INTEGER, out_text TEXT, err_bytes INTEGER, err_text TEXT, finished INTEGER, near_task TEXT, near_ago_ms INTEGER, said_next TEXT, json TEXT);
CREATE TABLE calls (rid TEXT, parent TEXT, corr TEXT, at TEXT, method TEXT, ms REAL, error_kind TEXT, json TEXT);
CREATE TABLE exchanges (rid TEXT, parent TEXT, corr TEXT, at TEXT, what TEXT, outcome TEXT, attempt INTEGER, ms REAL, hub_rid TEXT, hub_at TEXT, note TEXT, json TEXT);
CREATE TABLE events (dir TEXT, id TEXT, seq INTEGER, kind TEXT, task TEXT, type TEXT, acted TEXT, rid TEXT, parent TEXT, corr TEXT, trace_rid TEXT, at TEXT, json TEXT);
CREATE TABLE outbox (event TEXT, result TEXT, attempts INTEGER, message TEXT, rid TEXT, parent TEXT, corr TEXT, at TEXT, json TEXT);
CREATE TABLE syncs (rid TEXT, corr TEXT, at TEXT, why TEXT, result TEXT, version INTEGER, sent TEXT, json TEXT);
CREATE TABLE conns (rid TEXT, corr TEXT, at TEXT, state TEXT, detail TEXT, json TEXT);
CREATE TABLE notes (rid TEXT, corr TEXT, at TEXT, code TEXT, task TEXT, json TEXT);
CREATE TABLE hub_runs (rid TEXT, corr TEXT, at TEXT, command TEXT, plugin TEXT, version TEXT, json TEXT);
CREATE TABLE others (log TEXT, t TEXT, rid TEXT, corr TEXT, at TEXT, json TEXT);
CREATE VIEW flows AS
SELECT corr, MIN(at) AS first_at, MAX(at) AS last_at, SUM(t = 'begin') AS runs, SUM(out_bytes) AS out_bytes, SUM(t = 'exchange') AS exchanges,
  SUM(t = 'event.in') AS events_in, SUM(t = 'event.out') AS events_out, SUM(t = 'outbox' AND result = 'refused') AS refused,
  (SELECT task FROM (SELECT task, at FROM events WHERE corr = a.corr AND task IS NOT NULL UNION ALL SELECT task, at FROM notes WHERE corr = a.corr AND task IS NOT NULL) ORDER BY at LIMIT 1) AS task
FROM (
  SELECT corr, at, 'begin' AS t, 0 AS out_bytes, NULL AS result FROM runs
  UNION ALL SELECT corr, end_at, 'end', COALESCE(out_bytes, 0), NULL FROM runs WHERE end_at IS NOT NULL
  UNION ALL SELECT corr, at, 'call', 0, NULL FROM calls
  UNION ALL SELECT corr, at, 'exchange', 0, NULL FROM exchanges
  UNION ALL SELECT corr, at, 'event.' || dir, 0, NULL FROM events
  UNION ALL SELECT corr, at, 'outbox', 0, result FROM outbox
  UNION ALL SELECT corr, at, 'sync', 0, NULL FROM syncs
  UNION ALL SELECT corr, at, 'conn', 0, NULL FROM conns
  UNION ALL SELECT corr, at, 'note', 0, NULL FROM notes
  UNION ALL SELECT corr, at, t, 0, NULL FROM others WHERE corr IS NOT NULL
) a WHERE corr IS NOT NULL GROUP BY corr;
`;

const INDEXED = ["runs", "calls", "exchanges", "events", "outbox", "syncs", "conns", "notes", "hub_runs", "others"];

/** Loads the runtime's SQLite module and writes the tables; the reason when it could not (missing, or it warned). */
async function writeSqlite(path: string, commands: readonly LogRecord[], hub: readonly LogRecord[]): Promise<string | null> {
  // Any warning the module prints is caught here, so nothing reaches the output a reader parses.
  const listeners = process.listeners("warning");
  const warned: string[] = [];
  const catcher = (warning: Error) => warned.push(warning.message);
  process.removeAllListeners("warning");
  process.on("warning", catcher);
  let module: { DatabaseSync: new (path: string) => Sqlite } | null = null;
  try {
    // A name the compiler does not follow: no other command loads the module or its types.
    const name = "node:sqlite";
    module = await import(name) as { DatabaseSync: new (path: string) => Sqlite };
    await new Promise((resolve) => setImmediate(resolve));
  } catch {
    module = null;
  } finally {
    process.removeListener("warning", catcher);
    for (const listener of listeners) process.on("warning", listener);
  }
  if (!module) return `this Node.js has no built-in SQLite module (node:sqlite)`;
  if (warned.length) return `the built-in SQLite module printed a warning (${warned[0]}); the JSON lines hold every record`;
  const db = new module.DatabaseSync(path);
  try {
    db.exec(TABLES);
    for (const table of INDEXED) db.exec(`CREATE INDEX ${table}_corr ON ${table} (corr); CREATE INDEX ${table}_rid ON ${table} (rid);`);
    db.exec("BEGIN");
    const insert = (table: string, row: Record<string, unknown>) => {
      const names = Object.keys(row);
      db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((name) => {
        const value = row[name];
        return value === undefined ? null : typeof value === "boolean" ? (value ? 1 : 0) : value !== null && typeof value === "object" ? JSON.stringify(value) : value;
      }));
    };
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    const ends = new Map(commands.filter((record) => record.t === "end").map((record) => [record.rid, record]));
    const used = new Set<LogRecord>();
    for (const begin of commands.filter((record) => record.t === "begin")) {
      const end = ends.get(begin.rid) ?? null;
      used.add(begin);
      if (end) used.add(end);
      const out = end?.["out"];
      const err = end?.["err"];
      insert("runs", {
        rid: text(begin.rid), corr: text(begin.corr), corr_by: text(begin["corr_by"]), parent: text(begin.parent), at: text(begin.at), end_at: text(end?.at), ms: number(end?.["ms"]),
        exit: number(end?.["exit"]), command: text(end?.["command"]), argv: begin["argv"] ?? null, out_bytes: number(out?.bytes), out_lines: number(out?.lines), out_text: text(out?.text),
        err_bytes: number(err?.bytes), err_text: text(err?.text), finished: end ? 1 : 0, near_task: text(begin["flows"]?.near?.task), near_ago_ms: number(begin["flows"]?.near?.ago_ms),
        said_next: [...saidNext(out?.text), ...saidNext(err?.text)], json: { begin, end },
      });
    }
    for (const record of commands) if (!used.has(record)) insert("others", { log: "command", t: record.t, rid: text(record.rid), corr: text(record.corr), at: text(record.at), json: record });
    for (const record of hub) {
      const base = { rid: text(record.rid), corr: text(record.corr), at: text(record.at) };
      const envelope = record["envelope"];
      if (record.t === "call") insert("calls", { ...base, parent: text(record.parent), method: text(record["method"]), ms: number(record["ms"]), error_kind: text(record["error"]?.kind), json: record });
      else if (record.t === "exchange") {
        insert("exchanges", { ...base, parent: text(record.parent), what: text(record["what"]), outcome: text(record["outcome"]), attempt: number(record["attempt"]), ms: number(record["ms"]),
          hub_rid: text(record["hubRid"]), hub_at: text(record["hubAt"]), note: text(record["note"]), json: record });
      } else if (record.t === "event.in" || record.t === "event.out") {
        insert("events", {
          ...base, dir: record.t === "event.in" ? "in" : "out", id: text(envelope?.id), seq: number(envelope?.seq), kind: text(envelope?.kind), task: taskOf(record),
          type: text(record.t === "event.out" ? envelope?.data?.event?.type : envelope?.kind), acted: text(record["acted"]), parent: text(record.parent), trace_rid: text(envelope?.trace?.rid), json: record,
        });
      } else if (record.t === "outbox") {
        insert("outbox", { ...base, parent: text(record.parent), event: text(record["event"]), result: text(record["result"]), attempts: number(record["attempts"]), message: text(record["message"]), json: record });
      } else if (record.t === "sync") {
        insert("syncs", { ...base, why: text(record["why"]), result: text(record["result"]), version: number(record["version"]), sent: text(record["sent"]), json: record });
      } else if (record.t === "conn") insert("conns", { ...base, state: text(record["state"]), detail: text(record["detail"]), json: record });
      else if (record.t === "note") insert("notes", { ...base, code: text(record["code"]), task: taskOf(record), json: record });
      else if (record.t === "run") insert("hub_runs", { ...base, command: text(record["command"]), plugin: text(record["plugin"]?.id), version: text(record["plugin"]?.version), json: record });
      else insert("others", { ...base, log: "hub", t: record.t, json: record });
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return null;
}
