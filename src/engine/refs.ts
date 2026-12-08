import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { CodeSymbol, ImportedName, LanguageAdapter, LocalType, ReferenceSite } from "../language/contract.js";
import { namesOf, withoutTypeArguments } from "../language/names.js";
import { importedModule, isReceiver, memberKinds, modulesByPath } from "../language/scope.js";
import type { CatalogFile } from "./catalog.js";
import type { SymbolRef } from "./declarations.js";
import type { MappingIndex } from "./mapping.js";
import { folderModule, membersElsewhere, moduleTop, ownerElsewhere, siblingTop } from "./scope.js";

/**
 * What a reference site is a ref to: certain when the code as
 * written says which symbol; name-only to every member of that name in the
 * source otherwise; external through an import that names no file of it, or
 * (`receiver`) through a receiver the code writes holds something outside the
 * project (`request: Request` from a library, `cache = {}`): such a call is
 * never offered a member of the project by name.
 */
export type SiteRef =
  | { kind: "certain"; targets: SymbolRef[] }
  /**
   * `limited`: the receiver may hold one of several values (an either-or binding, a name bound in several places), some
   * of classes of the project and some PAL cannot type; the targets are those classes' members of the name only, a
   * candidate each, never certain.
   */
  | { kind: "name-only"; targets: SymbolRef[]; limited?: true }
  | { kind: "external"; file: string; local: string; receiver?: true }
  | { kind: "none" };

type Thing =
  | { type: "module"; file: CatalogFile }
  | { type: "symbol"; file: string; symbol: CodeSymbol }
  | { type: "external"; file: string; imported: ImportedName };

const CALLABLE = new Set(["function", "method"]);
const NONE: SiteRef = { kind: "none" };

/** The symbol kinds that own members in a file's language (its plugin's `memberKinds`, else core's default). */
function ownersIn(index: MappingIndex, path: string): ReadonlySet<string> {
  return memberKinds(index.adapterFor(path));
}

const PASSABLE = new Set(["function", "method", "class"]);

/** Where the resolution of every scanned site of a mapping is kept, read the first time one is asked. */
type SiteTable = { get(file: CatalogFile, site: ReferenceSite): SiteRef | undefined };
const siteTables = new WeakMap<MappingIndex, () => SiteTable | null>();

/** Lets `siteRefs` answer a scanned site of this index from a table (`engine/site-table.ts`) instead of resolving it. */
export function useSiteTable(index: MappingIndex, table: () => SiteTable | null): void {
  siteTables.set(index, table);
}

export function siteRefs(index: MappingIndex, file: CatalogFile, site: ReferenceSite,
  symbols?: ReadonlyMap<string, CodeSymbol>): SiteRef {
  const known = siteTables.get(index)?.()?.get(file, site);
  return known ?? resolveSite(index, file, site, symbols);
}

