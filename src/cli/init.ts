/**
 * `pal-cli init [--yes] [--source <alias>=<path>:<language>]…`:
 * `pal.toml` from the detected sources, the PAL map templates, `.pal/` in
 * `.gitignore`, and the `AGENTS.md` section.
 * Explicit sources can also extend an existing config.
 */
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { excludedBy } from "../config/files.js";
import { basename, dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parse as parseToml, TomlError } from "smol-toml";
import { findAdapter, loadAdapter, preinstalled } from "../plugins/lang.js";
import { isTrusted, listPlugins, type PluginContext, type PluginPin, resolvePlugin, splitNeed } from "../plugins/registry.js";
import { loadFramework, statesEntries } from "../plugins/framework.js";
import { pluginPins, CONFIG_FILE, type Config, loadConfig, parseConfig, type Source } from "../config/config.js";
import { migrateConfig } from "../config/edit.js";
import { RepoFiles, repoPath } from "../config/files.js";
import { globRoot, isTest } from "../engine/catalog.js";
import { rootManifestName } from "../engine/containers.js";
import type { LanguageAdapter, SourceSetupFiles } from "../language/contract.js";
import { UNOWNED_NON_CODE_EXTENSIONS } from "@pal-lang/sdk/lang";
import type { Diagnostic } from "../model/codes.js";
import { mapPath, MAP_FILE, OLD_MAP_FILE, PAL_ROOT } from "../engine/workspace.js";
import { type MapMigration, type MapRename, oldMaps, renameMaps } from "../workflows/map-names.js";
import { columns, type CommandResult, diagnosticLine, stopped } from "./output.js";

export type InitAction = "created" | "updated" | "appended" | "replaced" | "kept" | "unchanged" | "renamed";

export interface InitFile {
  path: string;
  action: InitAction;
}

/** A `[[sources]]` table `init` proposes. */
export interface ProposedSource {
  alias: string;
  pal: string;
  path: string;
  language: string;
  /** Further languages whose code shares the source's directory; written as `languages`. */
  others?: string[];
  bootstrap: string | null;
  tests: string[];
}

export interface InitOptions {
  root: string;
  yes: boolean;
  instructionFile?: string;
  /** `--source <alias>=<path>:<language>`, replacing detection. */
  sources: readonly string[];
  /** Asks the user to confirm the detected sources; absent without a terminal. */
  confirm?: (question: string) => Promise<boolean>;
}

interface TestDiscovery {
  source: string;
  suggested_tests: string[];
  sample: string;
}

export const WORKSPACE_MAP = `# Add one line per cross-stack intent, for example:
# !! [api_envelope] every API response body is {data, error, trace_id}
`;

export const SOURCE_ROOT_MAP = `# Add stack-wide intents and root flows, for example:
# !! [use_<framework>] <framework> serves <what>
...
`;

const SECTION = /<!-- pal:begin -->[\s\S]*?<!-- pal:end -->/;
const PACKAGE = fileURLToPath(new URL("../../../", import.meta.url));
const TEMPLATE = join(PACKAGE, "templates", "AGENTS.template.md");

/**
 * PAL's own folder, plus the folders every installed adapter declares its ecosystem's tools fill (`ignoredDirectories`:
 * `.venv`, `node_modules`) and its build output (`outputDirectories`: `dist`, `build`), skipped only here, when init
 * looks for sources.
 */
const SKIPPED = new Set(["pal", ...preinstalled().flatMap(({ declaration }) => [...declaration.ignoredDirectories ?? [], ...declaration.outputDirectories ?? []])]);
/**
 * The files every installed adapter declares its ecosystem's tools write (`generatedFiles`: `x.min.js`, `a.d.ts`,
 * `b.snap`), matched on the lower-cased base name.
 */
const GENERATED = preinstalled().flatMap(({ declaration }) => (declaration.generatedFiles ?? []).map((pattern) => new RegExp(pattern, "u")));
const MAX_DEPTH = 3;

