/**
 * `pal-cli plugin list | show | add | trust | remove`: the plugins a project uses. A plugin is a language
 * (`lang`), a framework (`framework`), an analyzer (`analyzer`), a template engine (`tpl-engine`) or the link to a hub
 * (`hub`), found local, pinned, global or preinstalled (see the registry). The same five verbs work for every kind.
 */
import { useSourcePaths } from "./render.js";
import { ignoredByGit } from "../engine/git.js";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { editDistance } from "../engine/intents.js";
import { isKind, isPluginPackageName, type Kind, KINDS, officialPackageName, packageName, PLUGIN_ID, SOURCE_KEYS } from "../plugins/kinds.js";
import { checkContract, type PluginPackage, readManifest } from "../plugins/manifest.js";
import { LOCAL_PLUGINS, listPlugins, type NeedState, needStatus, needText, notFound, type PluginPin, preinstalledPlugins, prepare, resolvePlugin, type ResolvedPlugin, reviewPath, splitNeed, trustHash, trustState } from "../plugins/registry.js";
import { globalDir, type Installer, kindDir, npmInstaller, npmUnpacker, palHome, type Pin, pinnedDir, type TrustRecord, type Unpacker, writeTrust } from "../plugins/store.js";
import { loadAdapter, readAdapterGuide, readPackage, unusedFormats } from "../plugins/lang.js";
import { defaultedFacts } from "../language/queries.js";
import { componentContributors, loadFramework, statesEntries } from "../plugins/framework.js";
import { loadTemplateEngine, sourceEngines } from "../plugins/tpl-engine.js";
import { analyzerForTrust, currentCommand } from "../plugins/analyzer.js";
import { hubForTrust } from "../plugins/hub.js";
import { hubContext, sendsWords } from "../hub/session.js";
import { readTrust } from "../plugins/store.js";
import { CONFIG_FILE, loadConfig, pluginPins, type Config, type Source } from "../config/config.js";
import { removeTableEntry, writeTableEntry } from "../config/edit.js";
import { RepoFiles } from "../config/files.js";
import { columns, type CommandResult, stopped } from "./output.js";

export interface PluginOptions {
  root: string;
  cwd?: string;
  home?: string;
  /** How a registry package is installed into the store (tests pass a local stand-in). */
  install?: Installer;
  /** How a folder or tarball is unpacked into a local plugin folder. */
  unpack?: Unpacker;
}

function done(command: string, fields: Record<string, unknown>, text: string): CommandResult {
  return { command, base: null, fields, errors: [], warnings: [], stderr: [], text, exitCode: 0 };
}

function kindProblem(command: string, kind: string): CommandResult | null {
  return isKind(kind) ? null : stopped(command, [`Unknown plugin kind ${kind}: use ${KINDS.join(", ")}.`]);
}

/** The project's config, or none before setup; a broken `pal.toml` stops the command. */
function projectConfig(command: string, root: string): { config: Config | null } | CommandResult {
  const tree = new RepoFiles(root);
  if (tree.kind(CONFIG_FILE) !== "file") return { config: null };
  const loaded = loadConfig(root, tree);
  return loaded.config ? { config: loaded.config } : stopped(command, [], loaded.diagnostics);
}

/**
 * The template engines each source turns on without naming them (no `templates` in its table), by alias: each
 * preinstalled engine for its languages that finds the source uses it. Set by the commands that list sources.
 */
let autoEngines = new Map<string, readonly string[]>();

async function findAutoEngines(root: string, config: Config | null, home: string): Promise<void> {
  autoEngines = new Map();
  const tree = new RepoFiles(root);
  for (const source of config?.sources ?? []) {
    if (source.templates || tree.kind(source.path) !== "dir") continue;
    autoEngines.set(source.alias, (await sourceEngines(source, tree, { root, pins: pluginPins(config), home })).ids);
  }
}

/**
 * The ids a source turns on for a kind: `languages`, `frameworks`, `analyzers` or `templates`; a template engine also
 * when the source names none and the preinstalled engine finds the source uses it.
 */
function named(source: Source, kind: Kind): readonly string[] {
  // A hub plugin serves the project, never a source.
  if (kind === "hub") return [];
  return kind === "lang" ? source.languages : kind === "framework" ? source.frameworks ?? [] : kind === "analyzer" ? source.analyzers ?? []
    : source.templates ?? autoEngines.get(source.alias) ?? [];
}

/**
 * The sources each framework plugin reads the components of without being named in `frameworks`, by id: every source in
 * a language its formats or readers are on for (preinstalled, or the project has it, trusted and installed).
 */
async function componentReaders(root: string, config: Config | null, home: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const sources = config?.sources ?? [];
  formatsNotUsed.clear();
  for (const language of [...new Set(sources.flatMap((source) => source.languages))].sort()) {
    const readers = await componentContributors(language, { root, home, pins: { framework: pluginPins(config).framework } });
    const users = sources.filter((source) => source.languages.includes(language)).map((source) => `@${source.alias}`);
    for (const { id } of readers) out.set(id, [...new Set([...out.get(id) ?? [], ...users])].sort());
    // A format a plugin states for an extension the language or an earlier plugin reads: the language's adapter says so.
    if (!readers.some((one) => one.components.length)) continue;
    const adapter = await loadAdapter(language, pluginPins(config).lang, { root, home, installedOnly: true, frameworkPins: pluginPins(config).framework });
    if ("code" in adapter) continue;
    for (const one of unusedFormats(adapter)) {
      const id = one.plugin.slice("framework/".length);
      const known = formatsNotUsed.get(id) ?? [];
      if (!known.some((item) => item.extension === one.extension && item.usedBy === one.usedBy)) formatsNotUsed.set(id, [...known, { extension: one.extension, usedBy: one.usedBy }]);
    }
  }
  return out;
}

/** Of each framework plugin by id, the extensions its formats state that another reads (`componentReaders` fills it). */
const formatsNotUsed = new Map<string, { extension: string; usedBy: string }[]>();

/**
 * The lines that say a framework plugin's format is not used for an extension, and whose is: the language's own
 * extension or format comes first, then the plugins' formats by componentOrder and id. None when nothing clashes.
 */
function formatNotes(item: PluginRow): string[] {
  if (item.kind !== "framework" || !item.unusedFormats?.length) return [];
  const by = [...new Set(item.unusedFormats.map((one) => one.usedBy))];
  return by.map((usedBy) => {
    const extensions = item.unusedFormats!.filter((one) => one.usedBy === usedBy).map((one) => one.extension).join(", ");
    return usedBy.startsWith("lang/")
      ? `its ${extensions} format is not used: ${usedBy} reads ${extensions} itself (a language's own comes first).`
      : `its ${extensions} format is not used: ${usedBy}'s is (it comes first by componentOrder, then id).`;
  });
}

/** The sources that use `<kind>/<id>`. */
export function sourcesUsing(sources: readonly Source[], kind: Kind, id: string): string[] {
  return sources.filter((source) => named(source, kind).includes(id)).map((source) => `@${source.alias}`).sort();
}

/** The line that tells how to turn a plugin on in a source; none when a source already does. */
function useLine(kind: Kind, id: string, sources: readonly Source[]): string[] {
  const key = SOURCE_KEYS[kind];
  return key && !sourcesUsing(sources, kind, id).length ? [`Use it in a source: ${key} = ["${id}"] in its [[sources]] table${kind === "lang" ? `, or run pal-cli init again: it now proposes the ${id} code it finds` : ""}.`] : [];
}

/** The id of a kind other than `kind` that resolves `id`, if any. */
function kindOf(id: string, except: Kind, context: { root: string; pins: Config["plugins"]; home: string }): Kind | null {
  return KINDS.find((other) => other !== except && resolvePlugin(other, id, context) !== null) ?? null;
}

