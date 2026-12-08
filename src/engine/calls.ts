import type { CallSyntax, CodeSymbol, LocalType, ReferenceSite } from "../language/contract.js";
import { calleeOf, namesOf } from "../language/names.js";
import { isReceiver, memberKinds } from "../language/scope.js";
import type { Reference, StageKind } from "../parser/ast.js";
import type { CatalogFile } from "./catalog.js";
import { codeFile, symbolId } from "./ids.js";
import type { Mapping, MappingIndex } from "./mapping.js";
import { importBinding, importedModuleFile, type SiteRef, siteRefs } from "./refs.js";
import { stageTargets } from "./resolve.js";

/** A call site inside one symbol, as `pal-cli calls` lists it and drafting reads it. */
export interface CallSite {
  site: ReferenceSite;
  ref: SiteRef;
  /** The spelling that resolves from the PAL declaration of the enclosing function; `null` when no stage kind can name the site. */
  stage: { text: string; kind: StageKind } | null;
  /**
   * `stage`: a call to a parameter, or a certain call to a public function or
   * method of the same source, that a stage spelling names; `private`: a call
   * to a private function or method, always open; `other`: any
   * other call, including a name-only one, which may be code outside the source.
   */
  role: "stage" | "private" | "other";
}

/**
 * What PAL makes of a call, the same in `calls`, context's CALLS, the flow view and test reach: `certain` (the code
 * says which symbol, one or several), `name-only` (only the member's name matches members of the project),
 * `builtin-name` (only the name matches, and it is a name the language's built-in types also have, through an object
 * whose type nothing written gives: counted apart, its candidates shown on request), `outside` (a library, the
 * language's own, or a receiver the code writes holds something outside the project), `unresolved` (nothing known
 * names it).
 */
export type CallClass = "certain" | "name-only" | "builtin-name" | "outside" | "unresolved";

/** Whether a site's member is a name the language's built-in types also have (`builtinMembers`). */
export function builtinName(index: MappingIndex, file: CatalogFile, site: ReferenceSite): boolean {
  return index.adapterFor(file.path)?.builtinMembers?.includes(site.text.slice(site.text.lastIndexOf(".") + 1)) ?? false;
}

export function callClass(index: MappingIndex, file: CatalogFile, site: ReferenceSite, ref: SiteRef): CallClass {
  if (ref.kind === "certain" && ref.targets.length) return "certain";
  if (ref.kind === "name-only") return builtinName(index, file, site) ? "builtin-name" : "name-only";
  if (ref.kind === "external") return "outside";
  if (ref.kind === "none" && (index.adapterFor(file.path)?.builtins.includes(site.text.split(".")[0]!) ?? false)) return "outside";
  // A member with a name built-in types also have (`event_data.setdefault`), on a receiver PAL cannot place: counted
  // with those names, not as a project call nothing matches.
  return ref.kind === "none" && site.text.includes(".") && builtinName(index, file, site) ? "builtin-name" : "unresolved";
}

/** A call site as `pal-cli calls` prints it. */
export interface ListedCall {
  line: number;
  col: number;
  /** The call as written: its dotted text and its arguments' texts. */
  text: string;
  /** `null` when it resolves to no symbol of the source; the first by id when name-only. */
  target: { id: string; file: string; range: [number, number] } | null;
  match: "certain" | "name" | "unresolved";
  /** What PAL makes of it (`CallClass`), in the words context's CALLS uses: `certain`, `name-only`, `outside`, `unresolved`. */
  placed: "certain" | "name-only" | "outside" | "unresolved";
  /** A name-only call on a name the language's built-in types also have: counted apart. */
  builtin_name?: true;
  /** A call of a name the language itself provides (`str(x)`, `len(x)`): outside the project, folded in `calls`' text. */
  language_own?: true;
  stage: { text: string; kind: StageKind } | null;
  /** For the target: whether a PAL file covers its file, and the declaration id that maps to it. */
  pal: { covered: boolean; declaration: string | null };
  /** For a call not placed on one symbol: what PAL knows of it (`callKnown`). */
  known?: string;
}

const CALLABLE = new Set(["function", "method"]);

const symbolMaps = new WeakMap<CatalogFile, ReadonlyMap<string, CodeSymbol>>();