export async function init(options: InitOptions): Promise<CommandResult> {
  const { root } = options;
  const files = new RepoFiles(root);
  const configPath = join(root, CONFIG_FILE);
  const onDisk = files.kind(CONFIG_FILE) === "file" ? files.read(CONFIG_FILE)?.toString("utf8") ?? null : null;
  if (onDisk === null && existsSync(configPath)) return stopped("init", [`init: cannot read ${CONFIG_FILE}.`]);
  // A pal.toml an older pal-cli wrote is rewritten to today's keys, every other line kept.
  const before = onDisk === null ? null : migrateConfig(onDisk);
  const existing = before === null ? null : parseConfig(before, files);
  if (existing?.config === null) return stopped("init", [], existing.diagnostics);
  // Maps under their older name: both names in one folder stop init before it writes anything.
  const older = oldMaps(root);
  if (older.both.length) {
    return stopped("init", [`init: ${older.both.map(([map, old]) => `${map} and ${old}`).join(", ")} are both maps of one folder. Keep ${MAP_FILE}: move the older file's lines into it and delete the older file, then run init again.`]);
  }
  const pins = pluginPins(existing?.config).lang;
  // Framework plugins pinned for the project may read component files of a language: its code files then include them.
  const frameworkPins = pluginPins(existing?.config).framework;
  const setupFiles = sourceSetupFiles(files);
  const given = await Promise.all(options.sources.map((spec) => parseSource(root, setupFiles, spec, pins, frameworkPins)));
  const problems = given.flatMap((item) => ("problem" in item ? [item.problem] : []));
  if (problems.length) return stopped("init", problems);
  const explicit = given.length > 0;
  const detection = explicit ? { sources: given as ProposedSource[], skipped: [] } : await detect(files, setupFiles, pins, frameworkPins);
  const configured = existing?.config?.sources ?? [];
  const requested = explicit || before === null ? detection.sources : [];
  const additions: ProposedSource[] = [];
  for (const source of requested) {
    const same = configured.find(({ alias }) => alias === source.alias) ?? additions.find(({ alias }) => alias === source.alias);
    if (same === undefined) additions.push(source);
    else if (same.path !== source.path || same.language !== source.language) {
      return stopped("init", [`init: @${source.alias} already refers to ${same.path} (${same.language}); requested ${source.path} (${source.language}).`]);
    }
  }

  // The project's name: the root manifest's, as the source languages' plugins read manifests, else the folder's.
  const specs = (await Promise.all([...new Set(additions.map(({ language }) => language))].map((id) => loadAdapter(id, pins, { root, installedOnly: true, frameworkPins }))))
    .flatMap((adapter) => ("code" in adapter ? [] : adapter.manifests ?? []));
  const projectName = rootManifestName((path) => (files.kind(path) === "file" ? files.read(path)?.toString("utf8") ?? null : null), specs) ?? basename(root);
  let next = before === null ? configText(projectName, additions)
    : additions.length ? appendSources(before, additions) : before;
  const previousInstruction = existing?.config?.instructionFile;
  if (options.instructionFile !== undefined && options.instructionFile !== previousInstruction) {
    if (previousInstruction !== undefined || Object.hasOwn(parseToml(next), "instructions")) {
      return stopped("init", ["Change [instructions].file in pal.toml before refreshing the instruction block."]);
    }
    next = `${next.trimEnd()}\n\n[instructions]\nfile = ${JSON.stringify(options.instructionFile)}\n`;
  }
  const validated = parseConfig(next, files);
  const config = validated.config;
  if (config === null) {
    const problems = additions.length && configured.some(({ pal }) => pal === "pal")
      ? ["init: adding a second source requires moving the existing source's PAL files to pal/<alias> and updating its pal path first."]
      : [];
    return stopped("init", problems, validated.diagnostics);
  }
  const instructionFile = config.instructionFile ?? "AGENTS.md";
  try { instructionDestination(root, instructionFile); }
  catch (error) { return stopped("init", [String(error)]); }
  if (before === null && !options.yes && !explicit) {
    const proposal = additions.length ? `init: pal.toml would hold these sources:\n\n${indent(next)}\n`
      : "init: set up a PAL workspace with no sources.\n";
    if (!options.confirm) return stopped("init", [`${proposal}Nothing written: write these with --yes, or write your own sources at once with --source <alias>=<path>:<language>.`]);
    if (!(await options.confirm(`${proposal}Write PAL setup files? [Y/n] `))) return stopped("init", ["init: nothing written."]);
  }

  const testDiscovery = await testLayoutChanges(files, setupFiles, configured, detection.sources, pins, frameworkPins);

  const written: InitFile[] = [];
  const singleMap = config.sources.some((source) => source.pal === "pal");
  // A map under its older name is kept (the rename below, with --yes, moves it); a missing one is written as _map.pal.
  const exists = (path: string) => existsSync(join(root, path));
  const maps = (): InitFile[] => [
    writeOnce(root, mapPath(PAL_ROOT, exists), singleMap ? SOURCE_ROOT_MAP : WORKSPACE_MAP),
    ...config.sources.filter(({ pal }) => pal !== PAL_ROOT).map(({ pal }) => writeOnce(root, mapPath(pal, exists), SOURCE_ROOT_MAP)),
  ];
  try {
    const mapFiles = next === onDisk ? maps() : saveConfig(onDisk === null ? configPath : realpathSync(configPath), onDisk, next, maps);
    written.push({ path: CONFIG_FILE, action: onDisk === null ? "created" : next === onDisk ? "kept" : "updated" }, ...mapFiles);
    written.push(gitignore(root), agents(root, instructionFile));
  } catch (error) {
    return stopped("init", [`init: ${error instanceof Error ? error.message : String(error)}`]);
  }
  // Maps under their older name, renamed with --yes (with what PAL wrote naming them); otherwise listed.
  let migration: MapMigration | null = null;
  if (options.yes && older.renames.length) {
    try { migration = await renameMaps(root, older.renames); }
    catch (error) { return stopped("init", [`init: the maps keep their older name ${OLD_MAP_FILE}: ${error instanceof Error ? error.message : String(error)}`]); }
    for (const file of written) {
      const renamed = migration.renamed.find(({ from }) => from === file.path);
      if (renamed) Object.assign(file, { path: renamed.to, action: "renamed" });
    }
  }
  const differences = explicit ? [] : configDifferences(config.sources, detection.sources);
  const suggested = await suggestedFrameworks(root, config, setupFiles);
  const errors = loadConfig(root).diagnostics;
  const sources = config.sources.map(({ alias, pal, path, language, bootstrap, tests }) => ({ alias, pal, path, language, bootstrap, tests }));
  const legacy = files.kind(".adf-docs") === "dir";
  const mapNames = migration ? { renamed: migration.renamed, rewritten: migration.rewritten } : older.renames.length ? { to_rename: older.renames } : null;
  const fields = { files: written, sources, skipped: detection.skipped, differences, ...(mapNames ? { older_maps: mapNames } : {}), ...(testDiscovery.length ? { test_discovery: testDiscovery } : {}), ...(suggested.length ? { suggested_frameworks: suggested } : {}), ...(legacy ? { legacy_sdp: "Existing .adf-docs left in place: PAL does not use or change it (its own guidance is pal-cli sdp). Nothing to do." } : {}) };
  return {
    command: "init",
    base: null,
    fields,
    errors,
    warnings: [],
    text: initText(written, sources, detection.skipped, differences, testDiscovery, suggested, migration ?? older.renames) + (legacy ? `\n${fields.legacy_sdp}\n` : ""),
    stderr: errors.map(diagnosticLine),
    exitCode: errors.length ? 2 : 0,
  };
}

