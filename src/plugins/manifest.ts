import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import { PLUGIN_MANIFEST } from "@pal-lang/sdk";
import { PLUGIN_ID, CONTRACTS, isKind, type Kind, KINDS } from "./kinds.js";
import { exactVersion, parseRange, splitGrammar } from "./versions.js";

/** A plugin package on disk, read from the `pal` field of its `package.json` without loading any code. */
export interface PluginPackage {
  name: string;
  version: string;
  dir: string;
  kind: Kind;
  /** The ids it provides: a `lang` package's languages, else its one id. */
  ids: string[];
  contract: number;
  /** `framework`, `analyzer` and `tpl-engine`: the languages it works with (a template engine: those that render its templates). */
  for: string[];
  /** `lang` only: directory names the language's tooling fills. */
  ignoredDirectories?: string[];
  /** `lang` only: folder names of the ecosystem's build output, skipped when `init` looks for sources, never when a source is scanned. */
  outputDirectories?: string[];
  /** `lang` only: base-name patterns (regular expression source) of files the ecosystem's tools write, no code to adopt. */
  generatedFiles?: string[];
  /** `lang` only: the grammar package and exact version it parses with, `tree-sitter-python@0.25.0`. */
  grammar?: string;
  /** Not `lang`: by language id, the grammar package and the version range its queries were written against. */
  grammars?: Record<string, string>;
  /** The plugins it needs, each `<kind>/<id>`; absent when it needs none. */
  needs?: string[];
  /** A package that lists its plugins (`plugins`): this plugin's own main module, a path inside the package. */
  main?: string;
  /** A package that lists its plugins (`plugins`): every plugin of the package, this one included, as `<kind>/<id>`. */
  plugins?: string[];
  /** `hub` only: the keys it takes under `[options]` of the hub settings. */
  options?: string[];
}

/** `E003`: missing, unreadable or made for another contract; `E006`: not trusted as it now is (see the registry). */
export type PluginProblem = { code: "E003" | "E006"; detail: string; at?: "source" };

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern, "u");
    return pattern.length > 0;
  } catch {
    return false;
  }
}

/** A `needs` item: `<kind>/<id>`. */
const NEED = /^([a-z-]+)\/([a-z][a-z0-9-]*)$/;

/**
 * Reads a plugin's manifest, `"pal": {"plugin": 1, "kind", "id", "contract", ...}`, as the plugin of `kind` it provides;
 * a package that lists several (`"plugins": [...]`) gives the one of `kind`, or its first when it has none of that
 * kind (the caller says it is of another kind). The contract version is checked by `checkContract`.
 */
export function readManifest(dir: string, kind?: Kind): PluginPackage | PluginProblem {
  const all = readPackage(dir);
  if ("code" in all) return all;
  return (kind === undefined ? undefined : all.find((one) => one.kind === kind)) ?? all[0]!;
}

