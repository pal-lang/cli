import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The repository root: `--root`, else the nearest directory with `pal.toml`, else `cwd`. */
export function findRoot(cwd: string, root?: string): string {
  if (root !== undefined) return resolve(cwd, root);
  return nearest(cwd, "pal.toml") ?? resolve(cwd);
}

/** The root `init` sets up: `--root`, else the nearest directory with `pal.toml`, else with `.git`, else `cwd`. */
export function initRoot(cwd: string, root?: string): string {
  if (root !== undefined) return resolve(cwd, root);
  return nearest(cwd, "pal.toml") ?? nearest(cwd, ".git") ?? resolve(cwd);
}

function nearest(cwd: string, name: string): string | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, name))) return dir;
    if (dirname(dir) === dir) return null;
  }
}
