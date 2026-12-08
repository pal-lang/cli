import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes text atomically (a temporary file, then a rename). */
export function writeLocalText(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, text, { flag: "wx" });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

export function writeLocalState(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

export function acquireLocalStateLock(dir: string, label: string): () => void {
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(join(dir, ".gitignore"), "*\n", { flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const path = join(dir, ".lock");
  let fd: number;
  try { fd = openSync(path, "wx"); }
  catch (error) { throw new Error(`${label} is busy or not writable (${String(error)}). Retry; remove ${path} only if no PAL process is updating it.`); }
  return () => { closeSync(fd); rmSync(path, { force: true }); };
}


/** Keep the lock around the state update, never around test execution. */
export function withLocalStateLock<T>(dir: string, label: string, action: (dir: string) => T): T {
  const release = acquireLocalStateLock(dir, label);
  try { return action(dir); }
  finally { release(); }
}
