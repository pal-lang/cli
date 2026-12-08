/**
 * The hub log: what passed between this checkout and a hub, under `.pal/hub/log/<UTC day>/<rid of the run>.jsonl`,
 * one file per run that touched a hub. Core writes it; the plugin never does: it reports each exchange on the wire to
 * the `HubCall` core hands it. Records: `run` (the first line), `call` (one link method call), `exchange` (what the plugin
 * reported), `event.in`, `event.out`, `outbox`, `sync`, `conn` and `note`. Every record has `v`, `t`, `at`, `mono`, `rid`,
 * `corr`, and `parent` when there is one. Never a token, a header, a whole snapshot or what a command printed (the
 * command log holds that; the run's `rid` joins them).
 *
 * Logging never fails or changes a hub command: every write sits inside `try`, the first failure turns the hub log off
 * for the run and is counted in `.pal/hub/log/errors.json`. Off with `PAL_LOG=0` or `.pal/log.json`, as the command log.
 */
import { type CloseReason, type HubCall, HUB_CONTRACT, type HubConnection, type HubEvent, type HubExchange, type HubInfo, type HubLink, isHubError, type OpenFrom,
  type SendResult, type SnapshotSync, type SyncResult, type GroundEvent, ulid } from "@pal-lang/sdk/hub";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { currentTrace, wellFormed } from "../log/ids.js";
import { append, capsOf, dayOf, isoOf, LOG_SCHEMA, logging, noteError, prune } from "../log/writer.js";
import type { HubContext } from "./session.js";
import { CLI_VERSION } from "./snapshot.js";

/** The hub log's folder under the repository root. */
export const HUB_LOG = ".pal/hub/log";
/** Kept 14 days and at most 20 MB (`PAL_LOG_DAYS`, `PAL_LOG_MB` set other values). */
export const HUB_LOG_CAPS = { days: 14, mb: 20, streamKb: 200 };
/** How long the prune after the first record may take; the next run continues. */
const PRUNE_BUDGET_MS = 20;

/** The ids a hub record carries: the request that caused it, its flow, and the request it happened in. */
export interface Trigger { rid: string; corr: string; parent: string | null }

type Ready = Extract<HubContext, { kind: "ready" }>;

let fallback: Trigger | null = null;