/** What `show`, `trust` and `remove` say for an id nothing resolves: one text, with the next step for that verb. */
function unknown(verb: string, kind: Kind, id: string, context: { root: string; pins: Config["plugins"]; home: string }): string {
  const other = kindOf(id, kind, context);
  if (other) return `\`${id}\` is ${other === "analyzer" ? "an" : "a"} ${other} plugin, not ${kind === "analyzer" ? "an" : "a"} ${kind} one: run pal-cli plugin ${verb} ${other} ${id}.`;
  if (existsSync(join(globalDir(kind, id, context.home), "package.json"))) return notFound(kind, id, context).detail;
  // A near id of a plugin that is there (`ph` for php): the one meant, not "add ph".
  const near = listPlugins(context, kind).map((found) => found.id).filter((other) => other.startsWith(id) || editDistance(other, id) <= (id.length <= 4 ? 1 : 2));
  if (near.length) return `No ${kind} plugin \`${id}\`. Did you mean \`${near[0]}\`? Run pal-cli plugin ${verb} ${kind} ${near[0]}.`;
  return `No ${kind} plugin \`${id}\` is local, pinned, global or preinstalled: run pal-cli plugin list, or add one with pal-cli plugin add ${kind} ${id}.`;
}

function gitNote(root: string): string {
  return `Git ignores ${LOCAL_PLUGINS}/ in this project: run pal-cli init to keep it tracked, or a teammate's clone will not have the plugin.`;
}

/**
 * Checks that the plugin loads, then records its trust for every plugin the same package serves from the same place (a
 * lang package can read several languages; a package can list several plugins: one trust covers them all). The files
 * are hashed before its code runs, and must be the same after: a plugin that writes into its own folder while loading is
 * refused. Returns the problem, or the hash with what was trusted.
 */
async function checkAndTrust(found: ResolvedPlugin, root: string, pins: Config["plugins"], home: string): Promise<{ problem: string } | { hash: string; ids: string[]; plugins: string[]; label: string }> {
  const before = recordFor(found, home);
  const manifest = found.manifest !== null && !("code" in found.manifest) ? found.manifest : null;
  // Every plugin of the package that resolves to this very folder, from this origin: each is checked, and trusted with it.
  const served = (manifest?.plugins ?? (manifest?.ids ?? [found.id]).map((id) => `${found.kind}/${id}`)).map(splitNeed).flatMap(({ kind, id }) => {
    const same = resolvePlugin(kind, id, { root, pins, home });
    return same !== null && same.origin === found.origin && same.dir === found.dir ? [same] : [];
  });
  const all = served.some((one) => one.kind === found.kind && one.id === found.id) ? served : [found, ...served];
  // A lang package's other languages load with the same code; a plugin of another kind is checked on its own.
  for (const one of [found, ...all.filter((other) => other.kind !== found.kind)]) {
    const failed = await loadCheck(one, root, pins, home);
    if (failed) return { problem: failed };
  }
  if (trustHash(found, home) !== before.hash) return { problem: `${found.kind}/${found.id} changed its own files while it loaded: review ${reviewPath(found)}.` };
  for (const one of all) writeTrust(root, one.kind, one.id, found.origin as "local" | "pinned" | "global", before, home);
  const ids = all.filter((one) => one.kind === found.kind).map((one) => one.id);
  const plugins = all.map((one) => `${one.kind}/${one.id}`);
  return { hash: before.hash, ids, plugins, label: all.every((one) => one.kind === found.kind) ? `${found.kind}/${ids.join(", ")}` : plugins.join(", ") };
}

/** The record trust writes for a resolved plugin: its pin and installed files, or its folder's files. */
function recordFor(found: ResolvedPlugin, home: string): { pin: Pin; hash: string } | { hash: string } {
  const hash = trustHash(found, home);
  return found.origin === "pinned" ? { pin: found.pin!, hash } : { hash };
}

/**
 * Loads the plugin as a command that uses it would, without requiring its trust: what `plugin trust` checks before
 * recording one. A missing pin is installed. `null` when it loads.
 */
async function loadCheck(found: ResolvedPlugin, root: string, pins: Config["plugins"] | undefined, home: string): Promise<string | null> {
  const options = { root, home, pins: pins ?? { lang: {}, framework: {}, analyzer: {}, "tpl-engine": {}, hub: {} }, trustedNow: true };
  let problem: { code: string; detail: string } | null = null;
  if (found.kind === "lang") {
    const adapter = await loadAdapter(found.id, options.pins.lang, { ...options, frameworkPins: options.pins.framework });
    if ("code" in adapter) problem = adapter;
  } else if (found.kind === "framework") {
    const framework = await loadFramework(found.id, ["*"], { ...options, anyLanguage: true });
    if ("code" in framework) problem = framework;
  } else if (found.kind === "analyzer") {
    const analyzer = await analyzerForTrust(found, options);
    if ("code" in analyzer) problem = analyzer;
  } else if (found.kind === "tpl-engine") {
    const engine = await loadTemplateEngine(found.id, null, options);
    if ("code" in engine) problem = engine;
  } else if (found.kind === "hub") {
    const hub = await hubForTrust(found, options);
    if ("code" in hub) problem = hub;
  } else {
    const manifest = prepare(found, options);
    if ("code" in manifest) problem = manifest;
  }
  return problem ? `${problem.code} ${problem.detail}` : null;
}

/** How a trust message names what was trusted. */
function whatOf(found: ResolvedPlugin): string {
  if (found.origin === "pinned") return `${found.pin!.package}@${found.pin!.version}`;
  const manifest = found.manifest !== null && !("code" in found.manifest) ? found.manifest : null;
  return `${found.origin}${manifest ? `, ${manifest.name}@${manifest.version}` : ""}`;
}

/** The message after trust is given: one shape for every kind and origin. `label`: what was trusted, `<kind>/<id>`. */
function trustedLine(label: string, what: string, hash: string | null): string {
  return `Trusted ${label} (${what}${hash ? `, files ${hash.slice(0, 12)}` : ""}) for this project on this machine; each teammate trusts it once on theirs.${hash ? " A change to its files needs trust again." : ""}`;
}

/**
 * The npm spec `<id>[@version]` means, and whether it is a folder or tarball; a bare id keeps the pinned version. A
 * bare id names the package PAL's maintainers publish (`@pal-lang/<kind>-<id>`) first, and `fallback` is the name
 * anyone else publishes it under (`pal-plugin-<kind>-<id>`), tried only when the first is not on the registry.
 */
function isPath(spec: string): boolean {
  return spec.startsWith("file:") || /^\.{1,2}(?:[/\\]|$)/.test(spec) || spec.startsWith("/")
    || (!/^[a-z][a-z0-9+.-]*:/i.test(spec) && /\.(?:tgz|tar\.gz)$/.test(spec));
}

function specFor(kind: Kind, spec: string, options: PluginOptions & { package?: string }, pinned: PluginPin | undefined): { id: string | null; spec: string; local: boolean; fallback?: string } {
  const path = isPath(spec) ? spec : options.package !== undefined && isPath(options.package) ? options.package : null;
  // A folder or tarball, given as the id or as --package, is copied into the project: never pinned as if from npm.
  if (path !== null) return { id: path === spec || !PLUGIN_ID.test(spec) ? null : spec, spec: resolve(options.cwd ?? options.root, path.replace(/^file:/, "")), local: true };
  const at = spec.lastIndexOf("@");
  const [name, given] = at > 0 ? [spec.slice(0, at), spec.slice(at)] : [spec, ""];
  const version = given || (pinned && pinned !== "global" ? `@${pinned.version}` : "");
  if (options.package !== undefined) return { id: PLUGIN_ID.test(name) ? name : null, spec: `${options.package}${version}`, local: false };
  if (name.includes("/") || isPluginPackageName(name) || !PLUGIN_ID.test(name)) return { id: null, spec, local: false };
  return { id: name, spec: `${officialPackageName(kind, name)}${version}`, local: false, fallback: `${packageName(kind, name)}${version}` };
}

/** The plugins of a package, `<kind>/<id>`: every one it lists, or, in the one-plugin form, `ids` of its kind. */
function packagePlugins(manifest: PluginPackage, ids: readonly string[]): { kind: Kind; id: string }[] {
  return manifest.plugins ? manifest.plugins.map(splitNeed) : ids.map((id) => ({ kind: manifest.kind, id }));
}

/** What each of these plugins lacks of what it `needs`, with the command that fixes it; none when all are there. */
function needLines(plugins: readonly { kind: Kind; id: string }[], context: { root: string; pins: Config["plugins"]; home: string }): string[] {
  return plugins.flatMap(({ kind, id }) => {
    const found = resolvePlugin(kind, id, context);
    const manifest = found?.manifest && !("code" in found.manifest) ? found.manifest : null;
    return (manifest?.needs ?? []).flatMap((need) => { const text = needText(needStatus(need, context)); return text ? [`${kind}/${id}: ${text}`] : []; });
  });
}