/** `<alias>=<path>:<language>`, with its tests and bootstrap found like a detected source's. */
async function parseSource(root: string, files: SourceSetupFiles, spec: string, pins: Readonly<Record<string, PluginPin>>, frameworkPins: Readonly<Record<string, PluginPin>> = {}): Promise<ProposedSource | { problem: string }> {
  const match = /^([^=]+)=(.+):([^:]+)$/.exec(spec);
  if (!match) return { problem: `--source ${spec}: write <alias>=<path>:<language>, such as backend=backend/app:<id> with an installed lang plugin's id; the ids: pal-cli plugin list --kind lang` };
  const [, alias, rawPath, language] = match as unknown as [string, string, string, string];
  const path = repoPath(rawPath);
  if (!/^[a-z][a-z0-9_]*$/.test(alias)) return { problem: `--source ${spec}: the alias \`${alias}\` must be lower snake_case, starting with a letter.` };
  if (path === null || files.kind(path) !== "dir") return { problem: `--source ${spec}: \`${rawPath}\` is not a directory of the repository.` };
  if (findAdapter(language, pins, root) === null) return { problem: `--source ${spec}: no lang plugin for \`${language}\`; see pal-cli plugin list or add one with pal-cli plugin add lang <${language} or its folder> once ${"pal.toml"} exists (pal-cli init --yes writes it), then run init again.` };
  const adapter = await loadAdapter(language, pins, { root, installedOnly: true, frameworkPins });
  if ("code" in adapter) return proposed(files, alias, path, language);
  return proposed(files, alias, path, language, adapter, projectDir(files, path, adapter));
}

/**
 * The project directory of a given source: the nearest directory at or above
 * it with one of the adapter's project files (`pyproject.toml`,
 * `package.json`, …), whose test configuration and tests directory apply.
 * Without one the adapter's defaults decide.
 */
function projectDir(files: SourceSetupFiles, path: string, adapter: LanguageAdapter): string | undefined {
  const markers = adapter.sourceSetup?.projectFiles ?? [];
  for (let dir = path; ; dir = posix.dirname(dir)) {
    if (markers.some((name) => files.kind(dir === "." ? name : `${dir}/${name}`) === "file")) return dir;
    if (dir === ".") return undefined;
  }
}

