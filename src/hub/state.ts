/**
 * Core's own files under `.pal/hub/` (the plugin writes none): the client id, the last confirmed sync, the event cursor,
 * the ids of events already acted on, the outbox and the events the hub refused, a summary for `status`, and two locks.
 * Every write is atomic (a temporary file, then rename). Losing the folder loses only local state: the next sync sends
 * the whole snapshot and the hub sends its current state again.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { type GroundEvent, ulid } from "@pal-lang/sdk/hub";
import { FLOWS_FILE, type Flows, parseFlows } from "../log/flows.js";
import { taskCounts } from "./tasks.js";

export const HUB_DIR = ".pal/hub";
/** How many acted-on event ids `seen.json` keeps. */
export const SEEN_KEPT = 1000;

export interface Synced {
  version: number;
  digest: string;
  at: string;
  commit: string | null;
  /** Each item's digest by key, as the hub confirmed them. */
  items: Record<string, string>;
  /** Each intent's words digest by slug: what "changed since" compares. */
  words: Record<string, string>;
  /** How many decisions that snapshot held. */
  count: number;
}

export interface Cursor { after: number | null; at: string }

export interface OutboxEntry { event: GroundEvent; attempts: number; lastError: string | null; queuedAt: string }

export interface Summary {
  at: string;
  running: boolean;
  lastContact: string | null;
  synced: { version: number; at: string } | null;
  /** Tasks sent or received with no answer given here. */
  waiting: number;
  /** Tasks accepted or in progress. */
  working: number;
  outbox: number;
  /** Answers the hub refused, kept in `failed/`. */
  failed: number;
  ignored: number;
  /**
   * When the tasks were last read from the hub (a drain, an event, connect's channel opening); absent in summaries
   * written before it was kept. What `status` gives as the age of its local copy.
   */
  readAt?: string | null;
}

export interface LockInfo { pid: number; host: string; startedAt: string; cli?: string }

export class HubState {
  readonly root: string;
  readonly dir: string;

  constructor(root: string) {
    this.root = root;
    this.dir = join(root, HUB_DIR);
  }

  #path(name: string): string { return join(this.dir, name); }