/** Whether an install failed because the registry has no such package (npm's E404), and nothing else. */
function notOnRegistry(error: unknown): boolean {
  const text = error instanceof Error ? `${error.message}\n${"stderr" in error ? String(error.stderr) : ""}` : String(error);
  return /\bE404\b|\b404 Not Found\b/.test(text);
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? (("stderr" in error && String(error.stderr).trim()) || error.message) : String(error);
  return text.split("\n")[0]!.trim();
}

export interface AddOptions extends PluginOptions {
  /** `--package`: the npm package, when it is neither `@pal-lang/<kind>-<id>` nor `pal-plugin-<kind>-<id>`. */
  package?: string;
  /** `--trust`: trust it now, without asking. */
  trust?: boolean;
  /** Asks the interactive yes before the first trust in this project. */
  confirm?: (question: string) => Promise<boolean>;
}

/**
 * `plugin add <kind> <id>[@version]`: installs a registry version into the store and pins it under `[plugins.<kind>]`;
 * a folder or tarball is copied into `.pal/plugins/<kind>/<id>/` instead, committed with the project, since no pin
 * could say where it came from. Trusts it on `--trust` or a yes.
 */
export async function pluginAdd(kind: string, spec: string, options: AddOptions): Promise<CommandResult> {
  const command = "plugin add";
  const bad = kindProblem(command, kind);
  if (bad) return bad;
  const typed = kind as Kind;
  const configFile = join(options.root, CONFIG_FILE);
  if (!existsSync(configFile)) return stopped(command, [`There is no ${CONFIG_FILE} in ${options.root}: run pal-cli init --yes first (it writes ${CONFIG_FILE} for the languages PAL reads now), then add the plugin, then run pal-cli init again: it then proposes this plugin's language.`]);
  const loaded = projectConfig(command, options.root);
  if ("command" in loaded) return loaded;
  const config = loaded.config;
  const pins = pluginPins(config);
  const sources = config?.sources ?? [];
  const before = readFileSync(configFile, "utf8");
  const home = options.home ?? palHome();
  if (typed === "tpl-engine") await findAutoEngines(options.root, config, home);
  const { id: named, spec: wanted, local, fallback } = specFor(typed, spec, options, Object.hasOwn(pins[typed], spec) ? pins[typed][spec] : undefined);
  const again = `${spec}${options.package !== undefined ? ` --package ${options.package}` : ""}`;
  const checkManifest = (found: PluginPackage | { code: string; detail: string }): string | null => {
    if ("code" in found) return `${found.code} ${found.detail}`;
    if (found.kind !== typed) return `E003 ${found.name}@${found.version} is a ${found.kind} plugin, not ${typed}: run pal-cli plugin add ${found.kind} ${again}.`;
    const contract = checkContract(found);
    if (contract) return `${contract.code} ${contract.detail}`;
    if (named !== null && !found.ids.includes(named)) return `E003 ${found.name}@${found.version} provides ${found.ids.join(", ")}, not ${named}.`;
    return null;
  };
  const askTrust = async (found: ResolvedPlugin, value: string): Promise<boolean> =>
    options.trust === true || (options.confirm !== undefined && await options.confirm(`Trust ${value} to run in this project? Review its files in ${reviewPath(found)} first. [y/N] `));

  if (local) {
    if (!existsSync(wanted)) return stopped(command, [`E003 There is no folder or tarball at ${wanted}.`]);
    mkdirSync(kindDir(typed, home), { recursive: true });
    const staging = mkdtempSync(join(kindDir(typed, home), ".unpack-"));
    try {
      let pin: Pin;
      const unpacked = join(staging, "package");
      try {
        pin = (options.unpack ?? npmUnpacker())(wanted, home, unpacked);
      } catch (error) {
        return stopped(command, [`E003 ${wanted} cannot be unpacked: ${firstLine(error)}`]);
      }
      const manifest = readManifest(unpacked, typed);
      const problem = checkManifest(manifest);
      if (problem || "code" in manifest) return stopped(command, [problem!]);
      const id = typed === "lang" ? manifest.ids[0]! : (named ?? manifest.ids[0]!);
      const target = join(options.root, LOCAL_PLUGINS, typed, id);
      const replaced = existsSync(target);
      rmSync(target, { recursive: true, force: true });
      cpSync(unpacked, target, { recursive: true, verbatimSymlinks: true });
      const value = `${pin.package}@${pin.version}`;
      const lines = [`${replaced ? "Replaced" : "Copied"} ${value} into ${LOCAL_PLUGINS}/${typed}/${id}/. Commit it: a teammate's clone gets it with the project and trusts it once.`];
      // A pin of the same id would be hidden by the folder: it goes, so pal.toml names only what is used.
      let text = before;
      // A package that lists several plugins serves all of them from the copy: their pins go too.
      for (const { kind: other, id: one } of packagePlugins(manifest, typed === "lang" ? manifest.ids : [id])) {
        const next = removeTableEntry(text, `plugins.${other}`, one);
        if (next !== null) {
          lines.push(`Removed the pin of ${other}/${one} from ${CONFIG_FILE}: the local folder is used in its place.`);
          text = next;
        }
      }
      if (text !== before) writeFileSync(configFile, text);
      const found = resolvePlugin(typed, id, { root: options.root, pins: pluginPins(loadConfig(options.root).config), home })!;
      const state = trustState(found, options.root, home);
      let trusted = state === "trusted";
      if (trusted) lines.push("It is already trusted in this project.");
      else if (typed !== "analyzer" && await askTrust(found, value)) {
        const result = await checkAndTrust(found, options.root, pluginPins(loadConfig(options.root).config), home);
        if ("problem" in result) return stopped(command, [`${lines[0]} Not trusted: ${result.problem}`]);
        trusted = true;
        lines.push(trustedLine(result.label, whatOf(found), result.hash));
      } else {
        lines.push(`${state === "changed" ? "Its files changed since it was trusted" : "Not trusted yet"}: review ${reviewPath(found)}, then run pal-cli plugin trust ${typed} ${id}.`);
      }
      lines.push(...needLines(packagePlugins(manifest, [id]), { root: options.root, pins: pluginPins(loadConfig(options.root).config), home }));
      if (ignoredByGit(options.root, `${LOCAL_PLUGINS}/${typed}/${id}/package.json`)) lines.push(gitNote(options.root));
      else if (existsSync(join(target, "node_modules")) && ignoredByGit(options.root, `${LOCAL_PLUGINS}/${typed}/${id}/node_modules/x/package.json`)) {
        lines.push(`Git ignores the plugin's node_modules/: run pal-cli init (it keeps ${LOCAL_PLUGINS}/**/node_modules/ tracked), or a teammate's clone will miss its dependencies.`);
      }
      // The copy is used in place of any preinstalled plugin of its ids, by every source that names them.
      for (const { kind: other, id: one } of packagePlugins(manifest, manifest.ids)) {
        const users = sourcesUsing(sources, other, one);
        if (users.length && preinstalledPlugins().some((item) => item.kind === other && item.ids.includes(one))) lines.push(`${other}/${one}: the copy is used in place of the preinstalled one by ${users.join(", ")}.`);
      }
      lines.push(...useLine(typed, id, sources));
      return done(command, { kind: typed, local: [{ id, dir: `${LOCAL_PLUGINS}/${typed}/${id}/`, package: value }], trusted }, `${lines.join("\n")}\n`);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  let pin: Pin;
  const install = options.install ?? npmInstaller(typed);
  try {
    pin = install(wanted, home);
  } catch (error) {
    // Only a name the registry does not have falls back: any other failure of the first name is reported as it is.
    if (fallback === undefined || !notOnRegistry(error)) return stopped(command, [`E003 ${wanted} cannot be installed: ${firstLine(error)}`]);
    try {
      pin = install(fallback, home);
    } catch (second) {
      return stopped(command, [notOnRegistry(second)
        ? `E003 No ${typed} plugin \`${named}\` on npm: neither ${wanted} nor ${fallback} is there. A package named otherwise: pal-cli plugin add ${typed} ${spec} --package <name>.`
        : `E003 ${fallback} cannot be installed: ${firstLine(second)}`]);
    }
  }
  const found = readManifest(pinnedDir(typed, pin, home), typed);
  const problem = checkManifest(found);
  if (problem || "code" in found) return stopped(command, [problem!]);
  const ids = typed === "lang" ? found.ids : [named ?? found.ids[0]!];
  // A package that lists several plugins is pinned for each, under its kind: one install, one trust.
  const pinning = packagePlugins(found, ids);

  const value = `${found.name}@${found.version}`;
  const lines: string[] = [];
  let text = before;
  for (const { kind: other, id } of pinning) {
    if (pins[other][id] === "global") lines.push(`Replaced ${other}/${id} = "global" with the pin.`);
    text = writeTableEntry(text, `plugins.${other}`, id, `"${value}"`);
  }
  if (readFileSync(configFile, "utf8") !== before) return stopped(command, [`${CONFIG_FILE} changed during the install. Run pal-cli plugin add again.`]);
  writeFileSync(configFile, text);
  lines.unshift(...pinning.map(({ kind: other, id }) => `Pinned ${other}/${id} = "${value}".`));
  if (existsSync(join(options.root, LOCAL_PLUGINS, typed, ids[0]!))) lines.push(`The local folder ${LOCAL_PLUGINS}/${typed}/${ids[0]}/ is still used in place of the pin.`);

  const resolved = { kind: typed, id: ids[0]!, origin: "pinned", dir: found.dir, pin, manifest: found } satisfies ResolvedPlugin;
  const state = trustState(resolved, options.root, home);
  let trusted = state === "trusted";
  if (trusted) lines.push("It is already trusted in this project.");
  else if (typed === "analyzer") {
    // An analyzer's trust also approves the program it runs, which plugin trust names.
    lines.push(`Not trusted yet: review ${found.dir}, then run pal-cli plugin trust analyzer ${ids[0]}; it names the program it approves.`);
  } else if (await askTrust(resolved, value)) {
    const result = await checkAndTrust(resolved, options.root, pluginPins(loadConfig(options.root).config), home);
    if ("problem" in result) return stopped(command, [`Pinned, but not trusted: ${result.problem}`]);
    trusted = true;
    lines.push(trustedLine(result.label, value, result.hash));
  } else {
    lines.push(`${state === "changed" ? "Its files changed since it was trusted" : "Not trusted yet"}: review ${found.dir}, then run pal-cli plugin trust ${typed} ${ids[0]}.`);
  }
  lines.push(...needLines(pinning, { root: options.root, pins: pluginPins(loadConfig(options.root).config), home }));
  lines.push(...useLine(typed, ids[0]!, sources));
  return done(command, { kind: typed, pinned: pinning.map(({ kind: other, id }) => ({ ...(other === typed ? {} : { kind: other }), id, pin: value })), trusted }, `${lines.join("\n")}\n`);
}

export interface PluginRow {
  kind: Kind;
  id: string;
  origin: ResolvedPlugin["origin"] | "builtin" | "missing";
  package: string | null;
  version: string | null;
  sources: string[];
  trust: "trusted" | "untrusted" | "changed" | "preinstalled" | null;
  installation?: "installed" | "missing" | "invalid";
  for?: string[];
  /** The package folder (for a pin not yet installed, where it will be). */
  dir?: string;
  /** What this plugin is used in place of: a pin or global entry hidden by a local folder, or a preinstalled plugin. */
  shadows?: "pinned" | "global" | "preinstalled";
  problem?: string;
  /** A framework plugin's formats for extensions another reads: the language itself, or a plugin earlier in order. */
  unusedFormats?: { extension: string; usedBy: string }[];
  /** The preinstalled or global package it is used in place of (`shadows` is `preinstalled` or `global`), `<package>@<version>`. */
  replaces?: string;
  /** The plugins its manifest `needs`, each with how it stands here (`there` when it is). */
  needs?: { plugin: string; state: NeedState; detail?: string }[];
  /** The plugins it is needed by, of those listed: it is on wherever they are. */
  neededBy?: string[];
  /** The other plugins of its package, when the package lists several: one install and one trust for all. */
  with?: string[];
}

/**
 * An analyzer is trusted when its code is, and the program it runs was approved with it; a hub plugin when its code is
 * and an address was approved with it (`hub status` says whether it is still the one the settings name).
 */
function trustOf(found: ResolvedPlugin, root: string, home: string): PluginRow["trust"] {
  if (found.kind === "hub") {
    const code = found.origin === "preinstalled" ? "trusted" : trustState(found, root, home);
    return code === "trusted" && !readTrust(root, "hub", found.id, found.origin, home)?.address ? "untrusted" : code;
  }
  if (found.kind !== "analyzer") return found.origin === "preinstalled" ? "preinstalled" : trustState(found, root, home);
  const code = found.origin === "preinstalled" ? "trusted" : trustState(found, root, home);
  return code === "trusted" && !readTrust(root, "analyzer", found.id, found.origin, home)?.command ? "untrusted" : code;
}

/** Why a resolved plugin cannot load, read from its manifest alone: the same checks as loading, before any code runs. */
function manifestProblem(found: ResolvedPlugin): string | null {
  if (found.manifest === null) return null;
  if ("code" in found.manifest) return found.manifest.detail;
  const manifest = found.manifest;
  if (manifest.kind !== found.kind) return `\`${manifest.name}@${manifest.version}\` is a plugin of kind \`${manifest.kind}\`, used as \`${found.kind}\`.`;
  const contract = checkContract(manifest);
  if (contract) return contract.detail;
  if (!manifest.ids.includes(found.id)) return `\`${manifest.name}@${manifest.version}\` declares only ${manifest.ids.map((one) => `\`${one}\``).join(", ")}, not \`${found.id}\`.`;
  return null;
}

