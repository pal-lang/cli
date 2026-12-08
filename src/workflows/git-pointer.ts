import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { shellWord } from "../cli/reporting.js";

/**
 * Whether the project sits in a Git work tree: a `.git` at its root or above. Read from the disk; PAL never runs Git.
 */
export function inGit(root: string): boolean {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * The command an agent pastes to see what changed in these files (paths from the project root), or null when the
 * project has no Git or no file is named. Up to five paths; more is the whole tree.
 */
export function gitDiff(root: string | undefined, files: readonly string[]): string | null {
  const unique = [...new Set(files.filter(Boolean))];
  if (!root || !unique.length || !inGit(root)) return null;
  return unique.length > 5 ? "git diff" : `git diff -- ${unique.map(shellWord).join(" ")}`;
}
