import { posix } from "node:path";
import { excludedBy } from "../config/files.js";
import { adapterContributors, findAdapter, loadAdapter, type LoadOptions } from "../plugins/lang.js";
import { pluginPins, CONFIG_FILE, type Config, loadConfig, type Source } from "../config/config.js";
import type { LanguageAdapter } from "../language/contract.js";
import { type LoadedFramework, loadFramework, statesEntries } from "../plugins/framework.js";
import { type LoadedAnalyzer, loadAnalyzer } from "../plugins/analyzer.js";
import { type LoadedTemplateEngine, loadTemplateEngine, sourceEngines } from "../plugins/tpl-engine.js";
import { RepoFiles } from "../config/files.js";
import { needStatus, needText, resolvePlugin, splitNeed } from "../plugins/registry.js";
import type { PluginPackage, PluginProblem } from "../plugins/manifest.js";
import { grammarMismatch } from "../plugins/versions.js";
import type { Kind } from "../plugins/kinds.js";
import { type Diagnostic, fileDiagnostic } from "../model/codes.js";
import type { ParseResult } from "../parser/ast.js";
import { parse } from "../parser/parser.js";
import { GLOSSARY_NAMES, type GlossaryKind, parseGlossary } from "../parser/glossary.js";
import { checkGlossary, type GlossaryFiles } from "./glossary.js";
import { type InheritedIntent, inheritedIntents } from "./inheritance.js";
import { sourceAdapters, type SourceAdapters } from "./source-adapters.js";

export const PAL_ROOT = "pal";
/** The name of a folder's map (the workspace map, a source root map, a package map): the one place it is written. */
export const MAP_FILE = "_map.pal";
/** The map's older name: still read as its folder's map; `pal-cli init` renames it to `MAP_FILE`. */
export const OLD_MAP_FILE = "__init__.pal";
export const WORKSPACE_MAP = `${PAL_ROOT}/${MAP_FILE}`;
/** The glossary files: the project's categories, the domains that group them, its business entities; only in `pal/`. */
export const CATEGORIES_FILE = `${PAL_ROOT}/${GLOSSARY_NAMES.categories}`;
export const DOMAINS_FILE = `${PAL_ROOT}/${GLOSSARY_NAMES.domains}`;
export const ENTITIES_FILE = `${PAL_ROOT}/${GLOSSARY_NAMES.entities}`;

/** The kind of a glossary file at its exact path; `null` for every other path, the same names deeper in `pal/` too. */
export function isGlossaryPath(path: string): GlossaryKind | null {
  return path === CATEGORIES_FILE ? "categories" : path === DOMAINS_FILE ? "domains" : path === ENTITIES_FILE ? "entities" : null;
}

/** Whether a PAL path is a map: its name is `MAP_FILE`, or the older `OLD_MAP_FILE`. */
export function isMapPath(path: string): boolean {
  const name = posix.basename(path);
  return name === MAP_FILE || name === OLD_MAP_FILE;
}

/** Whether a PAL path is the workspace map, by either name. */
export function isWorkspaceMap(path: string): boolean {
  return path === WORKSPACE_MAP || path === `${PAL_ROOT}/${OLD_MAP_FILE}`;
}

/** The map of the PAL folder `dir`: `MAP_FILE`, unless only a map of the older name exists there. */
export function mapPath(dir: string, exists: (path: string) => boolean): string {
  const path = `${dir}/${MAP_FILE}`;
  const old = `${dir}/${OLD_MAP_FILE}`;
  return !exists(path) && exists(old) ? old : path;
}

/**
 * What a PAL file is. The workspace map is also its source's root
 * map when that source's `pal` is `pal`; `source` then names it.
 */
export type Role = "workspace" | "source" | "package" | "module";

export interface WorkspaceFile {
  /** Repository-relative: `pal/backend/auth/register.pal`. */
  path: string;
  role: Role;
  /** The alias of the source whose PAL root holds the file; `null` for a multi-source workspace map, and for a file outside every PAL root. */
  source: string | null;
  /** The covered real file, repository-relative; `null` when it covers nothing. */
  covers: string | null;
  /** For a module PAL file that covers nothing (`E203`): the real file it would cover, its first module candidate; `null` otherwise. */
  expected: string | null;
  parse: ParseResult;
  /** Intents from the maps above it, workspace first. */
  inherited: InheritedIntent[];
}