function row(found: ResolvedPlugin, root: string, config: Config | null, home: string, readers?: ReadonlyMap<string, readonly string[]>): PluginRow {
  const manifest = found.manifest !== null && !("code" in found.manifest) ? found.manifest : null;
  const problem = manifestProblem(found);
  const pinned = pluginPins(config)[found.kind][found.id];
  const preinstalled = preinstalledPlugins().some((item) => item.kind === found.kind && item.ids.includes(found.id));
  const shadows = found.origin === "local" && pinned !== undefined ? (pinned === "global" ? "global" : "pinned")
    : found.origin !== "preinstalled" && preinstalled ? "preinstalled" : null;
  // The package it is used in place of: the preinstalled one, or the global one its line names.
  const bundled = shadows === "preinstalled" ? resolvePlugin(found.kind, found.id, { preinstalled: preinstalledPlugins() })
    : shadows === "global" ? resolvePlugin(found.kind, found.id, { pins: pluginPins(config), home }) : null;
  const replaced = bundled?.manifest && !("code" in bundled.manifest) ? `${bundled.manifest.name}@${bundled.manifest.version}` : null;
  const context = { root, pins: pluginPins(config), home };
  return {
    kind: found.kind, id: found.id, origin: found.origin, package: found.pin?.package ?? manifest?.name ?? null, version: found.pin?.version ?? manifest?.version ?? null,
    // A framework plugin that reads components is on, without a frameworks line, for each source in its languages.
    sources: found.kind === "framework" && readers?.has(found.id)
      ? [...new Set([...sourcesUsing(config?.sources ?? [], found.kind, found.id), ...readers.get(found.id)!])].sort()
      : sourcesUsing(config?.sources ?? [], found.kind, found.id),
    trust: trustOf(found, root, home),
    ...(found.origin === "pinned" ? { installation: found.manifest === null ? "missing" : manifest && !problem ? "installed" : "invalid" } as const : {}),
    ...(manifest && manifest.for.length ? { for: manifest.for } : {}),
    dir: found.dir,
    ...(shadows ? { shadows } : {}),
    ...(replaced ? { replaces: replaced } : {}),
    ...(problem ? { problem } : {}),
    ...(found.kind === "framework" && readers && formatsNotUsed.has(found.id) ? { unusedFormats: formatsNotUsed.get(found.id)! } : {}),
    ...(manifest?.needs?.length ? { needs: manifest.needs.map((need) => {
      const { state, detail } = needStatus(need, context);
      return { plugin: need, state, ...(detail ? { detail } : {}) };
    }) } : {}),
    ...(manifest?.plugins && manifest.plugins.length > 1 ? { with: manifest.plugins.filter((one) => one !== `${found.kind}/${found.id}`) } : {}),
  };
}

