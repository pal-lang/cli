/**
 * `pal-cli hub connect`: the long-running link to the hub, started on purpose (by an agent as its first step, an editor
 * task, a service); nothing in PAL starts it. It watches the PAL root, the code files the mapping reads, the record files
 * and the settings; waits for quiet (0.6 s after the last change after a quiet spell, 2 s while saves keep coming, at most 10 s after the first not yet synced) and syncs the
 * changed snapshot through the plugin; keeps the hub-to-ground channel open from a stored cursor, reconnecting with a
 * jittered back-off; sends the outbox; holds `.pal/hub/connect.lock`. One line per happening, the time first.
 *
 * Core decides when to sync and when to reconnect; the plugin owns only the wire.
 */
import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { type CloseReason, type GroundEvent, type HubConnection, type HubEvent, isHubError, type Snapshot, ulid } from "@pal-lang/sdk/hub";
import type { Mapping } from "../engine/mapping.js";
import { RECORD_NAME } from "../workflows/record-lines.js";
import { PROJECT_RECORD_FILE } from "../config/config.js";
import { BRIDGES_FILE } from "../engine/bridges.js";
import { type CommandResult } from "../cli/output.js";
import { contactStop, contextStop, errorLines, failed, hubLine, type HubOptions, linkOf, logSync, lostLine, pendingOf, pendingWords, result, snapshotOf, type SyncWhy, syncSnapshot, waitForLock } from "./commands.js";
import { type HubContext, hubContext } from "./session.js";
import { HUB_LOCAL_FILE } from "./settings.js";
import { CLI_VERSION } from "./snapshot.js";
import { HUB_DIR, HubState } from "./state.js";
import { actOnEvent, flushOutbox, groundName, logDelivery, storedTask } from "./tasks.js";
import { hubLog, type HubLog, runTrigger, type TracedLink, type Trigger } from "./trace.js";

/** A sync starts this long after the last change, while saves keep coming (a sync ran less than `IDLE_MS` ago). */
export const QUIET_MS = 2000;
/** After a quiet spell (no sync for `IDLE_MS`), a change syncs this long after the last change: a lone save is sent soon. */
export const FIRST_QUIET_MS = 600;
export const IDLE_MS = 10_000;
/** And at most this long after the first change not yet synced, however busy the editing. */
export const MAX_WAIT_MS = 10_000;
/** The first wait after a lost connection; it doubles up to `MAX_BACKOFF_MS`. */
export const FIRST_BACKOFF_MS = 1000;
export const MAX_BACKOFF_MS = 60_000;
/** A connection that held this long resets the wait to its first step. */
export const HELD_MS = 60_000;
/** A gap between two ticks longer than this means the machine slept: close and reopen at once. */
export const SLEPT_MS = 60_000;
export const TICK_MS = 5000;
/** A root that cannot be watched is polled this often. */
export const POLL_MS = 5000;

/** The clock and timers `connect` runs on; tests give their own. */
export interface Clock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
}

export const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  random: () => Math.random(),
};

/**
 * The quiet period: `change()` on every change; `run` is called once the changes stop for a while, and never later
 * than `MAX_WAIT_MS` after the first change not yet handed over. The while is `FIRST_QUIET_MS` when nothing was handed
 * over for `IDLE_MS` (a lone save reaches the hub soon), else `QUIET_MS` (a run of saves is sent as one).
 */
export class Debouncer {
  #first: number | null = null;
  #timer: unknown = null;
  #fired: number | null = null;
  constructor(private readonly clock: Clock, private readonly run: () => void, private readonly quiet = QUIET_MS, private readonly most = MAX_WAIT_MS,
    private readonly firstQuiet = FIRST_QUIET_MS, private readonly idle = IDLE_MS) {}

