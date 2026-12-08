/**
 * Containers: the packages a project declares in manifest files. Each lang plugin may list `manifests` (a file
 * name, a format and key paths, or its own `read` for a format core does not parse); core parses JSON and TOML and
 * reads those keys, never a file it names itself.
 * Every directory holding a declared manifest is a container: the nearest manifest at or above each source's
 * path, those under it, the repository root's, and the members its `workspaces` globs name. A file belongs to
 * the nearest container above it.
 */
import { posix } from "node:path";
import { matchesGlob } from "../config/files.js";
import { parse as parseToml } from "smol-toml";
import type { ManifestRead, ManifestSpec } from "../language/contract.js";
import { REQUIREMENT_NAME } from "@pal-lang/sdk/lang";
import type { SymbolRef } from "./declarations.js";
import type { Mapping } from "./mapping.js";
import { moduleFile } from "./refs.js";

export interface DeclaredEntry {
  kind: "command" | "export";
  /** The name it is declared under (a script's name, an export's key), or the package's own name. */
  name: string;
  /** The target as written. */
  target: string;
  /** The repository file it names, when that file is catalogued; with `module:function`, the function too. */
  file: string | null;
  handler: SymbolRef | null;
}

export interface Container {
  name: string;
  /** The directory, repository-relative (`.` for the root). */
  dir: string;
  /** The manifest file, repository-relative. */
  manifest: string;
  entries: DeclaredEntry[];
  /** Names the manifest depends on. */
  dependencies: string[];
  /** Containers this one names in its dependencies. */
  declares: string[];
  /** Set when a workspace lists it as a member. */
  member_of?: string;
}

const computed = new WeakMap<Mapping, Container[]>();
const requirements = new Map<string, RegExp>();

/** A manifest's `requirementName`, compiled once; the default when it gives none or one that does not compile. */
function requirementName(spec: ManifestSpec): RegExp {
  const source = spec.requirementName ?? REQUIREMENT_NAME;
  let found = requirements.get(source);
  if (!found) {
    try { found = new RegExp(source, "u"); } catch { found = new RegExp(REQUIREMENT_NAME, "u"); }
    requirements.set(source, found);
  }
  return found;
}

/**
 * The package name a root manifest declares, by the first of `specs` (a lang plugin's `manifests`) whose file is
 * at the repository root and names one; `null` when none does.
 */
export function rootManifestName(read: (path: string) => string | null, specs: readonly ManifestSpec[]): string | null {
  for (const spec of specs) {
    if (!spec.name && !spec.read) continue;
    const text = read(spec.file);
    if (text === null) continue;
    // A manifest the plugin reads itself: the name it gives.
    if (spec.read) {
      let facts: ManifestRead | null = null;
      try { facts = spec.read(text); } catch { facts = null; }
      if (facts?.name?.trim()) return facts.name.trim();
      continue;
    }
    if (!spec.name || !spec.format) continue;
    let data: unknown = null;
    try { data = spec.format === "json" ? JSON.parse(text) : parseToml(text); } catch { continue; }
    const name = at(data, spec.name);
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return null;
}

/** The value at a dotted key path, or `undefined`. */
function at(data: unknown, path: string): unknown {
  let value: unknown = data;
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/**
 * A value's string leaves with their names: a string is one, a list its items, a table its keys. A nested table's
 * leaves keep the key of the table they are under (`exports["./lang"].default` is `./lang`), once per target.
 */
function leaves(value: unknown, name: string, depth = 0): { name: string; text: string }[] {
  if (typeof value === "string") return [{ name, text: value }];
  if (Array.isArray(value)) return value.flatMap((item) => (typeof item === "string" ? [{ name: depth ? name : item, text: item }] : []));
  if (value !== null && typeof value === "object") {
    const out = Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => leaves(item, depth ? name : key, depth + 1));
    return out.filter((one, at) => out.findIndex((other) => other.name === one.name && other.text === one.text) === at);
  }
  return [];
}

/**
 * The names a dependency key lists: a table's keys, or the package name of each requirement string, as the
 * manifest's `requirementName` reads it (the language default when it says none).
 */
function dependencyNames(value: unknown, requirement: RegExp): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => (typeof item === "string" ? [requirement.exec(item)?.[1] ?? []].flat() : []));
  if (value !== null && typeof value === "object") return Object.keys(value as Record<string, unknown>);
  return [];
}