/** Whether `head` is a receiver at a site of `file` in `within`: a word of its plugin's `receivers`, or a receiver a routine around names. */
function receiverAt(index: MappingIndex, file: CatalogFile, within: string | null, head: string): boolean {
  const adapter = index.adapterFor(file.path);
  if (adapter?.receivers.includes(head)) return true;
  if (!file.scan.symbols.some((symbol) => symbol.receiver !== undefined)) return false;
  let symbols = symbolMaps.get(file);
  if (!symbols) symbolMaps.set(file, (symbols = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol]))));
  return isReceiver(adapter, symbols, within, head);
}

/**
 * `pal-cli calls`: every call inside the symbol `id` of the catalogued file `path`, in source order, repeats kept. A
 * call on a name built-in types also have names its candidates only `withNameOnly`.
 */
export function listCalls(mapping: Mapping, path: string, id: string, withNameOnly = false): ListedCall[] {
  const file = mapping.catalog.get(path);
  if (!file) return [];
  const lines = (mapping.workspace.tree.read(path)?.toString("utf8") ?? "").split(/\r?\n/);
  // How the file's language writes a call.
  const call = namesOf(mapping.index.adapterFor(path)).call;
  return callSites(mapping.index, file, id).map(({ site, ref, stage }) => {
    const targets = ref.kind === "certain" || ref.kind === "name-only" ? [...ref.targets].sort((a, b) => (a.file + a.id < b.file + b.id ? -1 : 1)) : [];
    const found = targets.length ? mapping.index.symbol(targets[0]!) : null;
    const target = found ? { id: symbolId(mapping, found.file, found.symbol.id), file: codeFile(mapping, found.file), range: [found.symbol.range.start.line, found.symbol.range.end.line] as [number, number] } : null;
    const declaration = found ? (mapping.index.bySymbol.get(`${found.file}#${found.symbol.id}`)?.id ?? null) : null;
    const placed = callClass(mapping.index, file, site, ref);
    return {
      line: site.position.line,
      col: site.position.col,
      text: written(lines, site, call) ?? `${site.text}${call.open}${site.args.join(", ")}${call.close}`,
      target,
      match: !target ? "unresolved" : ref.kind === "certain" ? "certain" : "name",
      placed: placed === "builtin-name" ? "name-only" : placed,
      ...(placed === "builtin-name" ? { builtin_name: true as const } : {}),
      ...(placed === "outside" && ref.kind === "none" ? { language_own: true as const } : {}),
      stage,
      pal: { covered: found ? mapping.index.coveringPal.has(found.file) : false, declaration },
      ...(ref.kind === "certain" && ref.targets.length === 1 ? {} : { known: callKnown(mapping, file, site, ref, { candidates: placed !== "builtin-name" || withNameOnly }) }),
    };
  });
}

/** The calls written in a routine's signature (a parameter's default), not counted as its own: their written names. */
export function signatureCalls(index: MappingIndex, file: CatalogFile, within: string): string[] {
  return file.scan.referenceSites.filter((site) => site.call && site.in === within && site.signature)
    .sort((a, b) => a.position.line - b.position.line || a.position.col - b.position.col).map((site) => site.text);
}

/**
 * What PAL knows of a call it cannot place on one symbol, from the scan alone, so the next read is one step: for a
 * name-only match (or a certain one with several targets) how many candidates and the first two as `path:line` (for
 * a name built-in types also have, only when `candidates`); then, for a call through a receiver, what the code writes
 * that receiver holds (a parameter's written type and where that type comes from; what a local, a field or a
 * module-level value is bound to; an import and its module), or that nothing is written; a name nothing in the project
 * defines, said so. Nothing is inferred.
 */