/** PAL itself, the language decisions are written in: listed with the languages, built into `pal-cli`, never a plugin. */
const PAL_ROW: PluginRow = { kind: "lang", id: "pal", origin: "builtin", package: null, version: null, sources: [], trust: null };

/** The origin as `list` and `show` print it: a pin not yet installed, or broken, says so. */
function originText(item: PluginRow): string {
  return item.origin + (item.installation === "missing" ? " (not installed)" : item.installation === "invalid" ? " (invalid)" : "");
}

function shadowNote(item: PluginRow, config: Config | null): string | null {
  if (!item.shadows) return null;
  const pinned = pluginPins(config)[item.kind][item.id];
  const what = item.shadows === "pinned" && pinned && pinned !== "global" ? `the pin ${pinned.package}@${pinned.version} in ${CONFIG_FILE}` : item.shadows === "global" ? `the global plugin named in ${CONFIG_FILE}${item.replaces ? `, ${item.replaces}` : ""}`
    : `the preinstalled one${item.replaces ? `, ${item.replaces}` : ""}`;
  return `the ${item.origin} plugin is used in place of ${what}.`;
}

/** The reminder to trust: only for a plugin that could be trusted, that the project uses or holds itself. */
function trustNote(item: PluginRow): string | null {
  if (item.problem || (item.trust !== "untrusted" && item.trust !== "changed")) return null;
  if (item.kind === "analyzer" && item.origin === "preinstalled") return `the program it runs is not approved in this project. Run pal-cli plugin trust analyzer ${item.id}: it names the program.`;
  if (item.kind === "hub" && item.origin === "preinstalled") return `the address it contacts is not approved in this project. Run pal-cli plugin trust hub ${item.id}: it shows the address and what is sent.`;
  return `${item.trust === "changed" ? "changed since it was trusted" : item.installation === "missing" ? "not installed or trusted here" : "not trusted in this project"}. ${item.installation === "missing" ? "Run" : "Review it, then run"} pal-cli plugin trust ${item.kind} ${item.id}${item.installation === "missing" ? ": it installs it for review" : ""}.`;
}

