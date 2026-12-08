/**
 * The plugin registry: one resolver and loader for every kind. A plugin `<kind>/<id>` is found in the
 * first of four places: the project's `.pal/plugins/<kind>/<id>/`, a pin under `[plugins.<kind>]`, the user's global
 * `~/.pal/plugins/<kind>/<id>/` (named in `pal.toml` as `"global"`), or a package preinstalled with `pal-cli`.
 * Manifests are read without loading code; code loads only after its contract and trust are checked.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isKind, isPluginPackageName, type Kind, KINDS, PLUGIN_ID, SOURCE_KEYS } from "./kinds.js";
import { mainModule, type PluginPackage, type PluginProblem, checkContract, readManifest, readPackage } from "./manifest.js";
import { filesHash, globalDir, type Installer, npmInstaller, palHome, type Pin, pinnedDir, pinTrust, readTrust } from "./store.js";
import { regionReaderOf } from "./regions.js";
import type { NeededPlugins } from "@pal-lang/sdk";
import type { RegionReader } from "@pal-lang/sdk/tpl-engine";

/** A `[plugins.<kind>]` value: an exact pin, or `"global"` for `~/.pal/plugins/<kind>/<id>/`. */
export type PluginPin = Pin | "global";

/** Every kind's pins, by id, from `[plugins.<kind>]`. */
export type PluginPins = Readonly<Record<Kind, Readonly<Record<string, PluginPin>>>>;

export type Origin = "local" | "pinned" | "global" | "preinstalled";

export const LOCAL_PLUGINS = ".pal/plugins";

/** Where a plugin was found; `manifest` is read without loading code, and is a problem when it is unusable. */
export interface ResolvedPlugin {
  kind: Kind;
  id: string;
  origin: Origin;
  /** The package folder; for a pin not yet installed, where it will be installed. */
  dir: string;
  pin?: Pin;
  /** `null` for a pin not yet installed. */
  manifest: PluginPackage | PluginProblem | null;
  /**
   * The plugin whose folder or line of `pal.toml` reached the package, when it is not this one's own: a package that
   * lists several plugins serves all of them from where one of them is.
   */
  via?: { kind: Kind; id: string };
  /** Set when two different packages claim it at its level: `manifest` is then the error naming both. */
  conflict?: true;
}

export interface PluginContext {
  /** The project root, where `.pal/plugins/` lives and trust is recorded. */
  root?: string;
  pins?: Partial<Record<Kind, Readonly<Record<string, PluginPin>>>>;
  /** The store's home; `$PAL_HOME` or `~/.pal` by default. */
  home?: string;
  /** Preinstalled packages; `pal-cli`'s own by default. */
  preinstalled?: readonly PluginPackage[];
}

export const NO_PINS: PluginPins = { lang: {}, framework: {}, analyzer: {}, "tpl-engine": {}, hub: {} };

/**
 * The plugin packages `pal-cli` depends on and resolves last: its dependencies named as a plugin is (`@pal-lang/<kind>-<id>`), so core names
 * no ecosystem.
 */
export const PREINSTALLED_PLUGINS: readonly string[] = Object.keys(
  (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { dependencies?: Record<string, string> }).dependencies ?? {},
).filter(isPluginPackageName).sort();

let preinstalledManifests: PluginPackage[] | null = null;

/** The preinstalled plugins, found next to `pal-cli`: every plugin of each package, one entry each. */
export function preinstalledPlugins(): PluginPackage[] {
  preinstalledManifests ??= pluginsOfPackages(PREINSTALLED_PLUGINS.map((name) => ({ name, dir: packageRoot(name) })));
  return preinstalledManifests;
}

/**
 * Every plugin of the packages in these folders, in their order: a package that lists several plugins (`plugins`) gives
 * each of them, as `resolvePlugin` finds them, so every one of its plugins resolves where it is. Throws for a broken one.
 */