export interface Workspace {
  root: string;
  /** The files it was read from: the working tree, or a commit's. */
  tree: RepoFiles;
  /** `null` when `pal.toml` is missing or invalid; `files` is then empty. */
  config: Config | null;
  /** Sorted by path. */
  files: WorkspaceFile[];
  /** Each source's adapter by alias; `null` when it cannot be loaded or the source has no directory. */
  adapters: Map<string, LanguageAdapter | null>;
  /** Each source's adapters by alias, and which one reads a file; empty when the source has no directory. */
  sourceAdapters: Map<string, SourceAdapters>;
  /** Configuration (`E0xx`), syntax (`E1xx`) and covering (`E203`) diagnostics, each with its file. */
  diagnostics: Diagnostic[];
  /** The framework pluginies each source names in `frameworks`, loaded; a source without any is absent. */
  frameworks?: Map<string, LoadedFramework[]>;
  /** The analyzer plugins each source names in `analyzers`, loaded; a source without any is absent. */
  analyzers?: Map<string, LoadedAnalyzer[]>;
  /**
   * The template engines each source uses, loaded: those its `templates` names, or, when it names none, each
   * preinstalled one for its languages that finds the source uses it; a source without any is absent.
   */
  templates?: Map<string, LoadedTemplateEngine[]>;
  /** The glossary files `pal/` holds, each read (`E210`, `E211`, then `E212`, `W202`, `W203` among `diagnostics`); absent with none. */
  glossary?: GlossaryFiles;
}

export interface WorkspaceOptions extends LoadOptions {
  /** The files to read; the working tree at `root` by default. */
  tree?: RepoFiles;
}

/**
 * Loads `pal.toml`, the adapter of every source's language, and every PAL file
 * under `pal/`, with roles, covering and inherited intents.
 */
