/**
 * Entry points: what a framework calls by itself. Each framework plugin a source names runs its queries
 * with the grammar of the file's language; core turns the fixed capture names into data and resolves the
 * handler and guard texts with the ordinary reference resolution. Core knows no framework.
 */
import { definitionKinds } from "../language/scope.js";
import { posix } from "node:path";
import type { LoadedFramework } from "../plugins/framework.js";
import { type EntryCandidate, type EntryKind, ENTRY_KINDS, FRAMEWORK_CAPTURES, type FrameworkProject, type HttpEntry, type QueryMatch, type Range } from "../language/contract.js";
import { interpolates, stringValue } from "../language/literals.js";
import { derived, type TrackedReads } from "./derived.js";
import { type CapturedNode, fileMatches, type MatchFact } from "./query-facts.js";
import { count, timed } from "./timing.js";
import type { CatalogFile } from "./catalog.js";
import type { SymbolRef } from "./declarations.js";
import type { Mapping } from "./mapping.js";
import { importPaths, moduleFile, siteRefs } from "./refs.js";

export interface EntryPoint {
  source: string;
  framework: string;
  kind: EntryKind;
  label: string;
  /** As on `EntryCandidate`: what the framework itself calls the entry, when the code writes it or the framework derives it. */
  name?: string;
  handler: SymbolRef | null;
  /** What the framework runs before the handler, in the plugin's order: the guards, and the checks below. */
  guards: SymbolRef[];
  /**
   * Of `guards`, those the framework plugin gives a `kind`: things run before the handler on what it takes (a body
   * validator), not guards of the request. Listed apart from the guards; still run first, so reach counts them.
   */
  checks?: (SymbolRef & { kind: string })[];
  /**
   * As on `EntryCandidate`, only from a framework whose spec has `http`: the route's method and path (a literal's value
   * or `<dynamic>`), the expression a router's prefix is written as when `path` starts with it in braces, and on a
   * middleware, `every` when the framework runs it around every request of its source.
   */
  http?: HttpPart;
  file: string;
  range: Range;
}

/** An entry's HTTP part, as core keeps it. */
export interface HttpPart { method?: string; path?: string; pathPrefix?: string; wraps?: "every" }

export interface EntryWarning {
  file: string;
  line: number;
  framework: string;
  message: string;
}

export interface EntryPoints {
  entries: EntryPoint[];
  warnings: EntryWarning[];
}

const computed = new WeakMap<Mapping, EntryPoints>();

/**
 * The one gate of core's web machinery: the frameworks of a source that declare `http` (`null`: of every source). Routes
 * and their paths, requests from tests, templates and code, redirects, the journey, route order and families, and doc
 * mentions are read only for these; a source with none of them has entries, and no route, request or page.
 */
export function httpOf(mapping: Pick<Mapping, "workspace">, alias: string | null): LoadedFramework[] {
  const frameworks = alias === null ? [...mapping.workspace.frameworks?.values() ?? []].flat() : mapping.workspace.frameworks?.get(alias) ?? [];
  return frameworks.filter((framework) => framework.http !== null);
}

/**
 * The entries of a source its frameworks give a name (`EntryCandidate.name`), of any kind: a route, a command, a job.
 * One is what a link by that name reaches; several are candidates, none chosen.
 */
export function entriesNamed(mapping: Mapping, alias: string, name: string): EntryPoint[] {
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  return entries.filter((entry) => entry.source === alias && entry.name === name);
}

function capturesOf(match: MatchFact): Map<string, CapturedNode[]> {
  const out = new Map<string, CapturedNode[]>();
  for (const { name, node } of match.captures) {
    if (!out.has(name)) out.set(name, []);
    out.get(name)!.push(node);
  }
  return out;
}

function asMatch(match: MatchFact): QueryMatch {
  return Object.fromEntries([...capturesOf(match)].map(([name, nodes]) => [name, nodes.map((node) => ({ text: node.text, range: node.range }))]));
}

interface Draft {
  kind?: string | undefined;
  label?: string | undefined;
  name?: string | undefined;
  method?: string | undefined;
  path?: string | undefined;
  handler?: string | undefined;
  wraps?: string | undefined;
  guards: string[];
  range: Range;
}

const C = FRAMEWORK_CAPTURES;