export function callKnown(mapping: Mapping, file: CatalogFile, site: ReferenceSite, ref: SiteRef, options: { candidates?: boolean } = {}): string {
  const [head, ...rest] = site.text.split(".") as [string, ...string[]];
  const name = rest.at(-1) ?? head;
  const receiver = rest.length ? receiverWords(mapping, file, site) : null;
  const tail = receiver ? `; ${receiver}` : "";
  if ((ref.kind === "name-only" || ref.kind === "certain") && ref.targets.length) {
    const placeOf = (target: (typeof ref.targets)[number]) => {
      const found = mapping.index.symbol(target);
      return found ? `${target.file}:${found.symbol.range.start.line}` : target.file;
    };
    const places = ref.targets.map(placeOf).sort();
    // The candidate of the project class the receiver's binding names (`order = await Order.find_one(…)`):
    // first and said so, in one sentence; still not certain (what a library's inherited method returns is unknown).
    const named = ref.kind === "name-only" && rest.length ? namedCandidate(mapping, file, site, ref.targets) : null;
    if (named) {
      const others = places.filter((place) => place !== named.place);
      const count = `${places.length} ${places.length === 1 ? "candidate" : "candidates"} by name, not certain`;
      return `${count}; first ${named.place} (${named.member}), the class ${head}'s binding names (${named.binding})${others.length ? `; then ${others.slice(0, 1).join(", ")}${others.length > 1 ? `, … ${others.length - 1} more` : ""}` : ""}`;
    }
    // Limited: the members of the name of the classes the receiver may hold, not every member of the name.
    const count = ref.kind === "name-only" && ref.limited ? `${places.length} ${places.length === 1 ? "candidate" : "candidates"} among the classes it may hold, not certain`
      : `${places.length} ${places.length === 1 ? "candidate" : "candidates"} by name`;
    if (ref.kind === "name-only" && builtinName(mapping.index, file, site)) {
      const listed = options.candidates === false ? `${count}, listed with --with-name-only` : `${count}: ${places.slice(0, 2).join(", ")}${places.length > 2 ? `, … ${places.length - 2} more` : ""}`;
      return `a name built-in types also have (${listed})${tail}`;
    }
    const what = ref.kind === "certain" ? "several targets" : count;
    return `${what}: ${places.slice(0, 2).join(", ")}${places.length > 2 ? `, … ${places.length - 2} more` : ""}${tail}`;
  }
  if (ref.kind === "external" && ref.receiver) return `outside the project: ${receiver ?? `receiver ${head}`}`;
  const adapter = mapping.index.adapterFor(file.path);
  if (site.text.includes(".") && receiverAt(mapping.index, file, site.in, head) && !receiver) {
    const path = rest.slice(0, -1).join(".");
    return path ? `called on ${head}.${path}: no written type of that member names its class` : `no method of this class or its bases is named ${name}`;
  }
  if (ref.kind !== "certain" && adapter?.builtins.includes(head)) return `${head} is a name the language itself provides: outside the project`;
  if (ref.kind === "external") return `outside the project: ${ref.local} is imported from a module the project does not hold`;
  const defined = [...mapping.catalog.values()].some((one) => !one.test && one.scan.symbols.some((symbol) => symbol.name === name));
  const nothing = defined ? "" : `; nothing named ${name} in the project`;
  if (!rest.length) return defined ? `${name} is defined in the project, but not where this file can reach it by name` : `nothing named ${name} in the project`;
  return `${receiver ?? `receiver ${head}: no import, parameter or definition of this file has that name`}${nothing}`;
}

/**
 * Among a name-only call's candidates, the member of the project class the receiver's binding names: the receiver is
 * a local bound (once, or every time) to a call or construction whose callee is that class or one of its members
 * (`Order.find_one(...)`, `Report(...)`), and the class defines a member of the call's name. `null` when no
 * binding names one class, or that class has no such member among the candidates.
 */
function namedCandidate(mapping: Mapping, file: CatalogFile, site: ReferenceSite, targets: readonly { file: string; id: string }[]): { place: string; member: string; binding: string } | null {
  const [head, ...rest] = site.text.split(".") as [string, ...string[]];
  if (rest.length !== 1) return null;
  const bound = (file.scan.localTypes ?? []).filter((one) => one.in === (site.in ?? null) && one.name === head);
  const typed = bound.filter((one) => one.kind === undefined || one.kind === "call" || one.kind === "class" || one.kind === "awaited");
  if (!typed.length || typed.length !== bound.length) return null;
  const classes = new Set<string>();
  let classRef: { file: string; id: string } | null = null;
  for (const one of typed) {
    const first = calleeOf(mapping.index.adapterFor(file.path), one.type).split(".")[0]!;
    const found = classNamed(mapping, file, first);
    if (!found) return null;
    classes.add(`${found.file}#${found.id}`);
    classRef = found;
  }
  if (classes.size !== 1 || !classRef) return null;
  const member = rest[0]!;
  const target = targets.find((one) => one.file === classRef!.file && one.id === `${classRef!.id}.${member}`);
  const found = target ? mapping.index.symbol(target) : null;
  if (!target || !found) return null;
  const binding = typed[0]!;
  const words = binding.kind === "class" ? "a new" : binding.kind === "awaited" ? "the awaited result of" : "a call of";
  return { place: `${target.file}:${found.symbol.range.start.line}`, member: `${classRef.id}.${member}`, binding: `${head}: ${words} ${calleeOf(mapping.index.adapterFor(file.path), binding.type)}, at ${file.path}:${binding.line}` };
}

