/**
 * Languages as `lang` pluginies: a language adapter is found and loaded by the plugin registry like any
 * other plugin, then built into a `LanguageAdapter` from its spec or factory.
 */
import { isAbsolute, join, relative, sep } from "node:path";
import { realpathSync, readFileSync, statSync } from "node:fs";
import { type AdapterFactory, type AdapterSpec, type LanguageAdapter } from "../language/contract.js";
import { host } from "../language/host.js";
import { adapterFromSpec, withContributions } from "../language/queries.js";
import { componentContributors, type LoadedFramework, orderedContributors } from "./framework.js";
import { type PluginPackage, checkContract, readManifest } from "./manifest.js";
import { filesHash } from "./store.js";
import { type PluginPin, importMain, notFound, preinstalledPlugins, prepare, resolvePlugin, firstLine } from "./registry.js";
import { type Installer, palHome, type Pin, pinnedDir } from "./store.js";

export type { Pin } from "./store.js";

/** The adapter packages `pal-cli` depends on and loads like any other. */
export const PREINSTALLED: readonly string[] = preinstalledPlugins().filter((manifest) => manifest.kind === "lang").map((manifest) => manifest.name);

/** An adapter package on disk, with its `pal` declaration read from `package.json`. */
export interface AdapterPackage {
  name: string;
  version: string;
  dir: string;
  /** From the manifest: its contract, the language ids it reads, its tooling and build output directories and the files its tools write. */
  declaration: { contract: number; languages: readonly string[]; ignoredDirectories?: readonly string[]; outputDirectories?: readonly string[]; generatedFiles?: readonly string[] };
}

export type AdapterProblem = { code: "E003" | "E006"; detail: string; at?: "source" };

function toPackage(manifest: PluginPackage): AdapterPackage {
  const ignored = manifest.ignoredDirectories ? { ignoredDirectories: manifest.ignoredDirectories } : {};
  const outputs = manifest.outputDirectories ? { outputDirectories: manifest.outputDirectories } : {};
  const generated = manifest.generatedFiles ? { generatedFiles: manifest.generatedFiles } : {};
  return { name: manifest.name, version: manifest.version, dir: manifest.dir, declaration: { contract: manifest.contract, languages: manifest.ids, ...ignored, ...outputs, ...generated } };
}

/** Reads an adapter package's declaration without loading any of its code. */
export function readPackage(dir: string): AdapterPackage | AdapterProblem {
  const found = readManifest(dir, "lang");
  if ("code" in found) return found;
  if (found.kind !== "lang") return { code: "E003", detail: `\`${found.name}\` is a \`${found.kind}\` plugin, not a PAL adapter.` };
  return checkContract(found) ?? toPackage(found);
}

/** Read a pin's installed metadata without installing or importing it. */
export function installedAdapter(pin: Pin, language: string, home = palHome()): AdapterPackage | AdapterProblem | null {
  const found = resolvePlugin("lang", language, { pins: { lang: { [language]: pin } }, home, preinstalled: [] });
  if (found === null || found.manifest === null) return null;
  const read = readPackage(found.dir);
  if ("code" in read) return read;
  if (read.name !== pin.package || read.version !== pin.version || !read.declaration.languages.includes(language)) {
    return { code: "E003", detail: `The installed adapter does not match \`${pin.package}@${pin.version}\` for \`${language}\`.` };
  }
  return read;
}