export async function loadWorkspace(root: string, options: WorkspaceOptions = {}): Promise<Workspace> {
  const files = options.tree ?? new RepoFiles(root);
  const { config, diagnostics } = loadConfig(root, files);
  if (config === null) return { root, tree: files, config, files: [], adapters: new Map(), sourceAdapters: new Map(), diagnostics };

  // A problem of the pinned package is shown at its pin; one of how a source uses a plugin, or of a local copy, at the source.
  const problemAt = (problem: { at?: "source" }, kind: Kind, id: string, sourceAt: { line: number; col: number }) => {
    const pinned = config.positions.plugins[`${kind}/${id}`];
    const origin = resolvePlugin(kind, id, { root, pins: pluginPins(config), ...(options.home ? { home: options.home } : {}) })?.origin;
    return problem.at !== "source" && pinned && origin === "pinned" ? pinned : sourceAt;
  };
  const loaded = new Map<string, LanguageAdapter | null>();
  const adapters = new Map<string, LanguageAdapter | null>();
  const bySource = new Map<string, SourceAdapters>();
  const pins = pluginPins(config).lang;
  for (const [index, source] of config.sources.entries()) {
    for (const language of source.languages) {
      if (loaded.has(language) || findAdapter(language, pins, root) === null) continue;
      const result = await loadAdapter(language, pins, { ...options, root, frameworkPins: pluginPins(config).framework });
      if ("code" in result) {
        const at = problemAt(result, "lang", language, config.positions.languages[index]!);
        diagnostics.push(fileDiagnostic(result.code, CONFIG_FILE, at.line, at.col, result.detail));
      }
      loaded.set(language, "code" in result ? null : result);
    }
    const present = files.kind(source.path) === "dir";
    adapters.set(source.alias, present ? (loaded.get(source.language) ?? null) : null);
    bySource.set(source.alias, sourceAdapters(source, (language) => present ? (loaded.get(language) ?? null) : null));
  }
  const frameworks = new Map<string, LoadedFramework[]>();
  for (const [index, source] of config.sources.entries()) {
    if (!source.frameworks?.length) continue;
    const list: LoadedFramework[] = [];
    for (const id of source.frameworks) {
      const result = await loadFramework(id, source.languages, { ...options, root, pins: pluginPins(config) });
      if ("code" in result) {
        const at = problemAt(result, "framework", id, config.positions.frameworks?.[source.alias] ?? config.positions.languages[index]!);
        diagnostics.push(fileDiagnostic(result.code, CONFIG_FILE, at.line, at.col, result.detail));
        continue;
      }
      list.push(result);
      // A plugin that only reads components is on for the source without the line, and states no entries for it to give.
      if (!statesEntries(result) && (result.components.length || result.nativeComponents.length)) {
        const at = config.positions.frameworks?.[source.alias] ?? config.positions.languages[index]!;
        diagnostics.push(fileDiagnostic("W003", CONFIG_FILE, at.line, at.col,
          `\`${result.manifest.name}@${result.manifest.version}\` (framework/${id}) reads the source's components without being named in \`frameworks\`.`));
      }
    }
    frameworks.set(source.alias, list);
  }
  const analyzers = new Map<string, LoadedAnalyzer[]>();
  for (const [index, source] of config.sources.entries()) {
    if (!source.analyzers?.length) continue;
    const list: LoadedAnalyzer[] = [];
    for (const id of source.analyzers) {
      const result = await loadAnalyzer(id, source.languages, { ...options, root, pins: pluginPins(config) });
      if ("code" in result) {
        const at = problemAt(result, "analyzer", id, config.positions.analyzers?.[source.alias] ?? config.positions.languages[index]!);
        diagnostics.push(fileDiagnostic(result.code, CONFIG_FILE, at.line, at.col, result.detail));
      } else list.push(result);
    }
    analyzers.set(source.alias, list);
  }
  const templates = new Map<string, LoadedTemplateEngine[]>();
  for (const [index, source] of config.sources.entries()) {
    if (files.kind(source.path) !== "dir") continue;
    const context = { ...options, root, pins: pluginPins(config) };
    const { ids, written } = await sourceEngines(source, files, context);
    const list: LoadedTemplateEngine[] = [];
    for (const id of ids) {
      const result = await loadTemplateEngine(id, source.languages, context);
      if ("code" in result) {
        // One the source names is said at its line; a preinstalled one the source did not name is left out quietly.
        if (!written) continue;
        const at = problemAt(result, "tpl-engine", id, config.positions.templates?.[source.alias] ?? config.positions.languages[index]!);
        diagnostics.push(fileDiagnostic(result.code, CONFIG_FILE, at.line, at.col, result.detail));
      } else if (result.extensions.length) list.push(result);
      // One that states no extension is not walked as template files: it reads the regions a framework hands it.
    }
    if (list.length) templates.set(source.alias, list);
  }
  // The plugins a plugin the source uses needs: each one there is on for the source as if the source named it (a
  // framework, analyzer or template engine); one that is not is said once per plugin (W004), which works without it.
  const needsSaid = new Set<string>();
  for (const [index, source] of config.sources.entries()) {
    if (files.kind(source.path) !== "dir") continue;
    const context = { ...options, root, pins: pluginPins(config) };
    const languagesAt = config.positions.languages[index]!;
    type Dependant = { kind: Kind; id: string; manifest: PluginPackage; at: { line: number; col: number } };
    const dependants: Dependant[] = [];
    for (const language of source.languages) {
      const manifest = resolvePlugin("lang", language, context)?.manifest;
      if (manifest && !("code" in manifest)) dependants.push({ kind: "lang", id: language, manifest, at: languagesAt });
      const adapter = loaded.get(language);
      for (const one of adapter ? adapterContributors(adapter) : []) dependants.push({ kind: "framework", id: one.id, manifest: one.manifest, at: languagesAt });
    }
    for (const one of frameworks.get(source.alias) ?? []) dependants.push({ kind: "framework", id: one.id, manifest: one.manifest, at: config.positions.frameworks?.[source.alias] ?? languagesAt });
    for (const one of analyzers.get(source.alias) ?? []) dependants.push({ kind: "analyzer", id: one.id, manifest: one.manifest, at: config.positions.analyzers?.[source.alias] ?? languagesAt });
    for (const one of templates.get(source.alias) ?? []) dependants.push({ kind: "tpl-engine", id: one.id, manifest: one.manifest, at: config.positions.templates?.[source.alias] ?? languagesAt });
    const seen = new Set(dependants.map((one) => `${one.kind}/${one.id}`));
    for (let at = 0; at < dependants.length; at++) {
      const dependant = dependants[at]!;
      for (const need of dependant.manifest.needs ?? []) {
        const { kind, id } = splitNeed(need);
        const status = needStatus(need, context);
        let problem = needText(status);
        let manifest: PluginPackage | null = null;
        if (problem === null) {
          // Used for the source the way its own line would use it; the same plugin reached twice is one.
          const use = async <T extends { id: string; manifest: PluginPackage }>(lists: Map<string, T[]>, load: () => Promise<T | PluginProblem>, listed: (one: T) => boolean = () => true) => {
            const list = lists.get(source.alias) ?? [];
            const known = list.find((one) => one.id === id);
            if (known) return known.manifest;
            const result = await load();
            if ("code" in result) { problem = `needs ${need}, which cannot be used for this source: ${result.detail}`; return null; }
            if (listed(result)) lists.set(source.alias, [...list, result]);
            return result.manifest;
          };
          if (kind === "framework") manifest = await use(frameworks, () => loadFramework(id, source.languages, context));
          else if (kind === "analyzer") manifest = await use(analyzers, () => loadAnalyzer(id, source.languages, context));
          // A template engine that states no extension is not walked: the plugin that needs it hands it regions.
          else if (kind === "tpl-engine") manifest = await use(templates, () => loadTemplateEngine(id, source.languages, context), (engine) => engine.extensions.length > 0);
          else if (status.found?.manifest && !("code" in status.found.manifest)) manifest = status.found.manifest;
        }
        if (problem !== null && !needsSaid.has(`${dependant.kind}/${dependant.id} ${need}`)) {
          needsSaid.add(`${dependant.kind}/${dependant.id} ${need}`);
          diagnostics.push(fileDiagnostic("W004", CONFIG_FILE, dependant.at.line, dependant.at.col,
            `\`${dependant.manifest.name}@${dependant.manifest.version}\` (${dependant.kind}/${dependant.id}) ${problem}`));
        }
        if (manifest !== null && !seen.has(need)) {
          seen.add(need);
          dependants.push({ kind, id, manifest, at: dependant.at });
        }
      }
    }
  }
  // A plugin whose queries name the grammar they were written for, beside a language plugin that names the grammar it
  // parses with: outside the range, said once per plugin and language (a warning: the queries may still work).
  const grammarsSaid = new Set<string>();
  const langManifests = new Map<string, PluginPackage | PluginProblem | null>();
  for (const [index, source] of config.sources.entries()) {
    const users: { kind: Kind; id: string; manifest: PluginPackage; at: { line: number; col: number } | undefined }[] = [
      ...(frameworks.get(source.alias) ?? []).map(({ id, manifest }) => ({ kind: "framework" as const, id, manifest, at: config.positions.frameworks?.[source.alias] })),
      ...(analyzers.get(source.alias) ?? []).map(({ id, manifest }) => ({ kind: "analyzer" as const, id, manifest, at: config.positions.analyzers?.[source.alias] })),
      ...(templates.get(source.alias) ?? []).map(({ id, manifest }) => ({ kind: "tpl-engine" as const, id, manifest, at: config.positions.templates?.[source.alias] })),
    ];
    for (const user of users) {
      for (const language of source.languages) {
        const wanted = user.manifest.grammars?.[language];
        const key = `${user.kind}/${user.id} ${language}`;
        if (wanted === undefined || grammarsSaid.has(key)) continue;
        if (!langManifests.has(language)) langManifests.set(language, resolvePlugin("lang", language, { root, pins: pluginPins(config), ...(options.home ? { home: options.home } : {}) })?.manifest ?? null);
        const lang = langManifests.get(language);
        if (!lang || "code" in lang || lang.grammar === undefined) continue;
        const mismatch = grammarMismatch(wanted, lang.grammar);
        if (!mismatch) continue;
        grammarsSaid.add(key);
        const at = user.at ?? config.positions.languages[index]!;
        diagnostics.push(fileDiagnostic("W002", CONFIG_FILE, at.line, at.col,
          `\`${user.manifest.name}@${user.manifest.version}\` (${user.kind}/${user.id}) wrote its ${language} queries for \`${wanted}\`; \`${lang.name}@${lang.version}\` (lang/${language}) parses with \`${lang.grammar}\`. The queries may still work; both are named by pal-cli plugin show ${user.kind} ${user.id}.`));
      }
    }
  }

  const walked = files.walk(PAL_ROOT, ".pal");
  files.prefetch(walked);
  // The glossary files are read by their own grammar, never as a code file's PAL: no role, no covering, no map.
  const glossary: GlossaryFiles = {};
  for (const path of walked) {
    const kind = isGlossaryPath(path);
    if (kind === null) continue;
    const read = parseGlossary(files.read(path)?.toString("utf8") ?? "", kind);
    for (const found of read.diagnostics) diagnostics.push({ ...found, file: path });
    glossary[kind] = { path, file: read.file };
  }
  diagnostics.push(...checkGlossary(glossary));
  const palPaths = walked.filter((path) => isGlossaryPath(path) === null);
  // Both names of a map in one folder: which one is the map is not PAL's to guess.
  const present = new Set(palPaths);
  for (const path of palPaths) {
    if (posix.basename(path) !== OLD_MAP_FILE || !present.has(`${posix.dirname(path)}/${MAP_FILE}`)) continue;
    const both = `\`${posix.dirname(path)}/${MAP_FILE}\` and \`${path}\``;
    diagnostics.push(fileDiagnostic("E007", path, 1, 1, `${both} are both maps of \`${posix.dirname(path)}\`: move the older one's lines into ${MAP_FILE} and delete it.`));
  }
  const located = palPaths.map((path) => {
    const result = parse(files.read(path)?.toString("utf8") ?? "");
    for (const found of result.diagnostics) diagnostics.push({ ...found, file: path });
    return { path, parse: result, ...place(path, config.sources) };
  });

  const workspaceFiles: WorkspaceFile[] = located.map((file) => {
    const source = config.sources.find((candidate) => candidate.alias === file.source) ?? null;
    const covering = cover(file, source, source ? (bySource.get(source.alias) ?? null) : null, config.sources.length, files);
    // A glossary file's name deeper in pal/ is a code file's PAL; when it covers none, it may have been meant as one.
    const glossaryName = Object.values(GLOSSARY_NAMES).includes(posix.basename(file.path));
    const meant = !covering.ambiguous && glossaryName ? ` Glossary files live only in \`${PAL_ROOT}/\`: \`${PAL_ROOT}/${posix.basename(file.path)}\`.` : "";
    if (covering.problem !== null) diagnostics.push(fileDiagnostic(covering.ambiguous ? "E208" : "E203", file.path, 1, 1, `${covering.problem}${meant}`));
    return { path: file.path, role: file.role, source: file.source, covers: covering.covers, expected: covering.expected ?? null, parse: file.parse, inherited: [] };
  });
  for (const file of workspaceFiles) file.inherited = inheritedIntents(file, workspaceFiles, config.sources);
  return { root, tree: files, config, files: workspaceFiles, adapters, sourceAdapters: bySource, diagnostics, ...(frameworks.size ? { frameworks } : {}), ...(analyzers.size ? { analyzers } : {}), ...(templates.size ? { templates } : {}),
    ...(Object.keys(glossary).length ? { glossary } : {}) };
}

