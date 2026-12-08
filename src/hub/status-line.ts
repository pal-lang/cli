/**
 * The one line `pal-cli status` adds when the hub's store says something waits: read from `.pal/hub/summary.json` (and
 * `connect.lock`, to tell whether hub connect keeps the store current). It contacts nothing; with the file absent, or
 * every count zero, it adds nothing, so `status` reads as it did before a hub was named. The tasks' counts come with
 * the age of the copy they were counted from: a task withdrawn on the hub since is not seen here until a hub command
 * reads the hub again.
 */
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

const SUMMARY = join(".pal", "hub", "summary.json");
const LOCK = join(".pal", "hub", "connect.lock");

const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0);

/** `less than a minute ago`, `25 min ago`, `3 h ago`, `2 days ago`. */
export function ageWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/**
 * A time as a person reads it on the terminal, one rule for every hub command: local time, `HH:MM` (or `HH:MM:SS`
 * with `seconds`), with the local date before it only when it is not today. Logs and exports keep UTC and say so.
 */
export function localTime(iso: string | null | undefined, now: Date, seconds = false): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}${seconds ? `:${pad(at.getSeconds())}` : ""}`;
  return day(at) === day(now) ? time : `${day(at)} ${time}`;
}

/** Whether a hub connect holds the lock now: a live process on this machine, or one on another. */
function connectHolds(root: string): boolean {
  try {
    const lock = JSON.parse(readFileSync(join(root, LOCK), "utf8")) as { pid?: unknown; host?: unknown };
    if (lock.host !== hostname()) return true;
    if (typeof lock.pid !== "number") return false;
    process.kill(lock.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * `Run (2 hub tasks accepted or in progress; read from the hub 25 min ago): pal-cli hub tasks`; none when nothing
 * waits. `now` for tests.
 */
export function hubStatusLine(root: string, now: Date = new Date()): string[] {
  let summary: Record<string, unknown>;
  try {
    summary = JSON.parse(readFileSync(join(root, SUMMARY), "utf8")) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!summary || typeof summary !== "object") return [];
  const waiting = count(summary["waiting"]);
  const working = count(summary["working"]);
  const outbox = count(summary["outbox"]);
  const failed = count(summary["failed"]);
  const parts: string[] = [];
  if (waiting) parts.push(`${waiting} hub ${waiting === 1 ? "task waits" : "tasks wait"} for an answer`);
  if (working) parts.push(`${working}${waiting ? "" : ` hub ${working === 1 ? "task" : "tasks"}`} accepted or in progress`);
  if (outbox) parts.push(`${outbox} ${outbox === 1 ? "answer waits" : "answers wait"} in the outbox`);
  if (failed) parts.push(`${failed} ${failed === 1 ? "answer" : "answers"} the hub refused`);
  if (!parts.length) return [];
  const readAt = typeof summary["readAt"] === "string" ? Date.parse(summary["readAt"]) : NaN;
  const age = !(waiting || working) ? "" : connectHolds(root) ? "; kept current by hub connect" : Number.isNaN(readAt) ? "" : `; read from the hub ${ageWords(now.getTime() - readAt)}`;
  return [`Run (${parts.join(", ")}${age}): pal-cli hub ${failed || (!waiting && !working) ? "status" : "tasks"}`];
}