export function pluginsOfPackages(packages: readonly { name: string; dir: string }[]): PluginPackage[] {
  return packages.flatMap(({ name, dir }) => {
    const found = readPackage(dir);
    if ("code" in found) throw new Error(`the preinstalled plugin ${name} is broken: ${found.detail}`);
    return found;
  });
}

/** The directory of an installed package, from its resolved entry point. */
function packageRoot(name: string): string {
  let dir = dirname(fileURLToPath(import.meta.resolve(name)));
  for (;;) {
    const file = join(dir, "package.json");
    if (existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { name?: string }).name === name) return dir;
    if (dirname(dir) === dir) throw new Error(`cannot find the package directory of ${name}`);
    dir = dirname(dir);
  }
}

function provides(manifest: PluginPackage | PluginProblem | null, kind: Kind, id: string): manifest is PluginPackage {
  return manifest !== null && !("code" in manifest) && manifest.kind === kind && manifest.ids.includes(id);
}

function localDir(root: string, kind: Kind, id: string): string {
  return join(root, LOCAL_PLUGINS, kind, id);
}

/** The folders of `.pal/plugins/<kind>/` named as an id can be: a folder named otherwise (`MyPlugin`) is no plugin. */
function localIds(root: string, kind: Kind): string[] {
  const dir = join(root, LOCAL_PLUGINS, kind);
  try {
    return readdirSync(dir).filter((entry) => PLUGIN_ID.test(entry) && statSync(join(dir, entry)).isDirectory()).sort();
  } catch {
    return [];
  }
}

/** Every plugin of the package in a folder, or none when it has no readable manifest. */
function packageAt(dir: string): PluginPackage[] {
  if (!existsSync(join(dir, "package.json"))) return [];
  const all = readPackage(dir);
  return "code" in all ? [] : all;
}

/**
 * The packages reached at one level through another plugin's folder or line that also provide `<kind>/<id>`: a
 * package that lists its plugins (`plugins`) serves all of them from where one of them is; a local `lang` package that
 * reads several languages lives in the folder of one (as before).
 */
function otherClaims(kind: Kind, id: string, origin: "local" | "pinned" | "global", context: PluginContext, home: string): ResolvedPlugin[] {
  const out: ResolvedPlugin[] = [];
  const claim = (dir: string, via: { kind: Kind; id: string }, pin?: Pin) => {
    const entry = packageAt(dir).find((one) => provides(one, kind, id));
    if (entry && (entry.plugins !== undefined || (origin === "local" && kind === "lang" && via.kind === "lang"))) {
      out.push({ kind, id, origin, dir, ...(pin ? { pin } : {}), manifest: entry, via });
    }
  };
  for (const other of KINDS) {
    if (origin === "local") {
      for (const name of context.root === undefined ? [] : localIds(context.root, other)) {
        if (other !== kind || name !== id) claim(localDir(context.root!, other, name), { kind: other, id: name });
      }
      continue;
    }
    for (const [name, pin] of Object.entries(context.pins?.[other] ?? {})) {
      if (other === kind && name === id) continue;
      if (origin === "pinned" && pin !== "global") claim(pinnedDir(other, pin, home), { kind: other, id: name }, pin);
      if (origin === "global" && pin === "global") claim(globalDir(other, name, home), { kind: other, id: name });
    }
  }
  return out;
}

/** Whether two plugins come from one package: the same name and version. */
function samePackage(a: ResolvedPlugin, b: ResolvedPlugin): boolean {
  const [one, two] = [a.manifest as PluginPackage, b.manifest as PluginPackage];
  return one.name === two.name && one.version === two.version;
}

/**
 * The one plugin a level gives `<kind>/<id>` of the packages that claim it there, in order: the same package reached
 * twice is one, silently; two different packages are an error (E003) that names both, and PAL uses neither.
 */
function settle(kind: Kind, id: string, origin: Origin, claims: readonly ResolvedPlugin[]): ResolvedPlugin | null {
  const distinct: ResolvedPlugin[] = [];
  for (const claim of claims) if (!distinct.some((one) => samePackage(one, claim))) distinct.push(claim);
  if (distinct.length <= 1) return distinct[0] ?? null;
  return { ...distinct[0]!, manifest: { code: "E003", detail: conflict(kind, id, origin, distinct) }, conflict: true };
}

