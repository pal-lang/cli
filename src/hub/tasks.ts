/**
 * Tasks on the ground: the store under `.pal/hub/tasks/`, what an arriving `task` event does, the answers that leave
 * through the outbox, and the comparison of a task with the map as it is now. `hub connect` and the task commands share
 * these; nothing here contacts anything but through a `HubLink` it is given.
 *
 * A task is data from a named person on the hub. Nothing in it is run; its text is printed quoted.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  type GroundEvent, type HubEvent, type HubLink, isHubError, type SendResult, type Task, type TaskEvent, type TaskEventType, TASK_SCHEMA,
  TASK_STATES, type TaskState, type Trace as WireTrace, ulid,
} from "@pal-lang/sdk/hub";
import { type Flows, flowsOf } from "../log/flows.js";
import { currentTrace, wellFormed } from "../log/ids.js";
import type { HubState, OutboxEntry } from "./state.js";
import { type HubLog, logOf, type Trigger } from "./trace.js";

/** The longest brief a task carries; a longer one is cut here and says so. */
export const BRIEF_MAX = 8000;

/** The last answer given here: which event, whether the hub confirmed it, the state it gives, and a refusal. */
export interface Answered {
  /** The ground event's id (its idempotency key). */
  id: string;
  type: TaskEventType;
  at: string;
  /** The hub confirmed it. */
  sent: boolean;
  /** The task's state after it: what the stored move gives, then the hub's own answer. */
  state: TaskState;
  /** The task's state it answered from: what counts again when the hub refuses it. */
  from: TaskState;
  /** The seq of the task copy it answered: a newer copy from the hub then wins. */
  afterSeq: number;
  /** The hub refused it (`failed/`): its message. */
  refused: string | null;
}

/**
 * `.pal/hub/tasks/<id>.json`: the task as the last `task` event carried it, and the last answer given here. `corr`:
 * the task's correlation id, from its envelope's `trace.corr` (the hub makes it where the task is written), else the
 * request id of its first delivery here; every answer carries it. Missing on a task stored by an older pal-cli.
 */
export interface StoredTask { task: Task; seq: number; receivedAt: string; answered: Answered | null; corr?: string }

/** Kinds a task may have; another is not stored. */
const KINDS = new Set(["change", "reword", "confirm"]);
/** The levels an attached intent may carry; any other value is dropped, as an unknown field is. */
const LEVELS = new Set(["story", "feature", "decision"]);

/** Control characters (but tab and newline) and the C1 range: never printed from a task. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Text from a task as data: control characters removed, `\r\n` as `\n`. */
export function clean(text: unknown, max = 2000): string {
  const value = typeof text === "string" ? text.replace(/\r\n?/g, "\n").replace(CONTROL, "") : "";
  return value.length > max ? `${value.slice(0, max)} [… cut at ${max} characters]` : value;
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** A `task` event's data as a `Task`, its text cleaned and its lists defaulted; why not, when it cannot be read. */
export function readTask(data: unknown): Task | { problem: string } {
  const raw = record(record(data)["task"]);
  if (raw["schema"] !== TASK_SCHEMA) return { problem: `a task of schema ${JSON.stringify(raw["schema"] ?? null)}, not ${TASK_SCHEMA}` };
  const id = typeof raw["id"] === "string" ? raw["id"] : "";
  if (!id) return { problem: "a task with no id" };
  if (!KINDS.has(String(raw["kind"]))) return { problem: `task ${clean(raw["number"] ?? id, 40)} of kind ${clean(String(raw["kind"]), 40)}, which this pal-cli does not read` };
  const state = String(raw["state"]) as TaskState;
  if (!TASK_STATES.includes(state)) return { problem: `task ${clean(raw["number"] ?? id, 40)} in state ${clean(String(raw["state"]), 40)}, which this pal-cli does not read` };
  const author = record(raw["author"]);
  const basedOn = record(raw["basedOn"]);
  const reword = raw["reword"] && typeof raw["reword"] === "object" ? record(raw["reword"]) : null;
  return {
    schema: TASK_SCHEMA,
    id,
    number: clean(raw["number"], 40) || id,
    kind: raw["kind"] as Task["kind"],
    title: clean(raw["title"], 300),
    brief: clean(raw["brief"], BRIEF_MAX),
    author: { name: clean(author["name"], 120) || "someone on the hub", role: typeof author["role"] === "string" ? clean(author["role"], 120) : null },
    domains: list(raw["domains"]).filter((one): one is string => typeof one === "string").map((one) => clean(one, 80)),
    createdAt: clean(raw["createdAt"], 40),
    sentAt: clean(raw["sentAt"], 40),
    basedOn: { version: typeof basedOn["version"] === "number" ? basedOn["version"] : 0, digest: clean(basedOn["digest"], 80) },
    attached: list(raw["attached"]).map(record).map((one) => ({ slug: clean(one["slug"], 120), words: clean(one["words"]), why: typeof one["why"] === "string" ? clean(one["why"]) : null,
      ...(LEVELS.has(one["level"] as string) ? { level: one["level"] as "story" | "feature" | "decision" } : {}) })).filter((one) => one.slug),
    reword: reword ? { slug: clean(reword["slug"], 120), from: clean(reword["from"]), to: clean(reword["to"]) } : null,
    agreed: list(raw["agreed"]).map(record).map((one) => ({ slug: clean(one["slug"], 120), digest: clean(one["digest"], 80), words: clean(one["words"]), by: clean(one["by"], 120), at: clean(one["at"], 40) })),
    examples: list(raw["examples"]).map(record).map((one) => ({ given: clean(one["given"]), when: clean(one["when"]), then: clean(one["then"]) })),
    hints: list(raw["hints"]).map(record).map((one) => ({ slug: clean(one["slug"], 120), reason: clean(one["reason"]) })).filter((one) => one.slug),
    answers: list(raw["answers"]).map(record).map((one) => ({ question: clean(one["question"]), answer: clean(one["answer"]) })),
    state,
    thread: list(raw["thread"]).map(record).map((one) => ({ at: clean(one["at"], 40), from: one["from"] === "ground" ? "ground" as const : "hub" as const, who: clean(one["who"], 120), text: clean(one["text"]) })),
  };
}

/** The task's file name: its id when that is a plain file name, else a digest of it. */
export function taskFile(id: string): string {
  const name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id) ? id : createHash("sha256").update(id, "utf8").digest("hex").slice(0, 32);
  return `tasks/${name}.json`;
}

