/**
 * The writer of PAL's local logs: JSON lines, one file per process run, in a folder per UTC day. Every write is one
 * small synchronous append; a log folder ignores itself in Git (`.gitignore` holding `*`). Nothing here prints, and a
 * failure is counted in the folder's `errors.json`, never thrown at a command. Nothing is sent anywhere.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

/** The command log's folder under the repository root. */
export const COMMAND_LOG = ".pal/log";
/** The file `pal-cli log off` writes; `{ "enabled": false }` turns logging off for this checkout. */
export const LOG_SWITCH = ".pal/log.json";
/** The schema a log file's first line names (records change by addition; a breaking change makes `pal-log/2`). */
export const LOG_SCHEMA = "pal-log/1";

/** Caps: days kept, megabytes kept per log, kilobytes kept per stream of one run (each settable by environment). */
export interface Caps { days: number; mb: number; streamKb: number }
export const DEFAULT_CAPS: Caps = { days: 14, mb: 50, streamKb: 200 };

/** The caps, with `PAL_LOG_DAYS`, `PAL_LOG_MB` and `PAL_LOG_STREAM_KB` when each is a positive number. */
export function capsOf(env: NodeJS.ProcessEnv, defaults: Caps = DEFAULT_CAPS): Caps {
  const number = (name: string, fallback: number) => {
    const value = Number(env[name]);
    return env[name] !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return { days: number("PAL_LOG_DAYS", defaults.days), mb: number("PAL_LOG_MB", defaults.mb), streamKb: number("PAL_LOG_STREAM_KB", defaults.streamKb) };
}

/** Whether this checkout logs: a PAL project (`pal.toml` at the root), `PAL_LOG` not `0`, and not switched off. */
export function logging(root: string, env: NodeJS.ProcessEnv): boolean {
  if (env["PAL_LOG"] === "0" || !existsSync(join(root, "pal.toml"))) return false;
  try {
    return (JSON.parse(readFileSync(join(root, LOG_SWITCH), "utf8")) as { enabled?: unknown }).enabled !== false;
  } catch {
    return true;
  }
}

/**
 * A time as UTC ISO 8601 with milliseconds, as `toISOString` writes it; built from its parts because the first
 * `toISOString` of a process costs about 0.7 ms, more than the rest of a run's logging.
 */
export function isoOf(at: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${String(at.getUTCFullYear()).padStart(4, "0")}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())}T${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())}.${String(at.getUTCMilliseconds()).padStart(3, "0")}Z`;
}

/** The UTC day a record's time falls on: the name of its folder. */
export function dayOf(at: Date): string {
  return isoOf(at).slice(0, 10);
}

/** Makes a log folder and its day folder; a folder made here gets its `.gitignore`. */
function dayFolder(folder: string, day: string): string {
  const dir = join(folder, day);
  if (mkdirSync(dir, { recursive: true }) !== undefined && !existsSync(join(folder, ".gitignore"))) writeFileSync(join(folder, ".gitignore"), "*\n");
  return dir;
}

/** Starts a run's file with its first record; the file must not exist. Returns its path. */
export function startFile(folder: string, day: string, name: string, record: object): string {
  const path = join(folder, day, `${name}.jsonl`);
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (error) {
    // The day's first run: make the folders, then open.
    if ((error as { code?: unknown }).code !== "ENOENT") throw error;
    dayFolder(folder, day);
    fd = openSync(path, "wx");
  }
  try {
    writeSync(fd, `${JSON.stringify(record)}\n`);
  } finally {
    closeSync(fd);
  }
  return path;
}

/** Appends one record to a file. */
export function appendRecord(path: string, record: object): void {
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

/**
 * Appends one record to the run's file in a log folder (`.pal/log`, `.pal/hub/log`), starting the file when it does
 * not exist yet: the one write later logs use.
 */
export function append(folder: string, day: string, name: string, record: object): string {
  const path = join(dayFolder(folder, day), `${name}.jsonl`);
  appendFileSync(path, `${JSON.stringify(record)}\n`);
  return path;
}

/** Counts a logging failure in the folder's `errors.json`: the error's code and system call, never its message (a path). */
export function noteError(folder: string, error: unknown, now = new Date()): void {
  try {
    const path = join(folder, "errors.json");
    let count = 0;
    try {
      const known = JSON.parse(readFileSync(path, "utf8")) as { count?: unknown };
      if (typeof known.count === "number") count = known.count;
    } catch {
      // A missing or unreadable file counts from zero.
    }
    const { code, syscall } = (error ?? {}) as { code?: unknown; syscall?: unknown };
    const what = [typeof code === "string" ? code : error instanceof Error ? error.name : "error", typeof syscall === "string" ? syscall : null].filter(Boolean).join(" ");
    writeFileSync(path, `${JSON.stringify({ count: count + 1, last: { at: isoOf(now), what } })}\n`);
  } catch {
    // Nowhere to count it: logging stays off for this run.
  }
}

/** How a prune ended. */
export interface Pruned { removed: number; done: boolean }

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Removes what the caps no longer keep: whole day folders older than `days`, then, while the folder holds more than
 * `mb`, the oldest day folders, then the oldest files of the oldest day left. With `budgetMs`, it runs at most once a
 * day (the modification time of `pruned`) and stops when the budget is spent; the next run continues.
 */
export function prune(folder: string, caps: Caps, options: { now?: Date; budgetMs?: number; clock?: () => number } = {}): Pruned {
  const now = options.now ?? new Date();
  const clock = options.clock ?? (() => performance.now());
  const marker = join(folder, "pruned");
  if (options.budgetMs !== undefined) {
    try {
      if (now.getTime() - statSync(marker).mtimeMs < 24 * 3600 * 1000) return { removed: 0, done: true };
    } catch {
      // Never pruned: prune now.
    }
  }
  const started = clock();
  const spent = () => options.budgetMs !== undefined && clock() - started > options.budgetMs;
  let removed = 0;
  const days = existsSync(folder) ? readdirSync(folder).filter((name) => DAY.test(name)).sort() : [];
  const oldest = dayOf(new Date(now.getTime() - caps.days * 24 * 3600 * 1000));
  // Older than the days kept: whole folders.
  while (days.length && days[0]! < oldest) {
    if (spent()) return { removed, done: false };
    rmSync(join(folder, days.shift()!), { recursive: true, force: true });
    removed++;
  }
  // Over the size: sizes per day, then the oldest first.
  const limit = caps.mb * 1024 * 1024;
  const files = (day: string) => readdirSync(join(folder, day)).sort().map((name) => ({ name, size: statSync(join(folder, day, name)).size }));
  const sizes = days.map((day) => files(day));
  let total = sizes.flat().reduce((sum, file) => sum + file.size, 0);
  while (total > limit && days.length) {
    if (spent()) return { removed, done: false };
    const day = days[0]!;
    const list = sizes[0]!;
    const whole = list.reduce((sum, file) => sum + file.size, 0);
    if (total - whole >= limit || list.length === 0) {
      rmSync(join(folder, day), { recursive: true, force: true });
      total -= whole;
      days.shift();
      sizes.shift();
      removed++;
      continue;
    }
    const file = list.shift()!;
    rmSync(join(folder, day, file.name), { force: true });
    total -= file.size;
    removed++;
  }
  // Done: the marker's time says when (a prune cut short leaves it, so the next run continues).
  try {
    if (existsSync(folder)) {
      if (!existsSync(marker)) writeFileSync(marker, "");
      utimesSync(marker, now, now);
    }
  } catch {
    // The next run prunes again.
  }
  return { removed, done: true };
}
