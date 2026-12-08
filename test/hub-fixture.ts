/**
 * A stub hub plugin for core's tests: a local plugin under `.pal/plugins/hub/stub/` whose link keeps a hub in a JSON file
 * (`state` option) and appends every call to a log file (`log` option), so in-process and spawned commands can be checked.
 * Each logged call names the ids core handed it (`ids`: the `HubCall`'s `rid` and `corr`); with `reports = true` it also
 * reports one exchange per call, with a field of its own and the token beside the contract's fields (core must keep
 * neither). It uses no network module: it only reads and writes those two files.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STUB_PLUGIN = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

// Self-contained: a local plugin may import nothing outside its folder but Node's own modules.
class HubError extends Error {
  constructor(kind, message, fix) { super(message); this.name = "HubError"; this.kind = kind; this.fix = fix; this.retryAfterMs = null; }
}
const read = (path) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { version: 0, digest: null, items: {}, events: [], sent: [], received: [], acked: null, refuse: null, down: false };
const write = (path, hub) => writeFileSync(path, JSON.stringify(hub));
const log = (settings, call, detail = null, ids = null) => { if (settings.options.log) appendFileSync(settings.options.log, JSON.stringify({ call, detail, ids: ids ? { rid: ids.rid, corr: ids.corr } : null }) + "\\n"); };
const report = (settings, ids, what, outcome) => {
  if (!settings.options.reports || !ids || typeof ids.report !== "function") return;
  ids.report({ rid: randomUUID(), what, at: new Date().toISOString(), ms: 1, outcome, attempt: 1, sentBytes: 10, receivedBytes: 20, hubRid: null, hubAt: null, note: null,
    own: "not in the contract", token: settings.token });
};
const capabilities = { versions: [1], down: ["task", "snapshot.wanted"], up: ["task.event"], reserved: ["query", "query.reply"], features: ["events.poll", "snapshot.delta"],
  limits: { snapshotBytes: 5242880, deltaItems: 5000, eventBytes: 65536, heartbeatSeconds: 15, longPollSeconds: 30, logDays: 30 } };

const MOVES = { received: "received", accept: "accepted", reject: "rejected", amend: "amendment proposed", ask: "question asked", start: "in progress", done: "done", needs: null };

function gate(settings, hub) {
  if (hub.down) throw new HubError("unreachable", "no answer from the hub", "Check the address and the network, then try again.");
  if (hub.refuse) throw new HubError(hub.refuse, "the hub refused the token", "Put the project's current token in .pal/hub.toml or PAL_HUB_TOKEN.");
}

export default {
  id: "stub",
  describe(settings) { return { address: settings.url, sends: ["Sends the snapshot to a stub hub kept in a file."] }; },
  link(settings, host) {
    const path = settings.options.state;
    return {
      async check(ids) {
        const hub = read(path); log(settings, "check", null, ids); report(settings, ids, "check", hub.down ? "network" : "200"); gate(settings, hub);
        const snapshot = hub.digest ? { version: hub.version, digest: hub.digest } : null;
        return { project: { name: settings.project, title: "Stub" }, snapshot, acked: hub.acked, capabilities };
      },
      async sync(change, ids) {
        const hub = read(path); log(settings, "sync", { delta: change.delta !== null }, ids); report(settings, ids, "sync", hub.down || hub.syncBreaks ? "network" : "201"); gate(settings, hub);
        if (hub.syncBreaks) throw new HubError("unreachable", "the hub answered earlier, then the sync broke off", "Try again.");
        if (hub.digest === change.snapshot.digest) return { version: hub.version, digest: hub.digest, unchanged: true, sent: "nothing", url: null };
        let sent = "whole";
        if (change.delta && change.delta.base === hub.digest) {
          for (const key of change.delta.deletes) delete hub.items[key];
          for (const item of change.delta.upserts) hub.items[item.key] = item.digest;
          sent = "delta";
        } else hub.items = { whole: change.snapshot.digest };
        hub.digest = change.snapshot.digest;
        hub.version += 1;
        hub.last = change.snapshot;
        hub.lastSent = change.delta && sent === "delta" ? change.delta.upserts.length + change.delta.deletes.length : null;
        write(path, hub);
        return { version: hub.version, digest: change.snapshot.digest, unchanged: false, sent, url: null };
      },
      open(from, onEvent, ids) {
        log(settings, "open", from, ids); report(settings, ids, "open", "200");
        let settle; let done = false;
        const closed = new Promise((resolve) => { settle = (reason) => { if (!done) { done = true; resolve(reason); } }; });
        let markOpened; const opened = new Promise((resolve) => { markOpened = resolve; });
        (async () => {
          const hub = read(path);
          if (hub.down) return settle({ kind: "lost", detail: "no answer from the hub", retryAfterMs: null });
          if (hub.expired && from.after !== null) return settle({ kind: "cursor expired", oldest: null });
          markOpened();
          for (const event of hub.events.filter((one) => from.after === null || one.seq > from.after)) { if (done) return; await onEvent(event); }
          if (from.mode === "drain") settle({ kind: "closed" });
        })();
        return { closed, opened, close() { settle({ kind: "closed" }); } };
      },
      async send(event, ids) {
        const hub = read(path); log(settings, "send", event.id, ids); report(settings, ids, "send", hub.down ? "network" : hub.refuseMoves ? "409" : "201"); gate(settings, hub);
        // A task event: the stub's own small table of moves (a local plugin imports nothing but Node's modules).
        const type = event.data && event.data.event ? event.data.event.type : null;
        if (hub.refuseMoves) throw new HubError("conflict", "The hub refused the event as it stands (409, move_refused). The hub says: allowed: none.", "Read the hub's message.");
        const duplicate = hub.sent.includes(event.id);
        if (!duplicate) { hub.sent.push(event.id); (hub.received = hub.received || []).push(event); }
        write(path, hub);
        return { duplicate, state: type ? MOVES[type] ?? null : null };
      },
    };
  },
};
`;

/** Writes the stub plugin into a project's `.pal/plugins/hub/stub/`. */
export function stubPlugin(root: string): void {
  const dir = join(root, ".pal", "plugins", "hub", "stub");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "pal-plugin-hub-stub", version: "1.0.0", type: "module", main: "index.js",
    pal: { plugin: 1, kind: "hub", id: "stub", contract: 1, options: ["state", "log", "reports"] } })}\n`);
  writeFileSync(join(dir, "index.js"), STUB_PLUGIN);
}

/** A `pal-hub.toml` for the stub, its state and log files under `dir`. */
export function stubSettings(dir: string, extra = ""): string {
  return `schema = 1\nuse = "stub"\nurl = "http://localhost:4400/hub"\nproject = "acme"\n${extra}\n[options]\nstate = ${JSON.stringify(join(dir, "hub.json"))}\nlog = ${JSON.stringify(join(dir, "calls.log"))}\n`;
}

/** A task as a hub sends it (`pal-hub-task/1`), state `sent`, with `overrides`. */
export function stubTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "pal-hub-task/1", id: "task-1", number: "T-1", kind: "change", title: "Keep values for a day", brief: "Customers want what they gave kept for a day.",
    author: { name: "Amina K.", role: "product owner" }, domains: [], createdAt: "2026-03-01T09:00:00Z", sentAt: "2026-03-01T09:01:00Z",
    basedOn: { version: 1, digest: "d".repeat(64) }, attached: [], reword: null, agreed: [], examples: [], hints: [], answers: [], state: "sent", thread: [],
    ...overrides,
  };
}

/** A `task` event of the stub's log. */
export function taskEvent(seq: number, task: Record<string, unknown>, id = `01J00000000000000000000${String(seq).padStart(3, "0")}`): Record<string, unknown> {
  return { v: 1, id, seq, kind: "task", ts: "2026-03-01T09:01:00Z", data: { task } };
}
