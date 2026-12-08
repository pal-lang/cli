import { repoPath } from "../config/files.js";
import { codeFile, sourceOf } from "../engine/ids.js";
import type { Mapping } from "../engine/mapping.js";
import type { Target } from "../engine/targets.js";
import { workspaceFingerprint } from "../engine/workspace-fingerprint.js";
import type { IncomingReference } from "@pal-lang/sdk/analyzer";
import { approvedCommand } from "../plugins/analyzer.js";

/** A symbol's callers from the source's analyzer, apart from PAL's own references; `null` when the source names none. */
export async function incomingEvidence(mapping: Mapping, target: Extract<Target, { kind: "symbol" }>, limit: number) {
  const source = sourceOf(mapping, target.path);
  // The first analyzer the source lists that works with this file's language answers.
  const language = mapping.index.adapterFor(target.path)?.languageId;
  const loadedHere = mapping.workspace.analyzers?.get(source?.alias ?? "") ?? [];
  const id = source?.analyzers?.find((one) => loadedHere.find((item) => item.id === one)?.manifest.for.includes(language ?? "")) ?? source?.analyzers?.[0];
  if (!source || !id) return null;
  const unavailable = (reason: string) => ({ analyzer: id, outcome: "unavailable" as const, reason });
  const analyzer = mapping.workspace.analyzers?.get(source.alias)?.find((one) => one.id === id);
  if (!analyzer) return unavailable(`The analyzer ${id} is not loaded: see pal-cli plugin show analyzer ${id}.`);
  if (!language || !analyzer.manifest.for.includes(language)) return unavailable(`The analyzer ${id} does not work with ${language ?? "this file's language"}.`);
  const root = mapping.workspace.root;
  const approved = approvedCommand(analyzer, root);
  if ("problem" in approved) return unavailable(approved.problem);
  try {
    const before = workspaceFingerprint(root);
    const response = await analyzer.spec.incomingReferences({ root, argv: approved.argv, file: target.path, symbol: target.symbol });
    if (before !== workspaceFingerprint(root)) return unavailable("Saved workspace files changed during the query. Retry against the current files.");
    if (response.outcome === "unavailable") return unavailable(response.reason);
    const sites = new Map<string, IncomingReference>();
    for (const { file, line, col } of response.sites) {
      if (repoPath(file) !== file || !Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(col) || col < 1) {
        return unavailable("The analyzer returned an invalid reference location.");
      }
      if (mapping.catalog.get(file)?.source !== source.alias) continue;
      sites.set(JSON.stringify([file, line, col]), { file: codeFile(mapping, file), line, col });
    }
    const ordered = [...sites.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
    return { analyzer: id, outcome: "ok" as const, total: ordered.length, sites: ordered.slice(0, limit) };
  } catch {
    return unavailable("Could not complete the analyzer query or verify the saved workspace.");
  }
}