/** The error of two packages that claim one kind and id at one level, with how to keep one. */
function conflict(kind: Kind, id: string, origin: Origin, claims: readonly ResolvedPlugin[]): string {
  const name = (one: ResolvedPlugin) => {
    const manifest = one.manifest as PluginPackage;
    return `\`${manifest.name}@${manifest.version}\`${one.origin === "local" ? ` (${reviewPath(one)})` : ""}`;
  };
  const names = claims.map(name);
  const listed = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const count = claims.length === 2 ? "two packages, both" : `${claims.length} packages, all`;
  const line = (one: ResolvedPlugin) => one.via ?? { kind: one.kind, id: one.id };
  const fix = origin === "local" ? "keep one, and delete the other's folder"
    : origin === "preinstalled" ? `both come with pal-cli; a local folder or a pin of \`${kind}/${id}\` is used in their place (pal-cli docs setup/plugins)`
    : `keep one: run ${claims.map((one) => `pal-cli plugin remove ${line(one).kind} ${line(one).id}`).join(" or ")}`;
  return `\`${kind}/${id}\` is provided by ${count} ${origin}: ${listed}. PAL uses neither: ${fix}.`;
}

/**
 * The first of local, pinned, global and preinstalled that has `<kind>/<id>`; `null` when none does. A plugin's own
 * folder or line of `pal.toml` decides its level; a package that lists several plugins also serves them from where
 * one of them is. At one level, two different packages that claim it are an error; a later level is replaced.
 */
export function resolvePlugin(kind: Kind, id: string, context: PluginContext = {}): ResolvedPlugin | null {
  const home = context.home ?? palHome();
  if (context.root !== undefined) {
    const dir = localDir(context.root, kind, id);
    if (existsSync(join(dir, "package.json"))) {
      const direct: ResolvedPlugin = { kind, id, origin: "local", dir, manifest: readManifest(dir, kind) };
      return provides(direct.manifest, kind, id) ? settle(kind, id, "local", [direct, ...otherClaims(kind, id, "local", context, home)]) : direct;
    }
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      return { kind, id, origin: "local", dir, manifest: { code: "E003", detail: `\`${LOCAL_PLUGINS}/${kind}/${id}/\` has no \`package.json\`: a plugin folder needs one with a \`"pal"\` field (pal-cli docs plugins/${kind}).` } };
    }
    const local = settle(kind, id, "local", otherClaims(kind, id, "local", context, home));
    if (local) return local;
  }
  const pins = context.pins?.[kind] ?? {};
  const pin = Object.hasOwn(pins, id) ? pins[id] : undefined;
  if (pin !== undefined && pin !== "global") {
    const dir = pinnedDir(kind, pin, home);
    const direct: ResolvedPlugin = { kind, id, origin: "pinned", dir, pin, manifest: existsSync(join(dir, "package.json")) ? readManifest(dir, kind) : null };
    return provides(direct.manifest, kind, id) ? settle(kind, id, "pinned", [direct, ...otherClaims(kind, id, "pinned", context, home)]) : direct;
  }
  if (pin === "global") {
    const dir = globalDir(kind, id, home);
    if (existsSync(join(dir, "package.json"))) {
      const direct: ResolvedPlugin = { kind, id, origin: "global", dir, manifest: readManifest(dir, kind) };
      return provides(direct.manifest, kind, id) ? settle(kind, id, "global", [direct, ...otherClaims(kind, id, "global", context, home)]) : direct;
    }
    return settle(kind, id, "global", otherClaims(kind, id, "global", context, home))
      ?? { kind, id, origin: "global", dir, manifest: { code: "E003", detail: `There is no global plugin \`${kind}/${id}\` in \`${dir}\`.` } };
  }
  const reached = settle(kind, id, "pinned", otherClaims(kind, id, "pinned", context, home)) ?? settle(kind, id, "global", otherClaims(kind, id, "global", context, home));
  if (reached) return reached;
  const bundled = (context.preinstalled ?? preinstalledPlugins()).filter((manifest) => provides(manifest, kind, id));
  return settle(kind, id, "preinstalled", bundled.map((manifest) => ({ kind, id, origin: "preinstalled", dir: manifest.dir, manifest })));
}