/** The run's own trigger: the command log's ids, or (a command called in-process, as tests do) ids of this process. */
export function runTrigger(): Trigger {
  const trace = currentTrace();
  if (trace) return { rid: trace.rid, corr: trace.corr, parent: trace.parent };
  fallback ??= (() => { const rid = ulid(); return { rid, corr: rid, parent: null }; })();
  return fallback;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** One run's hub log. Writes nothing until the first record; then the `run` line first. */
export class HubLog {
  readonly run: Trigger;
  readonly #folder: string;
  readonly #enabled: boolean;
  readonly #env: NodeJS.ProcessEnv;
  readonly #facts: () => Record<string, unknown>;
  #day: string | null = null;
  #off = false;
  readonly #said = new Set<string>();

  constructor(root: string, env: NodeJS.ProcessEnv, facts: () => Record<string, unknown>, run: Trigger = runTrigger()) {
    this.run = run;
    this.#folder = join(root, HUB_LOG);
    this.#env = env;
    this.#facts = facts;
    let enabled = false;
    try {
      enabled = logging(root, env);
    } catch {
      enabled = false;
    }
    this.#enabled = enabled;
  }

  /** A new request in this run: its own id, the flow it belongs to (its own when none is given), what caused it. */
  trigger(corr: string | null = null, parent: string | null = null): Trigger {
    const rid = ulid();
    return { rid, corr: corr ?? rid, parent: parent ?? this.run.rid };
  }

  /** Appends one record; never throws. `fields.at` may give the record's own time (an exchange's start). */
  write(t: string, trigger: Trigger, fields: Record<string, unknown> = {}): void {
    if (!this.#enabled || this.#off) return;
    try {
      const now = new Date();
      if (this.#day === null) {
        this.#day = dayOf(now);
        const run = this.run;
        append(this.#folder, this.#day, run.rid, {
          v: 1, t: "run", schema: LOG_SCHEMA, log: "hub", rid: run.rid, corr: run.corr, ...(run.parent ? { parent: run.parent } : {}),
          at: isoOf(now), mono: round(performance.now()), command: currentTrace()?.command ?? null, cli: CLI_VERSION, contract: HUB_CONTRACT, ...this.#facts(),
        });
        prune(this.#folder, capsOf(this.#env, HUB_LOG_CAPS), { budgetMs: PRUNE_BUDGET_MS });
      }
      append(this.#folder, this.#day, this.run.rid, {
        v: 1, t, rid: trigger.rid, ...(trigger.parent ? { parent: trigger.parent } : {}), corr: trigger.corr, at: isoOf(now), mono: round(performance.now()), ...fields,
      });
    } catch (error) {
      this.#off = true;
      noteError(this.#folder, error);
    }
  }

  /** A `note` with a fixed code, written once per run. */
  noteOnce(code: string, trigger: Trigger, fields: Record<string, unknown> = {}): void {
    if (this.#said.has(code)) return;
    this.#said.add(code);
    this.write("note", trigger, { code, ...fields });
  }
}

const logs = new Map<string, HubLog>();

/** The hub log of this run for a checkout (one per process and root). */
export function hubLog(root: string, context: Ready, env: NodeJS.ProcessEnv = process.env): HubLog {
  const known = logs.get(root);
  if (known && known.run.rid === runTrigger().rid) return known;
  const log = new HubLog(root, env, () => {
    // Read, never made here: a log line must not write the client id.
    let client: unknown = null;
    try {
      client = (JSON.parse(readFileSync(join(root, ".pal", "hub", "client.json"), "utf8")) as { clientId?: unknown }).clientId;
    } catch {
      client = null;
    }
    return {
      plugin: { id: context.hub.id, version: context.hub.manifest.version ?? null }, hub: context.target.address, project: context.config.project,
      client: typeof client === "string" ? client : null,
    };
  });
  logs.set(root, log);
  return log;
}

/** A link whose every call is recorded in the hub log and carries the ids of `trigger`. */
export interface TracedLink extends HubLink {
  readonly log: HubLog;
  readonly trigger: Trigger;
  /** The same link, its calls bound to another request. */
  for(trigger: Trigger): TracedLink;
}

/** The traced link behind a link, when it is one. */
export function logOf(link: HubLink): TracedLink | null {
  const one = link as Partial<TracedLink>;
  return one.log instanceof HubLog && typeof one.for === "function" ? link as TracedLink : null;
}

const cut = (value: unknown, max: number): string | null => (typeof value === "string" ? value.slice(0, max) : null);
const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** What a plugin reported, as a record: only the contract's fields, each of its type, text cut short. */
function exchangeFields(one: HubExchange): Record<string, unknown> {
  return {
    ...(cut(one.at, 40) ? { at: cut(one.at, 40) } : {}),
    what: cut(one.what, 300), outcome: cut(one.outcome, 60), attempt: count(one.attempt), ms: count(one.ms),
    sentBytes: count(one.sentBytes), receivedBytes: count(one.receivedBytes), hubRid: wellFormed(one.hubRid) ? one.hubRid : null,
    hubAt: cut(one.hubAt, 40), note: cut(one.note, 200),
  };
}

/** A thrown error as a record's `error`: the fields of `HubError`, or the plugin's own failure. */
export function errorOf(error: unknown): Record<string, unknown> {
  if (isHubError(error)) return { kind: error.kind, message: error.message, fix: error.fix, retryAfterMs: error.retryAfterMs };
  return { kind: "plugin failed", message: error instanceof Error ? error.message : String(error), fix: null, retryAfterMs: null };
}

function closeOf(reason: CloseReason): Record<string, unknown> {
  if (reason.kind === "lost") return { kind: reason.kind, detail: reason.detail, retryAfterMs: reason.retryAfterMs };
  if (reason.kind === "cursor expired") return { kind: reason.kind, oldest: reason.oldest };
  if (reason.kind === "refused") return { kind: reason.kind, error: errorOf(reason.error) };
  return { kind: reason.kind };
}

/** A value for a record, or `null` when making it fails: a summary never stops a call. */
function safe(make: () => unknown): unknown {
  try {
    return make();
  } catch {
    return null;
  }
}

/** Wraps a link: each call writes its `call` record, hands the plugin a `HubCall` bound to the log, and never lets logging reach the caller. */
export function tracedLink(link: HubLink, log: HubLog, trigger: Trigger): TracedLink {
  const callOf = (): { call: HubCall; reported: () => number } => {
    let reports = 0;
    const call: HubCall = {
      rid: trigger.rid,
      corr: trigger.corr,
      report: (one) => {
        reports++;
        try {
          const rid = wellFormed(one?.rid) ? one.rid : ulid();
          log.write("exchange", { rid, corr: trigger.corr, parent: trigger.rid }, exchangeFields(one));
        } catch {
          // A report never reaches the plugin as an error.
        }
      },
    };
    return { call, reported: () => reports };
  };
  const silent = (reported: number) => {
    if (reported === 0) log.noteOnce("plugin reports nothing", trigger);
  };
  async function around<T>(method: string, given: () => unknown, run: (call: HubCall) => Promise<T>, got: (value: T) => unknown, after?: (value: T) => void): Promise<T> {
    const started = performance.now();
    const { call, reported } = callOf();
    let value: T;
    try {
      value = await run(call);
    } catch (error) {
      log.write("call", trigger, { method, ms: round(performance.now() - started), given: safe(given), got: null, error: errorOf(error) });
      silent(reported());
      throw error;
    }
    log.write("call", trigger, { method, ms: round(performance.now() - started), given: safe(given), got: safe(() => got(value)), error: null });
    silent(reported());
    if (after) safe(() => after(value));
    return value;
  }
  return {
    log,
    trigger,
    for: (other) => tracedLink(link, log, other),
    check: () => around("check", () => null, (call) => link.check(call), (info: HubInfo) => ({
      project: info.project.name, snapshot: info.snapshot, acked: info.acked, features: info.capabilities.features,
    }), (info) => {
      if (!info.capabilities.features.includes("trace")) log.noteOnce("hub sends no ids", trigger, { features: info.capabilities.features });
    }),
    sync: (change: SnapshotSync) => around("sync", () => ({
      digest: change.snapshot.digest,
      delta: change.delta ? { base: change.delta.base, upserts: change.delta.upserts.map((one) => one.key), deletes: change.delta.deletes } : null,
    }), (call) => link.sync(change, call), (result: SyncResult) => ({ version: result.version, digest: result.digest, sent: result.sent, unchanged: result.unchanged })),
    send: (event: GroundEvent) => around("send", () => ({ event: event.id, kind: event.kind, type: (event.data as { event?: { type?: unknown } } | null)?.event?.type ?? null }),
      (call) => link.send(event, call), (result: SendResult) => ({ duplicate: result.duplicate, state: result.state })),
    open: (from: OpenFrom, onEvent: (event: HubEvent) => Promise<void>): HubConnection => {
      const started = performance.now();
      const { call, reported } = callOf();
      let connection: HubConnection;
      try {
        connection = link.open(from, onEvent, call);
      } catch (error) {
        log.write("call", trigger, { method: "open", ms: round(performance.now() - started), given: { after: from.after, mode: from.mode }, got: null, error: errorOf(error) });
        throw error;
      }
      void connection.closed.then((reason) => {
        log.write("call", trigger, { method: "open", ms: round(performance.now() - started), given: { after: from.after, mode: from.mode }, got: closeOf(reason), error: null });
        silent(reported());
      }, () => {});
      return connection;
    },
  };
}

/** What the hub log holds about contact and syncs, for `hub status`. */
export interface HubLogFacts {
  /** When the hub last answered a request from here (any status), from the `exchange` records. */
  lastAnswer: string | null;
  /** The syncs that failed after the last one that reached the hub, newest first: when, the command, what failed. */
  failed: { at: string; command: string | null; message: string | null }[];
}

/**
 * Reads the hub log, newest run first, for `hub status`: the last answer of the hub and the syncs that failed since the
 * last good one. Reads at most `files` run files; nothing when logging is off or the folder is gone.
 */
export function hubLogFacts(root: string, files = 300): HubLogFacts {
  const folder = join(root, HUB_LOG);
  const facts: HubLogFacts = { lastAnswer: null, failed: [] };
  let days: string[];
  try {
    days = readdirSync(folder).filter((name) => /^\d{4}-\d\d-\d\d$/.test(name)).sort().reverse();
  } catch {
    return facts;
  }
  let read = 0;
  let syncsDone = false;
  for (const day of days) {
    let names: string[];
    try {
      names = readdirSync(join(folder, day)).filter((name) => name.endsWith(".jsonl")).sort().reverse();
    } catch {
      continue;
    }
    for (const name of names) {
      if (read++ >= files || (syncsDone && facts.lastAnswer)) return facts;
      let lines: string[];
      try {
        lines = readFileSync(join(folder, day, name), "utf8").split("\n");
      } catch {
        continue;
      }
      const records: Record<string, any>[] = [];
      for (const line of lines) {
        try {
          if (line) records.push(JSON.parse(line) as Record<string, any>);
        } catch {
          // A line cut by a killed run: skipped, as every reader of the log does.
        }
      }
      const command = typeof records.find((one) => one["t"] === "run")?.["command"] === "string" ? records.find((one) => one["t"] === "run")!["command"] as string : null;
      for (const record of records) {
        if (record["t"] === "exchange" && /^\d{3}$/.test(String(record["outcome"])) && typeof record["at"] === "string" && (!facts.lastAnswer || record["at"] > facts.lastAnswer)) facts.lastAnswer = record["at"];
      }
      if (syncsDone) continue;
      // A run's syncs, newest first: failures count until one reached the hub.
      for (const record of records.filter((one) => one["t"] === "sync").reverse()) {
        if (record["result"] === "synced" || record["result"] === "in step") { syncsDone = true; break; }
        if (record["result"] !== "failed") continue;
        const call = records.filter((one) => one["t"] === "call" && one["rid"] === record["rid"] && one["error"]).at(-1);
        facts.failed.push({ at: String(record["at"]), command, message: typeof call?.["error"]?.["message"] === "string" ? call["error"]["message"] : record["error"] ? String(record["error"]) : null });
      }
    }
  }
  return facts;
}