/**
 * One file's candidates: matches with the same `@entry` node are one entry. The HTTP captures are read only for a
 * framework that declares `http`; another's are a warning on the entry, and its entry has no HTTP part.
 */
function fileCandidates(path: string, matches: readonly MatchFact[], framework: string, http: boolean, warnings: EntryWarning[]): EntryCandidate[] {
  const drafts = new Map<string, Draft>();
  for (const match of matches) {
    const captures = capturesOf(match);
    const entry = captures.get(C.entry)?.[0];
    if (!entry) continue;
    const key = `${entry.start}:${entry.end}`;
    let draft = drafts.get(key);
    if (!draft) drafts.set(key, draft = { guards: [], range: entry.range });
    const props = match.properties ?? {};
    const one = (name: string): string | undefined => props[name] ?? captures.get(name)?.[0]?.text;
    draft.kind ??= one(C.kind);
    draft.label ??= one(C.label);
    draft.name ??= one(C.name);
    draft.method ??= one(C.httpMethod);
    draft.path ??= one(C.httpPath);
    draft.handler ??= one(C.handler);
    draft.wraps ??= one(C.httpWraps);
    for (const guard of captures.get(C.guard) ?? []) if (!draft.guards.includes(guard.text)) draft.guards.push(guard.text);
  }
  const out: EntryCandidate[] = [];
  for (const draft of drafts.values()) {
    if (draft.kind === undefined) continue; // A pattern that only adds guards to entries another pattern finds.
    if (!(ENTRY_KINDS as readonly string[]).includes(draft.kind)) {
      warnings.push({ file: path, line: draft.range.start.line, framework, message: `\`${draft.kind}\` is no entry kind; the kinds are ${ENTRY_KINDS.join(", ")}.` });
      continue;
    }
    const written = [draft.method !== undefined ? C.httpMethod : null, draft.path !== undefined ? C.httpPath : null, draft.wraps !== undefined ? C.httpWraps : null].filter((one) => one !== null);
    if (!http && written.length) {
      warnings.push({ file: path, line: draft.range.start.line, framework, message: `${draft.kind} ${draft.label ?? draft.handler ?? draft.kind}: ${written.map((one) => `\`${one}\``).join(", ")} is read only from a framework that declares \`http\`; this one does not, so the entry has no HTTP part.` });
    }
    const part: HttpEntry = http ? { ...(draft.method !== undefined ? { method: draft.method } : {}), ...(draft.path !== undefined ? { path: draft.path } : {}),
      ...(draft.kind === "middleware" && draft.wraps === "every" ? { wraps: "every" as const } : {}) } : {};
    const label = draft.label ?? ([part.method, part.path].filter(Boolean).join(" ") || draft.handler || draft.kind);
    out.push({
      kind: draft.kind as EntryKind, label, ...(draft.name !== undefined ? { name: draft.name } : {}),
      handler: draft.handler ?? null, guards: draft.guards, ...(Object.keys(part).length ? { http: part } : {}), file: path, range: draft.range,
    });
  }
  return out;
}

const inside = (outer: Range, inner: Range): boolean =>
  (outer.start.line < inner.start.line || (outer.start.line === inner.start.line && outer.start.col <= inner.start.col)) &&
  (outer.end.line > inner.end.line || (outer.end.line === inner.end.line && outer.end.col >= inner.end.col));

/** The innermost definition around a range: the entry's own definition when it is on one. */
function definitionAround(file: CatalogFile, range: Range, kinds: ReadonlySet<string>): string | null {
  const around = file.scan.symbols.filter((symbol) => kinds.has(symbol.kind) && inside(symbol.range, range));
  around.sort((a, b) => (b.range.start.line - a.range.start.line) || (b.range.start.col - a.range.start.col));
  return around[0]?.id ?? null;
}

/** The entry points of every source that names frameworks, computed once per mapping and stored while their inputs are unchanged. */
export function entryPoints(mapping: Mapping): EntryPoints {
  const known = computed.get(mapping);
  if (known) return known;
  const result = derived(mapping, "entries", (reads) => timed("graph", () => {
    count("entry point sets built");
    return computeEntries(mapping, reads);
  }));
  // A stored entry is a copy: it gets its framework's path parameter pattern again, as `resolveEntry` gives it.
  for (const entry of result.entries) {
    if (parameters.has(entry)) continue;
    const framework = mapping.workspace.frameworks?.get(entry.source)?.find(({ id }) => id === entry.framework);
    const parameter = framework ? parameterPattern(framework) : null;
    if (parameter) parameters.set(entry, parameter);
  }
  computed.set(mapping, result);
  return result;
}

