import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { contentHash } from "../engine/acceptance.js";
import { withLocalStateLock, writeLocalState } from "../engine/local-state.js";

/** What the last `review <scope>` showed the agent as closable: the exact selections `review resolve --all` may write. */
export interface ReviewView {
  version: 1;
  scope: string[];
  selections: string[];
}

const directory = (root: string) => join(root, ".pal", "review-views");
/** No target and `.` both mean the workspace: one view serves both spellings. */
const WORKSPACE = JSON.stringify(["workspace"]);
const normal = (scope: readonly string[]) => scope.length ? [...scope] : [WORKSPACE];
const file = (root: string, scope: readonly string[]) => join(directory(root), `${contentHash(normal(scope)).slice(0, 32)}.json`);

/** Local state only: it gates a bulk write and never changes what a read reports. */
export function saveReviewView(root: string, scope: readonly string[], selections: readonly string[]): void {
  try {
    withLocalStateLock(directory(root), "Review view", () => {
      writeLocalState(file(root, scope), { version: 1, scope: normal(scope), selections: [...selections].sort() } satisfies ReviewView);
    });
  } catch {
    // A review that cannot remember itself still reports; --all then asks for a fresh review.
  }
}

export function readReviewView(root: string, scope: readonly string[]): ReviewView | null {
  try {
    const view = JSON.parse(readFileSync(file(root, scope), "utf8")) as ReviewView;
    return view?.version === 1 && JSON.stringify(view.scope) === JSON.stringify(normal(scope)) && Array.isArray(view.selections) ? view : null;
  } catch {
    return null;
  }
}

export function clearReviewView(root: string, scope: readonly string[]): void {
  rmSync(file(root, scope), { force: true });
}

/** A saved review of any scope that showed every one of `selections` (none when `selections` is empty). */
export function coveringReviewView(root: string, selections: readonly string[]): ReviewView | null {
  if (!selections.length) return null;
  try {
    for (const name of readdirSync(directory(root))) {
      if (!name.endsWith(".json")) continue;
      try {
        const view = JSON.parse(readFileSync(join(directory(root), name), "utf8")) as ReviewView;
        if (view?.version === 1 && Array.isArray(view.selections) && selections.every((id) => view.selections.includes(id))) return view;
      } catch { /* a broken view is skipped */ }
    }
  } catch { /* no saved views */ }
  return null;
}