/** The role of a PAL file and the source whose PAL root holds it. */
function place(path: string, sources: readonly Source[]): { role: Role; source: string | null; within: string } {
  const owner = sources.find((source) => path.startsWith(`${source.pal}/`)) ?? null;
  if (isWorkspaceMap(path)) return { role: "workspace", source: owner?.pal === PAL_ROOT ? owner.alias : null, within: "" };
  const base = owner ? owner.pal : posix.dirname(path).split("/").slice(0, 2).join("/");
  const within = path.slice(base.length + 1);
  if (owner && isMapPath(within) && !within.includes("/")) return { role: "source", source: owner.alias, within };
  return { role: isMapPath(path) ? "package" : "module", source: owner?.alias ?? null, within };
}

function cover(
  file: { path: string; role: Role; source: string | null; within: string },
  source: Source | null,
  adapters: SourceAdapters | null,
  sourceCount: number,
  files: RepoFiles,
): { covers: string | null; problem: string | null; expected?: string | undefined; ambiguous?: boolean } {
  if (file.role === "workspace" && (source === null || sourceCount > 1)) return { covers: null, problem: null };
  if (source === null) {
    const root = file.path.split("/").slice(0, 2).join("/");
    return { covers: null, problem: `No source in \`pal.toml\` has the PAL root \`${root}\`; a PAL file covers code only inside its source's PAL root.` };
  }
  if (file.role === "workspace" || file.role === "source") {
    const bootstrap = source.bootstrap !== null && files.kind(source.bootstrap) === "file" ? source.bootstrap : null;
    return { covers: bootstrap, problem: null };
  }
  if (adapters === null || !adapters.all.length) return { covers: null, problem: null };
  const real = (candidate: string) => (source.path === "." ? candidate : `${source.path}/${candidate}`);
  const excluded = (path: string) => source.exclude.some((glob) => excludedBy(path, glob));
  if (file.role === "package") {
    const dir = posix.dirname(file.within);
    const candidates = adapters.all.flatMap((adapter) => adapter.moduleCandidates(dir)).filter((candidate) => candidate.startsWith(`${dir}/`)).map(real);
    return { covers: candidates.find((path) => !excluded(path) && files.kind(path) === "file") ?? null, problem: null };
  }
  const stem = file.within.slice(0, -".pal".length);
  // An exact mirror (`main.py.pal`) names its file, and so its language; a bare stem asks each language.
  const exact = adapters.forPath(stem);
  const qualified = exact !== null;
  const adapter = exact ?? adapters.all[0]!;
  const candidates = (qualified ? [stem] : adapters.all.flatMap((one) => one.moduleCandidates(stem))).map(real);
  const available = candidates.filter((path) => !excluded(path) && files.kind(path) === "file" && !files.isIgnoredFile(path));
  const siblings = qualified ? [] : available.filter((path) => path.slice(0, -posix.extname(path).length) === real(stem));
  if (siblings.length > 1) {
    const mirrors = siblings.map((path) => `\`${file.path.slice(0, -".pal".length)}${posix.extname(path)}.pal\``);
    return { covers: null, ambiguous: true, problem: `This map could cover ${siblings.map((path) => `\`${path}\``).join(", ")}. Rename it to the intended exact mirror: ${mirrors.join(" or ")}.` };
  }
  const covers = available[0] ?? null;
  if (covers !== null) return { covers, problem: null };
  const excludedOnes = candidates.filter((path) => excluded(path) && files.kind(path) === "file");
  const ignored = candidates.find((path) => files.kind(path) === "file" && files.isIgnoredFile(path));
  const detail = excludedOnes.length > 0 ? ` \`${excludedOnes[0]}\` exists but is excluded by \`exclude\`.`
    : ignored ? ` \`${ignored}\` exists but is ignored by \`.gitignore\`.` : "";
  const preferred = adapter.sourceSetup?.preferredExtension;
  return {
    covers: null,
    expected: (preferred && candidates.find((path) => path === real(stem + preferred))) || candidates[0],
    problem: `None of ${candidates.map((path) => `\`${path}\``).join(", ")} exists.${detail} Create the file, or move the PAL file to the mirrored path of the real file (module_missing).`,
  };
}