/** What a site refers to, resolved from the index. */
export function resolveSite(index: MappingIndex, file: CatalogFile, site: ReferenceSite,
  symbols: ReadonlyMap<string, CodeSymbol> = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol]))): SiteRef {
  const adapter = index.adapterFor(file.path);
  const [head, ...rest] = site.text.split(".") as [string, ...string[]];

  if (rest.length > 0 && isReceiver(adapter, symbols, site.in, head)) {
    const owner = ownerAround(index, file, symbols, site.in);
    const member = owner ? memberOf(index, owner, rest[0]!) : null;
    // `$this->user = null` in PHP reads the property, though a `user()` method shares its name.
    if (member && rest.length === 1 && !site.call && adapter?.uncalledMembersAreData && CALLABLE.has(member.symbol.kind)) return NONE;
    if (member && rest.length === 1) return refOf(member);
    // No member of the type has the name, and the code also writes what the receiver holds (a receiver declared with
    // its type, a typed local): read as that local, a member inherited from a type outside the project leaves it.
    if (!member && rest.length === 1) {
      const local = localHolds(index, file, symbols, site.in, head);
      const placed = local ? onHeld(index, file, local, rest, site.call) : null;
      if (placed) return placed;
    }
    // `self.service.update_one()` where `service` is a member with a written type (a field `service: RecipeService`, a
    // cached property `def service(self) -> RecipeService`, a getter), or an attribute a method of the class binds
    // (`self.service = RecipeService()`): its method is that class's; when what it holds is outside the project, the
    // call leaves it.
    if (rest.length === 2 && owner) {
      const held = member?.symbol.returnType
        ? (member.symbol.kind !== "method" || !member.symbol.async ? writtenHolds(index, index.catalog.get(member.file)!, null, member.symbol.returnType) : null)
        : attributeHolds(index, file, symbols, owner.symbol, `${head}.${rest[0]}`);
      const placed = held ? onHeld(index, file, held, rest.slice(1), site.call) : null;
      if (placed) return placed;
    }
    return nameOnly(index, file, rest.at(-1)!, site.call);
  }

  // A parameter or a local of the routine around the site is that, whatever a module-level name of the same spelling is.
  const local = rest.length > 0 ? localHolds(index, file, symbols, site.in, head) : undefined;
  if (local !== undefined) {
    const placed = local ? onHeld(index, file, local, rest, site.call) : null;
    return placed ?? nameOnly(index, file, rest.at(-1)!, site.call);
  }
  const written = modulesByPath(adapter) ? asWrittenModule(index, file, site.text) : null;
  const named = written ? null : bare(index, file, symbols, site.in, head);
  // A method called on what a dotted callee returns, written in place (`module.make().run()`, the plugin's `result`):
  // that class's method when the callee's written return type names a class of the source; a call that leaves the
  // project when the callee is a library's and no member of the project has the name.
  if (site.result && rest.length > 1 && (written || named)) {
    const callee = written ? descend(index, written.thing, written.rest.slice(0, -1)) : descend(index, named!, rest.slice(0, -1));
    if (callee?.type === "symbol" && CALLABLE.has(callee.symbol.kind) && !callee.symbol.async && callee.symbol.returnType) {
      const typed = returnedClass(index, callee.file, callee.symbol.returnType);
      if (typed) return certainMembers(index, [typed], rest.at(-1)!, true);
      const home = index.catalog.get(callee.file);
      const held = home ? writtenHolds(index, home, null, callee.symbol.returnType) : null;
      const placed = held ? onHeld(index, file, held, rest.slice(-1), site.call) : null;
      if (placed) return placed;
    }
    if (callee?.type === "external") return onHeld(index, file, { outside: true, written: false, names: [] }, rest.slice(-1), site.call) ?? nameOnly(index, file, rest.at(-1)!, site.call);
    return nameOnly(index, file, rest.at(-1)!, site.call);
  }
  if (written || named) {
    const reached = written ? descend(index, written.thing, written.rest) : descend(index, named!, rest);
    // A bare name neither called nor dotted is passed (guard(require_csrf)): a use of a routine or class; passing a
    // constant or variable is a read of it, which is no reference.
    if (reached?.type === "symbol" && !site.call && rest.length === 0 && !PASSABLE.has(reached.symbol.kind)) return NONE;
    // A module-level name built from a class (`store = TaskStore()`): its methods are that class's; one bound to a
    // literal, a written type or a call outside the project (`client = OutsideClient(...)`, a library's class) holds
    // something outside it. The language plugin reports the binding (`localTypes` at module level); the core reads no syntax.
    if (!reached && named?.type === "symbol" && named.symbol.kind === "variable" && (rest.length === 1 || rest.length === 2)) {
      const home = index.catalog.get(named.file);
      const held = home ? bindingsHold(index, home, null, (home.scan.localTypes ?? []).filter((one) => one.in === null && one.name === named.symbol.name)) : null;
      const placed = held ? onHeld(index, file, held, rest, site.call) : null;
      if (placed) return placed;
    }
    // A method called on what a function returns, written in place (`service(request).deny()`, the plugin's `result`):
    // that class's method when the function's written return type names a class of the source. An async function
    // returns its language's wrapper, so its result's methods are not looked up.
    if (!reached && named?.type === "symbol" && site.result && rest.length === 1 && CALLABLE.has(named.symbol.kind) && !named.symbol.async && named.symbol.returnType) {
      const typed = returnedClass(index, named.file, named.symbol.returnType);
      const placed = typed ? certainMembers(index, [typed], rest[0]!, true) : null;
      if (placed?.kind === "certain" && placed.targets.length) return placed;
    }
    // A method called on what a function returns or a variable holds (`service(request).deny()`,
    // `app.state.connectors.retry()`): its type is not known, so the method matches by name only, as on an untyped object.
    if (!reached && named?.type === "symbol" && !ownersIn(index, named.file).has(named.symbol.kind) && rest.length > 0 && (CALLABLE.has(named.symbol.kind) || site.call)) {
      return nameOnly(index, file, rest.at(-1)!, site.call);
    }
    return reached ? refOf(reached) : NONE;
  }

  const classes = palClasses(index, file, symbols, site.in, head);
  if (classes.length > 0 && rest.length === 1) return certainMembers(index, classes, rest[0]!, true);
  return rest.length > 0 ? nameOnly(index, file, rest.at(-1)!, site.call) : NONE;
}

/**
 * What a receiver holds, as the code writes it: classes of the project; or something outside it, `written` when a
 * written fact says so (a type, a literal, a call of the language's own type, a construction, a function's written
 * return type) and not when only a call of a name outside the project built it (a call may hand back any object);
 * `names` are the outside types, for the check that no class of the project derives from one; `exact` when the value
 * is built as that very type (a literal, a construction), which no class of the project can be. A value only declared
 * as a class of the project (a written type) may be one of its subclasses: a member they override is a target too.
 */
type Held = { classes: (Thing & { type: "symbol" })[]; exact?: true; maybe?: true } | { outside: true; written: boolean; names: string[]; exact?: true };

/**
 * A call or access through a receiver that holds `held`, with `rest` the members after the receiver: a member of the
 * one class (several: each), certain; through something outside the project, a call that leaves it, when a written
 * fact says so or when no member of the project has the name; else `null` (name-only, as before). Only `head.member`
 * and `head.attr.member` are placed: a deeper chain may go through a bag the project fills.
 */
function onHeld(index: MappingIndex, file: CatalogFile, held: Held, rest: readonly string[], call: boolean): SiteRef | null {
  if ("classes" in held) {
    if (rest.length !== 1 || !held.classes.length) return null;
    const certain = certainMembers(index, held.classes, rest[0]!, !held.exact);
    // It may hold these classes or a value PAL cannot type: their members of the name are candidates, said as such;
    // none of them has it, then any member of the name may be.
    if (held.maybe) return certain.kind === "certain" && certain.targets.length ? { kind: "name-only", targets: certain.targets, limited: true } : null;
    // No class of the project defines it, and one derives from a class outside it: the member is that class's.
    if (certain.kind === "certain" && !certain.targets.length && held.classes.some((owner) => outsideBase(index, owner))) return { kind: "external", file: file.path, local: rest[0]!, receiver: true };
    return certain;
  }
  if (rest.length > 2) return null;
  const member = rest.at(-1)!;
  if (held.written && (held.exact || !derivedMember(index, held.names, member))) return { kind: "external", file: file.path, local: member, receiver: true };
  return nameOnly(index, file, member, call).kind === "none" ? { kind: "external", file: file.path, local: member, receiver: true } : null;
}