  change(): void {
    const now = this.clock.now();
    this.#first ??= now;
    if (this.#timer !== null) this.clock.clearTimeout(this.#timer);
    const quiet = this.#fired === null || this.#first - this.#fired >= this.idle ? this.firstQuiet : this.quiet;
    const wait = Math.max(0, Math.min(quiet, this.#first + this.most - now));
    this.#timer = this.clock.setTimeout(() => this.fire(), wait);
  }

  /** Hands over now (a `snapshot.wanted` event, or the first sync). */
  fire(): void {
    if (this.#timer !== null) this.clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#first = null;
    this.#fired = this.clock.now();
    this.run();
  }

  get pending(): boolean { return this.#timer !== null; }

  stop(): void {
    if (this.#timer !== null) this.clock.clearTimeout(this.#timer);
    this.#timer = null;
  }
}

/**
 * The wait after a lost connection: the step starts at 1 s and doubles to at most 60 s; each wait is a random time
 * between half and the whole of its step, or the hub's `Retry-After` when that is longer; a connection that held 60 s
 * starts the steps again.
 */
export class Backoff {
  #step = FIRST_BACKOFF_MS;
  constructor(private readonly clock: Clock) {}

  next(retryAfterMs: number | null = null): number {
    const step = this.#step;
    this.#step = Math.min(MAX_BACKOFF_MS, this.#step * 2);
    const jittered = Math.round(step / 2 + this.clock.random() * (step / 2));
    return retryAfterMs !== null && retryAfterMs > jittered ? retryAfterMs : jittered;
  }

  /** The connection held `heldMs`: from 60 s on, the steps start again. */
  held(heldMs: number): void {
    if (heldMs >= HELD_MS) this.#step = FIRST_BACKOFF_MS;
  }

  get step(): number { return this.#step; }
}

/** Watches roots for changes; a root that cannot be watched is polled for modification times instead. */
export interface Watcher { close(): void }
export type WatchFactory = (targets: readonly WatchTarget[], onChange: (path: string) => void, onPolled: (root: string) => void) => Watcher;

/** A folder to watch (recursively, or only its own entries), with the test that says which changed files count. */
export interface WatchTarget { dir: string; recursive: boolean; counts: (relativePath: string) => boolean }

/** Node's `fs.watch` per target; a target it cannot watch is polled every 5 s and said once. */
export const NODE_WATCH: WatchFactory = (targets, onChange, onPolled) => {
  const watchers: FSWatcher[] = [];
  const polls: NodeJS.Timeout[] = [];
  for (const target of targets) {
    try {
      const watcher = watch(target.dir, { recursive: target.recursive, persistent: true }, (_event, name) => {
        const path = name ? String(name).split(sep).join("/") : "";
        if (path && target.counts(path)) onChange(join(target.dir, path));
      });
      watcher.on("error", () => { /* a folder removed while watched: the next sync reads what is there */ });
      watchers.push(watcher);
    } catch {
      onPolled(target.dir);
      let before = mtimes(target);
      polls.push(setInterval(() => {
        const after = mtimes(target);
        for (const [path, time] of after) if (before.get(path) !== time) onChange(join(target.dir, path));
        for (const path of before.keys()) if (!after.has(path)) onChange(join(target.dir, path));
        before = after;
      }, POLL_MS));
    }
  }
  return { close: () => { for (const one of watchers) one.close(); for (const one of polls) clearInterval(one); } };
};

/** The modification times of a target's counted files. */
function mtimes(target: WatchTarget): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      const rel = relative(target.dir, path).split(sep).join("/");
      let stat;
      try { stat = statSync(path); } catch { continue; }
      if (stat.isDirectory()) { if (target.recursive && target.counts(`${rel}/`)) walk(path); }
      else if (target.counts(rel)) out.set(rel, stat.mtimeMs);
    }
  };
  walk(target.dir);
  return out;
}

/** What `connect` watches: the PAL root, each source's folder (only files of the kinds the scan reads), the root's own files. */
export function watchTargets(mapping: Mapping): WatchTarget[] {
  const root = mapping.workspace.root;
  const scanned = new Set([...mapping.catalog.keys()]);
  const extensions = new Set([...scanned].map((path) => extname(path)).filter(Boolean));
  const skipped = (path: string) => path.split("/").some((part) => part === ".git" || part === ".pal" || part === "node_modules" || (part.startsWith(".") && part.length > 1 && part !== RECORD_NAME));
  const out: WatchTarget[] = [];
  const palRoot = "pal";
  out.push({ dir: join(root, palRoot), recursive: true, counts: (path) => !skipped(path) || path.endsWith(RECORD_NAME) });
  const folders = [...new Set((mapping.workspace.config?.sources ?? []).map((source) => source.path))].sort();
  for (const folder of folders) {
    if (folder === "." || folder === palRoot || folder.startsWith(`${palRoot}/`)) continue;
    // A code file the mapping reads, or a new one of a kind it reads; never its ignored or output folders.
    out.push({ dir: join(root, folder), recursive: true, counts: (path) => path.endsWith("/") ? !skipped(path.slice(0, -1)) : !skipped(path) && (scanned.has(`${folder}/${path}`) || extensions.has(extname(path)) || path.endsWith(RECORD_NAME)) });
  }
  // The root's own files: pal.toml, the bridges, the hub settings, the record; and, under .pal/, the machine's hub file.
  const own = new Set(["pal.toml", BRIDGES_FILE, "pal-hub.toml", RECORD_NAME, PROJECT_RECORD_FILE]);
  out.push({ dir: root, recursive: false, counts: (path) => own.has(path) });
  out.push({ dir: join(root, ".pal"), recursive: false, counts: (path) => path === "hub.toml" });
  // A source at the root: its code files, never .pal/hub/.
  if (folders.includes(".")) out.push({ dir: root, recursive: true, counts: (path) => !path.startsWith(`${HUB_DIR}/`) && !skipped(path) && (scanned.has(path) || extensions.has(extname(path))) });
  return out;
}

export interface ConnectDeps {
  clock?: Clock;
  watch?: WatchFactory;
  /** Where lines go (stdout by default); each is one happening, already laid out. */
  print?: (line: string) => void;
  /** Rebuilds the snapshot (tests may give their own). */
  build?: () => Promise<{ snapshot: Snapshot; mapping: Mapping } | { blocked: string } | { problem: string }>;
  /** Signals to stop on (`SIGINT`, `SIGTERM` by default); tests pass none and call `stop`. */
  signals?: boolean;
}

/** `HH:MM:SS`, local time. */
const clockTime = (ms: number) => {
  const at = new Date(ms);
  return [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Ready = Extract<HubContext, { kind: "ready" }>;

/** The running link. `done` settles with the exit code. */
export class Connection {
  readonly done: Promise<0 | 1 | 130>;
  #finish!: (code: 0 | 1 | 130) => void;
  readonly #clock: Clock;
  readonly #print: (line: string) => void;
  readonly #state: HubState;
  readonly #link: TracedLink;
  readonly #log: HubLog;
  /** Why the next sync runs, the files changed since the last one, and when the first of them changed. */
  #why: SyncWhy["why"] | null = null;
  readonly #files = new Set<string>();
  #firstChange: number | null = null;
  readonly #debounce: Debouncer;
  readonly #backoff: Backoff;
  #watcher: Watcher | null = null;
  #connection: HubConnection | null = null;
  #openedAt = 0;
  #reconnect: unknown = null;
  #tick: unknown = null;
  #lastTick = 0;
  #syncing = false;
  #again = false;
  #retrySync: unknown = null;
  #blocked: string | null = null;
  #stopping = false;
  #ignored: number;
  #flushing = false;
  #flushAgain = false;
  readonly #seen: Set<string>;
  readonly #who: string;

  constructor(private readonly options: HubOptions, private context: Ready, private readonly deps: ConnectDeps, private readonly once: boolean) {
    this.done = new Promise((resolve) => { this.#finish = resolve; });
    this.#clock = deps.clock ?? REAL_CLOCK;
    this.#print = deps.print ?? ((line) => process.stdout.write(`${line}\n`));
    this.#state = new HubState(options.root);
    this.#link = linkOf(context, this.#state, () => new Date(this.#clock.now()));
    this.#log = this.#link.log;
    this.#debounce = new Debouncer(this.#clock, () => void this.sync());
    this.#backoff = new Backoff(this.#clock);
    this.#ignored = this.#state.summary()?.ignored ?? 0;
    this.#seen = new Set(this.#state.seen());
    this.#who = groundName(options.root);
  }

  #say(text: string): void { this.#print(`${clockTime(this.#clock.now())} ${text}`); }
  #now(): Date { return new Date(this.#clock.now()); }

  /** Starts: the first sync, the channel, the outbox, the watchers, the clock tick. */
  async start(mapping: Mapping | null): Promise<void> {
    this.#state.refreshSummary(this.#now(), { running: !this.once });
    if (this.once) {
      await this.#runOnce();
      return;
    }
    if (mapping) this.#watch(mapping);
    this.#open();
    this.#why = "start";
    this.#debounce.fire();
    void this.flush();
    this.#lastTick = this.#clock.now();
    const tick = () => {
      const now = this.#clock.now();
      // The machine slept: whatever the socket says, reopen at once.
      if (now - this.#lastTick > SLEPT_MS && this.#connection) {
        this.#say("the clock jumped (the machine slept): reconnecting");
        const old = this.#connection;
        this.#connection = null;
        old.close();
        this.#open();
        void this.#recheck();
      }
      this.#lastTick = now;
      if (!this.#stopping) this.#tick = this.#clock.setTimeout(tick, TICK_MS);
    };
    this.#tick = this.#clock.setTimeout(tick, TICK_MS);
  }

  #watch(mapping: Mapping): void {
    const targets = watchTargets(mapping);
    this.#watcher = (this.deps.watch ?? NODE_WATCH)(targets, (path) => this.#changed(path), (root) => {
      this.#say(`cannot watch ${relative(this.options.root, root) || "."}/ (too many files, or its file system): its files are polled every 5 s instead`);
    });
  }

  #changed(path: string): void {
    if (this.#stopping) return;
    const rel = relative(this.options.root, path).split(sep).join("/");
    if (rel === "pal-hub.toml" || rel === HUB_LOCAL_FILE || rel === (this.options.env ?? process.env)["PAL_HUB"]) {
      void this.#settingsChanged();
      return;
    }
    if (this.#files.size < 50) this.#files.add(rel);
    this.#firstChange ??= this.#clock.now();
    this.#debounce.change();
  }

  /**
   * A sync's own request: in the flow of the one task in progress here (`active`), else a flow of its own; PAL never
   * picks between two.
   */
  #syncTrigger(): Trigger {
    const flows = this.#state.flows();
    const active = flows ? Object.values(flows.open).filter((task) => task.state === "in progress") : [];
    return this.#log.trigger(active.length === 1 ? active[0]!.corr : null);
  }

  /** Why this sync runs, and the files changed since the last one; both start again. */
  #takeWhy(): SyncWhy {
    const files = [...this.#files].sort();
    const waitedMs = this.#firstChange === null ? null : this.#clock.now() - this.#firstChange;
    const why = this.#why ?? "files changed";
    this.#why = null;
    this.#files.clear();
    this.#firstChange = null;
    return { why, files, waitedMs };
  }

  /** The hub settings changed: a new plugin, address, project or token stops `connect`; `places`, `notes`, `agreement` sync. */
  async #settingsChanged(): Promise<void> {
    const next = await hubContext(this.options);
    const before = this.context;
    if (next.kind !== "ready" || next.config.use !== before.config.use || next.config.url !== before.config.url || next.config.project !== before.config.project || next.config.token !== before.config.token) {
      this.#say("The hub settings changed: start pal-cli hub connect again.");
      await this.stop(1);
      return;
    }
    this.context = next;
    this.#debounce.change();
  }

  /** One sync of the current map, if it changed since the last confirmed sync. */
  async sync(): Promise<boolean> {
    if (this.#stopping) return true;
    if (this.#syncing) { this.#again = true; return true; }
    this.#syncing = true;
    const about = this.#takeWhy();
    const link = this.#link.for(this.#syncTrigger());
    try {
      const started = performance.now();
      const built = this.deps.build ? await this.deps.build() : await snapshotOf(this.options, this.context);
      about.buildMs = performance.now() - started;
      if ("blocked" in built) {
        if (this.#blocked !== built.blocked) this.#say(`not synced: the map has a blocking error, ${built.blocked}; it syncs once that is fixed`);
        logSync(link, about, null, { result: "not synced", version: null, sent: null, changes: null, blocked: built.blocked });
        this.#blocked = built.blocked;
        return true;
      }
      this.#blocked = null;
      if ("problem" in built) {
        this.#say(`not synced: ${built.problem}`);
        logSync(link, about, null, { result: "not synced", version: null, sent: null, changes: null, blocked: built.problem });
        return false;
      }
      const synced = this.#state.synced();
      if (synced && synced.digest === built.snapshot.digest && Object.keys(synced.items).length) {
        // Nothing to send: the hub was not asked.
        logSync(link, about, built.snapshot, { result: "in step", version: synced.version, sent: "nothing", changes: null, blocked: null });
        return true;
      }
      if (!(await waitForLock(this.#state, () => this.#now(), 30_000))) {
        this.#say("not synced: another sync holds .pal/hub/sync.lock; trying again");
        logSync(link, about, built.snapshot, { result: "not synced", version: null, sent: null, changes: null, blocked: "another sync holds .pal/hub/sync.lock" });
        this.#retryLater();
        return false;
      }
      try {
        const done = await syncSnapshot(link, this.#state, built.snapshot, this.#now(), undefined, about);
        const said = done.result.sent === "delta" ? pendingWords(pendingOf(done.previous, built.snapshot)) : null;
        if (done.result.unchanged) this.#say(`in step with the hub: version ${done.result.version}`);
        else {
          // The whole where a delta was meant: the hub did not hold the last sync (the plugin fell back to the whole).
          const fellBack = done.result.sent === "whole" && done.previous !== null && Object.keys(done.previous.items).length > 0;
          this.#say(`synced version ${done.result.version}: ${said ? `sent ${said}` : `the whole, ${plural(built.snapshot.intents.length, "intent")}`}${fellBack ? `; the hub no longer held version ${done.previous!.version}` : ""}`);
        }
        return true;
      } finally {
        this.#state.releaseLock("sync.lock");
      }
    } catch (error) {
      const { lines } = errorLines(error);
      this.#say(`not synced: ${lines[0]}; trying again`);
      if (isHubError(error) && (error.kind === "unauthorised" || error.kind === "forbidden" || error.kind === "unknown project")) {
        this.#say(`Next: ${error.fix}`);
        await this.stop(1);
        return false;
      }
      this.#retryLater();
      return false;
    } finally {
      this.#syncing = false;
      if (this.#again && !this.#stopping) { this.#again = false; this.#debounce.change(); }
    }
  }

  #retryLater(): void {
    if (this.#stopping || this.once) return;
    if (this.#retrySync !== null) this.#clock.clearTimeout(this.#retrySync);
    this.#retrySync = this.#clock.setTimeout(() => { this.#retrySync = null; void this.sync(); }, this.#backoff.step);
  }

  /** Opens the hub-to-ground channel from the stored cursor; when it closes, decides what next. */
  #open(mode: "live" | "drain" = "live"): HubConnection {
    const after = this.#state.cursor()?.after ?? null;
    // Each connection opened is a request of its own: its `conn` records and its `open` call carry its id.
    const trigger = this.#log.trigger();
    this.#log.write("conn", trigger, { state: "opening", after, mode });
    const connection = this.#link.for(trigger).open({ after, mode }, (event) => this.#event(event));
    this.#connection = connection;
    this.#openedAt = this.#clock.now();
    void connection.opened?.then(() => {
      this.#log.write("conn", trigger, { state: "open", after, mode });
      const now = this.#now().toISOString();
      this.#state.refreshSummary(this.#now(), { lastContact: now, readAt: now });
    }, () => {});
    if (mode === "live") {
      const from = after === null ? "the hub's current state" : `event ${after}`;
      if (connection.opened === undefined) this.#say(`connecting, from ${from}`);
      else void connection.opened.then(() => {
        if (this.#connection !== connection || this.#stopping) return;
        this.#openedAt = this.#clock.now();
        this.#say(`connected, from ${from}`);
      });
    }
    void connection.closed.then((reason) => this.#closed(connection, reason, mode, trigger, after));
    return connection;
  }

  async #closed(connection: HubConnection, reason: CloseReason, mode: "live" | "drain", trigger: Trigger, after: number | null): Promise<void> {
    const conn = (state: string, more: Record<string, unknown> = {}) => this.#log.write("conn", trigger, { state, ...more, after, mode });
    if (reason.kind === "closed") conn("closed");
    else if (reason.kind === "refused") conn("refused", { detail: reason.error.message });
    else if (reason.kind === "cursor expired") conn("cursor expired", { detail: reason.oldest === null ? null : `the hub's oldest event is ${reason.oldest}` });
    if (this.#connection !== connection) return;
    this.#connection = null;
    if (this.#stopping || mode === "drain") {
      if (reason.kind === "lost") conn("lost", { detail: reason.detail, retry_ms: null });
      return;
    }
    this.#backoff.held(this.#clock.now() - this.#openedAt);
    if (reason.kind === "closed") return;
    this.#state.refreshSummary(this.#now());
    if (reason.kind === "refused") {
      this.#say(`the hub refused the connection: ${reason.error.message}`);
      this.#say(`Next: ${reason.error.fix}`);
      await this.stop(1);
      return;
    }
    if (reason.kind === "cursor expired") {
      const after = this.#state.cursor()?.after;
      this.#say(`The hub no longer holds the events after ${after ?? "the cursor"}: reading every open task again`);
      this.#state.setCursor(null, this.#now());
      this.#open();
      return;
    }
    const wait = this.#backoff.next(reason.retryAfterMs);
    conn("lost", { detail: reason.detail, retry_ms: wait });
    this.#say(`connection lost (${reason.detail.replace(/\.$/, "")}): retrying in ${Math.round(wait / 1000)} s`);
    this.#reconnect = this.#clock.setTimeout(() => {
      this.#reconnect = null;
      if (this.#stopping) return;
      this.#open();
      void this.flush();
      void this.#recheck();
    }, wait);
  }

  /**
   * After a lost connection: asks the hub what it holds. A hub that no longer holds the last sync (it lost its data, or
   * was replaced) gets the whole snapshot again, and connect says so in one line.
   */
  async #recheck(): Promise<void> {
    const synced = this.#state.synced();
    if (!synced || this.#stopping) return;
    let held: { version: number; digest: string } | null;
    try {
      held = (await this.#link.check()).snapshot;
    } catch {
      return;
    }
    if (this.#stopping || held?.digest === synced.digest) return;
    this.#state.dropItems();
    this.#say(lostLine(synced, held));
    this.#why = "hub lost it";
    this.#debounce.fire();
  }

  /** One event, in seq order: acted on once; the cursor and the seen ids are written before the plugin may acknowledge it. */
  async #event(event: HubEvent): Promise<void> {
    const now = this.#now();
    this.#state.refreshSummary(now, { lastContact: now.toISOString(), readAt: now.toISOString() });
    const rid = ulid();
    const acted = actOnEvent(this.#state, this.#seen, event, now, this.#who, rid);
    logDelivery(this.#log, { rid, corr: acted.corr, parent: this.#log.run.rid }, event, acted);
    if (acted.line) this.#say(acted.line);
    if (acted.ignored) {
      // `query` and kinds this pal-cli does not know: counted, never acted on.
      this.#ignored++;
      this.#state.refreshSummary(now, { ignored: this.#ignored });
    } else if (acted.line?.startsWith("task ")) this.#state.refreshSummary(now);
    if (acted.wanted) {
      this.#why = "hub asked";
      this.#debounce.fire();
    }
    // A stored task may have put a `received` in the outbox.
    if (this.#state.outbox().length && !this.once) void this.flush();
  }

  /** Sends the outbox in order: a confirmed entry leaves; a refused one moves to `failed/`; a network error keeps it. */
  async flush(): Promise<boolean> {
    if (this.#flushing) { this.#flushAgain = true; return true; }
    this.#flushing = true;
    this.#flushAgain = false;
    let done = false;
    try {
      if (this.#stopping) return false;
      const flushed = await flushOutbox(this.#link, this.#state, (entry, message) => {
        this.#say(`the hub refused an answer (${answerName(this.#state, entry.event)}): ${message.replace(/\.$/, "")}; it is kept in .pal/hub/failed/`);
      });
      if (!flushed.done && !this.once && !this.#stopping) this.#clock.setTimeout(() => void this.flush(), this.#backoff.step);
      done = flushed.done;
      return flushed.done;
    } finally {
      this.#state.refreshSummary(this.#now());
      this.#flushing = false;
      // An entry queued while this flush ran is sent now, in order.
      if (done && this.#flushAgain && !this.#stopping) void this.flush();
    }
  }

  /** `--once`: a sync if the map changed, one drain, one outbox flush; exit 0, or 1 when the hub could not be reached. */
  async #runOnce(): Promise<void> {
    let ok = true;
    let hubDigest: string | null = null;
    try {
      const held = (await this.#link.check()).snapshot;
      hubDigest = held?.digest ?? null;
      const synced = this.#state.synced();
      if (synced && hubDigest !== synced.digest) {
        this.#state.dropItems();
        this.#say(lostLine(synced, held));
      }
    } catch (error) {
      const { lines, next } = errorLines(error);
      this.#say(`the hub could not be reached: ${lines[0]}`);
      if (next) this.#print(next.trim());
      await this.stop(1);
      return;
    }
    this.#why = "start";
    ok = (await this.sync()) && ok;
    if (this.#stopping) return;
    const connection = this.#open("drain");
    const reason = await connection.closed;
    if (reason.kind === "closed") this.#state.refreshSummary(this.#now(), { readAt: this.#now().toISOString() });
    if (reason.kind === "lost" || reason.kind === "refused") {
      this.#say(`the hub's events could not be read: ${reason.kind === "lost" ? reason.detail : reason.error.message}`);
      ok = false;
    } else if (reason.kind === "cursor expired") {
      this.#say(`The hub no longer holds the events after ${this.#state.cursor()?.after ?? "the cursor"}: reading every open task again`);
      this.#state.setCursor(null, this.#now());
      const again = await this.#open("drain").closed;
      if (again.kind !== "closed") ok = false;
    }
    ok = (await this.flush()) && ok;
    await this.stop(ok ? 0 : 1);
  }

  /** Stops: watchers, timers and the connection closed, the summary written, the lock released, one line on the outbox. */
  async stop(code: 0 | 1 | 130 = 0): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    this.#watcher?.close();
    this.#debounce.stop();
    for (const timer of [this.#reconnect, this.#tick, this.#retrySync]) if (timer !== null) this.#clock.clearTimeout(timer);
    this.#connection?.close();
    this.#connection = null;
    const waiting = this.#state.outbox().length;
    this.#state.refreshSummary(this.#now(), { running: false });
    this.#state.releaseLock("connect.lock");
    this.#log.write("conn", this.#log.run, { state: "stopped", exit: code, outbox: waiting });
    if (!this.once || code !== 0 || waiting) this.#say(`stopped${waiting ? `; ${plural(waiting, "answer")} ${waiting === 1 ? "waits" : "wait"} in the outbox and ${waiting === 1 ? "is" : "are"} sent next time` : ""}`);
    else this.#say("done: synced, events read, outbox sent");
    this.#finish(code);
  }
}

/** An answer by its task and type, for a line: `accept on task T-12`. */
function answerName(state: HubState, event: GroundEvent): string {
  const data = event.data as { task?: unknown; event?: { type?: unknown } } | null;
  if (typeof data?.event?.type !== "string" || typeof data.task !== "string") return event.id;
  const stored = storedTask(state, data.task);
  return `${data.event.type} on task ${stored?.task.number || data.task}`;
}

/** `pal-cli hub connect [--once]`: runs until stopped; the result carries only the exit code (its lines were printed). */
export async function hubConnect(options: HubOptions & { once?: boolean }, deps: ConnectDeps = {}): Promise<CommandResult> {
  const started = await openConnect(options, deps);
  if (!("connection" in started)) return started;
  const code = await started.connection.done;
  return result("hub connect", { exitCode: code }, "", code === 0 ? 0 : 1);
}

/** Takes the lock and starts the link; the running connection, or why it did not start. */
export async function openConnect(options: HubOptions & { once?: boolean }, deps: ConnectDeps = {}): Promise<CommandResult | { connection: Connection }> {
  const command = "hub connect";
  const context = await hubContext(options);
  const stop = contextStop(command, context);
  if (stop || context.kind !== "ready") return stop!;
  const stopped = contactStop(command, context);
  if (stopped) return stopped;
  const state = new HubState(options.root);
  const clock = deps.clock ?? REAL_CLOCK;
  const lock = state.takeLock("connect.lock", { cli: CLI_VERSION }, new Date(clock.now()));
  if (!lock.taken) {
    if (lock.elsewhere) return failed(command, [`pal-cli hub connect already runs for this project on another machine (${lock.holder.host}): stop it there.`], null);
    return failed(command, [`pal-cli hub connect already runs for this project (pid ${lock.holder.pid}, since ${clockTime(Date.parse(lock.holder.startedAt))}). Stop it first, or read pal-cli hub status.`], null);
  }
  const print = deps.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const built = options.once ? null : await snapshotOf(options, context);
  const mapping = built && "mapping" in built ? built.mapping : null;
  const sources = mapping?.workspace.config?.sources.length ?? 0;
  if (!options.once) print(`hub connect: ${hubLine(context).slice("hub: ".length)}; watching pal/, ${plural(sources, "source")}, the record files and the hub settings. Stop with Ctrl-C.`);
  if (lock.tookOver) {
    print(`${clockTime(clock.now())} took over the lock of a pal-cli hub connect that is gone (pid ${lock.tookOver.pid})`);
    hubLog(options.root, context).write("conn", runTrigger(), { state: "lock taken over", detail: `pid ${lock.tookOver.pid}, started ${lock.tookOver.startedAt}` });
  }
  const connection = new Connection(options, context, deps, options.once === true);
  if (deps.signals !== false && !options.once) {
    let asked = false;
    const onSignal = () => {
      if (asked) process.exit(130);
      asked = true;
      void connection.stop(0);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    void connection.done.then(() => { process.off("SIGINT", onSignal); process.off("SIGTERM", onSignal); });
  }
  try {
    await connection.start(mapping);
  } catch (error) {
    print(`${clockTime(clock.now())} stopped: ${error instanceof Error ? error.message : String(error)}`);
    await connection.stop(1);
  }
  return { connection };
}