export function storedTasks(state: HubState): StoredTask[] {
  return state.list<StoredTask>("tasks").filter((one) => one && typeof one === "object" && one.task && typeof one.task.id === "string" && typeof one.seq === "number");
}

export function storedTask(state: HubState, id: string): StoredTask | null {
  const one = state.read<StoredTask>(taskFile(id));
  return one && one.task?.id === id ? one : null;
}

/** Stores a task, and refreshes `flows.json` (which tasks are open, with their correlation ids). */
export function saveTask(state: HubState, entry: StoredTask): void {
  state.write(taskFile(entry.task.id), entry);
  refreshFlows(state);
}

/**
 * Rewrites `flows.json` from the task store: every stored task with its state now; one seen for the first time takes
 * the request id of this run as its correlation id (a fresh id outside a logged run). State, not a log: losing the file
 * loses nothing.
 */
export function refreshFlows(state: HubState, now = new Date()): Flows {
  const tasks = storedTasks(state).map((entry) => ({ id: entry.task.id, number: entry.task.number, state: stateOf(entry), ...(entry.corr ? { corr: entry.corr } : {}) }));
  const flows = flowsOf(tasks, state.flows(), now, () => currentTrace()?.rid ?? ulid());
  state.setFlows(flows);
  return flows;
}

/** Records the last `hub task` command run here: the task, its correlation id, this run's request id. */
export function noteNear(state: HubState, task: Task, now = new Date()): void {
  const flows = state.flows() ?? refreshFlows(state, now);
  const known = flows.open[task.id] ?? flows.ended[task.id];
  state.setFlows({ ...flows, near: { task: task.id, number: task.number, corr: known?.corr ?? null, rid: currentTrace()?.rid ?? null, at: now.toISOString() } });
}

/**
 * The task's state as the ground knows it now. A withdrawal or a confirmation from the hub always wins. An answer
 * given here and still waiting in the outbox wins over any copy. Once the hub confirmed or refused it, a newer copy
 * from the hub wins; until then the answer's state counts (or, refused, the state it answered from).
 */
export function stateOf(entry: StoredTask): TaskState {
  const answered = entry.answered;
  if (!answered) return entry.task.state;
  if (entry.task.state === "withdrawn" || entry.task.state === "confirmed") return entry.task.state;
  const pending = !answered.sent && answered.refused === null;
  if (pending) return answered.state;
  if (entry.seq > answered.afterSeq) return entry.task.state;
  return answered.refused !== null ? answered.from ?? entry.task.state : answered.state;
}

/** Waiting: sent or received with no answer given here; working: accepted or in progress. */
export function taskCounts(state: HubState): { waiting: number; working: number } {
  let waiting = 0;
  let working = 0;
  for (const entry of storedTasks(state)) {
    const now = stateOf(entry);
    if (now === "sent" || now === "received") waiting++;
    else if (now === "accepted" || now === "in progress") working++;
  }
  return { waiting, working };
}

