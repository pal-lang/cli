/**
 * Analyzer plugins (contract `analyzer: 1`): an outside tool that adds facts to a language. Loaded through the
 * registry like any plugin; the program an analyzer runs is approved with the plugin, in one trust record.
 */
import { isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import type { AnalyzerCommand, AnalyzerSpec } from "@pal-lang/sdk/analyzer";
import type { PluginPackage, PluginProblem } from "./manifest.js";
import { importMain, type PluginLoadOptions, loadPlugin, prepare, type ResolvedPlugin } from "./registry.js";
import { palHome, readTrust, type TrustOrigin } from "./store.js";

export interface LoadedAnalyzer {
  id: string;
  manifest: PluginPackage;
  spec: AnalyzerSpec;
  /** Where it was found: its trust record, with the approved program, is per origin. */
  origin: TrustOrigin;
}

function checked(id: string, manifest: PluginPackage, exported: unknown, origin: TrustOrigin): LoadedAnalyzer | PluginProblem {
  const spec = exported as Partial<AnalyzerSpec> | undefined;
  if (typeof spec !== "object" || spec === null || typeof spec.command !== "function" || typeof spec.incomingReferences !== "function") {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\`: its main module's default export needs \`command\` and \`incomingReferences\`.` };
  }
  return { id, manifest, spec: spec as AnalyzerSpec, origin };
}

/** Loads `analyzer/<id>` and checks that it works with one of `languages`. */
export async function loadAnalyzer(id: string, languages: readonly string[], options: PluginLoadOptions): Promise<LoadedAnalyzer | PluginProblem> {
  const found = await loadPlugin("analyzer", id, options);
  if ("code" in found) return found;
  if (!found.manifest.for.some((language) => languages.includes(language))) {
    return { code: "E003", at: "source", detail: `The analyzer \`${id}\` works with ${found.manifest.for.map((one) => `\`${one}\``).join(", ")}; this source is in ${languages.map((one) => `\`${one}\``).join(", ")}.` };
  }
  return checked(id, found.manifest, found.exported, found.found.origin);
}

/**
 * The analyzer's code, for `plugin trust` only: the person approving it is reviewing it now, so the code loads
 * before its trust is recorded, to name the program it would run.
 */
export async function analyzerForTrust(found: ResolvedPlugin, options: PluginLoadOptions): Promise<LoadedAnalyzer | PluginProblem> {
  const manifest = prepare(found, { ...options, trustedNow: true });
  if ("code" in manifest) return manifest;
  try {
    return checked(found.id, manifest, await importMain(manifest, found, options.home), found.origin);
  } catch (error) {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` cannot be loaded: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The program an analyzer would run now, checked: an absolute executable that exists. */
export function currentCommand(analyzer: LoadedAnalyzer, root: string): AnalyzerCommand | null {
  let found: AnalyzerCommand | null;
  try {
    found = analyzer.spec.command(root);
  } catch {
    return null;
  }
  if (!found || !Array.isArray(found.argv) || typeof found.argv[0] !== "string" || !isAbsolute(found.argv[0]) || found.argv.some((part) => typeof part !== "string" || part.includes("\0"))) return null;
  try {
    return { ...found, argv: [realpathSync(found.argv[0]), ...found.argv.slice(1)] };
  } catch {
    return null;
  }
}

/** The approved program, when it is still the one the analyzer would run; else why not. */
export function approvedCommand(analyzer: LoadedAnalyzer, root: string, home = palHome()): { argv: readonly [string, ...string[]] } | { problem: string } {
  const now = currentCommand(analyzer, root);
  const trust = `pal-cli plugin trust analyzer ${analyzer.id}`;
  if (now === null) return { problem: `The ${analyzer.id} program is not installed for this project (see pal-cli docs analyzer/${analyzer.id}).` };
  const record = readTrust(root, "analyzer", analyzer.id, analyzer.origin, home);
  if (!record?.command) return { problem: `Approve the program it runs, ${now.argv.join(" ")}, with ${trust}.` };
  if (JSON.stringify(record.command) !== JSON.stringify(now.argv)) return { problem: `It would now run ${now.argv.join(" ")}, not the approved ${record.command.join(" ")}: review it, then ${trust}.` };
  return { argv: now.argv };
}