/**
 * A class of the project a name in this file names: its own top-level class, or one it imports by name, through the
 * files that pass the name on (a package's `__init__` that imports it), at most three of them.
 */
function classNamed(mapping: Mapping, file: CatalogFile, name: string, hops = 0): { file: string; id: string } | null {
  const own = file.scan.symbols.find((symbol) => symbol.parent === null && symbol.name === name);
  if (own) return memberKinds(mapping.index.adapterFor(file.path)).has(own.kind) ? { file: file.path, id: own.id } : null;
  const imported = file.scan.imports.find((item) => item.local === name && item.name !== null && item.name !== "*");
  if (!imported || hops > 3) return null;
  const path = importedModuleFile(mapping.index, file, imported);
  const home = path ? mapping.catalog.get(path) : undefined;
  return home && home.path !== file.path ? classNamed(mapping, home, imported.name!, hops + 1) : null;
}

/**
 * What the code writes a call's receiver holds, as `receiver <name>: …`: a parameter and its written type, a local's
 * bindings, a field's written type or what the class's methods bind to it, a module-level value and what it is bound
 * to, an import; each type or callee with where it comes from. `null` for a call with no receiver.
 */
function receiverWords(mapping: Mapping, file: CatalogFile, site: ReferenceSite): string | null {
  const [head, ...rest] = site.text.split(".") as [string, ...string[]];
  if (!rest.length) return null;
  const adapter = mapping.index.adapterFor(file.path);
  // A call on what a call returns (`getattr(request, "scope").get`): the call it is the result of.
  if (site.result) return `receiver: what a call of ${head} returns${whereWords(mapping, file, head)}`;
  const symbols = new Map(file.scan.symbols.map((one) => [one.id, one]));
  // Each binding with its place; the branches of one either-or binding together, as the values it may hold.
  const bindings = (home: CatalogFile, list: readonly LocalType[]) => {
    const declared = list.filter((one) => one.kind === "annotation");
    const chosen = declared.length ? declared : list;
    const lines = [...new Set(chosen.map((one) => one.line))];
    return [...new Set(lines.map((line) => {
      const here = chosen.filter((one) => one.line === line);
      const branches = here.filter((one) => one.branch);
      if (!branches.length) return here.map((one) => `${bindingWords(mapping, home, one)} at ${home.path}:${line}`).join("; ");
      return `bound at ${home.path}:${line} to one of ${branches.length} values: ${branches.map((one) => bindingWords(mapping, home, one).replace(/^bound to /, "")).join(", or ")}`;
    }))].slice(0, 3).join("; ");
  };
  if (receiverAt(mapping.index, file, site.in, head)) {
    if (rest.length < 2) return null;
    let owner: CodeSymbol | undefined;
    const owners = memberKinds(adapter);
    for (let scope = site.in ? symbols.get(site.in) : undefined; scope && !owner; scope = scope.parent ? symbols.get(scope.parent) : undefined) if (owners.has(scope.kind)) owner = scope;
    if (!owner) return null;
    const attribute = `${head}.${rest[0]}`;
    const field = (mapping.index.childSymbols.get(`${file.path}#${owner.id}`) ?? []).find((child) => child.name === rest[0]);
    if (field?.returnType) return `receiver ${attribute}: ${field.kind === "field" ? "a field" : "a member"} of ${owner.id} at ${file.path}:${field.range.start.line}, ${typeWords(mapping, file, field.returnType)}`;
    const bound = (file.scan.localTypes ?? []).filter((one) => one.name === attribute && one.in !== null && symbols.get(one.in)?.parent === owner!.id);
    if (bound.length) return `receiver ${attribute}: ${bindings(file, bound)}`;
    return `receiver ${attribute}: no written type of that member names its class`;
  }
  for (let scope = site.in ? symbols.get(site.in) : undefined; scope; scope = scope.parent ? symbols.get(scope.parent) : undefined) {
    if (!CALLABLE.has(scope.kind)) continue;
    const param = scope.params.find((one) => one.name === head);
    if (param) return `receiver ${head}: a parameter of ${scope.id}, ${param.type ? typeWords(mapping, file, param.type) : "with no written type"}`;
    const bound = (file.scan.localTypes ?? []).filter((one) => one.in === scope!.id && one.name === head);
    if (bound.length) return `receiver ${head}: ${bindings(file, bound)}`;
  }
  const imported = file.scan.imports.find((item) => item.local === head);
  const own = file.scan.symbols.find((symbol) => symbol.parent === null && symbol.name === head);
  // A module-level value, of this file or imported by name from another: what it is bound to.
  const value = own ? { home: file, name: own.name } : imported && imported.name && imported.name !== "*" ? (() => {
    const path = importedModuleFile(mapping.index, file, imported);
    const home = path ? mapping.catalog.get(path) : undefined;
    return home ? { home, name: imported.name! } : null;
  })() : null;
  const valueBound = value ? (value.home.scan.localTypes ?? []).filter((one) => one.in === null && one.name === value.name) : [];
  if (valueBound.length) return `receiver ${head}: a value of ${value!.home.path}, ${bindings(value!.home, valueBound)}`;
  if (imported) {
    const module = importedModuleFile(mapping.index, file, imported);
    const written = imported.name === null || imported.name === "*" ? imported.module : `${imported.module} (as ${imported.name})`;
    return `receiver ${head}: imported from ${module ? `${written}, ${module}` : `${written}, a module the project does not hold`}`;
  }
  if (own) return `receiver ${head}: a ${own.kind} of this file at ${file.path}:${own.range.start.line}`;
  return `receiver ${head}: nothing written says what it holds (no parameter, import, definition or binding PAL reads has that name)`;
}