/** Every plugin this project can resolve, of one kind or all: local folders, pins and preinstalled packages. */
export function listPlugins(context: PluginContext = {}, only?: Kind): ResolvedPlugin[] {
  const out: ResolvedPlugin[] = [];
  const home = context.home ?? palHome();
  // The packages that list their plugins, wherever a folder or a line reaches them: each serves all of its plugins.
  const listed: PluginPackage[] = [];
  for (const other of KINDS) {
    for (const name of context.root === undefined ? [] : localIds(context.root, other)) listed.push(...packageAt(localDir(context.root!, other, name)).filter((one) => one.plugins));
    for (const [name, pin] of Object.entries(context.pins?.[other] ?? {})) {
      listed.push(...packageAt(pin === "global" ? globalDir(other, name, home) : pinnedDir(other, pin, home)).filter((one) => one.plugins));
    }
  }
  for (const kind of only ? [only] : KINDS) {
    const ids = new Set<string>();
    if (context.root !== undefined) {
      for (const id of localIds(context.root, kind)) {
        ids.add(id);
        const dir = localDir(context.root, kind, id);
        const manifest = existsSync(join(dir, "package.json")) ? readManifest(dir, kind) : null;
        if (kind === "lang" && manifest && !("code" in manifest) && manifest.kind === kind) for (const other of manifest.ids) ids.add(other);
      }
    }
    for (const id of Object.keys(context.pins?.[kind] ?? {})) ids.add(id);
    for (const manifest of listed) if (manifest.kind === kind) for (const id of manifest.ids) ids.add(id);
    for (const manifest of context.preinstalled ?? preinstalledPlugins()) if (manifest.kind === kind) for (const id of manifest.ids) ids.add(id);
    for (const id of [...ids].sort()) {
      const found = resolvePlugin(kind, id, context);
      if (found) out.push(found);
    }
  }
  return out;
}

/**
 * Whether this project may run the plugin's code: preinstalled always; anything else by the hash of its files, a pin
 * also by its exact version. A pin not installed yet is checked again once it is.
 */
export function isTrusted(found: ResolvedPlugin, root: string | undefined, home = palHome()): boolean {
  return trustState(found, root, home) === "trusted";
}

/**
 * The folder whose files trust covers: a local or global plugin's own folder, or everything a pin installed (the
 * package with its dependencies), since all of it can run.
 */
export function trustedFiles(found: ResolvedPlugin, home = palHome()): string {
  if (found.origin !== "pinned") return found.dir;
  // The store folder's `node_modules`, above the package's own folder (`<store>/node_modules/<package>`).
  return found.pin!.package.split("/").reduce((dir) => dirname(dir), found.dir);
}

/** The hash trust records for a resolved plugin, of the files `trustedFiles` names. */
export function trustHash(found: ResolvedPlugin, home = palHome()): string {
  return filesHash(trustedFiles(found, home));
}

/** Trusted; never trusted from this origin (or another pinned version); or changed since it was trusted. */
export function trustState(found: ResolvedPlugin, root: string | undefined, home = palHome()): "trusted" | "untrusted" | "changed" {
  if (found.origin === "preinstalled") return "trusted";
  if (root === undefined) return "untrusted";
  const record = found.origin === "pinned" ? pinTrust(root, found.kind, found.id, found.pin!, home) : readTrust(root, found.kind, found.id, found.origin, home);
  if (record === null || !("hash" in record)) return "untrusted";
  if (found.origin === "pinned" && found.manifest === null) return "trusted";
  return existsSync(found.dir) && record.hash === trustHash(found, home) ? "trusted" : "changed";
}

