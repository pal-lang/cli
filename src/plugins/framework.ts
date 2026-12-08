/**
 * Framework plugins (contract `framework: 2`): loaded through the registry, checked against the source's
 * languages, with their query text read once. Core knows no framework: it reads capture names only. A framework that
 * serves HTTP declares the `http` facet; without it, core treats its entries as entries of no route, request or page.
 * A framework may also contribute component formats and readers to the languages it works with
 * (`componentContributors`): those are on without the source naming the framework, and give it no entries.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ComponentFormat, FrameworkSpec, HttpFacet, NativeComponent } from "../language/contract.js";
import { FRAMEWORK_UPGRADE, type PluginPackage, type PluginProblem } from "./manifest.js";
import type { NeededPlugins } from "@pal-lang/sdk";
import { type LoadedNeed, type LoadedPlugin, neededPlugins, type PluginLoadOptions, listPlugins, loadPlugin } from "./registry.js";
import { filesHash } from "./store.js";

export interface LoadedFramework {
  id: string;
  manifest: PluginPackage;
  spec: FrameworkSpec;
  /** Query text by language id. */
  queries: Readonly<Record<string, string>>;
  /** The `http` facet, when the plugin declares one: the framework serves HTTP. */
  http: HttpFacet | null;
  /** The facet's `refusals` query text by language id (returned error responses), when the plugin gives it. */
  refusals: Readonly<Record<string, string>>;
  /** The facet's `redirects` query text by language id (a response that sends the client to a path), when the plugin gives it. */
  redirects: Readonly<Record<string, string>>;
  /** Package, version and, for a local or global plugin, its files' hash: what facts computed with it are keyed by. */
  identity: string;
  /** The component formats it contributes to the languages of its `for` (`components`); empty for none. */
  components: readonly ComponentFormat[];
  /** The readers of components written in the language itself it contributes (`nativeComponents`); empty for none. */
  nativeComponents: readonly NativeComponent[];
  /** The plugins its manifest `needs`, loaded with it or not; empty when it needs none. */
  needs: readonly LoadedNeed[];
  /** What its formats and readers are told of `needs`: present only when it needs some. */
  needed?: NeededPlugins;
}

const loaded = new WeakMap<object, LoadedFramework>();

/** The fields contract 1 put on the spec, which contract 2 puts under `http`. */
const HTTP_FIELDS = ["pathParameter", "requestMembers", "matchOrder", "refusals", "redirects"] as const;