/** What one binding is, as written: a literal of the language's own type, a construction, a call, a written type. */
function bindingWords(mapping: Mapping, file: CatalogFile, binding: LocalType): string {
  if (binding.kind === "value") return `bound to a value PAL cannot type (${binding.type})`;
  if (binding.kind === "literal") return `bound to a literal (${binding.type}, the language's own type)`;
  if (binding.kind === "annotation") return `written ${typeWords(mapping, file, binding.type).replace(/^typed /, "")}`;
  const callee = calleeOf(mapping.index.adapterFor(file.path), binding.type);
  const where = whereWords(mapping, file, callee);
  // A call of a name outside the project may give any object: the language writes no difference between building one
  // and returning one, so only a name no member of the project has is placed by it.
  const gives = binding.kind !== "class" && / a module the project does not hold\)$/.test(where) ? ", which may give any object" : "";
  return `bound to ${binding.kind === "class" ? "a new" : binding.kind === "awaited" ? "the awaited result of a call of" : "a call of"} ${binding.type}${where}${gives}`;
}

/** `typed T (where each name it gives comes from)`, the names read by the language plugin. */
function typeWords(mapping: Mapping, file: CatalogFile, written: string): string {
  const adapter = mapping.index.adapterFor(file.path);
  const names = adapter?.typeNames ? adapter.typeNames(written) : [written];
  if (!names?.length) return `typed ${written} (a type that may hold anything, or one PAL cannot read)`;
  const where = names.map((name) => `${names.length > 1 || name !== written ? `${name}: ` : ""}${whereWords(mapping, file, name).replace(/^ \(|\)$/g, "")}`);
  return `typed ${written} (${where.join("; ")})`;
}

