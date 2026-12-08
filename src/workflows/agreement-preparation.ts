import { readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { withLocalStateLock, writeLocalState } from "../engine/local-state.js";
import { agreementSnapshot, type PreparedAgreement } from "./agreement.js";

function filename(name: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) {
    throw new Error("Use a review name with 1–80 letters, digits, underscores or hyphens.");
  }
  return `${name}.json`;
}

const directory = (root: string) => join(root, ".pal", "agreement-preparations");

/** A named preparation cannot be replaced with wording the human has never seen. */
export function saveAgreementPreparation(root: string, name: string, prepared: PreparedAgreement): void {
  if (!prepared.keys.length) throw new Error("There are no intent changes to prepare.");
  withLocalStateLock(directory(root), "Agreement preparation", (dir) => {
    const path = join(dir, filename(name));
    try {
      const existing = readFileSync(path, "utf8");
      // Shown again: it is the latest preview of its scope once more (latestPreparation).
      if (JSON.parse(existing).snapshot === prepared.snapshot) { const now = new Date(); utimesSync(path, now, now); return; }
      throw new Error(`This review name already has different wording (the human may have seen it). Use a new review name; the old preview is dropped when the next agreement is recorded, and only a named one is ever recorded.`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    writeLocalState(path, prepared);
  });
  prunePreparations(root, prepared.revision);
}

/**
 * Removes previews no record can take any more: made before the last recorded agreement (another decision
 * revision), and the one just recorded. They would only be refused, and pile up.
 */
export function prunePreparations(root: string, revision: string | null, recorded?: string): void {
  let names: string[];
  try { names = readdirSync(directory(root)).filter((name) => name.endsWith(".json")); } catch { return; }
  for (const name of names) {
    const path = join(directory(root), name);
    try {
      const prepared = JSON.parse(readFileSync(path, "utf8")) as { revision?: string | null };
      if (name === `${recorded}.json` || prepared.revision !== revision) rmSync(path, { force: true });
    } catch { rmSync(path, { force: true }); }
  }
}

export function readAgreementPreparation(root: string, name: string): PreparedAgreement {
  let text: string;
  try { text = readFileSync(join(directory(root), filename(name)), "utf8"); }
  catch { throw new Error(`No preview named ${name} here: it is unknown, already recorded or from another checkout. Run pal-cli approve <scope> to show it again (approve preview prints a name to record).`); }
  const prepared = JSON.parse(text) as PreparedAgreement;
  if (!prepared || !Array.isArray(prepared.keys) || !Array.isArray(prepared.changes) ||
      !Array.isArray(prepared.scope) || !prepared.keys.length ||
      JSON.stringify(prepared.keys) !== JSON.stringify(prepared.changes.map(({ key }) => key)) ||
      agreementSnapshot(prepared.revision, prepared.scope, prepared.changes) !== prepared.snapshot) {
    throw new Error("Invalid agreement preparation. Prepare the wording under a new review name.");
  }
  return prepared;
}


/**
 * The latest preview of exactly this scope against the same recorded decisions, if any: what the human was last shown.
 * approve <scope> --record checks it, so a wording changed after that preview is shown again before it is recorded.
 */
export function latestPreparation(root: string, scope: readonly string[], revision: string | null): { name: string; snapshot: string } | null {
  let names: string[];
  try { names = readdirSync(directory(root)).filter((name) => name.endsWith(".json")); } catch { return null; }
  let latest: { name: string; snapshot: string; at: number } | null = null;
  for (const name of names) {
    try {
      const path = join(directory(root), name);
      const prepared = JSON.parse(readFileSync(path, "utf8")) as Partial<PreparedAgreement>;
      if (prepared.revision !== revision || JSON.stringify(prepared.scope) !== JSON.stringify(scope) || typeof prepared.snapshot !== "string") continue;
      const at = statSync(path).mtimeMs;
      if (!latest || at > latest.at) latest = { name: name.slice(0, -".json".length), snapshot: prepared.snapshot, at };
    } catch { continue; }
  }
  return latest && { name: latest.name, snapshot: latest.snapshot };
}
