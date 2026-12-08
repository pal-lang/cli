/** What the commands load before they compute: the workspace's mapping, and the base mapping when they compare against it. */
import { TEST_ID } from "@pal-lang/sdk/lang";
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { LoadOptions } from "../plugins/lang.js";
import { buildMapping, type Mapping } from "../engine/mapping.js";
import { WorkingScans } from "../engine/scans.js";
import { useDerivedStore } from "../engine/derived.js";
import { useStoredSites } from "../engine/site-table.js";
import { loadWorkspace } from "../engine/workspace.js";
import type { Diagnostic } from "../model/codes.js";
import { mappingFacts, useFactContext } from "../workflows/code-facts.js";
import { codeEvidence } from "../workflows/portable-evidence.js";
import { useCurrentEvidence } from "../workflows/project-record.js";
import { useHttpSources, useModulePaths, useSourcePaths, useStoryboardWorkspace, useWebWorkspace } from "./render.js";
import { httpOf } from "../engine/entry-points.js";
import { codeFile, moduleId, repoFile } from "../engine/ids.js";

export class ProjectionDiagnostics extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(diagnostics.map(({ message }) => message).join("\n"));
  }
}

/**
 * What the text of a command reads of the workspace: its sources, whose aliases name repository folders (cli/render.ts),
 * and those with a framework that serves HTTP, for which alone the words of routes, paths and requests are said.
 */
export function useWorkspaceWords(workspace: Mapping["workspace"], root: string): void {
  useSourcePaths(workspace.config?.sources ?? [], root);
  const http = (workspace.config?.sources ?? []).filter((source) => httpOf({ workspace }, source.alias).length).map((source) => source.alias);
  useHttpSources(http);
  useWebWorkspace(http.length > 0 || (workspace.templates?.size ?? 0) > 0);
  // The storyboard is listed once an intent serves another: before that it has nothing to show.
  useStoryboardWorkspace(workspace.files.some((file) => file.parse.layout.some((line) => line.role === "reasons")));
}

export interface CommandOptions extends LoadOptions {
  root: string;
  cwd: string;
}

/**
 * The mapping, or the configuration errors (`E0xx`) that prevent computing it. `loaded`: a mapping this run already
 * made of the same root (a view reads the review of the mapping it draws), used as it is.
 */
export async function loadMapping(options: CommandOptions & { readOnly?: boolean; loaded?: Mapping }): Promise<{ mapping: Mapping } | { errors: Diagnostic[] }> {
  if (options.loaded) {
    useWorkspaceWords(options.loaded.workspace, options.root);
    return { mapping: options.loaded };
  }
  const workspace = await loadWorkspace(options.root, options);
  useWorkspaceWords(workspace, options.root);
  const errors = workspace.diagnostics.filter((item) => /^E0\d\d$/.test(item.code));
  if (workspace.config === null || errors.length) return { errors };
  // Read-only (audit): the stored scans and facts are read, nothing is written; what no store holds is made for this run.
  if (options.readOnly) {
    const scans = new WorkingScans(options.root, true);
    const mapping = buildMapping(workspace, scans);
    useDerivedStore(mapping, options.root, { keys: scans.keys, contents: scans.contents, readOnly: true });
    useStoredSites(mapping);
    return { mapping: withFacts(mapping) };
  }
  const scans = new WorkingScans(options.root);
  const mapping = buildMapping(workspace, scans);
  scans.save(mapping.catalog.keys());
  useDerivedStore(mapping, options.root, scans);
  useStoredSites(mapping);
  return { mapping: withFacts(mapping) };
}

/** The record's code facts are read with this mapping's plugins and markers (an older record is reduced with them). */
function withFacts(mapping: Mapping): Mapping {
  useFactContext(mappingFacts(mapping));
  // A record whose facts an older pal-cli's readers made is re-read against the code as this mapping holds it.
  useCurrentEvidence(mapping.workspace.root, () => codeEvidence(mapping));
  // The text prints a symbol by its file (cli/render.ts): each module id, the file it is.
  useModulePaths(() => {
    const table = new Map<string, string>();
    for (const path of mapping.catalog.keys()) table.set(moduleId(mapping, codeFile(mapping, path)), repoFile(mapping, codeFile(mapping, path)));
    return table;
  }, () => new Map([...mapping.catalog.values()].filter((file) => file.test).map((file) => [file.path, (mapping.index.adapterFor(file.path)?.testId ?? TEST_ID).separator])));
  return mapping;
}

/** The first and last line of a `path:274-282` target; `null` for any other target. */
export function lineRange(text: string): [number, number] | null {
  if (text.startsWith("!")) return null;
  const match = /:(\d+)-(\d+)$/.exec(text);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/**
 * A target as the engine reads it: a path that exists relative to `cwd`
 * becomes repository-relative, keeping a `:<line>` suffix; `!<slug>`,
 * `@<alias>/…` and symbols are kept as written.
 */
export function targetText(text: string, options: CommandOptions): string {
  // A range PAL printed (`app/x.py:274-282`) is read as its first line.
  const range = lineRange(text);
  if (range) text = text.slice(0, text.length - `-${range[1]}`.length);
  // A location with its column, as refs prints it (`app/x.py:331:43`), is read as its line.
  else if (!text.startsWith("!") && /[^:]:\d+:\d+$/.test(text)) text = text.replace(/:\d+$/, "");
  if (text.startsWith("!") || text.startsWith("@")) return text;
  // A target holding a line break (a list pasted as one argument) is no path: returned as is, never a crash.
  const line = /^(.*?)(:\d+)?$/.exec(text);
  if (!line) return text;
  const path = resolve(options.cwd, line[1]!);
  if (!existsSync(path)) return text;
  const root = existsSync(options.root) ? realpathSync(options.root) : options.root;
  const inRoot = relative(root, realpathSync(path));
  if (inRoot.startsWith("..") || isAbsolute(inRoot)) return text;
  return `${inRoot === "" ? "." : inRoot.split(sep).join("/")}${line[2] ?? ""}`;
}