/** Where a written name comes from, as ` (…)`: an import and its module, a class of the project, the language's own. */
function whereWords(mapping: Mapping, file: CatalogFile, dotted: string): string {
  const adapter = mapping.index.adapterFor(file.path);
  const first = dotted.split(".")[0]!;
  const imported = file.scan.imports.find((item) => item.local === first);
  if (imported) {
    const module = importedModuleFile(mapping.index, file, imported);
    return module ? ` (imported from ${imported.module}, ${module})` : ` (imported from ${imported.module}, a module the project does not hold)`;
  }
  const own = file.scan.symbols.find((symbol) => symbol.parent === null && symbol.name === first);
  if (own) return ` (${memberKinds(mapping.index.adapterFor(file.path)).has(own.kind) ? "a class" : `a ${own.kind}`} of this file at ${file.path}:${own.range.start.line})`;
  if (adapter?.builtinTypes?.includes(first)) return " (the language's own type)";
  if (adapter?.builtins.includes(first)) return " (a name the language provides)";
  return " (no import or definition of this file has that name)";
}

/**
 * A call's source text: from its position to its end, which is after its
 * last argument, then what closes it, or the opening and closing for a call
 * without arguments (the language's `call`: `)`, `()`). Line breaks and indentation are made one space.
 */
function written(lines: readonly string[], site: ReferenceSite, syntax: CallSyntax): string | null {
  const { position: start, end } = site;
  if (end.line < start.line || lines[end.line - 1] === undefined) return null;
  const text = start.line === end.line ? lines[start.line - 1]!.slice(start.col - 1, end.col - 1) : [lines[start.line - 1]!.slice(start.col - 1), ...lines.slice(start.line, end.line - 1), lines[end.line - 1]!.slice(0, end.col - 1)].join("\n");
  const rest = [lines[end.line - 1]!.slice(end.col - 1), ...lines.slice(end.line, end.line + 3)].join("\n");
  const close = closing(rest, syntax);
  const call = `${text}${close.replace(/\s+/g, "")}`;
  return call.trim() ? call.replace(/\s*\n\s*/g, " ") : null;
}

/** The calls whose enclosing symbol is `within` (`null`: the file's top-level code), at any depth, in source order. */
export function callSites(index: MappingIndex, file: CatalogFile, within: string | null): CallSite[] {
  const fn = within === null ? null : (file.scan.symbols.find((symbol) => symbol.id === within) ?? null);
  // A call in the routine's signature (a parameter's default) runs where it is defined or called: not one of its own.
  return file.scan.referenceSites
    .filter((site) => site.call && site.in === within && !site.signature)
    .sort((a, b) => a.position.line - b.position.line || a.position.col - b.position.col)
    .map((site) => {
      const ref = siteRefs(index, file, site);
      const stage = resolving(index, file, spelling(index, file, fn, site, ref), ref);
      return { site, ref, stage, role: role(index, fn, site, ref, stage) };
    });
}

function role(index: MappingIndex, fn: CodeSymbol | null, site: ReferenceSite, ref: SiteRef, stage: CallSite["stage"]): CallSite["role"] {
  if (stage && !site.text.includes(".") && parameters(fn).includes(site.text)) return "stage";
  if (ref.kind !== "certain" && ref.kind !== "name-only") return "other";
  const targets = ref.targets.map((target) => index.symbol(target)?.symbol);
  if (targets.length === 0 || !targets.every((symbol) => symbol && CALLABLE.has(symbol.kind))) return "other";
  if (targets.every((symbol) => !symbol!.public)) return "private";
  return stage && ref.kind === "certain" ? "stage" : "other";
}

/**
 * The stage spelling of a call by the lookup rules of, seen from
 * the PAL file that mirrors the function's file: a parameter or a function of
 * the same file is local, a method through the receiver is local, an imported
 * function is shared under its real name, a call through a parameter (or the
 * receiver's field) is a member, and a call through a class or an imported
 * module or class is scoped.
 */