/** Every plugin a package provides, read from its manifest without loading code: one for the one-plugin form. */
export function readPackage(dir: string): PluginPackage[] | PluginProblem {
  const file = join(dir, "package.json");
  if (!existsSync(file)) return { code: "E003", detail: `There is no plugin package in \`${dir}\`.` };
  let manifest: { name?: unknown; version?: unknown; pal?: Record<string, unknown> };
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof data !== "object" || data === null) throw new Error("Expected a package object.");
    manifest = data;
  } catch {
    return { code: "E003", detail: `Cannot read the plugin manifest in \`${dir}\`.` };
  }
  const name = typeof manifest.name === "string" ? manifest.name : dir;
  const version = typeof manifest.version === "string" ? manifest.version : "0.0.0";
  const pal = manifest.pal;
  if (typeof pal !== "object" || pal === null || pal["plugin"] === undefined) {
    return { code: "E003", detail: `\`${name}\` is not a PAL plugin: its \`package.json\` has no \`"pal": {"plugin": ${PLUGIN_MANIFEST}, "kind": …, "id": …, "contract": …}\`.` };
  }
  if (pal["plugin"] !== PLUGIN_MANIFEST) return { code: "E003", detail: `\`${name}@${version}\` has plugin manifest ${String(pal["plugin"])}; this \`pal-cli\` reads manifest ${PLUGIN_MANIFEST}.` };
  const listed = pal["plugins"];
  if (listed === undefined) {
    if (pal["main"] !== undefined) return { code: "E003", detail: `\`${name}\`: \`"main"\` names a plugin's own module, on an entry of \`"plugins"\` only (the one-plugin form uses the package's main module).` };
    const one = readPlugin(pal, name, version, dir, null);
    return "code" in one ? one : [one];
  }
  // A package that provides several plugins lists them; each entry is the one-plugin form without `plugin`.
  const shape = `\`"plugins": [{"kind": …, "id": …, "contract": …}, …]\``;
  if (!Array.isArray(listed) || !listed.length || !listed.every((entry) => typeof entry === "object" && entry !== null && !Array.isArray(entry))) {
    return { code: "E003", detail: `\`${name}\`: \`"plugins"\` lists the package's plugins, one object each: ${shape}.` };
  }
  const beside = ["kind", "id", "contract", "for", "languages", "needs", "main"].filter((key) => pal[key] !== undefined);
  if (beside.length) return { code: "E003", detail: `\`${name}\`: with \`"plugins"\`, ${beside.map((key) => `\`"${key}"\``).join(", ")} go${beside.length === 1 ? "es" : ""} in each entry of the list, not beside it.` };
  const out: PluginPackage[] = [];
  const packageMain = normalize(mainModule(manifest as { exports?: unknown; main?: unknown })).split(sep).join("/");
  for (const entry of listed as Record<string, unknown>[]) {
    const one = readPlugin(entry, name, version, dir, true);
    if ("code" in one) return one;
    const twice = out.find((other) => other.kind === one.kind && other.ids.some((id) => one.ids.includes(id)));
    if (twice) return { code: "E003", detail: `\`${name}\` lists \`${one.kind}/${one.ids.find((id) => twice.ids.includes(id))}\` twice in \`"plugins"\`: one kind and id is one plugin.` };
    const module = one.main ?? packageMain;
    const shared = out.find((other) => (other.main ?? packageMain) === module);
    if (shared) {
      return { code: "E003", detail: `\`${name}\`: \`${shared.kind}/${shared.ids[0]}\` and \`${one.kind}/${one.ids[0]}\` load the same module, \`${module}\`: give each its own \`"main"\`.` };
    }
    out.push(one);
  }
  const plugins = out.flatMap((one) => one.ids.map((id) => `${one.kind}/${id}`));
  return out.map((one) => ({ ...one, plugins }));
}