/** Discover projects using the setup rules of bundled and locally installed pinned adapters; an outer project around inner ones is narrowed to its own code, else skipped. */
async function detect(files: RepoFiles, setupFiles: SourceSetupFiles, pins: Readonly<Record<string, PluginPin>>, frameworkPins: Readonly<Record<string, PluginPin>> = {}): Promise<{ sources: ProposedSource[]; skipped: string[] }> {
  // A language plugin copied into the project (.pal/plugins/lang/<id>) is proposed like a pinned one.
  const local = (() => { try { return readdirSync(join(files.root, ".pal", "plugins", "lang"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { return []; } })();
  const ids = new Set([...preinstalled().flatMap(({ declaration }) => declaration.languages), ...Object.keys(pins), ...local]);
  const adapters = await Promise.all([...ids].map((id) => loadAdapter(id, pins, { root: files.root, installedOnly: true, frameworkPins })));
  const byMarker = new Map<string, LanguageAdapter[]>();
  for (const adapter of adapters) {
    if ("code" in adapter) continue;
    for (const marker of adapter.sourceSetup?.projectFiles ?? []) {
      if (repoPath(marker) !== marker || marker === "." || posix.basename(marker) !== marker) continue;
      const matches = byMarker.get(marker) ?? [];
      if (!matches.includes(adapter)) matches.push(adapter);
      byMarker.set(marker, matches);
    }
  }
  if (byMarker.size === 0) return { sources: [], skipped: [] };
  const skip = (path: string) => path.split("/").length > MAX_DEPTH || posix.basename(path).startsWith(".") || SKIPPED.has(posix.basename(path));
  const byDir = new Map<string, Set<LanguageAdapter>>();
  for (const path of files.walk(".", [...byMarker.keys()], skip)) {
    const matches = byMarker.get(posix.basename(path));
    if (!matches) continue;
    const dir = posix.dirname(path);
    const found = byDir.get(dir) ?? new Set<LanguageAdapter>();
    for (const adapter of matches) found.add(adapter);
    byDir.set(dir, found);
  }
  const withCode: { dir: string; path: string; adapter: LanguageAdapter; name?: string }[] = [];
  for (const [dir, candidates] of [...byDir].sort(([a], [b]) => a.localeCompare(b))) {
    for (const adapter of adapters) {
      if ("code" in adapter || !candidates.has(adapter)) continue;
      const setup = adapter.sourceSetup;
      const path = setup?.detect ? setup.detect(setupFiles, dir) : dir;
      if (path === null || repoPath(path) !== path || (dir !== "." && path !== dir && !path.startsWith(dir + "/"))) continue;
      if (files.walk(path, adapter.fileExtensions, skip).length) withCode.push({ dir, path, adapter });
    }
  }
  const kept: typeof withCode = [];
  const skipped: string[] = [];
  for (const candidate of [...withCode].sort((a, b) => depth(b.path) - depth(a.path))) {
    const inner = kept.find((other) => overlaps(other.path, candidate.path));
    const narrowed = inner && narrow(files, { path: candidate.path, extensions: candidate.adapter.fileExtensions }, kept);
    if (narrowed) kept.push({ ...candidate, path: narrowed, name: posix.basename(narrowed) });
    // Another language in the very folder of a proposed source (PHP files at the root a TypeScript source reads):
    // nothing is "outside" it; the line below on languages the source does not read says what to add.
    else if (inner && kept.some((other) => other.path === candidate.path)) continue;
    else if (inner) {
      // Name the code meant: the files outside every proposed source (scripts/, hooks/), so the reader can judge it.
      // Test files the proposed sources' test globs read are not lost: leave them out of the sample.
      const testGlobs = kept.flatMap((other) => proposed(setupFiles, "x", other.path, other.adapter.languageId, other.adapter, other.dir).tests);
      const own = files.walk(candidate.path, candidate.adapter.fileExtensions, (path) => skip(path) || kept.some((other) => path === other.path || path.startsWith(`${other.path}/`)))
        .filter((path) => !testGlobs.some((glob) => posix.matchesGlob(path, glob)));
      if (!own.length && testGlobs.length) continue;
      const sample = own.length ? ` (${own.slice(0, 3).join(", ")}${own.length > 3 ? `, … ${own.length - 3} more` : ""} outside it)` : "";
      // Name every source it holds (a root with backend/app and frontend in it), not the first one found.
      const held = kept.filter((other) => overlaps(other.path, candidate.path)).map((other) => other.path).sort();
      skipped.push(`${candidate.adapter.languageId} code at ${candidate.path}${sample} holds the proposed ${held.length === 1 ? "source" : "sources"} ${held.join(", ")}: the files outside them are not mapped; to map them, give them with --source <alias>=<path>:<language>${(() => {
        // Another language inside (a PHP app around its TypeScript front end): one source can read both.
        const languages = [...new Set([candidate.adapter.languageId, ...kept.filter((other) => overlaps(other.path, candidate.path)).map((other) => other.adapter.languageId)])];
        return languages.length > 1 ? `, or make ${candidate.path} one source in their place, with languages = [${languages.map((id) => `"${id}"`).join(", ")}]` : "";
      })()}`);
    }
    else kept.push(candidate);
  }
  kept.sort((a, b) => a.path.localeCompare(b.path));
  // Code no installed language plugin reads (a PHP backend beside a TypeScript frontend): said, so its rules are not
  // silently left out. File formats that hold no code are not counted.
  const claimed = new Set(adapters.flatMap((adapter) => "code" in adapter ? [] : adapter.fileExtensions));
  // Formats that hold no code: any ecosystem's, each installed plugin's own (`nonCodeExtensions`), and those of
  // ecosystems no bundled plugin owns (the contract's default list).
  const notCode = new Set([...NOT_CODE, ...UNOWNED_NON_CODE_EXTENSIONS, ...adapters.flatMap((adapter) => "code" in adapter ? [] : adapter.nonCodeExtensions ?? [])]);
  const byExtension = new Map<string, string[]>();
  for (const path of files.walk(".", [""], skip)) {
    const name = posix.basename(path);
    const dot = name.lastIndexOf(".");
    if (dot <= 0) continue;
    const extension = name.slice(dot).toLowerCase();
    if (claimed.has(extension) || notCode.has(extension) || GENERATED.some((pattern) => pattern.test(name.toLowerCase()))) continue;
    byExtension.set(extension, [...byExtension.get(extension) ?? [], path]);
  }
  for (const [extension, paths] of [...byExtension].filter(([, paths]) => paths.length >= 20).sort((a, b) => b[1].length - a[1].length).slice(0, 3)) {
    skipped.push(`${paths.length} ${extension} files (${paths.slice(0, 2).join(", ")}, …): no installed language plugin reads them, so their intents cannot be mapped; pal-cli plugin list shows what is installed; a plugin you have as a folder or package: pal-cli plugin add lang <folder or package>, then init again (pal-cli docs setup/plugins)`);
  }
  const aliases = new Set<string>();
  const sources = kept.map((candidate) => {
    const language = candidate.adapter.languageId;
    const name = aliasOf(candidate.name ?? (candidate.dir === "." ? basename(files.root) : posix.basename(candidate.dir)), aliasOf(language, "source"));
    let alias = name;
    for (let n = 2; aliases.has(alias); n++) alias = `${alias}_${n}`;
    aliases.add(alias);
    const source = proposed(setupFiles, alias, candidate.path, language, candidate.adapter, candidate.dir);
    // Code of other languages in the same directory, outside every other proposed source: one source, several languages.
    const elsewhere = kept.filter((other) => other !== candidate && other.path !== candidate.path).map(({ path }) => path);
    const own = (path: string) => skip(path) || elsewhere.some((other) => path === other || path.startsWith(`${other}/`));
    const claimed = new Set(candidate.adapter.fileExtensions);
    const others: string[] = [];
    for (const adapter of adapters) {
      if ("code" in adapter || adapter === candidate.adapter || kept.some((other) => other.path === candidate.path && other.adapter === adapter)) continue;
      const fresh = adapter.fileExtensions.filter((extension) => !claimed.has(extension));
      // Adapters that read the same files (two ids of one grammar) count once: the one whose preferred extension is present.
      const preferred = adapter.sourceSetup?.preferredExtension;
      if (!fresh.length || (preferred && !files.walk(candidate.path, [preferred], own).length)) continue;
      if (!files.walk(candidate.path, fresh, own).length) continue;
      for (const extension of adapter.fileExtensions) claimed.add(extension);
      others.push(adapter.languageId);
    }
    return others.length ? { ...source, others } : source;
  });
  return { sources, skipped };
}

/**
 * An outer candidate whose path contains inner sources (a Python `src/` around
 * `src/frontend/src`) narrowed to the largest directory that holds all of its
 * own code and overlaps no inner source: `src/backend`. `null` when its code
 * shares a directory with an inner source.
 */
function narrow(files: RepoFiles, candidate: { path: string; extensions: readonly string[] }, kept: readonly { dir: string; path: string }[]): string | null {
  const contains = (outer: string, inner: string) => outer !== inner && (outer === "." || inner.startsWith(`${outer}/`));
  const inner = kept.filter(({ path }) => contains(candidate.path, path));
  if (inner.length === 0 || inner.length !== kept.filter(({ path }) => overlaps(path, candidate.path)).length) return null;
  const others = new Set(inner.flatMap(({ dir, path }) => (contains(candidate.path, dir) ? [dir, path] : [path])));
  const skip = (path: string) => others.has(path) || posix.basename(path).startsWith(".") || SKIPPED.has(posix.basename(path));
  const code = files.walk(candidate.path, candidate.extensions, skip);
  if (code.length === 0) return null;
  let common = posix.dirname(code[0]!).split("/");
  for (const file of code) {
    const parts = posix.dirname(file).split("/");
    let n = 0;
    while (n < common.length && n < parts.length && common[n] === parts[n]) n++;
    common = common.slice(0, n);
  }
  let narrowed = common.join("/") || ".";
  if (!contains(candidate.path, narrowed) || inner.some(({ path }) => overlaps(path, narrowed))) return null;
  for (let parent = posix.dirname(narrowed); contains(candidate.path, parent) && !inner.some(({ path }) => overlaps(path, parent)); parent = posix.dirname(parent)) narrowed = parent;
  return narrowed;
}

/**
 * File formats that hold no code in any ecosystem: never named as code no plugin reads. The files one ecosystem's tools
 * write are its lang plugin's `generatedFiles`; its own formats that hold no code (a manifest, a catalog) its
 * `nonCodeExtensions`; those of ecosystems no bundled plugin owns are the contract's `UNOWNED_NON_CODE_EXTENSIONS`.
 */
const NOT_CODE = new Set([".md", ".markdown", ".txt", ".json", ".jsonc", ".yml", ".yaml", ".toml", ".ini", ".cfg", ".conf", ".lock", ".log", ".csv", ".tsv",
  ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".avif", ".woff", ".woff2", ".ttf", ".eot", ".otf", ".mp3", ".mp4", ".ogg", ".wav", ".flac", ".m4a", ".webm",
  ".css", ".scss", ".sass", ".less", ".html", ".htm", ".xml", ".map", ".pdf", ".zip", ".gz", ".tgz", ".env", ".example", ".dist", ".gitkeep", ".pem", ".crt", ".key",
  ".sql", ".sqlite", ".db", ".rst", ".adoc", ".license", ".wasm", ".bin", ".dat"]);

function proposed(files: SourceSetupFiles, alias: string, path: string, language: string, adapter?: LanguageAdapter, project?: string): ProposedSource {
  const defaults = adapter?.sourceSetup?.defaults?.(files, path, project);
  return { alias, pal: `pal/${alias}`, path, language, bootstrap: defaults?.bootstrap ?? null, tests: [...(defaults?.tests ?? [])] };
}

export function sourceSetupFiles(files: RepoFiles): SourceSetupFiles {
  return {
    kind: (path) => repoPath(path) === path ? files.kind(path) : null,
    directories(path) {
      if (repoPath(path) !== path) return [];
      try {
        return readdirSync(join(files.root, path), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
      } catch {
        return [];
      }
    },
    read: (path) => (repoPath(path) === path && files.kind(path) === "file" ? files.read(path)?.toString("utf8") ?? null : null),
    toml(path) {
      const text = repoPath(path) === path && files.kind(path) === "file" ? files.read(path)?.toString("utf8") : undefined;
      return text === undefined ? null : tryToml(text);
    },
    find: (dir, endings) => (repoPath(dir) === dir ? files.walk(dir, endings, (path) => posix.basename(path).startsWith(".") || SKIPPED.has(posix.basename(path))) : []),
  };
}

function configText(name: string, sources: readonly ProposedSource[]): string {
  const header = `[project]\nname = ${JSON.stringify(name)}\n`;
  return sources.length ? appendSources(header, sources) : header;
}

function appendSources(text: string, sources: readonly ProposedSource[]): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const entries = sources.map((source) => [
    `alias = ${JSON.stringify(source.alias)}`,
    `pal = ${JSON.stringify(source.pal)}`,
    `path = ${JSON.stringify(source.path)}`,
    `languages = ${JSON.stringify([source.language, ...(source.others ?? [])])}`,
    ...(source.bootstrap === null ? [] : [`bootstrap = ${JSON.stringify(source.bootstrap)}`]),
    `tests = ${JSON.stringify(source.tests)}`,
  ]);
  const block = entries.flatMap((fields) => ["", "[[sources]]", ...fields]).join(newline) + newline;
  const appended = text + (text.endsWith("\n") ? "" : newline) + block;
  if (tryToml(appended)) return appended;

  // TOML cannot extend an inline sources array with array-of-tables headers.
  // Find its closing bracket by checking the full parsed result of the insert.
  const original = parseToml(text);
  if (!Array.isArray(original.sources)) return appended;
  original.sources = [...original.sources, ...(parseToml(block).sources as typeof original.sources)];
  const inline = entries.map((fields) => `  { ${fields.join(", ")} }`).join(`,${newline}`);
  for (const { index } of text.matchAll(/\]/g)) {
    for (const separator of ["", ","]) {
      const edited = text.slice(0, index) + newline + separator + inline + newline + text.slice(index);
      if (isDeepStrictEqual(tryToml(edited), original)) return edited;
    }
  }
  return appended;
}

function tryToml(text: string) {
  try { return parseToml(text); }
  catch (error) { if (!(error instanceof TomlError)) throw error; }
  return null;
}

/** Publish the config only after the root maps exist. The exclusive temporary
 * file also prevents two init writers from publishing from the same snapshot. */
function saveConfig(path: string, before: string | null, text: string, maps: () => InitFile[]): InitFile[] {
  const temporary = `${path}.init.tmp`;
  const fd = openSync(temporary, "wx", before === null ? undefined : statSync(path).mode & 0o777);
  try {
    try { writeFileSync(fd, text); }
    finally { closeSync(fd); }
    const unchanged = () => (existsSync(path) ? readFileSync(path, "utf8") : null) === before;
    if (!unchanged()) throw new Error("pal.toml changed during setup. Run init again.");
    const written = maps();
    if (!unchanged()) throw new Error("pal.toml changed during setup. Run init again.");
    renameSync(temporary, path);
    return written;
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Detection only reports sources that the configured roots do not cover. */
function configDifferences(configured: readonly Source[], proposals: readonly ProposedSource[]): string[] {
  const missing = proposals.filter((proposal) => !configured.some((source) => overlaps(source.path, proposal.path)))
    .map((proposal) => `${proposal.language} code at ${proposal.path} is in no [[sources]] table of pal.toml`);
  // A configured source whose directory also holds code of a language it does not list: PAL does not read those files.
  for (const proposal of proposals) {
    const source = configured.find((one) => one.path === proposal.path);
    const unread = source ? [proposal.language, ...(proposal.others ?? [])].filter((language) => !source.languages.includes(language)) : [];
    if (source && unread.length) missing.push(`${unread.join(" and ")} code at ${source.path} is not read: add ${unread.length > 1 ? "them" : "it"} to languages of @${source.alias} (languages = ${JSON.stringify([...source.languages, ...unread])})`);
  }
  return missing;
}

async function testLayoutChanges(files: RepoFiles, setup: SourceSetupFiles, configured: readonly Source[], proposals: readonly ProposedSource[], pins: Readonly<Record<string, PluginPin>>, frameworkPins: Readonly<Record<string, PluginPin>> = {}): Promise<TestDiscovery[]> {
  const changes: TestDiscovery[] = [];
  for (const source of configured) {
    const adapter = await loadAdapter(source.language, pins, { root: files.root, installedOnly: true, frameworkPins });
    if ("code" in adapter) continue;
    const defaults = proposals.find((item) => item.path === source.path && item.language === source.language)
      ?? proposed(setup, source.alias, source.path, source.language, adapter);
    const suggested: string[] = [];
    let sample: string | undefined;
    for (const glob of defaults.tests) {
      if (source.tests.includes(glob)) continue;
      const file = files.walk(globRoot(glob), adapter.fileExtensions).find((path) => posix.matchesGlob(path, glob)
        && !configured.some((other) => isTest(other, path)) && !source.exclude.some((excluded) => excludedBy(path, excluded)));
      if (file) {
        suggested.push(glob);
        sample ??= file;
      }
    }
    if (sample) changes.push({ source: source.alias, suggested_tests: suggested, sample });
  }
  return changes;
}

function writeOnce(root: string, path: string, text: string): InitFile {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  try { writeFileSync(file, text, { flag: "wx" }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !statSync(file).isFile()) throw error;
    return { path, action: "kept" };
  }
  return { path, action: "created" };
}

function gitignore(root: string): InitFile {
  const path = join(root, ".gitignore");
  const text = existsSync(path) ? readFileSync(path, "utf8") : null;
  const earlier = "# PAL runtime state and shared SDP overrides\n!/.pal/\n/.pal/*\n!/.pal/sdp/";
  // Local plugins (`.pal/plugins/`) are project code, tracked like the SDP overrides, with their own dependencies.
  const block = `${earlier}\n!/.pal/plugins/\n!/.pal/plugins/**/node_modules/`;
  const normal = text?.replaceAll("\r\n", "\n");
  if (normal?.includes(block)) return { path: ".gitignore", action: "unchanged" };
  if (text !== null && normal!.includes(earlier)) {
    writeFileSync(path, normal!.replace(`${earlier}\n!/.pal/caps/`, earlier).replace(`${earlier}\n!/.pal/plugins/\n`, `${earlier}\n`).replace(earlier, block));
    return { path: ".gitignore", action: "updated" };
  }
  writeFileSync(path, `${text ?? ""}${text && !text.endsWith("\n") ? "\n" : ""}${block}\n`);
  return { path: ".gitignore", action: text === null ? "created" : "updated" };
}

/** The whole template for a new `AGENTS.md`; otherwise only the PAL section is replaced, or appended. */
function instructionDestination(root: string, file: string): string {
  let current = realpathSync(root);
  const parts = file.split("/");
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    try {
      const entry = lstatSync(current);
      if (entry.isSymbolicLink() || (index === parts.length - 1 ? !entry.isFile() : !entry.isDirectory())) {
        throw new Error(`Unsafe instruction destination: ${file}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return current;
}

/**
 * The instruction file's PAL section when it differs from this pal-cli's: written by an older version (it may
 * name commands that no longer exist) or edited by hand. `null` when it matches, or there is none.
 */
export function staleInstructionSection(root: string, file = "AGENTS.md"): string | null {
  try {
    const current = readFileSync(join(root, file), "utf8");
    const found = SECTION.exec(current)?.[0];
    if (!found) return null;
    const section = SECTION.exec(readFileSync(TEMPLATE, "utf8"))![0];
    return found.replace(/\s+/g, " ") === section.replace(/\s+/g, " ") ? null : file;
  } catch { return null; }
}

function agents(root: string, file: string): InitFile {
  const template = readFileSync(TEMPLATE, "utf8");
  const section = SECTION.exec(template)![0];
  const path = instructionDestination(root, file);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, template, { flag: "wx" });
    return { path: file, action: "created" };
  }
  const current = readFileSync(path, "utf8");
  if (!SECTION.test(current)) {
    writeFileSync(path, `${current}${current.endsWith("\n") ? "" : "\n"}\n${section}\n`);
    return { path: file, action: "appended" };
  }
  const next = current.replace(SECTION, () => section);
  if (next === current) return { path: file, action: "unchanged" };
  writeFileSync(path, next);
  return { path: file, action: "updated" };
}

/**
 * The frameworks a source looks like it uses and does not name yet: each trusted framework plugin's `detectUse`, of a
 * plugin that states entries. Never turned on by `init`.
 */
export async function suggestedFrameworks(root: string, config: Config, setupFiles: SourceSetupFiles): Promise<{ source: string; frameworks: string[] }[]> {
  const context = { root, pins: pluginPins(config) };
  const plugins = listPlugins(context, "framework").filter((found) => isTrusted(found, root));
  const out: { source: string; frameworks: string[] }[] = [];
  for (const source of config.sources) {
    const ids: string[] = [];
    for (const found of plugins) {
      if ((source.frameworks ?? []).includes(found.id)) continue;
      const framework = await loadFramework(found.id, source.languages, { ...context, installedOnly: true });
      // A plugin that only reads components is on by itself for its languages: nothing to suggest naming.
      if ("code" in framework || !framework.spec.detectUse || !statesEntries(framework)) continue;
      try {
        if (framework.spec.detectUse(setupFiles, source.path)) ids.push(found.id);
      } catch {
        // A failing detectUse suggests nothing.
      }
    }
    // A framework another one needs is on with it: suggested once, through the one that needs it, never beside it.
    const neededBy = (from: readonly string[]) => neededFrameworks(from, context);
    const kept: string[] = [];
    for (const id of ids) if (!neededBy([...(source.frameworks ?? []), ...kept]).has(id)) kept.push(id);
    const suggested = kept.filter((id) => !neededBy([...(source.frameworks ?? []), ...kept.filter((other) => other !== id)]).has(id));
    if (suggested.length) out.push({ source: source.alias, frameworks: suggested });
  }
  return out;
}

/** The framework plugins these frameworks need, through any chain of `needs` (of any kind), read from manifests only. */
function neededFrameworks(ids: readonly string[], context: PluginContext): Set<string> {
  const out = new Set<string>();
  const queue = ids.map((id) => `framework/${id}`);
  const seen = new Set(queue);
  while (queue.length) {
    const { kind, id } = splitNeed(queue.shift()!);
    const manifest = resolvePlugin(kind, id, context)?.manifest;
    for (const need of manifest && !("code" in manifest) ? manifest.needs ?? [] : []) {
      if (need.startsWith("framework/")) out.add(need.slice("framework/".length));
      if (!seen.has(need)) { seen.add(need); queue.push(need); }
    }
  }
  return out;
}

function initText(written: readonly InitFile[], sources: readonly ProposedSource[], skipped: readonly string[], differences: readonly string[], testDiscovery: readonly TestDiscovery[], suggested: readonly { source: string; frameworks: string[] }[] = [], maps: MapMigration | readonly MapRename[] = []): string {
  const out = [...columns(written.map((item) => [item.path, item.action]))];
  out.push(...mapLines(maps));
  if (sources.length) {
    out.push("", "SOURCES", ...columns(sources.map((source) => [`@${source.alias}`, [source.language, ...(source.others ?? [])].join(", "), source.path, source.bootstrap ? `bootstrap ${source.bootstrap}` : "", `tests ${source.tests.join(" ")}`]), "  "));
  }
  if (skipped.length) out.push("", "NOT PROPOSED", ...skipped.map((line) => `  ${line}`));
  if (differences.length) out.push("", "DETECTED SOURCES NOT REGISTERED", ...differences.map((line) => `  ${line}`));
  if (suggested.length) {
    out.push("", "FRAMEWORKS THE SOURCES SEEM TO USE (add to the source's [[sources]] table to show their entry points)",
      ...suggested.map(({ source, frameworks }) => `  @${source}: frameworks = [${frameworks.map((id) => `"${id}"`).join(", ")}]   pal-cli plugin show framework ${frameworks[0]}`));
  }
  if (testDiscovery.length) out.push("", "POSSIBLE TESTS OUTSIDE CONFIGURED GLOBS", ...testDiscovery.map(({ source, sample, suggested_tests }) =>
    `  @${source}: ${sample}. Review tests in pal.toml and consider adding ${suggested_tests.join(", ")}.`));
  out.push(
    "",
    "NEXT",
    sources.length ? "  review the [[sources]] tables in pal.toml; then, for existing code, map it with pal-cli survey (pal-cli docs workflow/adopt), or for new code run pal-cli verify --design"
      : "  when a source directory is ready, run pal-cli init --source <alias>=<path>:<language>",
    // Proof tests need a runner before verify --run can prove anything: say so at setup, not deep in verify.
    ...(sources.length && written.some(({ path, action }) => path === "pal.toml" && action === "created")
      ? [`  later, before verify --run proves intents: add a [test_runners.<alias>] table for each source with tests (${sources.map(({ alias }) => alias).join(", ")}): pal-cli docs test-runner`] : []),
    "  add project-specific instructions outside the managed PAL block",
    "  pal-cli sdp lists engineering guidance and project overrides",
    "  new to PAL: pal-cli docs workflow/start",
    "  adopting existing code: pal-cli docs workflow/adopt",
    "  little or no code yet: pal-cli docs workflow/greenfield",
  );
  return `${out.join("\n")}\n`;
}

/**
 * The maps under their older name: renamed, each with the files of what PAL wrote that now name the new path; or, without
 * --yes, the renames init would make and the command that makes them.
 */
function mapLines(maps: MapMigration | readonly MapRename[]): string[] {
  const applied = !Array.isArray(maps);
  const renames = applied ? (maps as MapMigration).renamed : maps as readonly MapRename[];
  if (!renames.length) return [];
  const rows = columns(renames.map(({ from, to }) => [from, `-> ${to}`]), "  ");
  if (!applied) {
    return ["", `MAPS UNDER THE OLDER NAME ${OLD_MAP_FILE} (still read; the name is ${MAP_FILE} now)`, ...rows,
      `  Run (rename them, and every path PAL wrote that names them): pal-cli init --yes`];
  }
  const rewritten = (maps as MapMigration).rewritten;
  return ["", `MAPS RENAMED TO ${MAP_FILE} (no review item opens)`, ...rows,
    ...(rewritten.length ? ["", "WRITTEN AGAIN WITH THE NEW PATHS", ...columns(rewritten.map(({ path, lines }) => [path, `${lines} ${lines === 1 ? "line" : "lines"}`]), "  ")] : [])];
}

function aliasOf(name: string, fallback: string): string {
  const alias = name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").replace(/_+$/, "");
  return alias || fallback;
}

function depth(path: string): number {
  return path === "." ? 0 : path.split("/").length;
}

function overlaps(a: string, b: string): boolean {
  return a === b || a === "." || b === "." || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function indent(text: string): string {
  return text.trimEnd().split("\n").map((line) => (line ? `  ${line}` : line)).join("\n");
}