/** Loads `framework/<id>` and checks that it works with one of `languages`. */
export async function loadFramework(id: string, languages: readonly string[], options: PluginLoadOptions & { anyLanguage?: boolean }): Promise<LoadedFramework | PluginProblem> {
  const found = await loadPlugin("framework", id, options);
  if ("code" in found) return found;
  const { manifest } = found;
  if (!options.anyLanguage && !manifest.for.some((language) => languages.includes(language))) {
    return { code: "E003", at: "source", detail: `The framework \`${id}\` works with ${manifest.for.map((one) => `\`${one}\``).join(", ")}; this source is in ${languages.map((one) => `\`${one}\``).join(", ")}.` };
  }
  const mutable = found.found.origin === "local" || found.found.origin === "global";
  // What its readers find can depend on which plugins it needs are there (a template engine reads its regions): the facts
  // computed with it are keyed by them, a local or global one's by its files too.
  const needs = found.needed.map((one) => `${one.kind}/${one.id}=${one.loaded ? needIdentity(one.loaded) : one.there ? "loading" : "absent"}`);
  const made = frameworkFromSpec(id, manifest, found.exported, `${manifest.name}@${manifest.version}${mutable ? `#${filesHash(manifest.dir)}` : ""}`);
  return "code" in made || !needs.length ? made : { ...made, identity: `${made.identity}+needs:${needs.join(",")}`, needs: found.needed, needed: neededPlugins(found.needed) };
}

/** A needed plugin as the facts computed with its dependant are keyed: package, version, and a local or global one's files. */
function needIdentity(loaded: LoadedPlugin): string {
  const mutable = loaded.found.origin === "local" || loaded.found.origin === "global";
  return `${loaded.manifest.name}@${loaded.manifest.version}${mutable ? `#${filesHash(loaded.manifest.dir)}` : ""}`;
}

/**
 * A framework from its spec (a plugin's default export) and manifest, checked as the contract says: its queries read
 * once, its `http` facet's fields where contract 2 puts them. The registry's loader and the conformance kit use it.
 */
export function frameworkFromSpec(id: string, manifest: PluginPackage, exported: unknown, identity: string): LoadedFramework | PluginProblem {
  const label = `\`${manifest.name}@${manifest.version}\``;
  const spec = exported as Partial<FrameworkSpec> | undefined;
  const parts = spec?.components !== undefined || spec?.nativeComponents !== undefined;
  if (typeof spec !== "object" || spec === null || (spec.queries === undefined && !parts) || (spec.queries !== undefined && (typeof spec.queries !== "object" || spec.queries === null))) {
    return { code: "E003", detail: `${label}: its main module's default export needs \`queries\`, query text by language id, or component readers (\`components\`, \`nativeComponents\`).` };
  }
  const cached = loaded.get(spec);
  if (cached) return cached;
  const queries: Record<string, string> = {};
  for (const [language, query] of Object.entries(spec.queries ?? {})) {
    if (!manifest.for.includes(language)) return { code: "E003", detail: `${label} has queries for \`${language}\`, which its \`for\` does not name.` };
    try {
      queries[language] = query instanceof URL ? readFileSync(fileURLToPath(query), "utf8") : String(query);
    } catch (error) {
      return { code: "E003", detail: `${label}: cannot read its \`${language}\` queries: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  // Contract 1 put the HTTP fields on the spec itself; contract 2 has them under `http`, the facet a web framework declares.
  for (const field of HTTP_FIELDS) {
    if ((spec as Record<string, unknown>)[field] !== undefined) return { code: "E003", detail: `${label}: \`${field}\` belongs under \`http\` (framework contract 2): ${FRAMEWORK_UPGRADE}` };
  }
  const facet = (spec as { http?: unknown }).http;
  if (facet !== undefined && (typeof facet !== "object" || facet === null || Array.isArray(facet))) return { code: "E003", detail: `${label}: \`http\` must be an object (the facet of a framework that serves HTTP), or left out.` };
  const http = (facet ?? null) as Partial<HttpFacet> | null;
  const refusals: Record<string, string> = {};
  const redirects: Record<string, string> = {};
  for (const [field, out] of [["refusals", refusals], ["redirects", redirects]] as const) {
    for (const [language, query] of Object.entries(http?.[field] ?? {})) {
      if (!manifest.for.includes(language)) return { code: "E003", detail: `${label} has ${field} queries for \`${language}\`, which its \`for\` does not name.` };
      try {
        out[language] = query instanceof URL ? readFileSync(fileURLToPath(query), "utf8") : String(query);
      } catch (error) {
        return { code: "E003", detail: `${label}: cannot read its \`${language}\` ${field} queries: ${error instanceof Error ? error.message : String(error)}` };
      }
    }
  }
  if (spec.refine !== undefined && typeof spec.refine !== "function") return { code: "E003", detail: `${label}: \`refine\` must be a function.` };
  const members = http?.requestMembers;
  if (members !== undefined && !(Array.isArray(members) && members.every((one) => typeof one === "string" && one.length > 0))) return { code: "E003", detail: `${label}: \`http.requestMembers\` must be a list of member names.` };
  const order = http?.matchOrder;
  if (order !== undefined && order !== "declared") return { code: "E003", detail: `${label}: \`http.matchOrder\` must be "declared" (or left out).` };
  const components = spec.components ?? [];
  if (!Array.isArray(components) || !components.every((format) => typeof format === "object" && format !== null && Array.isArray(format.extensions) && format.extensions.length > 0
    && format.extensions.every((ext: unknown) => typeof ext === "string" && /^\.[^./\\]+$/.test(ext)) && typeof format.guide === "string" && typeof format.blocks === "function")) {
    return { code: "E003", detail: `${label}: \`components\` must be a list of formats, each with \`extensions\` (".ext", at least one), a \`guide\` and \`blocks\`.` };
  }
  const nativeComponents = spec.nativeComponents ?? [];
  if (!Array.isArray(nativeComponents) || !nativeComponents.every((reader) => typeof reader === "object" && reader !== null && typeof reader.guide === "string"
    && typeof reader.matches === "function" && typeof reader.references === "function")) {
    return { code: "E003", detail: `${label}: \`nativeComponents\` must be a list of readers, each with a \`guide\`, \`matches\` and \`references\`.` };
  }
  if (spec.componentOrder !== undefined && !Number.isFinite(spec.componentOrder)) return { code: "E003", detail: `${label}: \`componentOrder\` must be a number (or left out).` };
  const made = { id, manifest, spec: spec as FrameworkSpec, http: http as HttpFacet | null, queries, refusals, redirects, identity, components, nativeComponents, needs: [] };
  loaded.set(spec, made);
  return made;
}

/**
 * The framework plugins that contribute component formats or readers (`components`, `nativeComponents`) to
 * `language`, in their order (`componentOrder`, then id): each one the project can resolve (preinstalled, a local
 * folder, a pin or `"global"` under `[plugins.framework]`) whose `for` names the language. One that is not trusted, not
 * installed or does not load contributes nothing here, and is never installed from here; a source that names it in
 * `frameworks` says why. Being on for its readers names no framework for a source: entries come only from
 * `frameworks`.
 */
export async function componentContributors(language: string, options: PluginLoadOptions): Promise<LoadedFramework[]> {
  const out: LoadedFramework[] = [];
  for (const found of listPlugins(options, "framework")) {
    const manifest = found.manifest;
    if (manifest === null || "code" in manifest || !manifest.for.includes(language)) continue;
    const framework = await loadFramework(found.id, [language], { ...options, installedOnly: true });
    if ("code" in framework || (!framework.components.length && !framework.nativeComponents.length)) continue;
    out.push(framework);
  }
  return orderedContributors(out);
}

/** Contributing framework plugins in their order: `componentOrder` (0 by default), then id. */
export function orderedContributors(contributors: readonly LoadedFramework[]): LoadedFramework[] {
  return [...contributors].sort((a, b) => (a.spec.componentOrder ?? 0) - (b.spec.componentOrder ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether a framework plugin states entries: queries for at least one language. One that only reads components does not. */
export function statesEntries(framework: Pick<LoadedFramework, "queries">): boolean {
  return Object.keys(framework.queries).length > 0;
}
