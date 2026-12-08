import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { Intent } from "../parser/ast.js";
import { mapPath, PAL_ROOT, type WorkspaceFile } from "./workspace.js";

export type Level = "workspace" | "source" | "package";

export interface InheritedIntent {
  intent: Intent;
  /** The map it comes from, repository-relative. */
  from: string;
  level: Level;
}

/** The intents that govern a map's owner: its module-level intents. Directed ones govern their target only. */
export function moduleIntents(file: Pick<WorkspaceFile, "parse">): Intent[] {
  return file.parse.file.items.filter((item): item is Intent => item.type === "intent" && item.attachment.kind === "owner");
}

/**
 * The intents a PAL file inherits: the workspace map, then its
 * source root map, then its package maps from the outermost inwards. A map
 * never inherits from itself.
 */
export function inheritedIntents(file: Pick<WorkspaceFile, "path" | "source">, files: readonly WorkspaceFile[], sources: readonly Source[]): InheritedIntent[] {
  const byPath = new Map(files.map((candidate) => [candidate.path, candidate]));
  const exists = (path: string) => byPath.has(path);
  const maps: { path: string; level: Level }[] = [{ path: mapPath(PAL_ROOT, exists), level: "workspace" }];
  const source = sources.find((candidate) => candidate.alias === file.source);
  if (source) {
    if (source.pal !== PAL_ROOT) maps.push({ path: mapPath(source.pal, exists), level: "source" });
    const dirs = posix.dirname(file.path).slice(source.pal.length + 1);
    let dir = source.pal;
    for (const segment of dirs ? dirs.split("/") : []) {
      dir = `${dir}/${segment}`;
      maps.push({ path: mapPath(dir, exists), level: "package" });
    }
  }
  return maps.flatMap(({ path, level }) => {
    const map = byPath.get(path);
    if (!map || path === file.path) return [];
    return moduleIntents(map).map((intent) => ({ intent, from: path, level }));
  });
}