/** When `<kind>/<id>` is missing but a plugin of another kind has that id: the problem, naming where it belongs. */
export function otherKind(kind: Kind, id: string, context: PluginContext): PluginProblem | null {
  for (const other of KINDS) {
    if (other === kind || resolvePlugin(other, id, context) === null) continue;
    const key = SOURCE_KEYS[other];
    return { code: "E003", detail: `\`${id}\` is ${other === "analyzer" ? "an" : "a"} ${other} plugin, not ${kind === "analyzer" ? "an" : "a"} ${kind} one${key ? `: list it under \`${key}\` in its [[sources]] table` : ""}.` };
  }
  return null;
}

/** The problem for `<kind>/<id>` when nothing resolves it. */
export function notFound(kind: Kind, id: string, context: PluginContext): PluginProblem {
  const global = globalDir(kind, id, context.home ?? palHome());
  if (existsSync(join(global, "package.json"))) {
    return { code: "E003", detail: `There is a global plugin \`${kind}/${id}\` in ${global}, but \`pal.toml\` does not name it: add \`${id} = "global"\` under \`[plugins.${kind}]\`.` };
  }
  return otherKind(kind, id, context)
    ?? { code: "E003", detail: `No ${kind} plugin \`${id}\`: none is local, pinned under \`[plugins.${kind}]\`, global or preinstalled. Add one with \`pal-cli plugin add ${kind} ${id}\`, or write one: pal-cli docs plugins/${kind}.` };
}

export interface PluginLoadOptions extends PluginContext {
  /** `plugin trust` only: the person is approving the plugin now, so its trust is not required yet. */
  trustedNow?: boolean;
  /** How a pinned version missing from the store is installed on first use. */
  install?: Installer;
  /** Inspect locally available packages without installing a missing pin. */
  installedOnly?: boolean;
}

/** A plugin whose contract and trust were checked, with its main module loaded. */
export interface LoadedPlugin {
  found: ResolvedPlugin;
  manifest: PluginPackage;
  /** The main module's default export. */
  exported: unknown;
  /** The plugins its manifest `needs`, each loaded with it, or why not; empty when it needs none. */
  needed: readonly LoadedNeed[];
}

/** A plugin a manifest `needs`, as loading it with the dependant went. */
export interface LoadedNeed {
  kind: Kind;
  id: string;
  /** Found, trusted, of a contract this `pal-cli` implements, its main module imported (or being loaded already). */
  there: boolean;
  loaded: LoadedPlugin | null;
  problem: PluginProblem | null;
}

/** `<kind>/<id>` of a `needs` item. */
export function splitNeed(need: string): { kind: Kind; id: string } {
  const at = need.indexOf("/");
  return { kind: need.slice(0, at) as Kind, id: need.slice(at + 1) };
}

/** How a needed plugin stands, read without running code: there, or why not. */
export type NeedState = "there" | "missing" | "untrusted" | "changed" | "not installed" | "broken" | "conflict";

/**
 * How `<kind>/<id>`, which a manifest `needs`, stands in this project, from its manifest and trust alone (no code
 * runs): what `plugin list`, `plugin show` and `status` say of it.
 */
export function needStatus(need: string, context: PluginContext): { kind: Kind; id: string; state: NeedState; found: ResolvedPlugin | null; detail?: string } {
  const { kind, id } = splitNeed(need);
  const found = resolvePlugin(kind, id, context);
  if (found === null) return { kind, id, state: "missing", found };
  // Two packages claim it at its level: the error naming both, with how to keep one.
  if (found.conflict && found.manifest && "code" in found.manifest) return { kind, id, state: "conflict", found, detail: found.manifest.detail };
  if (found.origin === "pinned" && found.manifest === null) return { kind, id, state: "not installed", found };
  const trust = trustState(found, context.root, context.home ?? palHome());
  if (found.manifest !== null && !("code" in found.manifest) && trust !== "trusted") return { kind, id, state: trust, found };
  const ready = prepare(found, { ...context, trustedNow: true, installedOnly: true });
  return { kind, id, state: "code" in ready ? "broken" : "there", found };
}