/** Whether a class of the project, or one of its bases of the project, derives from a class outside the project. */
function outsideBase(index: MappingIndex, owner: Thing & { type: "symbol" }, seen = new Set<string>()): boolean {
  const key = `${owner.file}#${owner.symbol.id}`;
  if (seen.has(key)) return false;
  seen.add(key);
  const home = index.catalog.get(owner.file);
  if (!home) return false;
  const symbols = new Map(home.scan.symbols.map((one) => [one.id, one]));
  return owner.symbol.bases.some((written) => {
    const placed = typeClass(index, home, symbols, null, withoutTypeArguments(index.adapterFor(owner.file), written).trim());
    return placed === "outside" || (placed !== null && outsideBase(index, placed, seen));
  });
}

/**
 * The member of each class, certain; a class without it gives no target (a member inherited from outside the project).
 * `declared`: the value is only declared as the class, so each override of the member in a class of the project that
 * derives from it is a target too (`strategy: BaseStrategy` may be an `AdfsStrategy`).
 */
function certainMembers(index: MappingIndex, classes: readonly (Thing & { type: "symbol" })[], name: string, declared = false): SiteRef {
  const targets = new Map<string, SymbolRef>();
  for (const owner of classes) {
    const member = memberOf(index, owner, name);
    if (member?.type === "symbol") targets.set(`${member.file}#${member.symbol.id}`, { file: member.file, id: member.symbol.id });
    if (declared) for (const one of overrides(index, owner, name)) targets.set(`${one.file}#${one.id}`, one);
  }
  return { kind: "certain", targets: [...targets.values()] };
}