function computeEntries(mapping: Mapping, reads: TrackedReads): EntryPoints {
  const result: EntryPoints = { entries: [], warnings: [] };
  computed.set(mapping, result);
  const { workspace, index } = mapping;
  for (const [alias, frameworks] of workspace.frameworks ?? []) {
    const source = index.sources.get(alias);
    if (!source) continue;
    const files = [...mapping.catalog.values()].filter((file) => file.source === alias && !file.test);
    const texts = new Map<string, string | null>();
    const text = (path: string): string | null => {
      if (!texts.has(path)) texts.set(path, reads.read(path, () => workspace.tree.read(path))?.toString("utf8") ?? null);
      return texts.get(path)!;
    };
    for (const framework of frameworks) {
      const warnings: EntryWarning[] = [];
      const own = files.filter((file) => framework.queries[index.adapterFor(file.path)?.languageId ?? ""] !== undefined);
      let candidates: EntryCandidate[] = [];
      for (const file of own) {
        const language = index.adapterFor(file.path)!.languageId;
        const found = fileMatches(mapping, file.path, framework.queries[language]!);
        if (!found) {
          // About the plugin, not a file: said once, with no line.
          const extension = posix.extname(file.path) || file.path;
          if (!warnings.some((warning) => warning.line === 0 && warning.message.startsWith(`The \`${language}\` plugin gives no grammar for \`${extension}\``))) {
            warnings.push({ file: source.path, line: 0, framework: framework.id, message: `The \`${language}\` plugin gives no grammar for \`${extension}\` files (such as ${file.path}), so framework queries do not run on them.` });
          }
          continue;
        }
        if ("error" in found) {
          warnings.push({ file: source.path, line: 0, framework: framework.id, message: `The \`${language}\` queries do not compile: ${found.error.split("\n")[0]}; no entries were read with them.` });
          break;
        }
        candidates.push(...fileCandidates(file.path, found.matches, framework.id, framework.http !== null, warnings));
      }
      if (framework.spec.refine) {
        const project: FrameworkProject = {
          files: own.map((file) => file.path),
          text,
          scan: (path) => mapping.catalog.get(path)?.scan ?? null,
          matches: (path, source) => {
            const found = fileMatches(mapping, path, source);
            return found && "matches" in found ? found.matches.map(asMatch) : [];
          },
          importedFile: (path, module) => {
            const adapter = index.adapterFor(path);
            if (!adapter) return null;
            const importer = source.path === "." ? path : path.slice(source.path.length + 1);
            for (const candidate of importPaths(index, adapter, module, importer, source)) {
              const found = moduleFile(index, source, adapter, candidate);
              if (found) return found.path;
            }
            return null;
          },
          // A literal as the file's language plugin reads it: none for a literal that puts a value inside it.
          stringValue: (path, written) => {
            const adapter = index.adapterFor(path);
            return adapter && !interpolates(adapter, written) ? stringValue(adapter, written) : null;
          },
        };
        try {
          candidates = [...framework.spec.refine([...candidates], project)];
        } catch (error) {
          // Unrefined entries could miss a prefix or a guard: none is shown rather than wrong ones.
          candidates = [];
          warnings.push({ file: source.path, line: 0, framework: framework.id, message: `The refine hook failed: ${error instanceof Error ? error.message : String(error)}; its entries in this source are left out.` });
        }
      }
      for (const candidate of candidates) {
        const resolved = resolveEntry(mapping, candidate, framework, alias, warnings);
        if (resolved) result.entries.push(resolved);
      }
      result.warnings.push(...warnings);
    }
  }
  // Two frameworks of one source that find the same entry give one entry: the first one's, with every guard. One
  // site may declare several entries with different labels (a subcommand declared in a loop over names).
  const merged = new Map<string, EntryPoint>();
  for (const entry of result.entries) {
    const key = [entry.source, entry.file, entry.kind, entry.label, entry.range.start.line, entry.range.start.col, entry.range.end.line, entry.range.end.col].join("\0");
    const earlier = merged.get(key);
    if (!earlier) merged.set(key, entry);
    else {
      for (const guard of entry.guards) if (!earlier.guards.some((one) => one.file === guard.file && one.id === guard.id)) earlier.guards.push(guard);
      for (const check of entry.checks ?? []) if (!(earlier.checks ?? []).some((one) => one.file === check.file && one.id === check.id)) earlier.checks = [...earlier.checks ?? [], check];
    }
  }
  result.entries = [...merged.values()];
  result.entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.range.start.line - b.range.start.line || a.range.start.col - b.range.start.col);
  return result;
}