/** A static language guide stays inside the package even if npm installed a link. */
export function readAdapterGuide(adapter: AdapterPackage, language: string): string | null {
  try {
    const root = realpathSync(adapter.dir);
    const path = realpathSync(join(root, "docs", "lang", `${language}.md`));
    const inside = relative(root, path);
    if (isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`) || !statSync(path).isFile()) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The preinstalled adapter packages, found next to `pal-cli`. */
export function preinstalled(): AdapterPackage[] {
  return preinstalledPlugins().filter((manifest) => manifest.kind === "lang").map(toPackage);
}

export type AdapterLookup =
  | { kind: "preinstalled"; package: AdapterPackage }
  | { kind: "pinned"; pin: Pin }
  | { kind: "local" | "global"; dir: string }
  | null;

/** Where a language's adapter comes from: a local folder, a pin, a global folder, else the preinstalled one. */
export function findAdapter(language: string, pins: Readonly<Record<string, PluginPin>>, root?: string): AdapterLookup {
  const found = resolvePlugin("lang", language, { pins: { lang: pins }, ...(root === undefined ? {} : { root }) });
  if (found === null) return null;
  if (found.origin === "pinned") return { kind: "pinned", pin: found.pin! };
  if (found.origin === "preinstalled") return { kind: "preinstalled", package: toPackage(found.manifest as PluginPackage) };
  return { kind: found.origin, dir: found.dir };
}

export interface LoadOptions {
  /** The local workspace where a third-party package must have been trusted. */
  root?: string;
  /** The plugin store's home; `$PAL_HOME` or `~/.pal` by default. */
  home?: string;
  /** How a pinned version missing from the store is installed on first use. */
  install?: Installer;
  /** Discovery can inspect locally available packages without installing a missing pin. */
  installedOnly?: boolean;
  /** `plugin trust` only: the person is approving the plugin now, so its trust is not required yet. */
  trustedNow?: boolean;
  /**
   * The project's `[plugins.framework]` pins: framework plugins pinned there or named `"global"` may contribute
   * component formats and readers, beside the preinstalled ones and the project's local folders.
   */
  frameworkPins?: Readonly<Record<string, PluginPin>>;
  /**
   * Framework plugins given as loaded (the framework kit's spec under test): they contribute their component formats
   * and readers to the languages of their `for`, as a preinstalled one would.
   */
  contributors?: readonly LoadedFramework[];
}

const factories = new Map<Promise<unknown>, Promise<readonly LanguageAdapter[]>>();

/**
 * Loads the adapter for a language id through the plugin registry: a local folder, the pinned package
 * (installed into the store on first use), a global folder, else the preinstalled one. Each package's factory
 * runs once per process.
 */
export async function loadAdapter(language: string, pins: Readonly<Record<string, PluginPin>>, options: LoadOptions = {}): Promise<LanguageAdapter | AdapterProblem> {
  const context = { pins: { lang: pins }, ...(options.root === undefined ? {} : { root: options.root }), ...(options.home === undefined ? {} : { home: options.home }) };
  const found = resolvePlugin("lang", language, context);
  if (found === null) return notFound("lang", language, context);
  const manifest = prepare(found, { ...context, ...(options.install ? { install: options.install } : {}), ...(options.installedOnly ? { installedOnly: true } : {}), ...(options.trustedNow ? { trustedNow: true } : {}) });
  if ("code" in manifest) return manifest;
  let adapters: readonly LanguageAdapter[];
  try {
    adapters = await factory(importMain(manifest, found, options.home));
  } catch (error) {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` cannot be loaded: ${firstLine(error)}` };
  }
  const adapter = adapters.find((item) => item.languageId === language);
  if (adapter === undefined) return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` declares \`${language}\` but its factory returns no adapter for it.` };
  // A local or global plugin can change without a new version: its scans are keyed by its files too.
  const mutable = found.origin === "local" || found.origin === "global";
  const identity = `${manifest.name}@${manifest.version}#${language}${mutable ? `#${filesHash(manifest.dir)}` : ""}`;
  // Framework plugins that read components of this language: their formats and readers after the language's own. The
  // scans are keyed by them too; with none, the adapter and its key are the language plugin's alone.
  const contributors = orderedContributors([...await componentContributors(language, {
    pins: { framework: options.frameworkPins ?? {} },
    ...(options.root === undefined ? {} : { root: options.root }), ...(options.home === undefined ? {} : { home: options.home }),
  }), ...(options.contributors ?? []).filter((one) => one.manifest.for.includes(language) && (one.components.length || one.nativeComponents.length))]);
  const key = contributors.map((one) => one.identity).join("+");
  const made = contributors.length ? contributed(adapter, key, contributors) : null;
  if (made === null) {
    identities.set(adapter, identity);
    return adapter;
  }
  identities.set(made, `${identity}+${key}`);
  unused.set(made, unusedOf(language, adapter, contributors));
  contributorsBy.set(made, contributors);
  return made;
}

const contributorsBy = new WeakMap<LanguageAdapter, readonly LoadedFramework[]>();

/** The framework plugins whose formats and readers the adapter `loadAdapter` returned holds, in their order. */
export function adapterContributors(adapter: LanguageAdapter): readonly LoadedFramework[] {
  return contributorsBy.get(adapter) ?? [];
}

const identities = new WeakMap<LanguageAdapter, string>();

/** A component format a framework plugin states for an extension the adapter reads otherwise, and who reads it. */
export interface UnusedFormat {
  /** The plugin whose format is not used: `framework/<id>`. */
  readonly plugin: string;
  readonly extension: string;
  /** Who reads the extension: the language (`lang/<id>`, its own extension or format) or an earlier plugin. */
  readonly usedBy: string;
}

const unused = new WeakMap<LanguageAdapter, readonly UnusedFormat[]>();

/**
 * The formats framework plugins contribute that the adapter `loadAdapter` returned does not use: an extension the
 * language reads itself, or one an earlier plugin (in componentOrder, then id) took. Empty when none clash.
 */
export function unusedFormats(adapter: LanguageAdapter): readonly UnusedFormat[] {
  return unused.get(adapter) ?? [];
}

/** The rule `withContributions` follows, said: the language's extensions first, then each plugin's in order. */
function unusedOf(language: string, own: LanguageAdapter, contributors: readonly LoadedFramework[]): UnusedFormat[] {
  const taken = new Map<string, string>([...own.fileExtensions, ...own.exactModuleExtensions ?? []].map((ext) => [ext, `lang/${language}`]));
  const out: UnusedFormat[] = [];
  for (const { id, components } of contributors) {
    const plugin = `framework/${id}`;
    for (const extension of components.flatMap((format) => format.extensions)) {
      const usedBy = taken.get(extension);
      if (usedBy === undefined) taken.set(extension, plugin);
      else if (usedBy !== plugin) out.push({ plugin, extension, usedBy });
    }
  }
  return out;
}

/** Each adapter with framework plugins' contributions, by the plugins' identities: built once per process. */
const withFrameworks = new WeakMap<LanguageAdapter, Map<string, LanguageAdapter | null>>();

function contributed(adapter: LanguageAdapter, key: string, contributors: readonly LoadedFramework[]): LanguageAdapter | null {
  let made = withFrameworks.get(adapter);
  if (made === undefined) withFrameworks.set(adapter, made = new Map());
  if (!made.has(key)) made.set(key, withContributions(adapter, contributors));
  return made.get(key)!;
}

/** The package, version and language of an adapter `loadAdapter` returned; `null` for one made otherwise, whose scans are not cached. */
export function adapterIdentity(adapter: LanguageAdapter): string | null {
  return identities.get(adapter) ?? null;
}

function factory(module: Promise<unknown>): Promise<readonly LanguageAdapter[]> {
  let made = factories.get(module);
  if (made === undefined) {
    made = (async () => {
      const exported = (await module) as AdapterFactory | AdapterSpec | readonly AdapterSpec[] | undefined;
      if (typeof exported === "function") {
        const result = await exported(host);
        return Array.isArray(result) ? result : [result as LanguageAdapter];
      }
      if (typeof exported !== "object" || exported === null) throw new Error("its main module's default export is neither an adapter spec nor an adapter factory");
      return Promise.all((Array.isArray(exported) ? exported : [exported as AdapterSpec]).map((spec) => adapterFromSpec(spec, host)));
    })();
    factories.set(module, made);
  }
  return made;
}

/**
 * The directory names the adapters of these languages declare as tooling output (`ignoredDirectories`), from their
 * manifests only: no adapter code runs. A pin not yet installed contributes nothing.
 */
export function ignoredDirectories(languages: readonly string[], pins: Readonly<Record<string, PluginPin>>, root?: string): Set<string> {
  const out = new Set<string>();
  for (const language of new Set(languages)) {
    const found = resolvePlugin("lang", language, { pins: { lang: pins }, ...(root === undefined ? {} : { root }) });
    const manifest = found?.manifest && !("code" in found.manifest) ? found.manifest : null;
    if (manifest && found!.origin === "pinned" && (manifest.name !== found!.pin!.package || manifest.version !== found!.pin!.version)) continue;
    for (const name of manifest?.ignoredDirectories ?? []) out.add(name);
  }
  return out;
}

/**
 * The tooling directories of every installed lang plugin (`ignoredDirectories`): the preinstalled ones and those the
 * project's languages resolve to. For a search across ecosystems, such as the file a template loads, where one
 * language's source holds another ecosystem's tooling (`node_modules` beside a Python app's templates).
 */
export function installedIgnoredDirectories(languages: readonly string[], pins: Readonly<Record<string, PluginPin>>, root?: string): Set<string> {
  const out = ignoredDirectories(languages, pins, root);
  for (const { declaration } of preinstalled()) for (const name of declaration.ignoredDirectories ?? []) out.add(name);
  return out;
}

export { pinnedDir };