/** The members named `name` that classes of the project deriving from `owner` (directly or through others) define. */
function overrides(index: MappingIndex, owner: Thing & { type: "symbol" }, name: string): SymbolRef[] {
  const byBase = subclassesByBase(index);
  const out: SymbolRef[] = [];
  const seen = new Set<string>([`${owner.file}#${owner.symbol.id}`]);
  let frontier = [owner.symbol.name];
  while (frontier.length) {
    const next: string[] = [];
    for (const base of frontier) {
      for (const sub of byBase.get(base) ?? []) {
        if (seen.has(sub.id)) continue;
        seen.add(sub.id);
        const own = (index.childSymbols.get(sub.id) ?? []).find((child) => child.name === name && (child.kind === "method" || child.kind === "field"));
        if (own) out.push({ file: sub.id.slice(0, sub.id.indexOf("#")), id: own.id });
        next.push(sub.name);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * What a parameter or local of the routines around a site holds (innermost first): `undefined` when the name is
 * neither there; `null` when it is, but nothing written says what it holds.
 */
function localHolds(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, name: string): Held | null | undefined {
  for (let scope = within ? symbols.get(within) : undefined; scope; scope = scope.parent ? symbols.get(scope.parent) : undefined) {
    if (!CALLABLE.has(scope.kind)) continue;
    const param = scope.params.find((one) => one.name === name);
    if (param) {
      if (param.type) return writtenHolds(index, file, scope.id, param.type);
      // No written type in code: the parameter's type in the PAL declaration, then what the routine binds to it.
      const pal = palTypes(index, file, scope, name).flatMap((text) => { const one = typeClass(index, file, symbols, scope!.id, text); return one && one !== "outside" ? [one] : []; });
      if (pal.length) return { classes: pal };
      return bindingsHold(index, file, scope.id, (file.scan.localTypes ?? []).filter((one) => one.in === scope!.id && one.name === name));
    }
    const bound = (file.scan.localTypes ?? []).filter((one) => one.in === scope!.id && one.name === name);
    if (bound.length) return bindingsHold(index, file, scope.id, bound);
  }
  return undefined;
}

/** What an attribute of the receiver holds (`self.client`), from what the class's own methods bind to it. */
function attributeHolds(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, owner: CodeSymbol, name: string): Held | null {
  const bound = (file.scan.localTypes ?? []).filter((one) => one.name === name && one.in !== null && symbols.get(one.in)?.parent === owner.id);
  return bound.length ? bindingsHold(index, file, null, bound) : null;
}

/**
 * What every binding of a name says it holds, when they agree: all classes of the project, or all outside it. A
 * written type declares what the name holds whatever is assigned to it (`user: Dict[str, Any] = {}`, then
 * `user = rec.to_dict()`): when one is written, it alone decides.
 */
function bindingsHold(index: MappingIndex, file: CatalogFile, within: string | null, bindings: readonly LocalType[]): Held | null {
  if (!bindings.length) return null;
  const symbols = new Map(file.scan.symbols.map((one) => [one.id, one]));
  const declared = bindings.filter((binding) => binding.kind === "annotation");
  const each = (declared.length ? declared : bindings).map((binding) => bindingHolds(index, file, symbols, binding.in ?? within, binding));
  return merged(each);
}

/**
 * What several bindings hold together: the classes of the project any of them names (what else it may hold has no
 * member of the project PAL knows, as a written union's other types), exact only when every binding builds its class;
 * outside the project only when every binding says so.
 */
function merged(each: readonly (Held | null)[]): Held | null {
  const withClasses = each.filter((one): one is { classes: (Thing & { type: "symbol" })[]; exact?: true; maybe?: true } => one !== null && "classes" in one && one.classes.length > 0);
  if (withClasses.length) {
    const classes = new Map(withClasses.flatMap((one) => one.classes).map((one) => [`${one.file}#${one.symbol.id}`, one]));
    // A binding PAL cannot type may give anything: the classes are what it may hold, never certain.
    const maybe = each.some((one) => one === null) || withClasses.some((one) => one.maybe);
    return { classes: [...classes.values()], ...(withClasses.length === each.length && withClasses.every((one) => one.exact) ? { exact: true as const } : {}), ...(maybe ? { maybe: true as const } : {}) };
  }
  if (!each.length || each.some((one) => one === null)) return null;
  const all = each as Held[];
  if (all.every((one) => "outside" in one)) {
    const outside = all as { outside: true; written: boolean; names: string[]; exact?: true }[];
    return { outside: true, written: outside.every((one) => one.written), names: [...new Set(outside.flatMap((one) => one.names))], ...(outside.every((one) => one.exact) ? { exact: true as const } : {}) };
  }
  return null;
}

/** What one binding holds, by what the plugin says it is bound to. */
function bindingHolds(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, binding: LocalType): Held | null {
  const adapter = index.adapterFor(file.path);
  if (binding.kind === "annotation") return writtenHolds(index, file, within, binding.type);
  if (binding.kind === "value") return null;
  if (binding.kind === "literal") return adapter?.builtinTypes?.includes(binding.type) ? { outside: true, written: true, names: [binding.type], exact: true } : null;
  if (binding.kind === "class") {
    const placed = typeClass(index, file, symbols, within, binding.type);
    return placed === "outside" ? { outside: true, written: true, names: [binding.type], exact: true } : placed ? { classes: [placed], exact: true } : null;
  }
  return calledHolds(index, file, symbols, within, binding.type, binding.kind === "awaited");
}

/**
 * What a call gives, by its callee as written (`AuthStore`, `make_client`, `registry().get`, `self.build`): an
 * instance of the class of the project it calls; outside the project when it calls one of the language's own types; what
 * the written return type of the routine it calls says (a call on a call's result follows each routine's written return
 * type in turn); outside the project, with nothing written to say what it gives, when it calls a name outside the
 * project; else `null`.
 */
function calledHolds(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, callee: string, awaited = false): Held | null {
  const adapter = index.adapterFor(file.path);
  // `registry().get` is `registry`, then `get` on what it gives: each part after the first is a member of a call's result.
  const parts = callParts(adapter, callee);
  if (!parts) return null;
  const [first, ...more] = parts[0]!.split(".") as [string, ...string[]];
  let reached: Thing | null;
  if (more.length && isReceiver(adapter, symbols, within, first)) {
    const owner = ownerAround(index, file, symbols, within);
    reached = owner ? memberOf(index, owner, more[0]!) : null;
    reached = reached && more.length > 1 ? descend(index, reached, more.slice(1)) : reached;
  } else {
    const start = bare(index, file, symbols, within, first);
    if (!start) {
      if (parts.length === 1 && !more.length && adapter?.builtinTypes?.includes(first)) return { outside: true, written: true, names: [first], exact: true };
      return parts.length === 1 && adapter?.builtins.includes(first) ? { outside: true, written: false, names: [] } : null;
    }
    reached = descend(index, start, more);
  }
  for (let at = 1; ; at++) {
    if (!reached) return null;
    if (reached.type === "external") return parts.length === 1 ? { outside: true, written: false, names: [] } : null;
    if (reached.type === "module") return null;
    const named = classNamed(index, reached, reached.symbol.name);
    // The last call awaited (`await load()`): what the async routine's written return type gives inside its wrapper.
    const last = at === parts.length;
    const written = !CALLABLE.has(reached.symbol.kind) ? null : reached.symbol.async ? (last && awaited ? reached.symbol.awaitedType : null) : (last && awaited ? null : reached.symbol.returnType);
    let held: Held | null;
    if (named) held = last && awaited ? null : { classes: [named], exact: true };
    else if (written) held = writtenHolds(index, index.catalog.get(reached.file)!, null, written);
    else return null;
    if (at === parts.length) return held;
    if (!held || !("classes" in held) || held.classes.length !== 1) return null;
    const members = parts[at]!.split(".");
    reached = memberOf(index, held.classes[0]!, members[0]!);
    if (reached && members.length > 1) reached = descend(index, reached, members.slice(1));
  }
}

/**
 * A callee as written, split where a call's result is used: `a.b(x).c` gives `a.b`, `c`; `null` for anything else.
 * A call opens and closes as the language writes it (`call`); each part is a dotted name as it writes names.
 */
function callParts(adapter: LanguageAdapter | null, callee: string): string[] | null {
  const { call: { open, close }, dotted } = namesOf(adapter);
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let at = 0; at < callee.length;) {
    if (callee.startsWith(open, at)) { if (depth++ === 0) { parts.push(current); current = ""; } at += open.length; continue; }
    if (callee.startsWith(close, at)) { if (--depth < 0) return null; at += close.length; continue; }
    if (depth === 0) current += callee[at];
    at++;
  }
  if (depth !== 0) return null;
  parts.push(current);
  const names = parts.map((part, at) => (at === 0 ? part : part.replace(/^\./, "")));
  return names.every((name) => dotted.test(name)) ? names : null;
}

/**
 * What a written type says a value holds, read by the language plugin (`typeNames`: `Optional[User]` is a User), in
 * the file that writes it: the classes of the project it names (`User | Guest` where only `User` is the project's: its
 * members are the only ones of the project the value may have), or outside the project when every name it gives is (an
 * import of a module the project does not hold, a name the language provides). `null` when it may hold anything or
 * names nothing PAL knows.
 */
function writtenHolds(index: MappingIndex, file: CatalogFile, within: string | null, written: string): Held | null {
  const names = typeNamesOf(index, file.path, written);
  if (!names?.length) return null;
  const symbols = new Map(file.scan.symbols.map((one) => [one.id, one]));
  const placed = names.map((name) => typeClass(index, file, symbols, within, name));
  const classes = placed.filter((one): one is Thing & { type: "symbol" } => one !== null && one !== "outside");
  if (classes.length) return { classes };
  if (placed.every((one) => one === "outside")) return { outside: true, written: true, names: [...names] };
  return null;
}

/** The names a written type gives, by the file's language plugin; without `typeNames`, the name it starts with. */
function typeNamesOf(index: MappingIndex, path: string, written: string): readonly string[] | null {
  const adapter = index.adapterFor(path);
  if (adapter?.typeNames) return adapter.typeNames(written);
  const dotted = namesOf(adapter).dottedStart.exec(written)?.[0];
  return dotted ? [dotted] : null;
}

/** A type's name, resolved in a file: a class of the project, `outside` (a library's, or the language's own), or `null`. */
function typeClass(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, name: string): (Thing & { type: "symbol" }) | "outside" | null {
  const dotted = namesOf(index.adapterFor(file.path)).dotted.exec(name)?.[0];
  if (!dotted) return null;
  const [first, ...rest] = dotted.split(".") as [string, ...string[]];
  const start = bare(index, file, symbols, within, first);
  if (!start) {
    const adapter = index.adapterFor(file.path);
    return adapter?.builtins.includes(first) || adapter?.builtinTypes?.includes(first) ? "outside" : null;
  }
  const reached = descend(index, start, rest);
  if (reached?.type === "external") return "outside";
  return classNamed(index, reached, rest.at(-1) ?? first);
}

const derived = new WeakMap<MappingIndex, Map<string, CodeSymbol[]>>();

/** The classes of the project by the last name of each base they write; each class's `id` is `<file>#<id>`. */
function subclassesByBase(index: MappingIndex): Map<string, CodeSymbol[]> {
  let byBase = derived.get(index);
  if (!byBase) {
    byBase = new Map();
    for (const one of index.catalog.values()) {
      if (one.test) continue;
      const owners = ownersIn(index, one.path);
      for (const symbol of one.scan.symbols) {
        if (!owners.has(symbol.kind)) continue;
        for (const base of symbol.bases) {
          const last = withoutTypeArguments(index.adapterFor(one.path), base).split(".").at(-1)!.trim();
          byBase.set(last, [...(byBase.get(last) ?? []), { ...symbol, id: `${one.path}#${symbol.id}` }]);
        }
      }
    }
    derived.set(index, byBase);
  }
  return byBase;
}

/**
 * Whether a class of the project derives (directly or through others) from one of the outside types `names` and
 * defines `member`: then a value written as that type may be the project's object, and its call stays name-only.
 */
function derivedMember(index: MappingIndex, names: readonly string[], member: string): boolean {
  const byBase = subclassesByBase(index);
  const seen = new Set<string>();
  let frontier = names.map((name) => name.split(".").at(-1)!);
  while (frontier.length) {
    const next: string[] = [];
    for (const name of frontier) {
      for (const sub of byBase.get(name) ?? []) {
        if (seen.has(sub.id)) continue;
        seen.add(sub.id);
        if ((index.childSymbols.get(sub.id) ?? []).some((child) => child.name === member)) return true;
        next.push(sub.name);
      }
    }
    frontier = next;
  }
  return false;
}

/** The catalogued file at a source-relative module path, by the adapter's module files. */
export function moduleFile(index: MappingIndex, source: Source, adapter: LanguageAdapter, path: string): CatalogFile | null {
  // In a language whose scope is a folder, a module path names the folder: the scope of its files.
  const folder = folderModule(index, source, adapter, path);
  if (folder) return folder;
  for (const candidate of adapter.moduleCandidates(path)) {
    const real = posix.normalize(source.path === "." ? candidate : `${source.path}/${candidate}`);
    const file = index.catalog.get(real);
    if (file && !file.test && file.source === source.alias) return file;
  }
  return null;
}


function refOf(thing: Thing): SiteRef {
  if (thing.type === "external") return { kind: "external", file: thing.file, local: thing.imported.local };
  if (thing.type === "symbol") return { kind: "certain", targets: [{ file: thing.file, id: thing.symbol.id }] };
  return NONE;
}

/**
 * The class a written return type names (`-> RecipeService`, `-> Optional[RecipeService]` as the language plugin
 * reads it), resolved in the file that writes it; `null` for any other type, or several.
 */
function returnedClass(index: MappingIndex, path: string, written: string): (Thing & { type: "symbol" }) | null {
  const home = index.catalog.get(path);
  const held = home ? writtenHolds(index, home, null, written) : null;
  return held && "classes" in held && held.classes.length === 1 ? held.classes[0]! : null;
}

/** A bare name: a symbol of an enclosing function, of the file, or an import. */
function bare(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, name: string): Thing | null {
  for (let scope = within ? symbols.get(within) : undefined; scope; scope = scope.parent ? symbols.get(scope.parent) : undefined) {
    if (!CALLABLE.has(scope.kind)) continue;
    const nested = (index.childSymbols.get(`${file.path}#${scope.id}`) ?? []).find((child) => child.name === name);
    if (nested) return { type: "symbol", file: file.path, symbol: nested };
  }
  const top = file.scan.symbols.find((symbol) => symbol.parent === null && symbol.name === name);
  if (top) return { type: "symbol", file: file.path, symbol: top };
  // A module-level name of another file of the scope (a folder, in a language that says so): seen without an import.
  const sibling = siblingTop(index, file, name);
  if (sibling) return { type: "symbol", ...sibling };
  const imported = file.scan.imports.find((item) => item.local === name);
  if (imported) return resolveImport(index, file, imported);
  for (const wildcard of file.scan.imports.filter((item) => item.name === "*" && item.local === "*")) {
    const module = resolveImport(index, file, wildcard);
    const found = module.type === "module" ? moduleTop(index, module.file, name) : null;
    if (found) return { type: "symbol", ...found };
  }
  return null;
}

/** A site written through a module import as the module's own text: `app.users.emails.verify_email`. */
function asWrittenModule(index: MappingIndex, file: CatalogFile, text: string): { thing: Thing; rest: string[] } | null {
  const imported = file.scan.imports
    .filter((item) => item.name === null && item.local !== item.module && text.startsWith(`${item.module}.`))
    .sort((a, b) => b.module.length - a.module.length)[0];
  return imported ? { thing: resolveImport(index, file, imported), rest: text.slice(imported.module.length + 1).split(".") } : null;
}

/** Resolve an import selected by a component handler's script block. */
export function importedSymbol(index: MappingIndex, file: CatalogFile, imported: ImportedName): SymbolRef | null {
  const found = resolveImport(index, file, imported, true);
  return found.type === "symbol" ? { file: found.file, id: found.symbol.id } : null;
}

/** What an import binds in the source: a module's file, or a definition with its file; `null` outside the source. */
export function importBinding(index: MappingIndex, file: CatalogFile, imported: ImportedName): { file: string; id?: string } | null {
  const found = resolveImport(index, file, imported);
  return found.type === "module" ? { file: found.file.path } : found.type === "symbol" ? { file: found.file, id: found.symbol.id } : null;
}

/** The file of the source an import names, as a module or through one of its symbols; `null` outside the source. */
export function importedFile(index: MappingIndex, file: CatalogFile, imported: ImportedName): string | null {
  const found = resolveImport(index, file, imported);
  return found.type === "module" ? found.file.path : found.type === "symbol" ? found.file : null;
}

/**
 * The module paths an import names: the adapter's own reading, else, for an import under a path alias the project
 * declares (`@/permissions` with tsconfig `"@/*": ["./src/*"]`), the same import rewritten relative to the importer.
 */
export function importPaths(index: MappingIndex, adapter: LanguageAdapter, module: string, importer: string, source: Source): string[] {
  const own = adapter.importCandidates(module, importer, source.path);
  const aliases = index.importAliases.get(source.alias) ?? [];
  if (own.length && !aliases.length) return own;
  // The adapter's own reading first, then the aliases' (a PHP `App\Models\User` under composer's `"App\\": "app/"`).
  const out = [...own];
  for (const alias of aliases) {
    if (alias.exact ? module !== alias.prefix : !module.startsWith(alias.prefix)) continue;
    const target = alias.exact ? alias.target : posix.join(alias.target, module.slice(alias.prefix.length));
    const from = posix.dirname(posix.join(source.path, importer));
    const relative = posix.relative(from, target) || ".";
    const found = adapter.importCandidates(relative.startsWith(".") ? relative : `./${relative}`, importer, source.path);
    for (const path of found) if (!out.includes(path)) out.push(path);
  }
  return out;
}

/** What an import names: a module or a top-level symbol of the source, else an external name. */
/** The catalogued file an import names, whatever it binds from it (a default export, a component): `null` outside the source. */
export function importedModuleFile(index: MappingIndex, file: CatalogFile, imported: ImportedName): string | null {
  const source = index.sources.get(file.source);
  const adapter = index.adapterFor(file.path);
  if (!source || !adapter) return null;
  const importer = posix.relative(source.path, file.path);
  for (const path of importPaths(index, adapter, imported.module, importer, source)) {
    const module = moduleFile(index, source, adapter, path);
    if (module) return module.path;
  }
  return importedFile(index, file, imported);
}

function resolveImport(index: MappingIndex, file: CatalogFile, imported: ImportedName, component = false, seen = new Set<string>()): Thing {
  const external: Thing = { type: "external", file: file.path, imported };
  // By module too: a barrel asks each module it re-exports for the same name.
  if (seen.has(`${file.path}#${imported.local}#${imported.module}`)) return external;
  seen.add(`${file.path}#${imported.local}#${imported.module}`);
  const source = index.sources.get(file.source);
  const adapter = index.adapterFor(file.path);
  if (!source || !adapter) return external;
  const importer = posix.relative(source.path, file.path);
  for (const path of importPaths(index, adapter, imported.module, importer, source)) {
    const module = moduleFile(index, source, adapter, path);
    if (module) {
      if (imported.name === null || imported.name === "*") return { type: "module", file: module };
      if (imported.name === "default") {
        const symbol = component ? module.scan.symbols.find(({ id }) => id === module.scan.defaultExport) : undefined;
        return symbol ? { type: "symbol", file: module.path, symbol } : external;
      }
      const member = moduleTop(index, module, imported.name);
      if (member) return { type: "symbol", ...member };
      // A name the module imports itself and so re-exports (`from .service import TerminalService` in a package's
      // `__init__.py`, `export { Relay } from "./relay"`): the definition it names.
      const again = module.scan.imports.find((item) => item.local === imported.name && item.name !== "*");
      if (again) {
        const through = resolveImport(index, module, again, component, seen);
        if (through.type !== "external") return through;
      }
      // A barrel (`export * from "./website"` in `permissions/index.ts`): the name from each module it re-exports.
      for (const star of module.scan.imports.filter((item) => item.name === "*" && (!item.local || item.local === "*"))) {
        const through = resolveImport(index, module, { ...imported, module: star.module }, component, seen);
        if (through.type !== "external") return through;
      }
    }
    if (imported.name === null || imported.name === "*" || imported.name === "default") continue;
    // The name may be a module of its own (the plugin's `importedModule`: a package's module imported by its name).
    const named = importedModule(adapter, path, imported.name);
    const submodule = named === null ? null : moduleFile(index, source, adapter, named);
    if (submodule) return { type: "module", file: submodule };
  }
  return external;
}

/** Walks members: a module's top-level symbols, a class's members and its bases'. */
function descend(index: MappingIndex, start: Thing, segments: readonly string[]): Thing | null {
  let current: Thing | null = start;
  for (const segment of segments) {
    if (!current || current.type === "external") return current;
    if (current.type === "module") {
      const module: CatalogFile = current.file;
      const found = moduleTop(index, module, segment);
      // A name the module binds by importing it (`token_service.issue_token`, where the module itself does
      // `from app.services.tokens.app_token_issuer import issue_app_token`; `export { x } from "./a"`), or one of a
      // module it re-exports whole: the definition it names, as an import of that name resolves (a library's name
      // stays outside the project).
      const again = found ? undefined : module.scan.imports.find((item) => item.local === segment && item.name !== "*");
      const viaStar = (): Thing | null => {
        for (const star of module.scan.imports.filter((item) => item.name === "*" && (!item.local || item.local === "*"))) {
          const through = resolveImport(index, module, { module: star.module, name: segment, local: segment, line: star.line });
          if (through.type !== "external") return through;
        }
        return null;
      };
      current = found ? { type: "symbol", ...found } : again ? resolveImport(index, module, again) : viaStar();
    } else {
      current = ownersIn(index, current.file).has(current.symbol.kind) ? memberOf(index, current, segment) : null;
    }
  }
  return current;
}

/** A class's member, then its bases', a base found by name when exactly one class of the source has it. */
function memberOf(index: MappingIndex, owner: Thing & { type: "symbol" }, name: string, seen = new Set<string>()): (Thing & { type: "symbol" }) | null {
  const key = `${owner.file}#${owner.symbol.id}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const own = (index.childSymbols.get(key) ?? []).find((child) => child.name === name);
  if (own) return { type: "symbol", file: owner.file, symbol: own };
  // A member declared in another file of the type's scope (`@owner` naming a type of a sibling file).
  const elsewhere = membersElsewhere(index, owner.file, owner.symbol.id).find((one) => one.symbol.name === name);
  if (elsewhere) return { type: "symbol", ...elsewhere };
  const alias = index.catalog.get(owner.file)?.source ?? "";
  const owners = ownersIn(index, owner.file);
  for (const written of owner.symbol.bases) {
    const last = withoutTypeArguments(index.adapterFor(owner.file), written).split(".").at(-1)!;
    const classes = (index.topSymbols.get(alias)?.get(last) ?? []).filter(({ symbol }) => owners.has(symbol.kind));
    if (classes.length !== 1) continue;
    const inherited = memberOf(index, { type: "symbol", file: classes[0]!.file, symbol: classes[0]!.symbol }, name, seen);
    if (inherited) return inherited;
  }
  return null;
}

/**
 * The nearest symbol around a site that owns members (the plugin's `memberKinds`), through each symbol's parent: in its
 * file, or, for a member whose owner (`@owner`) is a type of another file of the scope, that type there.
 */
function ownerAround(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null): (Thing & { type: "symbol" }) | null {
  const owners = ownersIn(index, file.path);
  for (let scope = within ? symbols.get(within) : undefined; scope;) {
    if (owners.has(scope.kind)) return { type: "symbol", file: file.path, symbol: scope };
    if (scope.parent === null) return null;
    const next = symbols.get(scope.parent);
    if (!next) {
      const elsewhere = ownerElsewhere(index, file, scope.parent);
      return elsewhere && ownersIn(index, elsewhere.file).has(elsewhere.symbol.kind) ? { type: "symbol", ...elsewhere } : null;
    }
    scope = next;
  }
  return null;
}

/**
 * The classes a name's type in the PAL declaration of the routine around the site names, when the name is no parameter
 * or local of the code (those are read from the code first, `localHolds`).
 */
function palClasses(index: MappingIndex, file: CatalogFile, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, name: string): (Thing & { type: "symbol" })[] {
  const enclosing = within ? symbols.get(within) : undefined;
  if (!enclosing || !CALLABLE.has(enclosing.kind)) return [];
  return palTypes(index, file, enclosing, name).flatMap((text) => { const one = typeClass(index, file, symbols, within, text); return one && one !== "outside" ? [one] : []; });
}

/**
 * The class a written type reaches: the class itself, or, where an import names a file that holds one class (PHP's
 * `use App\Repos\PageRepo`), that file's top-level class of the type's name.
 */
function classNamed(index: MappingIndex, reached: Thing | null, name: string): (Thing & { type: "symbol" }) | null {
  if (reached?.type === "symbol") return ownersIn(index, reached.file).has(reached.symbol.kind) ? reached : null;
  if (reached?.type !== "module") return null;
  const owners = ownersIn(index, reached.file.path);
  const found = moduleTop(index, reached.file, name, (symbol) => owners.has(symbol.kind));
  return found ? { type: "symbol", ...found } : null;
}

function palTypes(index: MappingIndex, file: CatalogFile, enclosing: CodeSymbol, name: string): string[] {
  const node = index.bySymbol.get(`${file.path}#${enclosing.id}`)?.node;
  if (node?.type !== "routine") return [];
  const param = node.params.find((item) => item.type === "param" && item.name === name);
  if (param?.type !== "param" || param.valueType?.type !== "type") return [];
  return param.valueType.alternatives.map((alternative) => [...alternative.scope, alternative.name].join("."));
}

const members = new WeakMap<MappingIndex, Map<string, SymbolRef[]>>();

/** What a name-only reference matched by: the caller's source and language, the member name, and whether it is called. */
export interface NameMatch {
  group: string;
  name: string;
  call: boolean;
}
const nameMatches = new WeakMap<SiteRef, NameMatch>();

/** The name a name-only reference matched by (its targets are `memberTargets` of it); `null` for any other reference. */
export function nameMatchOf(ref: SiteRef): NameMatch | null {
  return nameMatches.get(ref) ?? null;
}

/** The name-only reference a `NameMatch` stands for, as `nameOnly` makes it. */
export function nameOnlyRef(index: MappingIndex, match: NameMatch): SiteRef {
  const targets = [...memberTargets(index, match.group, "method", match.name), ...(match.call ? [] : memberTargets(index, match.group, "field", match.name))];
  if (targets.length === 0) return NONE;
  const ref: SiteRef = { kind: "name-only", targets };
  nameMatches.set(ref, { ...match });
  return ref;
}

/** Every method (`kind` method) or field of that name in a source and language (`group`, as `NameMatch` has it), in catalog order. */
export function memberTargets(index: MappingIndex, group: string, kind: "method" | "field", name: string): readonly SymbolRef[] {
  let byName = members.get(index);
  if (!byName) {
    byName = new Map();
    for (const file of index.catalog.values()) {
      if (file.test) continue;
      for (const symbol of file.scan.symbols) {
        if (symbol.kind !== "method" && symbol.kind !== "field") continue;
        // A constructor is called through its class, never by a name alone (`super().__init__()` names every one).
        if (isConstructor(index, file.path, symbol)) continue;
        const key = `${file.source}:${index.adapterFor(file.path)?.languageId ?? ""}:${symbol.kind}:${symbol.name}`;
        byName.set(key, [...(byName.get(key) ?? []), { file: file.path, id: symbol.id }]);
      }
    }
    members.set(index, byName);
  }
  return byName.get(`${group}:${kind}:${name}`) ?? [];
}

/** The group a file's name-only references match in: its source and language. */
export function memberGroup(index: MappingIndex, file: CatalogFile): string {
  return `${file.source}:${index.adapterFor(file.path)?.languageId ?? ""}`;
}

/** Whether a symbol is a constructor: a method of a class whose name the file's language plugin lists in `constructors`. */
export function isConstructor(index: MappingIndex, path: string, symbol: CodeSymbol): boolean {
  if (symbol.kind !== "method" || !symbol.parent) return false;
  return index.adapterFor(path)?.constructors?.includes(symbol.name) ?? false;
}

/** The constructor a class defines, by its language plugin's `constructors`; `null` for anything else. */
export function constructorOf(index: MappingIndex, ref: SymbolRef): SymbolRef | null {
  const found = index.symbol(ref);
  if (!found || !ownersIn(index, found.file).has(found.symbol.kind)) return null;
  const names = index.adapterFor(found.file)?.constructors;
  if (!names?.length) return null;
  const own = (index.childSymbols.get(`${found.file}#${found.symbol.id}`) ?? []).find((child) => child.kind === "method" && names.includes(child.name));
  return own ? { file: found.file, id: own.id } : null;
}

/** A call's certain targets, each class followed by the constructor it defines: a call of a class is a call of it. */
export function withConstructors(index: MappingIndex, targets: readonly SymbolRef[]): SymbolRef[] {
  return targets.flatMap((target) => {
    const made = constructorOf(index, target);
    return made ? [target, made] : [target];
  });
}

/** Every method of that name in the source, and for an access every field too. */
/** Methods and fields of that name in the caller's source and language: a JavaScript `.get` never names a Python method. */
function nameOnly(index: MappingIndex, caller: CatalogFile, name: string, call: boolean): SiteRef {
  return nameOnlyRef(index, { group: memberGroup(index, caller), name, call });
}

/**
 * Names bound at module level to a call of a routine that returns a routine it defines (`owner_or_editor =
 * require_role(...)`, where `require_role` returns its inner `dependency`, the lang plugin's `returnsRoutine`):
 * the name holds that inner routine, so a call of the name, and a framework running it as a guard, runs it. Each with the
 * line of its binding. Only a call written whole, resolved with certainty to one routine of the project.
 */
export function routineAliases(index: MappingIndex, file: CatalogFile): { name: SymbolRef; routine: SymbolRef; line: number }[] {
  const out: { name: SymbolRef; routine: SymbolRef; line: number }[] = [];
  for (const binding of file.scan.localTypes ?? []) {
    if (binding.in !== null || (binding.kind ?? "call") !== "call" || binding.branch) continue;
    const variable = file.scan.symbols.find((symbol) => symbol.parent === null && symbol.kind === "variable" && symbol.name === binding.name);
    if (!variable || !namesOf(index.adapterFor(file.path)).dotted.test(binding.type)) continue;
    const position = { line: binding.line, col: 1 };
    const ref = resolveSite(index, file, { in: null, text: binding.type, position, end: position, call: true, args: [] });
    if (ref.kind !== "certain" || ref.targets.length !== 1) continue;
    const called = index.symbol(ref.targets[0]!);
    const inner = called && CALLABLE.has(called.symbol.kind) ? called.symbol.returnsRoutine : undefined;
    if (inner) out.push({ name: { file: file.path, id: variable.id }, routine: { file: called!.file, id: inner }, line: binding.line });
  }
  return out;
}