function resolveEntry(mapping: Mapping, candidate: EntryCandidate, framework: LoadedFramework, alias: string, warnings: EntryWarning[]): EntryPoint | null {
  const file = mapping.catalog.get(candidate.file);
  if (!file) return null;
  const warn = (message: string) => warnings.push({ file: candidate.file, line: candidate.range.start.line, framework: framework.id, message });
  const around = definitionAround(file, candidate.range, definitionKinds(mapping.index.adapterFor(file.path)));
  // The framework calls what the entry names, so a name resolves as a call would: a guard may be a variable
  // holding a callable (a dependency built by a factory), which a plain passed name would not reach.
  const resolve = (text: string, role: string): SymbolRef | null => {
    const ref = siteRefs(mapping.index, file, { in: around, text, position: candidate.range.start, end: candidate.range.end, call: true, args: [] });
    const targets = ref.kind === "certain" || (ref.kind === "name-only" && ref.targets.length === 1) ? ref.targets : [];
    if (targets.length === 1) return targets[0]!;
    if (ref.kind !== "external") warn(`${candidate.kind} ${candidate.label}: the ${role} \`${text}\` names ${targets.length > 1 ? "several symbols" : "no symbol of this source"}.`);
    return null;
  };
  const resolveIn = (path: string, text: string): SymbolRef | null => {
    const other = mapping.catalog.get(path);
    if (!other) {
      warn(`${candidate.kind} ${candidate.label}: the guard \`${text}\` is written in \`${path}\`, which is no file of this source.`);
      return null;
    }
    const ref = siteRefs(mapping.index, other, { in: null, text, position: candidate.range.start, end: candidate.range.end, call: true, args: [] });
    const targets = ref.kind === "certain" || (ref.kind === "name-only" && ref.targets.length === 1) ? ref.targets : [];
    if (targets.length === 1) return targets[0]!;
    if (ref.kind !== "external") warn(`${candidate.kind} ${candidate.label}: the guard \`${text}\` in \`${path}\` names ${targets.length > 1 ? "several symbols" : "no symbol of this source"}.`);
    return null;
  };
  let handler: SymbolRef | null = null;
  if (candidate.handler !== null) handler = resolve(candidate.handler, "handler");
  else if (around !== null) handler = { file: file.path, id: around };
  else warn(`${candidate.kind} ${candidate.label}: no handler is captured, and the entry is on no definition.`);
  // A guard written as a call (`make_guard(Model)` inside the framework's dependency marker, the plugin's `result`): the framework runs what the call
  // returns, the routine the lang plugin says the called routine returns by name (`returnsRoutine`); else the routine.
  const returned = (ref: SymbolRef | null): SymbolRef | null => {
    const inner = ref ? mapping.index.symbol(ref)?.symbol.returnsRoutine : undefined;
    return ref && inner ? { file: ref.file, id: inner } : ref;
  };
  // Two written names for one guard (open_session through two bases) are one guard. A guard with a `kind` is a
  // check of what the handler takes: it runs first too, and is kept apart by its kind.
  const checks: (SymbolRef & { kind: string })[] = [];
  const guards = candidate.guards.flatMap((guard) => {
    const ref = typeof guard === "string" ? resolve(guard, "guard")
      : guard.result ? returned(guard.file === candidate.file ? resolve(guard.text, "guard") : resolveIn(guard.file, guard.text)) : resolveIn(guard.file, guard.text);
    if (ref && typeof guard !== "string" && typeof guard.kind === "string" && guard.kind.trim()) checks.push({ ...ref, kind: guard.kind.trim() });
    return ref ? [ref] : [];
  }).filter((guard, index, all) => all.findIndex((other) => other.file === guard.file && other.id === guard.id) === index);
  const http = httpPart(candidate, framework, warn);
  const entry: EntryPoint = {
    source: alias, framework: framework.id, kind: candidate.kind, label: candidate.label,
    ...(typeof candidate.name === "string" && candidate.name !== "" ? { name: candidate.name } : {}),
    handler, guards, ...(checks.length ? { checks: checks.filter((check, index) => checks.findIndex((other) => other.file === check.file && other.id === check.id) === index) } : {}),
    ...(http ? { http } : {}), file: candidate.file, range: candidate.range,
  };
  const parameter = parameterPattern(framework);
  if (parameter) parameters.set(entry, parameter);
  return entry;
}