/** Who answers from here: `git config user.name` in the project, else "ground agent"; never an e-mail address. */
export function groundName(root: string): string {
  const result = spawnSync("git", ["config", "user.name"], { cwd: root, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
  const name = !result.error && result.status === 0 ? result.stdout.trim() : "";
  return name && !name.includes("@") ? name.slice(0, 120) : "ground agent";
}

/**
 * A `task.event` envelope for the outbox; `trace` names the request that made it and the task's flow (the outbox keeps
 * the whole envelope, so a resend carries the same ids).
 */
export function groundEvent(task: string, who: string, event: TaskEvent, now: Date, trace?: WireTrace): GroundEvent {
  return { v: 1, id: ulid(now.getTime()), seq: null, kind: "task.event", ts: now.toISOString(), data: { task, who, event }, ...(trace ? { trace } : {}) };
}

/** A task's correlation id: the one stored on it, else the one `flows.json` gave it; `null` when neither has one. */
export function taskCorr(state: HubState, entry: StoredTask): string | null {
  if (entry.corr) return entry.corr;
  const flows = state.flows();
  return flows?.open[entry.task.id]?.corr ?? flows?.ended[entry.task.id]?.corr ?? null;
}

const outboxFor = (state: HubState, task: string, type: TaskEventType) => state.outbox().some((entry) => {
  const data = entry.event.data as { task?: unknown; event?: { type?: unknown } } | null;
  return data?.task === task && data.event?.type === type;
});

/** A task's name in a line: its number, else its id. */
const nameOf = (task: Task) => task.number || task.id;

/** What core did with a delivered event, in the hub log's words. */
export type ActedWord = "stored" | "older copy" | "seen before" | "ignored: unknown kind" | "ignored: unreadable" | "snapshot wanted";

/**
 * What one event did: the line `connect` prints (`null`: nothing to say), and for the hub log what was done, the flow
 * the event belongs to (`corr`), the task it was about, the ground event it queued and a correlation id it replaced.
 */
export interface Acted {
  line: string | null; wanted?: boolean; ignored?: boolean;
  acted: ActedWord;
  /** `trace.corr` of the envelope; else the stored task's; else the request id of this delivery. */
  corr: string;
  problem?: string;
  task?: { id: string; number: string; state: TaskState; before: TaskState | null };
  queued?: GroundEvent;
  replaced?: { from: string; to: string };
}

/** The correlation id an envelope carries, when it carries a well-formed one. */
export function envelopeCorr(envelope: { trace?: unknown }): string | null {
  const corr = (envelope.trace as WireTrace | undefined)?.corr;
  return wellFormed(corr) ? corr : null;
}

/**
 * Stores a `task` event: the task replaces an older copy by id (never a newer one); a task stored in state `sent` that
 * was not yet received here puts a `received` event in the outbox, carrying `rid` (this delivery) and the task's
 * correlation id. Returns the line `connect` prints.
 */
export function storeTaskEvent(state: HubState, event: HubEvent, now: Date, who: string, rid: string = ulid()): Acted {
  const read = readTask(event.data);
  const given = envelopeCorr(event);
  if ("problem" in read) return { line: `a task event could not be read (${read.problem}); ignored`, ignored: true, acted: "ignored: unreadable", problem: read.problem, corr: given ?? rid };
  const task = read;
  const before = storedTask(state, task.id);
  const kept = before ? taskCorr(state, before) : null;
  // The hub is where a task's flow starts: its id wins over the one kept here, and a change is said in the log.
  const corr = given ?? kept ?? rid;
  if (before && before.seq >= event.seq) return { line: null, acted: "older copy", corr: kept ?? corr, task: { id: task.id, number: task.number, state: stateOf(before), before: stateOf(before) } };
  const previous = before ? stateOf(before) : null;
  const entry: StoredTask = { task, seq: event.seq, receivedAt: before?.receivedAt ?? now.toISOString(), answered: before?.answered ?? null, corr };
  let queued: GroundEvent | undefined;
  if (task.state === "sent" && previous !== "received" && !outboxFor(state, task.id, "received")) {
    queued = groundEvent(task.id, who, { type: "received" }, now, { rid, corr });
    state.queue(queued, now);
    entry.answered = { id: queued.id, type: "received", at: now.toISOString(), sent: false, state: "received", from: task.state, afterSeq: event.seq, refused: null };
  }
  saveTask(state, entry);
  return {
    line: arrivalLine(before, previous, entry), acted: "stored", corr, task: { id: task.id, number: task.number, state: stateOf(entry), before: previous },
    ...(queued ? { queued } : {}), ...(kept && kept !== corr ? { replaced: { from: kept, to: corr } } : {}),
  };
}

const NEXT = (task: Task) => `Next: pal-cli hub task ${nameOf(task)}`;

function arrivalLine(before: StoredTask | null, previous: TaskState | null, entry: StoredTask): string | null {
  const task = entry.task;
  const name = nameOf(task);
  const from = `${task.kind}, from ${task.author.name}`;
  if (!before) {
    if (task.state === "withdrawn" || task.state === "rejected" || task.state === "confirmed") return `task ${name} arrived, already ${task.state}: “${task.title}” (${from})`;
    return `task ${name} arrived: “${task.title}” (${from}). ${NEXT(task)}`;
  }
  if (task.state === "withdrawn") return `task ${name} was withdrawn on the hub: stop any work on it`;
  if (task.state === "confirmed") return `task ${name} was confirmed: the author accepted the result`;
  if (task.state === "sent" && (previous === "question asked" || previous === "amendment proposed")) {
    return `task ${name} changed: the author answered your ${previous === "question asked" ? "question" : "proposal"}. ${NEXT(task)}`;
  }
  const answered = before.answered;
  // The hub's copy after an answer given here: it recorded it.
  if (answered && !answered.refused && answered.state === task.state && before.task.state !== task.state) {
    return answered.type === "received" ? null : `task ${name}: the hub recorded your answer (${task.state})`;
  }
  if (answered && !answered.refused && answered.type === "needs" && answered.state === task.state && task.thread.length > before.task.thread.length) {
    return `task ${name}: the hub recorded the further task you raised`;
  }
  if (task.state !== before.task.state) return `task ${name} changed: now ${task.state}. ${NEXT(task)}`;
  if (task.thread.length > before.task.thread.length && task.thread.at(-1)?.from === "hub") return `task ${name} changed: a new message from the hub. ${NEXT(task)}`;
  if (task.title !== before.task.title || task.brief !== before.task.brief) return `task ${name} changed: its words changed. ${NEXT(task)}`;
  return null;
}

/**
 * Acts on one hub event once: a `task` is stored; `snapshot.wanted` forgets what the hub was sent (the caller syncs);
 * any other kind (`query`, unknown) is ignored and counted. The seen ids and the cursor are written before returning,
 * so the plugin may acknowledge it then. `rid` is this delivery's request id.
 */
export function actOnEvent(state: HubState, seen: Set<string>, event: HubEvent, now: Date, who: string, rid: string = ulid()): Acted {
  const known = () => {
    const id = (event.data as { task?: { id?: unknown } } | null)?.task?.id;
    const stored = event.kind === "task" && typeof id === "string" ? storedTask(state, id) : null;
    return envelopeCorr(event) ?? (stored ? taskCorr(state, stored) : null) ?? rid;
  };
  let acted: Acted;
  if (seen.has(event.id)) acted = { line: null, acted: "seen before", corr: known() };
  else {
    if (event.kind === "snapshot.wanted") {
      state.dropItems();
      acted = { line: "the hub asked for the whole snapshot", wanted: true, acted: "snapshot wanted", corr: known() };
    } else if (event.kind === "task") {
      acted = storeTaskEvent(state, event, now, who, rid);
    } else {
      acted = { line: null, ignored: true, acted: "ignored: unknown kind", corr: known() };
    }
    seen.add(event.id);
    state.addSeen(event.id);
  }
  const cursor = state.cursor()?.after ?? null;
  if (cursor === null || event.seq > cursor) state.setCursor(event.seq, now);
  return acted;
}

/** Records on its task that the hub confirmed an answer (and the state the hub gave). */
export function markSent(state: HubState, entry: OutboxEntry, result: SendResult | null): void {
  const about = (entry.event.data as { task?: unknown } | null)?.task;
  if (typeof about !== "string") return;
  const stored = storedTask(state, about);
  if (!stored?.answered || stored.answered.id !== entry.event.id) return;
  const given = result?.state && TASK_STATES.includes(result.state as TaskState) ? result.state as TaskState : stored.answered.state;
  saveTask(state, { ...stored, answered: { ...stored.answered, sent: true, state: given } });
}

/** Records on its task that the hub refused an answer, with the hub's message. */
export function markRefused(state: HubState, entry: OutboxEntry, message: string): void {
  const about = (entry.event.data as { task?: unknown } | null)?.task;
  if (typeof about !== "string") return;
  const stored = storedTask(state, about);
  if (!stored?.answered || stored.answered.id !== entry.event.id) return;
  saveTask(state, { ...stored, answered: { ...stored.answered, refused: message } });
}

export interface Flushed {
  /** Every entry was confirmed or refused. */
  done: boolean;
  /** Ids confirmed, refused (with the hub's message), and the error that stopped the flush. */
  sent: string[];
  refused: { id: string; message: string }[];
  error: string | null;
}

/**
 * Sends the outbox in order through the link: a confirmed entry leaves; one the hub refuses (409, 422) moves to
 * `failed/`; any other error keeps it and stops (the order is kept). Each outcome is recorded on its task, and, through
 * a traced link, in the hub log (`outbox`): each send is a request of its own in the flow its envelope names.
 */
export async function flushOutbox(link: HubLink, state: HubState, onRefused: (entry: OutboxEntry, message: string) => void = () => {}): Promise<Flushed> {
  const out: Flushed = { done: true, sent: [], refused: [], error: null };
  const traced = logOf(link);
  for (const entry of state.outbox()) {
    const trace = entry.event.trace;
    const trigger = traced ? traced.log.trigger(wellFormed(trace?.corr) ? trace.corr : traced.trigger.corr, wellFormed(trace?.rid) ? trace.rid : traced.trigger.rid) : null;
    const record = (result: "sent" | "refused" | "kept", hub: SendResult | null, message: string | null) => {
      if (traced && trigger) traced.log.write("outbox", trigger, { event: entry.event.id, result, attempts: entry.attempts + 1, hub, message });
    };
    try {
      const result = await (traced && trigger ? traced.for(trigger) : link).send(entry.event);
      state.confirm(entry);
      markSent(state, entry, result);
      out.sent.push(entry.event.id);
      record("sent", { duplicate: result.duplicate, state: result.state }, null);
    } catch (error) {
      if (isHubError(error) && (error.kind === "conflict" || error.kind === "invalid")) {
        state.fail(entry, error.message);
        markRefused(state, entry, error.message);
        out.refused.push({ id: entry.event.id, message: error.message });
        record("refused", null, error.message);
        onRefused(entry, error.message);
        continue;
      }
      const message = error instanceof Error ? error.message : String(error);
      state.retry(entry, message);
      record("kept", null, message);
      out.done = false;
      out.error = message;
      return out;
    }
  }
  return out;
}

/** Writes what a delivered event did: `event.in`, the `event.out` it queued, and a correlation id it replaced. */
export function logDelivery(log: HubLog, trigger: Trigger, event: HubEvent, acted: Acted): void {
  log.write("event.in", trigger, {
    envelope: event, acted: acted.acted, ...(acted.problem ? { problem: acted.problem } : {}), task: acted.task ?? null,
    queued: acted.queued?.id ?? null, line: acted.line,
  });
  if (acted.replaced && acted.task) log.write("note", trigger, { code: "corr replaced", task: { id: acted.task.id, number: acted.task.number }, ...acted.replaced });
  if (acted.queued && acted.task) {
    log.write("event.out", trigger, { envelope: acted.queued, task: { id: acted.task.id, number: acted.task.number, from: acted.task.before ?? "sent", to: "received" } });
  }
}

/**
 * One read of what waits on the hub (`drain` from the stored cursor), each event acted on as `connect` does; an
 * expired cursor reads the hub's current state again once. `null` when it ended well, else why not.
 */
export async function drainEvents(link: HubLink, state: HubState, now: () => Date, who: string): Promise<string | null> {
  const seen = new Set(state.seen());
  let wanted = false;
  let ignored = 0;
  const traced = logOf(link);
  const read = async (): Promise<string | null | "expired"> => {
    const connection = link.open({ after: state.cursor()?.after ?? null, mode: "drain" }, async (event) => {
      const rid = ulid();
      const acted = actOnEvent(state, seen, event, now(), who, rid);
      if (traced) logDelivery(traced.log, { rid, corr: acted.corr, parent: traced.trigger.rid }, event, acted);
      wanted ||= acted.wanted === true;
      if (acted.ignored) ignored++;
    });
    const reason = await connection.closed;
    if (reason.kind === "closed") return null;
    if (reason.kind === "cursor expired") return "expired";
    return reason.kind === "lost" ? reason.detail : reason.error.message;
  };
  let ended = await read();
  if (ended === "expired") {
    state.setCursor(null, now());
    ended = await read();
    if (ended === "expired") ended = "the hub no longer holds the events after the cursor";
  }
  if (ignored) state.refreshSummary(now(), { ignored: (state.summary()?.ignored ?? 0) + ignored });
  void wanted;
  return ended;
}