function rows(root: string, config: Config | null, kinds: readonly Kind[], home: string, readers?: ReadonlyMap<string, readonly string[]>): PluginRow[] {
  const sources = config?.sources ?? [];
  // The text names a source by its folder (cli/render.ts); the JSON keeps its alias.
  useSourcePaths(sources, root);
  const context = { root, pins: pluginPins(config), home };
  const all = listPlugins(context).map((found) => row(found, root, config, home, readers));
  // A needed plugin is on wherever a plugin that needs it is: its sources are theirs too, through any chain of needs.
  for (let changed = true; changed;) {
    changed = false;
    for (const item of all) for (const { plugin } of item.needs ?? []) {
      const needed = all.find((one) => `${one.kind}/${one.id}` === plugin);
      if (!needed) continue;
      if (!(needed.neededBy ??= []).includes(`${item.kind}/${item.id}`)) needed.neededBy.push(`${item.kind}/${item.id}`);
      const more = item.sources.filter((alias) => !needed.sources.includes(alias));
      if (more.length) { needed.sources = [...needed.sources, ...more].sort(); changed = true; }
    }
  }
  const out = all.filter((item) => kinds.includes(item.kind));
  for (const kind of kinds) {
    const ids = new Set(sources.flatMap((source) => named(source, kind)));
    for (const id of ids) if (!out.some((item) => item.kind === kind && item.id === id)) {
      out.push({ kind, id, origin: "missing", package: null, version: null, sources: sourcesUsing(sources, kind, id), trust: null, problem: notFound(kind, id, context).detail });
    }
  }
  if (kinds.includes("lang")) out.push(PAL_ROW);
  return out.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Each way on its own line, a real example last (an analyzer's view also names the program it would run now).
const LIST_FOOTER = "One plugin, with what it reads and its trust: pal-cli plugin show lang python\nWriting a language plugin: pal-cli docs plugins/lang";

/**
 * `plugin list [--kind k]`: every plugin with its origin, package, the sources using it and its trust. Loads only the
 * code of what is on without a line naming it, the way a command that maps the code loads it: a preinstalled template
 * engine that finds its source uses it, and a trusted framework plugin that reads the components of a source's language.
 */
export async function pluginList(root: string, only?: string, options: { home?: string } = {}): Promise<CommandResult> {
  const command = "plugin list";
  if (only !== undefined) {
    const bad = kindProblem(command, only);
    if (bad) return bad;
  }
  const loaded = projectConfig(command, root);
  if ("command" in loaded) return loaded;
  // A plugin that needs another gives it its sources: then every kind's sources are read, whichever kind is listed.
  const needs = anyNeeds(root, loaded.config, options.home ?? palHome());
  if (!only || only === "tpl-engine" || needs) await findAutoEngines(root, loaded.config, options.home ?? palHome());
  const readers = !only || only === "framework" || needs ? await componentReaders(root, loaded.config, options.home ?? palHome()) : undefined;
  const list = rows(root, loaded.config, only ? [only as Kind] : [...KINDS], options.home ?? palHome(), readers);
  if (!list.length) return done(command, { plugins: list }, `No ${only} plugins: none is local, pinned, global or preinstalled.\n\n${LIST_FOOTER}\n`);
  const languages = new Set((loaded.config?.sources ?? []).flatMap((source) => source.languages));
  const table = columns([["KIND", "ID", "ORIGIN", "PACKAGE", "SOURCES", "TRUST"], ...list.map((item) => [item.kind, item.id, originText(item),
    item.package ? `${item.package}@${item.version}` : "-", item.sources.map((alias) => folderOf(loaded.config, alias)).join(", ") || "-", item.trust ?? "-"])]);
  // Only what the project uses or holds itself needs the reminder: an unused pinned or preinstalled plugin runs nothing.
  // A framework plugin for a language of a source would read its components once trusted: until then it is skipped.
  const used = list.filter((item) => item.sources.length > 0 || item.origin === "local" || (item.kind === "framework" && item.for?.some((language) => languages.has(language))));
  // What a used plugin needs and lacks, with the command that fixes it: that command is then not said again below.
  const needNotes = used.flatMap((item) => (item.needs ?? []).flatMap(({ plugin, state, detail }) => {
    const text = needText({ ...splitNeed(plugin), state, ...(detail ? { detail } : {}) });
    return text ? [`${item.kind}/${item.id}: ${text}`] : [];
  }));
  const fixed = new Set(used.flatMap((item) => (item.needs ?? []).filter(({ state }) => state !== "there" && state !== "missing").map(({ plugin }) => plugin)));
  // Two packages that claim a needed plugin: the need's line names both, with how to keep one; it is not said twice.
  const conflicts = new Set(used.flatMap((item) => (item.needs ?? []).filter(({ state }) => state === "conflict").map(({ plugin }) => plugin)));
  // The plugins of one package share one trust: it is said once, naming them all.
  const said = new Set<string>();
  const trustNotes = used.flatMap((item) => {
    const note = trustNote(item);
    if (!note || fixed.has(`${item.kind}/${item.id}`) || said.has(`${item.kind}/${item.id}`)) return [];
    const together = (item.with ?? []).filter((one) => list.some((other) => `${other.kind}/${other.id}` === one && other.origin === item.origin && other.dir === item.dir));
    for (const one of together) said.add(one);
    return [together.length ? `${[`${item.kind}/${item.id}`, ...together].join(", ")}: one package, ${note}` : `${item.kind}/${item.id}: ${note}`];
  });
  const notes = [
    ...list.filter((item) => item.problem && !conflicts.has(`${item.kind}/${item.id}`)).map((item) => `${item.kind}/${item.id}: ${item.problem}`),
    ...list.flatMap((item) => { const note = shadowNote(item, loaded.config); return note ? [`${item.kind}/${item.id}: ${note}`] : []; }),
    ...list.flatMap((item) => formatNotes(item).map((note) => `${item.kind}/${item.id}: ${note}`)),
    ...needNotes,
    ...trustNotes,
    ...(list.some((item) => item.origin === "local") && ignoredByGit(root, `${LOCAL_PLUGINS}/x/package.json`) ? [gitNote(root)] : []),
  ];
  return done(command, { plugins: list }, `${table.join("\n")}\n${notes.length ? `\n${notes.join("\n")}\n` : ""}\n${LIST_FOOTER}\n`);
}

/** Whether any plugin the project can resolve needs another (`needs` in its manifest). */
function anyNeeds(root: string, config: Config | null, home: string): boolean {
  return listPlugins({ root, pins: pluginPins(config), home }).some((found) => found.manifest !== null && !("code" in found.manifest) && !!found.manifest.needs?.length);
}

/** A labelled list on rows of at most 100 columns, the later rows under the first item, as a wrapped `Features:` row is. */
function wrapped(label: string, items: readonly string[] | undefined): string[] {
  if (!items?.length) return [];
  const rows: string[] = [];
  const hang = " ".repeat(label.length + 2);
  let row = `${label}:`;
  items.forEach((item, at) => {
    const word = `${item}${at < items.length - 1 ? "," : ""}`;
    if (row.length + 1 + word.length > 100 && row.trim().length) { rows.push(row); row = `${hang}${word}`; }
    else row = `${row} ${word}`;
  });
  rows.push(row);
  return rows;
}

/** `plugin show <kind> <id>`: one plugin's origin, folder, trust and what it gives, with its topic. */
export async function pluginShow(root: string, kind: string, id: string, options: { home?: string; cwd?: string } = {}): Promise<CommandResult> {
  const command = "plugin show";
  const bad = kindProblem(command, kind);
  if (bad) return bad;
  const loaded = projectConfig(command, root);
  if ("command" in loaded) return loaded;
  const home = options.home ?? palHome();
  const typed = kind as Kind;
  const pins = pluginPins(loaded.config);
  const needs = anyNeeds(root, loaded.config, home);
  if (typed === "tpl-engine" || needs) await findAutoEngines(root, loaded.config, home);
  const readers = typed === "framework" || needs ? await componentReaders(root, loaded.config, home) : undefined;
  const base = rows(root, loaded.config, [typed], home, readers).find((item) => item.id === id);
  if (!base) return stopped(command, [unknown("show", typed, id, { root, pins, home })]);
  const details: Record<string, unknown> = {};
  let trust: string | null = base.trust;
  let problem = base.problem ?? null;
  const usable = (base.trust === "trusted" || base.trust === "preinstalled") && !problem && base.installation !== "missing";
  if (typed === "lang" && id === "pal") Object.assign(details, { extensions: [".pal"], features: ["diagnostics", "hover", "definition", "semanticTokens"], topic: "lang/pal" });
  else if (typed === "lang") {
    const adapter = usable ? await loadAdapter(id, pins.lang, { root, home, installedOnly: true, frameworkPins: pins.framework }) : null;
    const pinned = base.origin === "pinned" && base.installation === "installed" && base.dir ? readPackage(base.dir) : null;
    const topic = adapter && !("code" in adapter) ? `lang/${id}` : pinned && !("code" in pinned) && readAdapterGuide(pinned, id) !== null ? `lang/${id}` : null;
    if (adapter && !("code" in adapter)) Object.assign(details, { extensions: adapter.fileExtensions, features: adapter.features });
    // The facts it leaves to the contract's defaults (the bundled plugins leave none): what the lang kit's first case lists.
    const defaulted = adapter && !("code" in adapter) ? defaultedFacts(adapter) : [];
    if (defaulted.length) details["defaults"] = [...defaulted];
    if (adapter && "code" in adapter) problem = `${adapter.code} ${adapter.detail}`;
    if (topic) details["topic"] = topic;
  } else if (typed === "analyzer" && base.origin !== "missing" && !problem) {
    // Its code runs only once it is trusted (a preinstalled one always is); then it names the program it would run.
    const found = resolvePlugin(typed, id, { root, pins, home })!;
    const codeTrusted = found.origin === "preinstalled" || trustState(found, root, home) === "trusted";
    const analyzer = codeTrusted && base.installation !== "missing" ? await analyzerForTrust(found, { root, home, installedOnly: true }) : null;
    if (analyzer && "code" in analyzer) problem = `${analyzer.code} ${analyzer.detail}`;
    else if (analyzer) {
      const now = currentCommand(analyzer, root);
      const approved = readTrust(root, "analyzer", id, found.origin, home)?.command;
      details["runs"] = now ? `${now.argv.join(" ")} (found in ${now.found})` : "nothing: its program is not installed for this project";
      if (approved) details["approved"] = approved.join(" ");
      if (approved && now && JSON.stringify(approved) !== JSON.stringify(now.argv)) trust = "changed (program)";
      if (analyzer.spec.topic) details["topic"] = `analyzer/${id}`;
    } else details["runs"] = `named once its code is trusted: pal-cli plugin trust analyzer ${id} names it`;
  } else if (typed === "framework" && usable) {
    const framework = await loadFramework(id, ["*"], { root, home, pins, installedOnly: true, anyLanguage: true });
    if ("code" in framework) problem = `${framework.code} ${framework.detail}`;
    else {
      if (framework.spec.topic) details["topic"] = `framework/${id}`;
      // Its component readers are on without a frameworks line: say where, so the reader knows why its files are code.
      if (framework.components.length || framework.nativeComponents.length) {
        const extensions = framework.components.flatMap((format) => format.extensions);
        if (extensions.length) details["extensions"] = extensions;
        const on = (loaded.config?.sources ?? []).filter((source) => source.languages.some((language) => framework.manifest.for.includes(language)));
        const folders = (sources: typeof on) => sources.map((source) => (source.path === "." ? "./" : `${source.path}/`)).join(", ");
        // A source that names it reads its components all the same; with no entries to give, the line adds none (W003).
        const named = statesEntries(framework) ? [] : on.filter((source) => source.frameworks?.includes(id));
        const unnamed = on.filter((source) => !named.includes(source));
        if (unnamed.length) details["on"] = `${folders(unnamed)}, without a frameworks line: it reads their components (${statesEntries(framework) ? "its entries need frameworks" : "it states no entries"})`;
        if (named.length) details["named"] = `${folders(named)} (frameworks): it states no entries, so the line gives none (W003); it reads their components without it`;
      }
    }
  } else if (typed === "hub" && base.origin !== "missing" && !problem) {
    // The address it would contact, from the hub settings, and whether the project approved it; never the token.
    const context = await hubContext({ root, cwd: options.cwd ?? process.cwd(), home, forTrust: true });
    const approved = resolvePlugin(typed, id, { root, pins, home });
    const record = approved ? readTrust(root, "hub", id, approved.origin, home)?.address : undefined;
    if (record) details["approved"] = record;
    if (context.kind === "missing") details["settings"] = `none: ${context.file} is missing (pal-cli docs workflow/hub)`;
    else if (context.kind === "faults") details["settings"] = `${context.faults.length === 1 ? "1 fault" : `${context.faults.length} faults`}: pal-cli hub status names them`;
    else if (context.kind === "problem") problem = context.problem;
    else if (context.config.use !== id) details["settings"] = `${context.config.file} uses hub/${context.config.use}, not this one`;
    else {
      details["address"] = context.target.address;
      details["settings"] = `${context.config.file}: project ${context.config.project}, places ${context.config.places}, notes ${context.config.notes}, agreement ${context.config.agreement}, token ${context.config.tokenFrom ?? "not set"}`;
      if ("problem" in context.trust) trust = context.trust.state === "changed" ? "changed (address)" : "untrusted";
    }
  } else if (typed === "tpl-engine" && usable) {
    const engine = await loadTemplateEngine(id, null, { root, home, pins, installedOnly: true });
    if ("code" in engine) problem = `${engine.code} ${engine.detail}`;
    else {
      details["extensions"] = engine.extensions;
      // It reads the regions a framework that needs it hands it; with no extension, those alone.
      if (typeof engine.spec.readRegion === "function") details["regions"] = `those a framework that needs it hands it${engine.extensions.length ? "" : "; it walks no file as a template"}`;
      if (engine.spec.topic) details["topic"] = `tpl-engine/${id}`;
      // Turned on without a line in pal.toml: say why, so the reader knows how to turn it off.
      const auto = (loaded.config?.sources ?? []).filter((source) => !source.templates && autoEngines.get(source.alias)?.includes(id));
      if (auto.length) details["on"] = `${auto.map((source) => (source.path === "." ? "./" : `${source.path}/`)).join(", ")}, without a templates line: it finds the source uses it (templates = [] in a [[sources]] table turns it off)`;
    }
  }
  const found = base.origin === "builtin" || base.origin === "missing" ? null : resolvePlugin(typed, id, { root, pins, home });
  const folder = found ? `${reviewPath(found)}${base.installation === "missing" ? " (not installed)" : ""}` : null;
  // The grammar a language plugin parses with, and those another plugin's queries were written against (read from the manifest).
  const manifest = found?.manifest && !("code" in found.manifest) ? found.manifest : null;
  if (manifest?.grammar) details["grammar"] = manifest.grammar;
  if (manifest?.grammars && Object.keys(manifest.grammars).length) details["grammars"] = { ...manifest.grammars };
  const plugin = { ...base, ...details, trust, ...(folder ? { folder } : {}), ...(problem ? { problem } : {}) };
  const line = (label: string, value: unknown) => value === undefined || value === null || (Array.isArray(value) && !value.length) ? [] : [`${label}: ${Array.isArray(value) ? value.join(", ") : String(value)}`];
  const shadow = shadowNote(base, loaded.config);
  const next = problem ? null : trustNote({ ...base, trust: trust === "changed (program)" || trust === "changed (address)" ? "changed" : trust === "untrusted" ? "untrusted" : base.trust });
  const text = [
    `${typed}/${id} · ${originText(base)}${base.package ? ` · ${base.package}@${base.version}` : ""}`,
    ...line("Folder", folder), ...line("Works with", base.for), ...line("Sources", base.sources.map((alias) => folderOf(loaded.config, alias))), ...line("Trust", trust),
    ...(shadow ? [`${shadow[0]!.toUpperCase()}${shadow.slice(1)}`] : []),
    ...line("In its package", base.with), ...line("Needs", base.needs?.map(({ plugin, state }) => `${plugin} (${state})`)), ...line("Needed by", base.neededBy),
    ...line("Extensions", details["extensions"]), ...line("Reads regions", details["regions"]),
    ...formatNotes(base).map((note) => `${note[0]!.toUpperCase()}${note.slice(1)}`), ...line("Features", details["features"]),
    ...wrapped("Left to the contract's default", details["defaults"] as string[] | undefined), ...line("On in", details["on"]),
    ...line("Named in", details["named"]),
    ...line("Grammar", details["grammar"]),
    ...line("Grammars", details["grammars"] ? Object.entries(details["grammars"] as Record<string, string>).map(([language, grammar]) => `${language} ${grammar}`) : undefined),
    ...line("Would run", details["runs"]), ...line("Address", details["address"]), ...line("Approved", details["approved"]), ...line("Hub settings", details["settings"]),
    ...(details["topic"] ? [`Topic: pal-cli docs ${String(details["topic"])}`] : []),
    ...line("Problem", problem),
    ...(next ? [`${next[0]!.toUpperCase()}${next.slice(1)}`] : []),
    ...(base.needs ?? []).flatMap(({ plugin, state, detail }) => { const text = needText({ ...splitNeed(plugin), state, ...(detail ? { detail } : {}) }); return text ? [`It ${text}`] : []; }),
  ];
  return done(command, { plugin }, `${text.join("\n")}\n`);
}

/** `plugin remove <kind> <id>`: unpins it; refuses while a source still uses it and nothing would take its place. */
export function pluginRemove(root: string, kind: string, id: string, options: { home?: string } = {}): CommandResult {
  const command = "plugin remove";
  const bad = kindProblem(command, kind);
  if (bad) return bad;
  const typed = kind as Kind;
  const { config, diagnostics } = loadConfig(root);
  if (!config) return stopped(command, [], diagnostics);
  if (typed === "lang" && id === "pal") return stopped(command, ["lang/pal is built into pal-cli: there is nothing to remove."]);
  const home = options.home ?? palHome();
  const pins = pluginPins(config);
  const key = SOURCE_KEYS[typed];
  const users = sourcesUsing(config.sources, typed, id);
  const found = resolvePlugin(typed, id, { root, pins, home });
  if (found === null) return stopped(command, [unknown("remove", typed, id, { root, pins, home })]);
  const stopUsing = users.length && key ? ` To stop using it, take it out of ${key} in the [[sources]] of ${users.join(", ")}.` : "";
  if (found.origin === "preinstalled") return stopped(command, [`${typed}/${id} is preinstalled with pal-cli: there is nothing to remove.${stopUsing}`]);
  const file = join(root, CONFIG_FILE);
  const before = readFileSync(file, "utf8");
  const next = removeTableEntry(before, `plugins.${typed}`, id);
  const folder = reviewPath(found);
  if (found.origin === "local") {
    if (next === null) {
      const fallsBack = preinstalledPlugins().some((item) => item.kind === typed && item.ids.includes(id));
      // A package that lists several plugins goes with all of them.
      const others = found.manifest !== null && !("code" in found.manifest) ? (found.manifest.plugins ?? []).filter((one) => one !== `${typed}/${id}`) : [];
      const also = others.length ? ` It holds ${others.join(", ")} too (one package): they go with it.` : "";
      return stopped(command, [users.length && !fallsBack ? `${typed}/${id} is used by ${users.join(", ")}: take it out of ${key ?? "their [[sources]]"}, then delete the local folder ${folder}.${also}`
        : `${typed}/${id} is the local folder ${folder}: delete that folder to remove it.${fallsBack ? ` The preinstalled ${typed}/${id} is then used again.` : ""}${also}`]);
    }
    writeFileSync(file, next);
    return done(command, { removed: { kind: typed, id } }, `Removed the pin of ${typed}/${id} from ${CONFIG_FILE}. The local folder ${folder} is still used: delete it to remove the plugin.\n`);
  }
  const manifest = found.manifest !== null && !("code" in found.manifest) ? found.manifest : null;
  if (manifest?.plugins && manifest.plugins.length > 1) return removePackage(root, typed, id, found, manifest.plugins, pins, home);
  // Without the pin, a preinstalled plugin of the id would serve the sources: nothing breaks. Nor when the package of
  // another line provides it too (the other of two packages that claimed it).
  const fallback = preinstalledPlugins().some((item) => item.kind === typed && item.ids.includes(id));
  const rest = Object.fromEntries(Object.entries(pins[typed]).filter(([name]) => name !== id));
  const after = found.conflict ? resolvePlugin(typed, id, { root, pins: { ...pins, [typed]: rest }, home }) : null;
  const sibling = after?.via && after.manifest && !("code" in after.manifest) ? { ...after, manifest: after.manifest } : null;
  if (users.length && !fallback && !sibling) return stopped(command, [`${typed}/${id} is used by ${users.join(", ")}: take it out of ${key ?? "their [[sources]]"} first.`]);
  if (next === null) return stopped(command, [`${typed}/${id} is not pinned in ${CONFIG_FILE}.`]);
  writeFileSync(file, next);
  const then = sibling ? ` ${typed}/${id} of \`${sibling.manifest.name}@${sibling.manifest.version}\`, the package of ${sibling.via!.kind}/${sibling.via!.id}, is used now.`
    : fallback ? ` The preinstalled ${typed}/${id} is used again.` : "";
  return done(command, { removed: { kind: typed, id } }, `Removed ${typed}/${id} from ${CONFIG_FILE}.${then}\n`);
}

/**
 * `plugin remove` of a pinned or global package that lists several plugins: the lines of all of them that name this
 * package go together, refused while a source uses one that nothing would replace.
 */
function removePackage(root: string, typed: Kind, id: string, found: ResolvedPlugin, plugins: readonly string[], pins: Config["plugins"], home: string): CommandResult {
  const command = "plugin remove";
  const { config } = loadConfig(root);
  const lines = plugins.map(splitNeed).filter(({ kind, id: one }) => {
    const pin = Object.hasOwn(pins[kind], one) ? pins[kind][one] : undefined;
    if (pin === undefined) return false;
    if (found.origin === "global") return pin === "global" && resolvePlugin(kind, one, { root, pins, home })?.dir === found.dir;
    return pin !== "global" && pin.package === found.pin!.package && pin.version === found.pin!.version;
  });
  if (!lines.length) return stopped(command, [`${typed}/${id} is not pinned in ${CONFIG_FILE}.`]);
  const fallsBack = (kind: Kind, one: string) => preinstalledPlugins().some((item) => item.kind === kind && item.ids.includes(one));
  for (const { kind, id: one } of lines) {
    const users = sourcesUsing(config?.sources ?? [], kind, one);
    if (users.length && !fallsBack(kind, one)) {
      return stopped(command, [`${kind}/${one} is used by ${users.join(", ")}: take it out of ${SOURCE_KEYS[kind]} first (one package with ${typed}/${id}: they are removed together).`]);
    }
  }
  const file = join(root, CONFIG_FILE);
  let text = readFileSync(file, "utf8");
  for (const { kind, id: one } of lines) text = removeTableEntry(text, `plugins.${kind}`, one) ?? text;
  writeFileSync(file, text);
  const names = lines.map(({ kind, id: one }) => `${kind}/${one}`);
  const again = lines.filter(({ kind, id: one }) => fallsBack(kind, one)).map(({ kind, id: one }) => ` The preinstalled ${kind}/${one} is used again.`).join("");
  return done(command, { removed: { kind: typed, id }, plugins: names }, `Removed ${names.join(", ")} from ${CONFIG_FILE}${names.length > 1 ? " (one package)" : ""}.${again}\n`);
}

export interface TrustOptions {
  home?: string;
  /** Where the command runs: `PAL_HUB` is relative to it. */
  cwd?: string;
  install?: Installer;
  /** In a terminal: asks before trusting what the person could not review before the command (a pin it just installed, an analyzer's program). */
  confirm?: (question: string) => Promise<boolean>;
}

/**
 * `plugin trust <kind> <id>`: checks that the resolved plugin loads, then allows its code to run in this project.
 * A pin not installed yet is installed for review first: trust is recorded only for files that could be reviewed.
 */
export async function pluginTrust(root: string, kind: string, id: string, options: TrustOptions = {}): Promise<CommandResult> {
  const command = "plugin trust";
  const bad = kindProblem(command, kind);
  if (bad) return bad;
  const typed = kind as Kind;
  const loaded = projectConfig(command, root);
  if ("command" in loaded) return loaded;
  const home = options.home ?? palHome();
  const pins = pluginPins(loaded.config);
  if (typed === "lang" && id === "pal") return done(command, { trusted: null, reason: "builtin" }, "lang/pal is built into pal-cli: it needs no trust.\n");
  let found = resolvePlugin(typed, id, { root, pins, home });
  if (found === null) return stopped(command, [unknown("trust", typed, id, { root, pins, home })]);
  // A preinstalled analyzer's program and a preinstalled hub plugin's address still need approval.
  if (found.origin === "preinstalled" && typed !== "analyzer" && typed !== "hub") return done(command, { trusted: null, reason: "preinstalled" }, `${typed}/${id} is preinstalled with pal-cli: it needs no trust.\n`);
  if (found.origin === "pinned" && found.manifest === null) {
    const spec = `${found.pin!.package}@${found.pin!.version}`;
    try {
      (options.install ?? npmInstaller(typed))(spec, home);
    } catch (error) {
      return stopped(command, [`E003 ${spec} cannot be installed: ${firstLine(error)}`]);
    }
    found = resolvePlugin(typed, id, { root, pins, home })!;
    const review = `Installed ${spec} into ${found.dir} for review.`;
    if (!options.confirm) return done(command, { trusted: null, reason: "installed for review", dir: found.dir }, `${review} Review it, then run pal-cli plugin trust ${typed} ${id} again.\n`);
    if (!(await options.confirm(`${review} Trust it to run in this project? [y/N] `))) return done(command, { trusted: null, reason: "not confirmed", dir: found.dir }, "Not trusted.\n");
  }
  if (typed === "analyzer") return trustAnalyzer(root, found, home, options.confirm);
  if (typed === "hub") return trustHub(root, options.cwd ?? root, found, home, options.confirm);
  try {
    const result = await checkAndTrust(found, root, pins, home);
    if ("problem" in result) return stopped(command, [`Not trusted: ${result.problem}`]);
    return done(command, { trusted: { kind: typed, id, ids: result.ids, ...(result.plugins.some((one) => !one.startsWith(`${typed}/`)) ? { plugins: result.plugins } : {}), origin: found.origin, ...(found.origin === "pinned" ? { pin: whatOf(found) } : {}), hash: result.hash } }, `${trustedLine(result.label, whatOf(found), result.hash)}\n`);
  } catch (error) {
    return stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}

/** An analyzer's trust covers its code and the program it runs, recorded together; in a terminal it asks with the program shown. */
async function trustAnalyzer(root: string, found: ResolvedPlugin, home: string, confirm?: (question: string) => Promise<boolean>): Promise<CommandResult> {
  const command = "plugin trust";
  const analyzer = await analyzerForTrust(found, { root, home });
  if ("code" in analyzer) return stopped(command, [`Not trusted: ${analyzer.code} ${analyzer.detail}`]);
  const program = currentCommand(analyzer, root);
  if (program === null) return stopped(command, [`analyzer/${found.id} finds no program to run in this project. Install it first: pal-cli docs analyzer/${found.id}.`]);
  const runs = `${program.argv.join(" ")} (found in ${program.found})`;
  if (confirm && !(await confirm(`analyzer/${found.id} would run ${runs}. Approve it for this project? [y/N] `))) {
    return done(command, { trusted: null, reason: "not confirmed" }, "Not trusted.\n");
  }
  const base: TrustRecord = found.origin === "preinstalled" ? { preinstalled: true } : recordFor(found, home);
  const hash = "hash" in base ? base.hash : null;
  try {
    writeTrust(root, "analyzer", found.id, found.origin, { ...base, command: program.argv }, home);
  } catch (error) {
    return stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
  return done(command, { trusted: { kind: "analyzer", id: found.id, origin: found.origin, command: program.argv, found: program.found, ...(hash ? { hash } : {}) } },
    `${trustedLine(`analyzer/${found.id}`, whatOf(found), hash)}\nIt runs: ${runs}. A different program later needs this trust again.\n`);
}

/**
 * A hub plugin's trust covers its code and the address it would contact, recorded together; it shows the address and
 * what leaves the machine, and in a terminal asks first.
 */
async function trustHub(root: string, cwd: string, found: ResolvedPlugin, home: string, confirm?: (question: string) => Promise<boolean>): Promise<CommandResult> {
  const command = "plugin trust";
  const context = await hubContext({ root, cwd, home, forTrust: true });
  if (context.kind === "missing") return stopped(command, [`This project names no hub: ${context.file} is missing. Read pal-cli docs workflow/hub.`]);
  if (context.kind === "faults") return stopped(command, context.faults.map((one) => `${one.file}${one.line ? `:${one.line}` : ""}: ${one.text}`));
  if (context.kind === "problem") return stopped(command, [`Not trusted: ${context.problem}`]);
  if (context.config.use !== found.id) return stopped(command, [`${context.config.file} uses the hub plugin \`${context.config.use}\`, not \`${found.id}\`: run pal-cli plugin trust hub ${context.config.use}.`]);
  const lines = [`hub/${found.id} would contact ${context.target.address} for the project ${context.config.project}.`, ...context.target.sends, ...sendsWords(context.config)];
  if (confirm && !(await confirm(`${lines.join("\n")}\nApprove this address for this project? [y/N] `))) return done(command, { trusted: null, reason: "not confirmed" }, "Not trusted.\n");
  const base: TrustRecord = found.origin === "preinstalled" ? { preinstalled: true } : recordFor(found, home);
  const hash = "hash" in base ? base.hash : null;
  try {
    writeTrust(root, "hub", found.id, found.origin, { ...base, address: context.target.address }, home);
  } catch (error) {
    return stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
  return done(command, { trusted: { kind: "hub", id: found.id, origin: found.origin, address: context.target.address, ...(hash ? { hash } : {}) } },
    `${trustedLine(`hub/${found.id}`, whatOf(found), hash)}\n${lines.join("\n")}\nA different address later needs this trust again.\n`);
}

/** A source by its folder, as the text names it (`app/`); its alias when no source has it. */
function folderOf(config: Config | null, alias: string): string {
  const source = config?.sources.find((one) => `@${one.alias}` === alias);
  return source ? (source.path === "." ? "./" : `${source.path}/`) : alias;
}