/**
 * What a dependant lacks, said after its name: the needed plugin, why it is not there, and the command that fixes it
 * (of a conflict, the error naming both packages, `detail`).
 */
export function needText(status: { kind: Kind; id: string; state: NeedState; detail?: string }): string | null {
  const { kind, id } = status;
  const which = `needs ${kind}/${id}, which`;
  switch (status.state) {
    case "there": return null;
    case "missing": return `${which} is missing; it works without it. Run pal-cli plugin add ${kind} ${id}.`;
    case "untrusted": return `${which} is not trusted in this project; it works without it. Review it, then run pal-cli plugin trust ${kind} ${id}.`;
    case "changed": return `${which} changed since it was trusted; it works without it. Review it, then run pal-cli plugin trust ${kind} ${id}.`;
    case "not installed": return `${which} is not installed or trusted here; it works without it. Run pal-cli plugin trust ${kind} ${id}: it installs it for review.`;
    case "broken": return `${which} cannot be loaded; it works without it. See pal-cli plugin show ${kind} ${id}.`;
    case "conflict": return `${which} PAL does not use; it works without it. ${status.detail ?? `See pal-cli plugin show ${kind} ${id}.`}`;
  }
}

/**
 * Whether a plugin and its needs were loaded, and the region reader of each template engine among them that reads
 * regions: what a dependant's code is told (`NeededPlugins` of `@pal-lang/sdk`).
 */
export function neededPlugins(needed: readonly LoadedNeed[]): NeededPlugins {
  const there = new Set(needed.filter((one) => one.there).map((one) => `${one.kind}/${one.id}`));
  const readers = new Map<string, RegionReader | null>(needed.flatMap((one) => one.kind === "tpl-engine" && one.there && one.loaded ? [[`${one.kind}/${one.id}`, regionReaderOf(one.loaded.exported)] as const] : []));
  return { has: (plugin: string) => there.has(plugin), regionReader: (plugin: string) => readers.get(plugin) ?? null };
}

const modules = new Map<string, Promise<unknown>>();

function trustCommand(found: ResolvedPlugin): string {
  return `pal-cli plugin trust ${found.kind} ${found.id}`;
}

/**
 * Resolves `<kind>/<id>`, checks that it is trusted, installs a missing pin, checks its manifest and contract, and
 * imports its main module. Each package's module loads once per process (a changed local folder loads again).
 */
export async function loadPlugin(kind: Kind, id: string, options: PluginLoadOptions = {}, loading: ReadonlySet<string> = new Set()): Promise<LoadedPlugin | PluginProblem> {
  const found = resolvePlugin(kind, id, options);
  if (found === null) return notFound(kind, id, options);
  const prepared = prepare(found, options);
  if ("code" in prepared) return prepared;
  let exported: unknown;
  try {
    exported = await importMain(prepared, found, options.home);
  } catch (error) {
    return { code: "E003", detail: `\`${prepared.name}@${prepared.version}\` cannot be loaded: ${firstLine(error)}` };
  }
  return { found, manifest: prepared, exported, needed: await loadNeeds(prepared, options, new Set([...loading, `${kind}/${id}`])) };
}

/**
 * Loads the plugins a manifest `needs` by the usual order, each with its own trust (trusting the dependant now trusts
 * none of them). One already being loaded (a need of a need that needs it back) counts as there. The dependant loads
 * whether they do or not.
 */
async function loadNeeds(manifest: PluginPackage, options: PluginLoadOptions, loading: ReadonlySet<string>): Promise<LoadedNeed[]> {
  const out: LoadedNeed[] = [];
  const { trustedNow: _now, ...rest } = options;
  for (const need of manifest.needs ?? []) {
    const { kind, id } = splitNeed(need);
    if (loading.has(need)) {
      out.push({ kind, id, there: true, loaded: null, problem: null });
      continue;
    }
    const result = await loadPlugin(kind, id, rest, loading);
    out.push("code" in result ? { kind, id, there: false, loaded: null, problem: result } : { kind, id, there: true, loaded: result, problem: null });
  }
  return out;
}