  /** A JSON file under `.pal/hub/`; `null` when it is missing or unreadable. */
  read<T>(name: string): T | null { return this.#read<T>(name); }

  #read<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(this.#path(name), "utf8")) as T;
    } catch {
      return null;
    }
  }

  /** Writes atomically: a temporary file beside it, then rename. */
  write(name: string, value: unknown): void {
    const path = this.#path(name);
    mkdirSync(join(path, ".."), { recursive: true });
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(temp, path);
  }

  remove(name: string): void {
    rmSync(this.#path(name), { force: true });
  }

  /** The checkout's client id, made once. */
  clientId(): string {
    const known = this.#read<{ clientId?: unknown }>("client.json");
    if (typeof known?.clientId === "string" && known.clientId) return known.clientId;
    const clientId = ulid();
    this.write("client.json", { clientId });
    return clientId;
  }

  synced(): Synced | null {
    const value = this.#read<Synced>("synced.json");
    return value && typeof value.digest === "string" && typeof value.version === "number" && value.items && value.words ? value : null;
  }

  setSynced(value: Synced): void { this.write("synced.json", value); }

  /** `flows.json`: the stored tasks that have not ended, with their correlation ids, and the last task command. */
  flows(): Flows | null {
    try {
      return parseFlows(readFileSync(this.#path(FLOWS_FILE), "utf8"));
    } catch {
      return null;
    }
  }

  setFlows(value: Flows): void { this.write(FLOWS_FILE, value); }

  /** Forgets the items the hub was sent, so the next sync sends the whole (the version and words stay for `status`). */
  dropItems(): void {
    const value = this.synced();
    if (value) this.write("synced.json", { ...value, items: {} });
  }

  cursor(): Cursor | null {
    const value = this.#read<Cursor>("cursor.json");
    return value && (value.after === null || typeof value.after === "number") ? value : null;
  }

  setCursor(after: number | null, now: Date): void { this.write("cursor.json", { after, at: now.toISOString() }); }

  seen(): string[] {
    const value = this.#read<{ ids?: unknown }>("seen.json");
    return Array.isArray(value?.ids) ? value!.ids.filter((one): one is string => typeof one === "string") : [];
  }

  addSeen(id: string): void {
    const ids = this.seen().filter((one) => one !== id);
    ids.push(id);
    this.write("seen.json", { ids: ids.slice(-SEEN_KEPT) });
  }

  /** The outbox, oldest first (ids are ULIDs: they sort by time). */
  outbox(): OutboxEntry[] {
    return this.#list("outbox");
  }

  queue(event: GroundEvent, now: Date): void {
    this.write(`outbox/${event.id}.json`, { event, attempts: 0, lastError: null, queuedAt: now.toISOString() } satisfies OutboxEntry);
  }

  failed(): (OutboxEntry & { message: string })[] {
    return this.#list("failed");
  }

  /** The JSON files of a folder under `.pal/hub/`, in name order. */
  list<T>(folder: string): T[] { return this.#list<T>(folder); }

  #list<T>(folder: string): T[] {
    const dir = this.#path(folder);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((name) => name.endsWith(".json")).sort().flatMap((name) => {
      const value = this.#read<T>(`${folder}/${name}`);
      return value ? [value] : [];
    });
  }

  summary(): Summary | null { return this.#read<Summary>("summary.json"); }

  setSummary(summary: Summary): void { this.write("summary.json", summary); }

  /** Updates the summary from the files as they are now. */
  refreshSummary(now: Date, change: Partial<Pick<Summary, "running" | "lastContact" | "ignored" | "readAt">> = {}): Summary {
    const before = this.summary();
    const synced = this.synced();
    const summary: Summary = {
      at: now.toISOString(),
      running: change.running ?? before?.running ?? false,
      lastContact: change.lastContact ?? before?.lastContact ?? null,
      synced: synced ? { version: synced.version, at: synced.at } : null,
      ...taskCounts(this),
      outbox: this.outbox().length,
      failed: this.failed().length,
      ignored: change.ignored ?? before?.ignored ?? 0,
      readAt: change.readAt ?? before?.readAt ?? null,
    };
    this.setSummary(summary);
    return summary;
  }

  lockInfo(name: "connect.lock" | "sync.lock"): LockInfo | null { return this.#read<LockInfo>(name); }

  /**
   * Takes a lock: created exclusively; one whose process is gone on this host is taken over. The lock of a live process
   * here, or one written on another host, is not taken: its holder is returned.
   */
  takeLock(name: "connect.lock" | "sync.lock", info: Omit<LockInfo, "pid" | "host" | "startedAt">, now: Date): { taken: true; tookOver: LockInfo | null } | { taken: false; holder: LockInfo; elsewhere: boolean } {
    mkdirSync(this.dir, { recursive: true });
    const mine: LockInfo = { pid: process.pid, host: hostname(), startedAt: now.toISOString(), ...info };
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const fd = openSync(this.#path(name), "wx");
        writeSync(fd, `${JSON.stringify(mine)}\n`);
        closeSync(fd);
        return { taken: true, tookOver: null };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const holder = this.lockInfo(name);
      if (holder === null) {
        // Written but not readable yet, or unreadable: a crashed writer. Try again once, then take it.
        if (attempt === 0) continue;
        this.remove(name);
        continue;
      }
      if (holder.host !== mine.host) return { taken: false, holder, elsewhere: true };
      if (holder.pid !== process.pid && alive(holder.pid)) return { taken: false, holder, elsewhere: false };
      this.remove(name);
      const again = this.takeLock(name, info, now);
      return again.taken ? { taken: true, tookOver: holder } : again;
    }
    return { taken: false, holder: this.lockInfo(name) ?? mine, elsewhere: false };
  }

  /** Releases a lock this process holds; another's is left. */
  releaseLock(name: "connect.lock" | "sync.lock"): void {
    const holder = this.lockInfo(name);
    if (holder && holder.pid === process.pid && holder.host === hostname()) this.remove(name);
  }

  /** Moves an outbox entry to `failed/` with the hub's message. */
  fail(entry: OutboxEntry, message: string): void {
    this.write(`failed/${entry.event.id}.json`, { ...entry, message });
    this.remove(`outbox/${entry.event.id}.json`);
  }

  confirm(entry: OutboxEntry): void { this.remove(`outbox/${entry.event.id}.json`); }

  retry(entry: OutboxEntry, error: string): void {
    this.write(`outbox/${entry.event.id}.json`, { ...entry, attempts: entry.attempts + 1, lastError: error });
  }
}

/** Whether a process of this machine is alive. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