export function containers(mapping: Mapping): Container[] {
  const known = computed.get(mapping);
  if (known) return known;
  const { workspace, index } = mapping;
  const sources = workspace.config?.sources ?? [];
  const specs: ManifestSpec[] = [];
  for (const source of sources) for (const adapter of workspace.sourceAdapters.get(source.alias)?.all ?? []) {
    for (const spec of adapter.manifests ?? []) if (!specs.some((one) => one.file === spec.file)) specs.push(spec);
  }
  const result: Container[] = [];
  computed.set(mapping, result);
  if (!specs.length) return result;
  const tree = workspace.tree;
  const isFile = (path: string) => tree.kind(path) === "file";
  const join = (dir: string, name: string) => (dir === "." ? name : `${dir}/${name}`);
  const found = new Map<string, ManifestSpec>();
  const add = (path: string, spec: ManifestSpec) => { if (!found.has(path)) found.set(path, spec); };
  // The root's, the nearest at or above each source, and those under each source.
  for (const spec of specs) if (isFile(spec.file)) add(spec.file, spec);
  for (const source of sources) {
    for (let dir = source.path; ; dir = posix.dirname(dir)) {
      const hit = specs.find((spec) => isFile(join(dir, spec.file)));
      if (hit) { add(join(dir, hit.file), hit); break; }
      if (dir === "." || dir === "") break;
    }
    const { files } = tree.walkAll(source.path, (path) => posix.basename(path).startsWith("."));
    for (const path of files) {
      const spec = specs.find((one) => posix.basename(path) === one.file);
      if (spec) add(path, spec);
    }
  }
  const parsed = new Map<string, unknown>();
  const read = (path: string, spec: ManifestSpec): unknown => {
    if (!parsed.has(path)) {
      const text = tree.read(path)?.toString("utf8");
      let data: unknown = null;
      // The plugin's own reading of a format core does not parse; else JSON or TOML, by its format.
      try { data = text === undefined ? null : spec.read ? spec.read(text) : spec.format === "json" ? JSON.parse(text) : spec.format === "toml" ? parseToml(text) : null; } catch { data = null; }
      parsed.set(path, data);
    }
    return parsed.get(path);
  };
  // Workspace members: manifests in directories its globs name.
  const members = new Map<string, string>();
  for (const [path, spec] of [...found]) {
    if (!spec.workspaces && !spec.read) continue;
    const globs = spec.read ? [...(read(path, spec) as ManifestRead | null)?.workspaces ?? []] : leaves(at(read(path, spec), spec.workspaces!), "").map((one) => one.text);
    if (!globs.length) continue;
    const dir = posix.dirname(path);
    for (const file of tree.walkAll(dir, (one) => posix.basename(one).startsWith(".")).files) {
      if (posix.basename(file) !== spec.file || file === path) continue;
      const relative = posix.dirname(dir === "." ? file : file.slice(dir.length + 1));
      if (globs.some((glob) => matchesGlob(relative, glob.replace(/\/$/, "")))) { add(file, spec); members.set(file, path); }
    }
  }
  for (const [path, spec] of [...found].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const data = read(path, spec);
    if (data === null) continue;
    const dir = posix.dirname(path);
    const own = spec.read ? data as ManifestRead : null;
    const written = own ? own.name : at(data, spec.name ?? "");
    const name = (own ? typeof written === "string" && written.trim() : spec.name && typeof written === "string") ? written as string : dir === "." ? posix.basename(workspace.root) : posix.basename(dir);
    const entries: DeclaredEntry[] = [];
    for (const declared of own ? [] : spec.entries ?? []) {
      for (const { name: key, text } of leaves(at(data, declared.path), name)) {
        entries.push({ kind: declared.kind, name: key, target: text, ...resolveTarget(mapping, dir, text, declared.value) });
      }
    }
    for (const one of own?.entries ?? []) entries.push({ kind: one.kind, name: one.name, target: one.target, ...resolveTarget(mapping, dir, one.target, one.value) });
    const dependencies = own ? [...new Set(own.dependencies ?? [])] : [...new Set((spec.dependencies ?? []).flatMap((key) => dependencyNames(at(data, key), requirementName(spec))))];
    result.push({ name, dir, manifest: path, entries, dependencies, declares: [], ...(members.has(path) ? { member_of: members.get(path)! } : {}) });
  }
  for (const container of result) container.declares = result.filter((other) => other !== container && container.dependencies.includes(other.name)).map((other) => other.name);
  return result;

  /** A declared target as a catalogued file, and with `module:function` the function in it. */
  function resolveTarget(mapping: Mapping, dir: string, text: string, value: "file" | "module:function"): { file: string | null; handler: SymbolRef | null } {
    if (value === "file") {
      const path = posix.normalize(join(dir, text.replace(/^\.\//, "")));
      return mapping.catalog.has(path) && !mapping.catalog.get(path)!.test ? { file: path, handler: null } : { file: null, handler: null };
    }
    const [module, fn] = text.split(":").map((part) => part.trim()) as [string, string | undefined];
    for (const source of sources) {
      for (const adapter of workspace.sourceAdapters.get(source.alias)?.all ?? []) {
        for (const candidate of adapter.importCandidates(module, adapter.fileExtensions[0] ? `__entry__${adapter.fileExtensions[0]}` : "__entry__", source.path)) {
          const file = moduleFile(index, source, adapter, candidate);
          if (!file) continue;
          const symbol = fn ? file.scan.symbols.find((one) => one.id === fn) : undefined;
          return { file: file.path, handler: symbol ? { file: file.path, id: symbol.id } : null };
        }
      }
    }
    return { file: null, handler: null };
  }
}

/** The container a repository path belongs to: the nearest above it. */
export function containerOf(list: readonly Container[], path: string): Container | null {
  let best: Container | null = null;
  for (const container of list) {
    if (container.dir !== "." && path !== container.dir && !path.startsWith(`${container.dir}/`)) continue;
    if (!best || container.dir.length > best.dir.length) best = container;
  }
  return best;
}