/** How a message names a resolved plugin: its kind and id, with where it is. */
export function describe(found: ResolvedPlugin): string {
  const label = `\`${found.kind}/${found.id}\``;
  if (found.origin === "pinned") return `the pinned plugin ${label} (\`${found.pin!.package}@${found.pin!.version}\`)`;
  return `the ${found.origin} plugin ${label}`;
}

/** Where to review a plugin's files: a local one by its path in the project. */
export function reviewPath(found: ResolvedPlugin): string {
  return found.origin === "local" ? `${LOCAL_PLUGINS}/${found.via?.kind ?? found.kind}/${found.dir.split(/[\\/]/).pop()}/` : found.dir;
}

function untrusted(found: ResolvedPlugin, state: "untrusted" | "changed"): PluginProblem {
  const what = describe(found);
  if (found.kind === "hub") {
    return { code: "E006", detail: `${what[0]!.toUpperCase()}${what.slice(1)} ${state === "changed" ? "changed since it was trusted" : "is not trusted for this project on this machine"}. Review its files in ${reviewPath(found)} (what it imports and where it sends: a hub plugin reaches only the hub's address), then run \`${trustCommand(found)}\`, which also shows and approves that address. Only the hub commands wait for it; every other command reads the project as before.` };
  }
  return { code: "E006", detail: `${what[0]!.toUpperCase()}${what.slice(1)} ${state === "changed" ? "changed since it was trusted" : "is not trusted for this project on this machine"}. Review its files in ${reviewPath(found)} (what it imports, whether it runs programs or reaches the network: a language plugin needs neither), then run \`${trustCommand(found)}\`; each person trusts it once on their machine. Until then no command reads this project: pal-cli docs workflow/without-cli says how to follow PAL from its files by hand.` };
}

/** Trust, installation, manifest and contract: everything before running a plugin's code. */
export function prepare(found: ResolvedPlugin, options: PluginLoadOptions = {}): PluginPackage | PluginProblem {
  const home = options.home ?? palHome();
  if (found.origin === "local" || found.origin === "global") {
    if (found.manifest === null || "code" in found.manifest) return found.manifest ?? { code: "E003", detail: `There is no package in \`${found.dir}\`.` };
  }
  if (found.origin !== "preinstalled" && !options.trustedNow) {
    const state = trustState(found, options.root, home);
    if (state !== "trusted" && found.origin === "pinned" && found.manifest === null) {
      // A fresh clone: nothing to review yet. Trust installs it, for review before it is trusted.
      return { code: "E006", detail: `${describe(found)[0]!.toUpperCase()}${describe(found).slice(1)} is not installed or trusted here: run \`${trustCommand(found)}\`, which installs it for review.` };
    }
    if (state !== "trusted") return untrusted(found, state);
  }
  let manifest = found.manifest;
  if (found.origin === "pinned") {
    const spec = `${found.pin!.package}@${found.pin!.version}`;
    if (manifest === null) {
      if (options.installedOnly) return { code: "E003", detail: `The plugin \`${spec}\` is not installed yet: \`${trustCommand(found)}\` installs it for review.` };
      try {
        (options.install ?? npmInstaller(found.kind))(spec, home);
      } catch (error) {
        return { code: "E003", detail: `The plugin \`${spec}\` pinned for \`${found.id}\` is not installed and cannot be installed: ${firstLine(error)}.` };
      }
      const dir = pinnedDir(found.kind, found.pin!, home);
      found.dir = dir;
      manifest = found.manifest = existsSync(join(dir, "package.json")) ? readManifest(dir) : { code: "E003", detail: `The installed package \`${spec}\` is missing from the store.` };
      // Trusted before it was installed: what npm gave must be the files that were trusted.
      if (!options.trustedNow && !("code" in manifest)) {
        const state = trustState(found, options.root, home);
        if (state !== "trusted") return untrusted(found, state);
      }
    }
    if (!("code" in manifest) && (manifest.name !== found.pin!.package || manifest.version !== found.pin!.version || !manifest.ids.includes(found.id))) {
      manifest = { code: "E003", detail: `The installed plugin does not match \`${spec}\` for \`${found.id}\`.` };
    }
    if ("code" in manifest) return manifest.code === "E003" ? { code: "E003", detail: `The plugin \`${spec}\` pinned for \`${found.id}\` cannot be loaded. ${manifest.detail}` } : manifest;
  }
  if (manifest === null || "code" in manifest) return manifest ?? { code: "E003", detail: `There is no package in \`${found.dir}\`.` };
  if (manifest.kind !== found.kind) {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` is a plugin of kind \`${manifest.kind}\`, used as \`${found.kind}\`.` };
  }
  const contract = checkContract(manifest);
  if (contract) return contract;
  if (!manifest.ids.includes(found.id)) {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` is ${found.origin === "pinned" ? "pinned" : "used"} for \`${found.id}\`, but declares only ${manifest.ids.map((one) => `\`${one}\``).join(", ")}.` };
  }
  return manifest;
}

function realOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

const guardedRoots = new Set<string>();
let guarding = false;

/**
 * Lets a plugin's code import only files of its own trusted folder (and Node's built-in modules): trust hashes that
 * folder, so a file outside it, in a parent `node_modules` or behind a symlink, would run unreviewed. A `.git`
 * folder is not hashed, so nothing may be imported from one either.
 */
function guard(root: string): void {
  guardedRoots.add(root);
  if (guarding) return;
  guarding = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      const parent = context.parentURL;
      if (!parent?.startsWith("file:") || !result.url.startsWith("file:")) return result;
      const from = realOr(fileURLToPath(parent));
      const owner = [...guardedRoots].find((root) => inside(from, root));
      if (owner === undefined) return result;
      const to = realOr(fileURLToPath(result.url));
      if (!inside(to, owner) || to.slice(owner.length).split(sep).includes(".git")) {
        throw new Error(`a plugin may run only files of its own folder ${owner}, and \`${specifier}\` is ${to}`);
      }
      return result;
    },
  });
}

