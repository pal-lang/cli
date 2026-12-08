/**
 * Which flow a command belongs to. `.pal/hub/flows.json` holds the stored hub tasks that have not ended, each with its
 * correlation id, and the last `hub task` command run (`near`); an ordinary command reads that one small file. The
 * correlation is bound by the first rule that applies: the task the command names, `--for <task>`,
 * `PAL_CORRELATION_ID`, the one task in progress; else the run starts its own flow. PAL never picks between two.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type CorrBy, wellFormed } from "./ids.js";

export const FLOWS_FILE = "flows.json";
/** A task in these states has ended: it is no longer a flow's candidate. */
export const ENDED = new Set(["rejected", "confirmed", "withdrawn"]);
/** A task `done` this long has ended too (until then the author's confirmation still reads as its flow). */
export const DONE_KEPT_MS = 24 * 3600 * 1000;

/** A stored task as `flows.json` keeps it. */
export interface FlowTask { number: string; corr: string; state: string; since: string }

/** `.pal/hub/flows.json`: state, not a log; rebuilt from `.pal/hub/tasks/` when missing. */
export interface Flows {
  v: 1;
  /** By task id: every stored task that has not ended. */
  open: Record<string, FlowTask>;
  /** By task id: the tasks that ended, with the correlation id they had (a command may still name one). */
  ended: Record<string, FlowTask>;
  /** The last `hub task` command run here. */
  near: { task: string; number: string; corr: string | null; rid: string | null; at: string } | null;
}

/** One stored task as the hub code sees it now; `corr` when the task keeps its own (the hub's, or its first delivery's). */
export interface TaskNow { id: string; number: string; state: string; corr?: string }

/** Whether a task in this state, in it since `since`, has ended at `now`. */
export function ended(state: string, since: string, now: Date): boolean {
  return ENDED.has(state) || (state === "done" && now.getTime() - Date.parse(since) >= DONE_KEPT_MS);
}

/**
 * The flows file for the tasks stored now: each takes the correlation id the task keeps, else the one it was given
 * here before, and the time it entered its state; a task seen here for the first time with none gets `corr` (the
 * request id of the run that first writes it).
 */
export function flowsOf(tasks: readonly TaskNow[], before: Flows | null, now: Date, corr: () => string): Flows {
  const open: Record<string, FlowTask> = {};
  const done: Record<string, FlowTask> = {};
  for (const task of tasks) {
    const was = before?.open[task.id] ?? before?.ended[task.id];
    const since = was && was.state === task.state ? was.since : now.toISOString();
    const entry: FlowTask = { number: task.number, corr: task.corr ?? was?.corr ?? corr(), state: task.state, since };
    (ended(entry.state, entry.since, now) ? done : open)[task.id] = entry;
  }
  return { v: 1, open, ended: done, near: before?.near ?? null };
}

/** The file as read: `null` when it is missing or not a flows file. */
export function parseFlows(text: string): Flows | null {
  try {
    const value = JSON.parse(text) as Partial<Flows>;
    if (!value || typeof value !== "object" || !value.open || typeof value.open !== "object") return null;
    return { v: 1, open: value.open, ended: value.ended && typeof value.ended === "object" ? value.ended : {}, near: value.near ?? null };
  } catch {
    return null;
  }
}

/**
 * The flows of a checkout: `null` when it has no hub tasks. A missing file next to a task store is rebuilt by the hub
 * code (loaded only then).
 */
export async function readFlows(root: string): Promise<Flows | null> {
  const dir = join(root, ".pal", "hub");
  try {
    return parseFlows(readFileSync(join(dir, FLOWS_FILE), "utf8"));
  } catch {
    if (!existsSync(join(dir, "tasks"))) return null;
    const [{ HubState }, { refreshFlows }] = await Promise.all([import("../hub/state.js"), import("../hub/tasks.js")]);
    return refreshFlows(new HubState(root));
  }
}

/** What a run's record says about the flows it did not bind on. */
export interface FlowFacts {
  /** Task numbers in progress. */
  active: string[];
  /** The last task command, while that task is open. */
  near?: { task: string; corr: string | null; rid: string | null; ago_ms: number };
}

export interface Binding {
  corr: string;
  corrBy: CorrBy;
  parent: string | null;
  flows?: FlowFacts;
  /** `--for` named a task that is not stored. */
  forUnknown?: string;
  /** Environment variables whose id was not well formed, by name. */
  envInvalid?: string[];
}

/** A stored task by id or number (the number in any case), open first. */
function lookup(flows: Flows | null, ref: string): FlowTask | null {
  if (!flows) return null;
  for (const group of [flows.open, flows.ended]) {
    if (group[ref]) return group[ref]!;
    const found = Object.values(group).find((task) => task.number.toLowerCase() === ref.toLowerCase());
    if (found) return found;
  }
  return null;
}

/** The rules of the table, in order; the first that applies binds the run. */
export function bind(input: { rid: string; named: string | null; forRef: string | null; env: NodeJS.ProcessEnv; flows: Flows | null; now: Date }): Binding {
  const { rid, flows, env, now } = input;
  const envInvalid: string[] = [];
  const fromEnv = (name: string): string | null => {
    const value = env[name];
    if (value === undefined || value === "") return null;
    if (wellFormed(value)) return value;
    envInvalid.push(name);
    return null;
  };
  const parent = fromEnv("PAL_PARENT_REQUEST_ID");
  const envCorr = fromEnv("PAL_CORRELATION_ID");
  const open = flows ? Object.entries(flows.open).filter(([, task]) => !ended(task.state, task.since, now)) : [];
  const active = open.filter(([, task]) => task.state === "in progress");
  const facts: FlowFacts | undefined = flows ? { active: active.map(([, task]) => task.number) } : undefined;
  const near = flows?.near;
  if (facts && near && open.some(([id]) => id === near.task)) {
    facts.near = { task: near.number, corr: near.corr, rid: near.rid, ago_ms: Math.max(0, now.getTime() - Date.parse(near.at)) };
  }
  const extra = { ...(facts ? { flows: facts } : {}), ...(envInvalid.length ? { envInvalid } : {}) };
  const named = input.named !== null ? lookup(flows, input.named) : null;
  if (named) return { corr: named.corr, corrBy: "named", parent, ...extra };
  const forTask = input.forRef !== null ? lookup(flows, input.forRef) : null;
  const forUnknown = input.forRef !== null && !forTask ? { forUnknown: input.forRef } : {};
  if (forTask) return { corr: forTask.corr, corrBy: "flag", parent, ...extra };
  if (envCorr) return { corr: envCorr, corrBy: "env", parent, ...extra, ...forUnknown };
  if (active.length === 1) return { corr: active[0]![1].corr, corrBy: "active", parent, ...extra, ...forUnknown };
  return { corr: rid, corrBy: "own", parent, ...extra, ...forUnknown };
}