/** One plugin of a manifest: the `pal` field of the one-plugin form, or one entry of `plugins` (`listed`). */
function readPlugin(pal: Record<string, unknown>, name: string, version: string, dir: string, listed: true | null): PluginPackage | PluginProblem {
  const kind = pal["kind"];
  if (typeof kind !== "string" || !isKind(kind)) {
    return { code: "E003", detail: `\`${name}\` declares the unknown plugin kind \`${String(kind)}\`; the kinds are ${KINDS.map((one) => `\`${one}\``).join(", ")}.` };
  }
  const id = pal["id"];
  if (typeof id !== "string" || !PLUGIN_ID.test(id)) return { code: "E003", detail: `\`${name}\` needs an \`"id"\` of lower-case letters, digits and \`-\`, starting with a letter.` };
  if (typeof pal["contract"] !== "number") return { code: "E003", detail: `\`${name}\` needs \`"contract": <version>\` in its \`pal\` field.` };
  const languages = pal["languages"];
  if (languages !== undefined && (kind !== "lang" || !strings(languages) || !languages.every((one) => PLUGIN_ID.test(one)))) {
    return { code: "E003", detail: `\`${name}\`: \`"languages"\` lists language ids, on a \`lang\` plugin only.` };
  }
  const target = pal["for"];
  if ((kind === "lang" || kind === "hub") && target !== undefined) return { code: "E003", detail: `\`${name}\`: \`"for"\` is set only on a plugin that works with a language, not on a \`${kind}\` plugin.` };
  // A hub plugin serves the project, not a language: it names none.
  if (kind !== "lang" && kind !== "hub" && (!strings(target) || !target.length)) {
    return { code: "E003", detail: `\`${name}\` needs \`"for": [...]\`, the languages this ${kind} plugin works with${kind === "tpl-engine" ? " (the host languages whose code renders its templates)" : ""}.` };
  }
  // A folder its tools write is named, never given as a path: core skips it wherever it sits.
  const folders = pal["ignoredDirectories"];
  if (folders !== undefined && (kind !== "lang" || !strings(folders) || !folders.every((one) => /^[^/\\]+$/.test(one) && one !== "." && one !== ".."))) {
    return { code: "E003", detail: `\`${name}\`: \`"ignoredDirectories"\` lists folder names (no path), on a \`lang\` plugin only.` };
  }
  const ignored = kind === "lang" && strings(folders) ? { ignoredDirectories: folders } : {};
  // The ecosystem's build output (`dist`): only `init`'s search for sources skips it; a declared source reads it.
  const outputs = pal["outputDirectories"];
  if (outputs !== undefined && (kind !== "lang" || !strings(outputs) || !outputs.every((one) => /^[^/\\]+$/.test(one) && one !== "." && one !== ".."))) {
    return { code: "E003", detail: `\`${name}\`: \`"outputDirectories"\` lists folder names (no path), on a \`lang\` plugin only.` };
  }
  const outputDirectories = kind === "lang" && strings(outputs) ? { outputDirectories: outputs } : {};
  // A file its tools write is named by a pattern on its lower-cased base name (`\.min\.js$`): one that does not compile is refused.
  const generated = pal["generatedFiles"];
  if (generated !== undefined && (kind !== "lang" || !strings(generated) || !generated.every(compiles))) {
    return { code: "E003", detail: `\`${name}\`: \`"generatedFiles"\` lists file-name patterns (regular expressions), on a \`lang\` plugin only.` };
  }
  const generatedFiles = kind === "lang" && strings(generated) ? { generatedFiles: generated } : {};
  // The grammar a lang plugin parses with, and the grammars another plugin's queries were written against.
  const grammar = pal["grammar"];
  if (grammar !== undefined) {
    const split = typeof grammar === "string" ? splitGrammar(grammar) : null;
    if (kind !== "lang" || !split || !exactVersion(split.spec)) {
      return { code: "E003", detail: `\`${name}\`: \`"grammar"\` is \`"<package>@<version>"\` (an exact version), on a \`lang\` plugin only.` };
    }
  }
  const grammars = pal["grammars"];
  if (grammars !== undefined && (kind === "lang" || typeof grammars !== "object" || grammars === null || Array.isArray(grammars)
    || !Object.entries(grammars).every(([language, text]) => PLUGIN_ID.test(language) && typeof text === "string" && parseRange(splitGrammar(text)?.spec ?? "-") !== null))) {
    return { code: "E003", detail: `\`${name}\`: \`"grammars"\` maps a language id to \`"<package>@<range>"\`, on a \`framework\`, \`tpl-engine\` or \`analyzer\` plugin only.` };
  }
  const grammarFacts = { ...(typeof grammar === "string" ? { grammar } : {}), ...(grammars !== undefined ? { grammars: { ...(grammars as Record<string, string>) } } : {}) };
  const ids = (languages as string[] | undefined) ?? [id];
  // The plugins it needs, by kind and id: never itself.
  const needs = pal["needs"];
  if (needs !== undefined && (!strings(needs) || !needs.every((one) => { const match = NEED.exec(one); return match !== null && isKind(match[1]!) && !(match[1] === kind && ids.includes(match[2]!)); }))) {
    return { code: "E003", detail: `\`${name}\`: \`"needs"\` lists the plugins it needs as \`"<kind>/<id>"\` (\`"tpl-engine/<id>"\`), of the kinds ${KINDS.map((one) => `\`${one}\``).join(", ")}, never itself.` };
  }
  // A hub plugin names the keys it takes under `[options]` of the hub settings, read before any code runs.
  const options = pal["options"];
  if (options !== undefined && (kind !== "hub" || !strings(options) || !options.every((one) => /^[a-z][a-z0-9_]*$/.test(one)))) {
    return { code: "E003", detail: `\`${name}\`: \`"options"\` lists the keys a \`hub\` plugin takes (lower case, digits and \`_\`), on a \`hub\` plugin only.` };
  }
  // An entry of `plugins` may name its own module inside the package.
  const main = pal["main"];
  if (main !== undefined && (listed === null || typeof main !== "string" || !inPackage(main))) {
    return { code: "E003", detail: `\`${name}\`: \`"main"\` is a path inside the package (\`"dist/engine.js"\`), on an entry of \`"plugins"\` only.` };
  }
  return {
    name, version, dir, kind, ids, contract: pal["contract"], for: strings(target) ? target : [], ...ignored, ...outputDirectories, ...generatedFiles, ...grammarFacts,
    ...(strings(needs) && needs.length ? { needs: [...new Set(needs)] } : {}), ...(typeof main === "string" ? { main: normalize(main).split(sep).join("/") } : {}),
    ...(strings(options) ? { options: [...new Set(options)] } : {}),
  };
}