/**
 * Imports a package's main module once per process; a local or global folder again when its files changed. The code
 * of anything but a preinstalled plugin may import only files of the folder its trust covers.
 */
export function importMain(manifest: PluginPackage, found: Pick<ResolvedPlugin, "origin" | "kind" | "pin" | "dir">, home = palHome()): Promise<unknown> {
  const mutable = found.origin === "local" || found.origin === "global";
  const file = entry(manifest);
  if (found.origin !== "preinstalled") {
    const root = realOr(trustedFiles(found as ResolvedPlugin, home));
    if (!inside(realOr(file), root)) return Promise.reject(new Error(`its main module ${file} is outside its folder`));
    guard(root);
  }
  // By its main module: two plugins of one package each have their own.
  const key = `${resolve(file)}${mutable ? `#${filesHash(manifest.dir)}` : ""}`;
  let made = modules.get(key);
  if (made === undefined) {
    const url = pathToFileURL(file);
    if (mutable) url.search = `v=${key.slice(key.indexOf("#") + 1, key.indexOf("#") + 13)}`;
    made = import(url.href).then((module: { default?: unknown }) => module.default);
    made.catch(() => modules.delete(key));
    modules.set(key, made);
  }
  return made;
}

/** The main module of a package, from `exports` or `main`. */
export function entry(manifest: PluginPackage): string {
  // A plugin of a package that lists several may name its own module.
  if (manifest.main !== undefined) return join(manifest.dir, manifest.main);
  return join(manifest.dir, mainModule(JSON.parse(readFileSync(join(manifest.dir, "package.json"), "utf8")) as { exports?: unknown; main?: unknown }));
}

export function firstLine(error: unknown): string {
  const text = error instanceof Error ? (("stderr" in error && String(error.stderr).trim()) || error.message) : String(error);
  return text.split("\n")[0]!.trim();
}

/** Parses `<kind>/<id>` or a kind; `null` when the kind is unknown. */
export function parseKind(value: string): Kind | null {
  return isKind(value) ? value : null;
}