function spelling(index: MappingIndex, file: CatalogFile, fn: CodeSymbol | null, site: ReferenceSite, ref: SiteRef): CallSite["stage"] {
  const [head, ...rest] = site.text.split(".") as [string, ...string[]];
  const params = parameters(fn);
  if (rest.length === 0) {
    if (params.includes(head)) return { text: head, kind: "local" };
    if (ref.kind !== "certain" || ref.targets.length !== 1) return null;
    const target = ref.targets[0]!;
    if (target.file === file.path) return { text: head, kind: "local" };
    const symbol = index.symbol(target)?.symbol;
    return symbol ? { text: `::${symbol.name}`, kind: "shared" } : null;
  }
  if (receiverAt(index, file, site.in, head)) {
    if (rest.length === 1) return ref.kind === "certain" ? { text: rest[0]!, kind: "local" } : null;
    return rest.length === 2 && fieldOf(index, file, fn, rest[0]!) ? { text: rest.join("."), kind: "member" } : null;
  }
  if (params.includes(head)) return { text: site.text, kind: "member" };
  if (ref.kind !== "certain") return null;
  const owners = memberKinds(index.adapterFor(file.path));
  // An imported name is a scope when it binds a module or a class (or something outside the project): an imported
  // object (`gateway = Gateway()` in another module) is a value, which no `::` spelling names, as an own one is not.
  const scopeImport = (item: (typeof file.scan.imports)[number]) => {
    const bound = importBinding(index, file, item);
    if (!bound?.id) return true;
    const symbol = index.symbol({ file: bound.file, id: bound.id })?.symbol;
    return !symbol || owners.has(symbol.kind);
  };
  const scope = file.scan.symbols.some((symbol) => symbol.parent === null && symbol.name === head && owners.has(symbol.kind)) || file.scan.imports.some((item) => item.local === head && scopeImport(item));
  return scope ? { text: [head, ...rest].join("::"), kind: "scoped" } : null;
}

/**
 * A shared or scoped spelling kept only when the resolver finds the call's own definition by it from the file's PAL
 * file; else `::name` when that does; else none (the call becomes the flow's `...`). Capture so writes no stage that
 * verify then refuses (`E202`, `E205`, `E207`) or finds performed by no call (`E301`).
 */
function resolving(index: MappingIndex, file: CatalogFile, stage: CallSite["stage"], ref: SiteRef): CallSite["stage"] {
  if (!stage || (stage.kind !== "shared" && stage.kind !== "scoped") || ref.kind !== "certain" || ref.targets.length !== 1) return stage;
  const target = ref.targets[0]!;
  const reaches = (text: string) => {
    const names = text.split("::");
    const shared = names[0] === "";
    const reference: Reference = { type: "ref", mark: shared ? "::" : null, alias: null, scope: shared ? [] : names.slice(0, -1), name: names.at(-1)!, members: [],
      text, kind: shared ? "shared" : "scoped", args: null, pos: { line: 1, col: 1 } };
    const found = stageTargets(reference, file, index);
    return found?.some((one) => {
      const symbol = one.kind === "declaration" ? one.symbol : one.kind === "symbol" ? { file: one.file, id: one.id } : null;
      return symbol?.file === target.file && symbol.id === target.id;
    }) ?? false;
  };
  if (reaches(stage.text)) return stage;
  const name = index.symbol(target)?.symbol.name;
  const shared = name ? `::${name}` : null;
  return shared && shared !== stage.text && reaches(shared) ? { text: shared, kind: "shared" } : null;
}

function parameters(fn: CodeSymbol | null): string[] {
  return fn ? fn.params.filter((param) => param.variadic === null).map((param) => param.name) : [];
}

/** Whether the class around `fn` has a field `name`. */
function fieldOf(index: MappingIndex, file: CatalogFile, fn: CodeSymbol | null, name: string): boolean {
  const symbols = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol]));
  for (let scope = fn; scope; scope = scope.parent ? (symbols.get(scope.parent) ?? null) : null) {
    if (memberKinds(index.adapterFor(file.path)).has(scope.kind)) return (index.childSymbols.get(`${file.path}#${scope.id}`) ?? []).some((child) => child.kind === "field" && child.name === name);
  }
  return false;
}

/** What closes a call after its last argument: space and commas, then the call's close (with its open first, for a call without arguments). */
function closing(rest: string, call: CallSyntax): string {
  let at = 0;
  while (at < rest.length && (/\s/.test(rest[at]!) || rest[at] === ",")) at++;
  let end = at;
  if (rest.startsWith(call.open, end)) {
    end += call.open.length;
    while (end < rest.length && /\s/.test(rest[end]!)) end++;
    if (rest.startsWith(call.close, end)) return rest.slice(0, end + call.close.length);
    end = at;
  }
  return rest.startsWith(call.close, end) ? rest.slice(0, end + call.close.length) : "";
}