/** The main module of a package, relative to it: from `exports`, else `main`, else `index.js`. */
export function mainModule(data: { exports?: unknown; main?: unknown }): string {
  const pick = (value: unknown): string | null => {
    if (typeof value === "string") return value;
    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      return pick(record["."] ?? record["import"] ?? record["default"]);
    }
    return null;
  };
  return pick(data.exports) ?? (typeof data.main === "string" ? data.main : null) ?? "index.js";
}

/** A relative path that stays inside the package. */
function inPackage(path: string): boolean {
  if (!path.length || isAbsolute(path) || /^[a-z]+:/i.test(path)) return false;
  const clean = normalize(path);
  return clean !== "." && clean !== ".." && !clean.startsWith(`..${sep}`);
}

/** How a framework plugin made for contract 1 moves to contract 2. */
export const FRAMEWORK_UPGRADE = "move `method`, `path`, `pathPrefix` and `wraps` under `http` on an entry (captures `@entry.http.method`, `@entry.http.path`, property `entry.http.wraps`), and `pathParameter`, `requestMembers`, `matchOrder`, `refusals` and `redirects` under `http` on the spec; a framework that serves no HTTP leaves `http` out (pal-cli docs plugins/framework).";

/** What moves a plugin of a kind from an older contract to this `pal-cli`'s, by kind and the plugin's contract. */
const UPGRADES: Partial<Record<PluginPackage["kind"], Readonly<Record<number, string>>>> = { framework: { 1: FRAMEWORK_UPGRADE } };

/** `E003` when the plugin implements another contract than this `pal-cli` does for its kind. */
export function checkContract(manifest: PluginPackage): PluginProblem | null {
  const supported = CONTRACTS[manifest.kind];
  if (supported === null) {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` is a \`${manifest.kind}\` plugin; this \`pal-cli\` implements no \`${manifest.kind}\` contract yet.` };
  }
  if (manifest.contract === supported) return null;
  const what = `${manifest.kind} contract`;
  const upgrade = UPGRADES[manifest.kind]?.[manifest.contract];
  return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` implements ${what} ${manifest.contract}; this \`pal-cli\` implements contract ${supported}. Use a version of the plugin, or of \`pal-cli\`, made for the other${upgrade ? `; to move it to contract ${supported}: ${upgrade}` : "."}` };
}