/** The fields of contract 1 that contract 2 puts under `http`, as a refine hook made for contract 1 still returns them. */
const OLD_FIELDS = ["method", "path", "pathPrefix", "wraps"] as const;

/**
 * A candidate's HTTP part as core keeps it: only from a framework that declares `http`, each field a string (`wraps`
 * only `every`, on a middleware). A part, or a field of contract 1, from a framework without the facet is a warning on
 * the entry, and dropped.
 */
function httpPart(candidate: EntryCandidate, framework: LoadedFramework, warn: (message: string) => void): HttpPart | null {
  const old = OLD_FIELDS.filter((field) => (candidate as unknown as Record<string, unknown>)[field] !== undefined);
  if (old.length) warn(`${candidate.kind} ${candidate.label}: ${old.map((field) => `\`${field}\``).join(", ")} belongs under \`http\` on an entry (framework contract 2); it is not read.`);
  const given = candidate.http;
  if (given === undefined || given === null) return null;
  if (framework.http === null) {
    warn(`${candidate.kind} ${candidate.label}: an \`http\` part is read only from a framework that declares \`http\`; this one does not, so it is not read.`);
    return null;
  }
  const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
  const method = text(given.method), path = text(given.path), pathPrefix = text(given.pathPrefix);
  const part: HttpPart = { ...(method !== undefined ? { method } : {}), ...(path !== undefined ? { path } : {}), ...(pathPrefix !== undefined ? { pathPrefix } : {}),
    ...(candidate.kind === "middleware" && given.wraps === "every" ? { wraps: "every" as const } : {}) };
  return Object.keys(part).length ? part : null;
}

const parameters = new WeakMap<EntryPoint, RegExp>();
const patterns = new WeakMap<LoadedFramework, RegExp | null>();

/** The framework plugin's path parameter pattern, compiled once; `null` when it gives none or it does not compile. */
function parameterPattern(framework: LoadedFramework): RegExp | null {
  if (!patterns.has(framework)) {
    let made: RegExp | null = null;
    try { made = framework.http?.pathParameter ? new RegExp(framework.http.pathParameter, "u") : null; } catch { made = null; }
    patterns.set(framework, made);
  }
  return patterns.get(framework)!;
}

/** The path parameter pattern of a source's framework, by its id (`http.pathParameter`); `null` when it gives none. */
export function pathParameter(mapping: Pick<Mapping, "workspace">, alias: string, framework: string): RegExp | null {
  const found = httpOf(mapping, alias).find(({ id }) => id === framework);
  return found ? parameterPattern(found) : null;
}

/**
 * A route's path segments after the leading `/`, `null` for one its framework plugin calls a parameter
 * (`pathParameter`); `[]` for an entry with no such path. Core knows no route syntax.
 */
export function pathParts(entry: EntryPoint): (string | null)[] {
  const path = entry.http?.path;
  if (!path?.startsWith("/")) return [];
  const parameter = parameters.get(entry);
  return path.split("/").slice(1).map((part) => (parameter?.test(part) ? null : part));
}

/**
 * The segments after a route's written prefix (`{settings.API_PREFIX}/users/me` gives `users`, `me`), or its
 * `pathParts` when it has none: what a request naming the same prefix expression must match.
 */
export function restParts(entry: EntryPoint): (string | null)[] {
  const { path, pathPrefix } = entry.http ?? {};
  const lead = pathPrefix !== undefined ? `{${pathPrefix}}` : null;
  if (!lead || !path?.startsWith(lead)) return pathParts(entry);
  const rest = path.slice(lead.length) || "/";
  if (!rest.startsWith("/")) return [];
  const parameter = parameters.get(entry);
  return rest.split("/").slice(1).map((part) => (parameter?.test(part) ? null : part));
}

