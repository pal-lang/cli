/**
 * Template-engine plugins (contract `tpl-engine: 1`): loaded through the registry, with their host queries read
 * once. Which engines a source uses: those its `[[sources]] templates` names; when it names none, each preinstalled
 * engine for one of the source's languages whose `detectUse` says the source uses it. Core knows no template syntax.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import type { SourceSetupFiles } from "@pal-lang/sdk/lang";
import type { TemplateEngineSpec } from "@pal-lang/sdk/tpl-engine";
import type { Source } from "../config/config.js";
import { type RepoFiles, repoPath } from "../config/files.js";
import type { PluginPackage, PluginProblem } from "./manifest.js";
import { type PluginLoadOptions, loadPlugin, preinstalledPlugins } from "./registry.js";
import { filesHash } from "./store.js";

export interface LoadedTemplateEngine {
  id: string;
  manifest: PluginPackage;
  spec: TemplateEngineSpec;
  /** The extensions of its template files; empty for an engine that reads only the regions a framework hands it. */
  extensions: readonly string[];
  /** The render queries' text by host language id. */
  queries: Readonly<Record<string, string>>;
  /** Package, version and, for a local or global plugin, its files' hash: what facts computed with it are keyed by. */
  identity: string;
}

const loaded = new WeakMap<object, LoadedTemplateEngine>();

/** Loads `tpl-engine/<id>` and checks its spec; with `languages`, that it renders from one of them. */
export async function loadTemplateEngine(id: string, languages: readonly string[] | null, options: PluginLoadOptions): Promise<LoadedTemplateEngine | PluginProblem> {
  const found = await loadPlugin("tpl-engine", id, options);
  if ("code" in found) return found;
  const { manifest } = found;
  const label = `\`${manifest.name}@${manifest.version}\``;
  if (languages && !manifest.for.some((language) => languages.includes(language))) {
    return { code: "E003", at: "source", detail: `The template engine \`${id}\` is rendered from ${manifest.for.map((one) => `\`${one}\``).join(", ")}; this source is in ${languages.map((one) => `\`${one}\``).join(", ")}.` };
  }
  const spec = found.exported as Partial<TemplateEngineSpec> | undefined;
  if (typeof spec !== "object" || spec === null) return { code: "E003", detail: `${label}: its main module needs a default export, the template engine's spec.` };
  const cached = loaded.get(spec);
  if (cached) return cached;
  // An engine states template files (extensions, read by scan), regions a framework hands it (readRegion), or both.
  if (spec.readRegion !== undefined && typeof spec.readRegion !== "function") return { code: "E003", detail: `${label}: \`readRegion(text, path)\` must be a function.` };
  if (spec.extensions === undefined ? spec.readRegion === undefined : !Array.isArray(spec.extensions) || (!spec.extensions.length && spec.readRegion === undefined)
    || !spec.extensions.every((one) => typeof one === "string" && /^\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(one))) {
    return { code: "E003", detail: `${label}: \`extensions\` must list file extensions with the dot (\`.html\`), or the engine reads only regions (\`readRegion\`).` };
  }
  const extensions = spec.extensions ?? [];
  if (extensions.length && typeof spec.scan !== "function") return { code: "E003", detail: `${label}: \`scan(path, text)\` must be a function.` };
  if (spec.queries !== undefined && (typeof spec.queries !== "object" || spec.queries === null)) return { code: "E003", detail: `${label}: \`queries\` must give query text by host language id.` };
  if (spec.detectUse !== undefined && typeof spec.detectUse !== "function") return { code: "E003", detail: `${label}: \`detectUse\` must be a function.` };
  if (spec.defaultRoots !== undefined && !(Array.isArray(spec.defaultRoots) && spec.defaultRoots.every((one) => typeof one === "string" && /^[^/\\]+$/.test(one)))) {
    return { code: "E003", detail: `${label}: \`defaultRoots\` must list folder names (no path).` };
  }
  const queries: Record<string, string> = {};
  for (const [language, query] of Object.entries(spec.queries ?? {})) {
    if (!manifest.for.includes(language)) return { code: "E003", detail: `${label} has queries for \`${language}\`, which its \`for\` does not name.` };
    try {
      queries[language] = query instanceof URL ? readFileSync(fileURLToPath(query), "utf8") : String(query);
    } catch (error) {
      return { code: "E003", detail: `${label}: cannot read its \`${language}\` queries: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const mutable = found.found.origin === "local" || found.found.origin === "global";
  const identity = `${manifest.name}@${manifest.version}${mutable ? `#${filesHash(manifest.dir)}` : ""}`;
  const made: LoadedTemplateEngine = { id, manifest, spec: spec as TemplateEngineSpec, extensions, queries, identity };
  loaded.set(spec, made);
  return made;
}

/** A source's setup files, as `detectUse` reads them: the repository's own files, by exact name. */
export function setupFiles(files: RepoFiles): SourceSetupFiles {
  const own = (path: string) => repoPath(path) === path;
  return {
    kind: (path) => (own(path) ? files.kind(path) : null),
    directories(path) {
      if (!own(path)) return [];
      try { return readdirSync(join(files.root, path), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(); } catch { return []; }
    },
    read: (path) => (own(path) && files.kind(path) === "file" ? files.read(path)?.toString("utf8") ?? null : null),
    toml(path) {
      const text = own(path) && files.kind(path) === "file" ? files.read(path)?.toString("utf8") : undefined;
      if (text === undefined) return null;
      try { return parseToml(text); } catch { return null; }
    },
    find: (dir, endings) => (own(dir) ? files.walk(dir, endings, (path) => posix.basename(path).startsWith(".")) : []),
  };
}

/**
 * The template engines a source uses, by id: the ones its `templates` names; when it names none, each preinstalled
 * engine for one of its languages that states extensions and whose `detectUse` (when it has one) says the source uses
 * it.
 */
export async function sourceEngines(source: Source, files: RepoFiles, options: PluginLoadOptions): Promise<{ ids: string[]; written: boolean }> {
  if (source.templates) return { ids: [...source.templates], written: true };
  const ids: string[] = [];
  for (const manifest of (options.preinstalled ?? preinstalledPlugins()).filter((one) => one.kind === "tpl-engine" && one.for.some((language) => source.languages.includes(language)))) {
    for (const id of manifest.ids) {
      const engine = await loadTemplateEngine(id, source.languages, options);
      // One that states no extension reads only the regions a framework that needs it hands it: never on by itself.
      if ("code" in engine || !engine.extensions.length) continue;
      let used = true;
      try { used = engine.spec.detectUse ? engine.spec.detectUse(setupFiles(files), source.path) : true; } catch { used = false; }
      if (used && !ids.includes(id)) ids.push(id);
    }
  }
  return { ids, written: false };
}