/** The guards of an entry proper: what runs first, apart from the checks of what the handler takes (`checks`). */
export function guardsOf(entry: Pick<EntryPoint, "guards" | "checks">): SymbolRef[] {
  if (!entry.checks?.length) return entry.guards;
  return entry.guards.filter((guard) => !entry.checks!.some((check) => check.file === guard.file && check.id === guard.id));
}

/** A kind's count in words: its first word takes an `s` for more than one (`2 validators of the request body`). */
export function kindCount(n: number, kind: string): string {
  const [head, ...rest] = kind.split(" ");
  return `${n} ${n === 1 ? kind : [`${head}s`, ...rest].join(" ")}`;
}

/** An entry's checks by kind, counted: `1 validator of the request body` (none: empty). */
export function checksWords(entry: Pick<EntryPoint, "checks">): string[] {
  const kinds = new Map<string, number>();
  for (const check of entry.checks ?? []) kinds.set(check.kind, (kinds.get(check.kind) ?? 0) + 1);
  return [...kinds].map(([kind, n]) => kindCount(n, kind));
}

/**
 * An entry's family, as the overview groups them: its file's routes under their first path segment, else its file and
 * kind. `path` is the entry's HTTP path (an `EntryPoint`'s `http.path`, a survey row's `path`).
 */
export function familyKey(entry: { file: string; kind: string }, path: string | undefined): string {
  return `${entry.file}\0${entry.kind === "route" && path?.startsWith("/") ? `route\0${path.split("/").filter(Boolean)[0] ?? ""}` : entry.kind}`;
}

/** `<file>#<id>` of every handler and guard: what the frameworks call. */
export function frameworkCalled(mapping: Mapping): Set<string> {
  const out = new Set<string>();
  for (const entry of entryPoints(mapping).entries) for (const ref of [entry.handler, ...entry.guards]) if (ref) out.add(`${ref.file}#${ref.id}`);
  return out;
}

/** An error response the code returns, as its framework plugin recognises it (`refusals`): its line, routine and text. */
export interface ReturnedError { line: number; in: string | null; text: string }

const returnedErrors = new WeakMap<Mapping, Map<string, ReturnedError[]>>();

/**
 * The returns of an error response in each product file, by the `refusals` queries of the frameworks its source names
 * (a response class with a status of 400 or more, as the plugin writes it): each in the innermost routine around it.
 */
export function errorReturns(mapping: Mapping): Map<string, ReturnedError[]> {
  const known = returnedErrors.get(mapping);
  if (known) return known;
  // Stored with the other derived facts: a warm run reads it, as it reads the entries.
  const stored = derived(mapping, "returned-errors", () => Object.fromEntries(computeErrorReturns(mapping)));
  const out = new Map(Object.entries(stored));
  returnedErrors.set(mapping, out);
  return out;
}

function computeErrorReturns(mapping: Mapping): Map<string, ReturnedError[]> {
  const out = new Map<string, ReturnedError[]>();
  for (const [alias, frameworks] of mapping.workspace.frameworks ?? []) {
    for (const file of mapping.catalog.values()) {
      if (file.source !== alias || file.test) continue;
      const language = mapping.index.adapterFor(file.path)?.languageId ?? "";
      for (const framework of frameworks) {
        const query = framework.refusals[language];
        if (!query) continue;
        const found = fileMatches(mapping, file.path, query);
        if (!found || "error" in found) continue;
        for (const match of found.matches) {
          const node = match.captures.find((capture) => capture.name === C.refusal)?.node;
          if (!node) continue;
          const line = node.range.start.line;
          const around = file.scan.symbols.filter((symbol) => (symbol.kind === "function" || symbol.kind === "method") && inside(symbol.range, node.range))
            .sort((a, b) => (b.range.start.line - a.range.start.line) || (b.range.start.col - a.range.start.col))[0];
          const list = out.get(file.path) ?? [];
          if (list.some((one) => one.line === line)) continue;
          const text = node.text.replace(/\s*\n\s*/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
          list.push({ line, in: around?.id ?? null, text: text.length > 160 ? `${text.slice(0, 159)}…` : text });
          out.set(file.path, list.sort((a, b) => a.line - b.line));
        }
      }
    }
  }
  return out;
}
