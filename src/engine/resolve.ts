import { namesOf, withoutTypeArguments } from "../language/names.js";
import type { CodeSymbol, ImportedName, LanguageAdapter, SymbolKind } from "../language/contract.js";
import { type Code, type Diagnostic, fileDiagnostic } from "../model/codes.js";
import type { Flow, Item, Param, Pos, Reference, RuntimeType, StageKind, Statement, Type } from "../parser/ast.js";
import type { CatalogFile } from "./catalog.js";
import type { MappedDeclaration, SymbolRef } from "./declarations.js";
import type { MappingIndex, PalFileContext } from "./mapping.js";
import { importedModule } from "../language/scope.js";
import { importPaths, moduleFile } from "./refs.js";
import { membersElsewhere, siblingsOf } from "./scope.js";

export type ReferenceState = "mapped" | "declared" | "unresolved";

/** Where a reference stands: a flow's input or stage, or a plain reference. */
export type ReferenceRole = "input" | "stage" | "argument" | "type" | "default" | "base" | "value";

export type Target =
  | { kind: "declaration"; id: string; symbol: SymbolRef | null }
  | { kind: "symbol"; file: string; id: string; symbolKind: SymbolKind }
  | { kind: "anchor"; file: string; name: string; in: string | null }
  | { kind: "module"; file: string | null; pal: string | null }
  | { kind: "import"; file: string; local: string; module: string; name: string | null }
  | { kind: "parameter"; name: string }
  | { kind: "assigned"; name: string }
  | { kind: "builtin"; name: string };

export interface ResolvedReference {
  /** Stages and inputs: `<owner>@<flow>.<stage>`, the input at stage 0. Plain references: `<owner>#<n>` in written order. */
  key: string;
  /** The PAL file, repository-relative. */
  file: string;
  /** The declaration id, or the PAL file id for file-level statements. */
  owner: string;
  role: ReferenceRole;
  /** The stage kind its spelling gives; `null` for plain references. */
  kind: StageKind | null;
  text: string;
  pos: Pos;
  state: ReferenceState;
  /** What it resolves to: one target, or one per alternative of a typed member's value that names a class of the source. */
  targets: Target[];
  /** An input or stage that conformance checks as a call: every stage, and an input that is a routine or an anchor; a member input is a value, even a method. */
  call: boolean;
  /** The spelling that would resolve, when this one does not ("did you mean"). */
  hint: string | null;
  /** The code it raised: `E202`, or `E205`–`E207` when the lookup failed; `null` when it resolves. */
  code: Code | null;
  /** For a stage or input that resolves to nothing (`E202`): the change that would make it resolve, as the `unresolved` action says it. */
  fix: string | null;
  /** Whether the code performs it: only for mapped calls of a routine or file whose code exists; `null` otherwise. */
  implementation: Implementation | null;
}

export type PendingReason = "missing" | "out_of_order" | "anchor_elsewhere";

export type Implementation =
  | { state: "implemented"; at: { file: string; line: number; col: number } }
  | { state: "pending"; reason: PendingReason };

type Entity =
  | { type: "declaration"; declaration: MappedDeclaration }
  | { type: "symbol"; file: string; symbol: CodeSymbol }
  | { type: "anchor"; file: string; name: string; in: string | null }
  | { type: "module"; file: CatalogFile | null; pal: PalFileContext | null }
  | { type: "import"; file: CatalogFile; imported: ImportedName }
  | { type: "parameter"; param: Param }
  | { type: "assigned"; name: string }
  | { type: "builtin"; name: string };

type Category = "routine" | "class" | "value" | "module" | "external" | "builtin" | "anchor";

interface Problem {
  code: Code;
  message: string;
}

interface Lookup {
  entities: Entity[];
  problem: Problem | null;
  /** Why nothing was found, when the lookup can say more than "nothing". */
  note?: string;
  /** What to create so that it is found, when the lookup knows better than the stage kind. */
  fix?: string;
}

const NOTHING: Lookup = { entities: [], problem: null };

interface RoutineScope {
  declaration: MappedDeclaration;
  params: Map<string, Param>;
}

interface Env {
  context: PalFileContext;
  /** Enclosing routines, outermost first. */
  routines: RoutineScope[];
  /** The enclosing class, data, enum or protocol. */
  owner: MappedDeclaration | null;
  /** Names assigned by earlier statements of the current block. */
  assigned: Set<string>;
}

/** Resolves every reference of one PAL file; diagnostics `E202`, `E205`, `E206`, `E207`. */
export function resolveFile(context: PalFileContext, index: MappingIndex, diagnostics: Diagnostic[]): ResolvedReference[] {
  return new Resolver(context, index, diagnostics).run();
}

/**
 * A reference written outside every PAL module file, from its source's alias (a glossary entity's code symbol,
 * `@alias/path::Name`), looked up as a plain reference is: what it names, or why it names nothing, in the resolver's
 * own words. `path` is the file it is written in.
 */
export function resolveFromAlias(reference: Reference, path: string, index: MappingIndex): { targets: Target[]; problem: string | null; note: string | null } {
  const parse = { file: { type: "file" as const, items: [], rung: null }, comments: [], layout: [], diagnostics: [] };
  const file = { path, role: "module" as const, source: null, covers: null, expected: null, parse, inherited: [] };
  return new Resolver({ file, id: path, source: null, adapter: null, covered: null }, index, []).alone(reference);
}

/**
 * What a stage spelling capture would write for a call of a code file (`services::charge`, `::charge`) resolves to,
 * looked up from that file's PAL file as the resolver looks up a stage of a routine without nested scopes: the targets,
 * or `null` when the resolver refuses it (`E202`, `E205`–`E207`). Capture writes no spelling this refuses.
 */
export function stageTargets(reference: Reference, file: CatalogFile, index: MappingIndex): Target[] | null {
  const covering = index.coveringPal.get(file.path);
  const source = index.sources.get(file.source) ?? null;
  const parse = { file: { type: "file" as const, items: [], rung: null }, comments: [], layout: [], diagnostics: [] };
  const context: PalFileContext = covering ?? {
    file: { path: file.path, role: "module", source: file.source, covers: file.path, expected: null, parse, inherited: [] },
    id: file.path, source, adapter: index.adapterFor(file.path), covered: file,
  };
  return new Resolver(context, index, []).lone(reference);
}

class Resolver {
  readonly #context: PalFileContext;
  readonly #index: MappingIndex;
  readonly #diagnostics: Diagnostic[];
  readonly #references: ResolvedReference[] = [];
  readonly #counters = new Map<string, number>();

  constructor(context: PalFileContext, index: MappingIndex, diagnostics: Diagnostic[]) {
    this.#context = context;
    this.#index = index;
    this.#diagnostics = diagnostics;
  }

  run(): ResolvedReference[] {
    const env: Env = { context: this.#context, routines: [], owner: null, assigned: new Set() };
    this.#block(this.#context.file.parse.file.items, env, this.#context.id, "");
    return this.#references;
  }

  /** One scoped reference outside every block (`resolveFromAlias`). */
  alone(reference: Reference): { targets: Target[]; problem: string | null; note: string | null } {
    const lookup = this.#scoped(reference, { context: this.#context, routines: [], owner: null, assigned: new Set() }, false);
    return { targets: lookup.problem ? [] : lookup.entities.map((entity) => this.#target(entity)), problem: lookup.problem?.message ?? null, note: lookup.note ?? null };
  }

  /** One stage outside every routine (`stageTargets`). */
  lone(reference: Reference): Target[] | null {
    const lookup = this.#byKind(reference, { context: this.#context, routines: [], owner: null, assigned: new Set() });
    return lookup.problem || lookup.entities.length === 0 ? null : lookup.entities.map((entity) => this.#target(entity));
  }

  // The walk.

  /** One block's items; `prefix` is the qualified name of the declaration whose block it is. */
  #block(items: readonly Item[], env: Env, owner: string, prefix: string): void {
    const idOf = (name: string) => `${this.#context.id}::${prefix ? `${prefix}.` : ""}${name}`;
    let flows = 0;
    for (const item of items) {
      switch (item.type) {
        case "statement":
          flows = this.#statement(item, env, owner, flows);
          break;
        case "constant":
          if (item.value.type === "ref") this.#plain(item.value, "value", env, idOf(item.name));
          break;
        case "field": {
          const id = idOf(item.name);
          if (item.valueType.type === "type") for (const alternative of item.valueType.alternatives) this.#plain(alternative, "type", env, id);
          if (item.default?.type === "ref") this.#plain(item.default, "default", env, id);
          break;
        }
        case "routine": {
          const declaration = this.#index.declarations.get(idOf(item.name))!;
          const params = new Map(item.params.flatMap((param) => (param.type === "param" ? [[param.name, param] as const] : [])));
          const inner: Env = { ...env, routines: [...env.routines, { declaration, params }], assigned: new Set() };
          for (const param of item.params) {
            if (param.type !== "param") continue;
            if (param.valueType?.type === "type") for (const alternative of param.valueType.alternatives) this.#plain(alternative, "type", inner, declaration.id);
            if (param.default?.type === "ref") this.#plain(param.default, "default", inner, declaration.id);
          }
          if (item.returns?.type === "type") for (const alternative of item.returns.alternatives) this.#plain(alternative, "type", inner, declaration.id);
          if (item.body) this.#block(item.body, inner, declaration.id, declaration.qualifiedName);
          break;
        }
        case "class":
        case "data":
        case "enum":
        case "protocol": {
          const declaration = this.#index.declarations.get(idOf(item.name))!;
          if (item.type === "class") for (const base of item.bases) this.#plain(base, "base", env, declaration.id);
          if (item.body) this.#block(item.body, { ...env, owner: declaration, assigned: new Set() }, declaration.id, declaration.qualifiedName);
          break;
        }
      }
    }
  }

  #statement(statement: Statement, env: Env, owner: string, flows: number): number {
    const expression = statement.expression;
    if (expression?.type === "flow") this.#flow(expression, env, owner, flows++);
    else if (expression?.type === "ref") this.#plain(expression, "value", env, owner);
    if (statement.form === "assign" && statement.name) env.assigned.add(statement.name);
    return flows;
  }

  #flow(flow: Flow, env: Env, owner: string, index: number): void {
    const positions = [flow.input, ...flow.stages];
    for (const [position, item] of positions.entries()) {
      if (item.type !== "ref") continue;
      const role = position === 0 ? "input" : "stage";
      this.#stage(item, role, env, owner, `${owner}@${index}.${position}`);
      for (const argument of item.args ?? []) if (argument.type === "ref") this.#plain(argument, "argument", env, owner);
    }
  }

  #stage(reference: Reference, role: "input" | "stage", env: Env, owner: string, key: string): void {
    const lookup = this.#byKind(reference, env);
    const call = role === "stage" || (reference.kind !== "member" && lookup.entities.some((entity) => ["routine", "anchor"].includes(category(entity))));
    this.#record(reference, role, reference.kind, env, owner, key, lookup, call);
  }

  #plain(reference: Reference, role: ReferenceRole, env: Env, owner: string): void {
    const n = this.#counters.get(owner) ?? 0;
    this.#counters.set(owner, n + 1);
    const lookup = reference.scope.length > 0 || reference.alias ? this.#scoped(reference, env, false) : this.#plainName(reference, env);
    this.#record(reference, role, null, env, owner, `${owner}#${n}`, lookup, false);
  }

  #record(reference: Reference, role: ReferenceRole, kind: StageKind | null, env: Env, owner: string, key: string, lookup: Lookup, call: boolean): void {
    const targets = lookup.problem ? [] : lookup.entities.map((entity) => this.#target(entity));
    const state: ReferenceState =
      targets.length === 0 ? "unresolved" : targets.every((target) => target.kind === "declaration" && target.symbol === null) ? "declared" : "mapped";
    const hint = state === "unresolved" && kind !== null ? this.#hint(reference, env) : null;
    const code = lookup.problem?.code ?? (state === "unresolved" ? "E202" : null);
    const fix = code === "E202" && kind !== null ? (lookup.fix ?? this.#fix(reference, env)) : null;
    const file = this.#context.file.path;
    if (lookup.problem) {
      this.#diagnostics.push(fileDiagnostic(lookup.problem.code, file, reference.pos.line, reference.pos.col, lookup.problem.message));
    } else if (state === "unresolved") {
      const as = kind ? `as ${kind === "anchored" ? "an" : "a"} ${kind} stage` : "as a plain reference";
      const note = lookup.note ? ` ${lookup.note}` : "";
      this.#diagnostics.push(fileDiagnostic("E202", file, reference.pos.line, reference.pos.col, `\`${reference.text}\` resolves to nothing ${as}.${note}${hint ? ` Did you mean \`${hint}\`?` : ""}`));
    }
    this.#references.push({ key, file, owner, role, kind, text: reference.text, pos: reference.pos, state, targets, call, hint, code, fix, implementation: null });
  }

  /** Where each stage kind looks, said as what to create there (`unresolved`). */
  #fix(reference: Reference, env: Env): string {
    const context = env.context;
    const covered = context.covered?.path ?? context.file.covers ?? context.file.expected ?? context.file.path;
    const routine = env.routines.at(-1)?.declaration.qualifiedName;
    switch (reference.kind) {
      case "anchored":
        return `Add pal-anchor: ${reference.name} inside ${routine ?? `the top-level code of ${covered}`}`;
      case "local":
        return `Create ${reference.name} in ${covered}`;
      case "shared": {
        // `::name` for a function of the covered file itself: a same-file call is written without `::`.
        const own = context.covered?.scan.symbols.some((symbol) => symbol.parent === null && symbol.name === reference.name);
        return own ? `${reference.name} is defined in ${covered} itself: write the stage without \`::\` (\`${reference.name}\`), which names this file's own code`
          : `Create ${reference.name} outside ${covered}, or import it`;
      }
      case "scoped":
        return `Create ${reference.name} in ${[reference.alias, ...reference.scope].filter(Boolean).join("::")}`;
      case "member": {
        const places = [routine && `a parameter or assigned name of ${routine}`, env.owner && `a field of ${env.owner.qualifiedName}`].filter(Boolean);
        // A value assigned in an enclosing routine (an app factory's store) is no name of a nested route: name the stage by its class.
        const nested = env.routines.length > 1 ? `; if ${reference.name} is assigned in an enclosing routine, write the stage by its class instead (Class::${reference.members.at(-1) ?? "name"})` : "";
        return places.length > 0 ? `Declare ${reference.name} in PAL as ${places.join(", or ")}${nested}` : `Assign ${reference.name} in PAL before this statement${nested}`;
      }
    }
  }

  // Lookups by kind.

  #byKind(reference: Reference, env: Env): Lookup {
    switch (reference.kind) {
      case "anchored":
        return this.#anchored(reference.name, env);
      case "local":
        return found(this.#local(reference.name, env));
      case "shared":
        return this.#shared(reference.name, env);
      case "scoped":
        return this.#scoped(reference, env, true);
      case "member":
        return this.#member(reference, env);
    }
  }

  /** `&name`: the covered file's anchor of that name, wherever it is; conformance decides whether it lies in the mapped function. */
  #anchored(name: string, env: Env): Lookup {
    const covered = env.context.covered;
    const marker = covered?.scan.markers.find((item) => item.kind === "anchor" && item.name === name && item.span !== null);
    return marker && covered ? found([{ type: "anchor", file: covered.path, name, in: marker.in }]) : NOTHING;
  }

  /** `name`: steps 1–3 without imported names. */
  #local(name: string, env: Env): Entity[] {
    return first(this.#step1(name, env), this.#step2(name, env), this.#step3(name, env, false));
  }

  /** `::name`: imported names, then other PAL files and catalogued symbols of the source outside the covered file. */
  #shared(name: string, env: Env): Lookup {
    const imported = this.#imports(name, env);
    if (imported.length > 0) return found(imported);
    return this.#step4(name, env);
  }

  #plainName(reference: Reference, env: Env): Lookup {
    const name = reference.name;
    let lookup = found(first(this.#step1(name, env), this.#step2(name, env), this.#step3(name, env, true)));
    if (lookup.entities.length === 0) lookup = this.#step4(name, env);
    if (lookup.entities.length === 0 && !lookup.problem && env.context.adapter?.builtins.includes(name)) lookup = found([{ type: "builtin", name }]);
    if (reference.members.length > 0 && lookup.entities.length > 0) return this.#members(reference, lookup.entities, env);
    return lookup;
  }

  /** `value.member`: the value by steps 1–2, then its members, checked against a written type. */
  #member(reference: Reference, env: Env): Lookup {
    const values = first(this.#step1(reference.name, env), this.#step2(reference.name, env)).filter((entity) => category(entity) === "value");
    if (values.length > 0) return this.#members(reference, values, env);
    const definition = first(this.#step3(reference.name, env, true), this.#step4(reference.name, env).entities);
    // A value another module binds and this one imports (`from shop.a import gateway`, `gateway = Gateway()` there):
    // a value too, its members read as an own value's are.
    const imported = definition.filter((entity) => category(entity) === "value");
    if (imported.length > 0) return this.#members(reference, imported, env);
    if (definition.length > 0) {
      const spelled = [reference.name, ...reference.members].join("::");
      return problem("E207", `\`${reference.name}\` is a ${describe(definition[0]!)}, not a value: write \`${spelled}\`.`);
    }
    return NOTHING;
  }

  #members(reference: Reference, values: Entity[], env: Env): Lookup {
    const value = values[0]!;
    if (category(value) !== "value") {
      if (["routine", "class", "module"].includes(category(value))) {
        const spelled = [reference.name, ...reference.members].join("::");
        return problem("E207", `\`${reference.name}\` is a ${describe(value)}, not a value: write \`${spelled}\`.`);
      }
      return found([value]);
    }
    const type = this.#writtenType(value);
    if (type === null) return found([value]);
    const member = reference.members[0]!;
    const targets: Entity[] = [];
    for (const alternative of type.alternatives) {
      const types = alternative.scope.length > 0 || alternative.alias ? this.#scoped(alternative, env, false).entities : this.#plainName(alternative, env).entities;
      const classes = types.filter((entity) => category(entity) === "class");
      if (classes.length === 0) continue;
      const members = this.#membersOf(classes[0]!, member);
      if (members.length === 0) return { ...NOTHING, note: `\`${alternative.text}\` has no member \`${member}\`: add it to \`${alternative.text}\`.`, fix: `Add ${member} to ${alternative.text}` };
      targets.push(members[0]!);
    }
    return found(targets.length > 0 ? targets : [value]);
  }

  /** A parameter's or PAL field's written type; `null` for none, `?` or `...`, which leave members unchecked. */
  #writtenType(value: Entity): Type | null {
    let written: Type | RuntimeType | { type: "omission" } | null = null;
    if (value.type === "parameter") written = value.param.valueType;
    if (value.type === "declaration" && value.declaration.node.type === "field") written = value.declaration.node.valueType;
    return written?.type === "type" ? written : null;
  }

  /** `scope::name`, `@alias/path::name`, `a::b::c`, and a value path continued by `.` members. */
  #scoped(reference: Reference, env: Env, stage: boolean): Lookup {
    let current: Entity[];
    let rest: string[];
    if (reference.alias) {
      current = this.#aliasModule(reference.alias);
      rest = [...reference.scope, reference.name];
    } else {
      const head = this.#scopeHead(reference, env);
      if (head.problem || head.entities.length === 0) return head;
      current = head.entities;
      rest = [...reference.scope.slice(head.used), reference.name];
    }
    if (current.length === 0) return NOTHING;
    let entity = current[0]!;
    const segments = [...reference.scope, reference.name];
    for (const [index, segment] of rest.entries()) {
      const kind = category(entity);
      if (kind === "external") return found([entity]);
      const walked = segments.slice(0, segments.length - rest.length + index);
      if (kind === "value") {
        const value = walked.join("::");
        return problem("E207", `\`${value}\` is a value, not a module, class or routine: write \`${value}.${[...rest.slice(index), ...reference.members].join(".")}\`.`);
      }
      if (stage && kind === "routine" && !this.#inside(entity, env)) {
        return problem("E206", `\`${reference.text}\` names a routine local to \`${describeName(entity)}\`; only that routine's block may use it.`);
      }
      const own = this.#children(entity).filter((child) => child.type !== "anchor" && entityName(child) === segment);
      const next = own.length > 0 ? own : this.#reexported(entity, segment, env.context);
      if (next.length === 0) {
        const scope = walked.join("::") || reference.alias!;
        return { ...NOTHING, note: `\`${scope}\` defines no \`${segment}\`.`, fix: `Create ${segment} in ${scope}` };
      }
      entity = next[0]!;
    }
    if (reference.members.length > 0) return this.#members(reference, [entity], env);
    return found([entity]);
  }

  /**
   * The first scope segment: a routine or class of this PAL file or the
   * covered file, then a module the covered file imports, then a module path
   * from the source root, longest first. `used` is how many segments it took.
   */
  #scopeHead(reference: Reference, env: Env): Lookup & { used: number } {
    const scope = reference.scope;
    const head = scope[0]!;
    const enclosing = [...env.routines].reverse().filter((routine) => routine.declaration.node.name === head).map((routine): Entity => ({ type: "declaration", declaration: routine.declaration }));
    const definitions = first(enclosing, this.#step3(head, env, false).filter((entity) => ["routine", "class"].includes(category(entity))));
    if (definitions.length > 0) return { ...found(definitions), used: 1 };
    // A module imported by its written path (`import app.services` binds `app`; the code calls `app.services.charge`):
    // the longest path the scope starts with, as the code's call resolves it (refs' `asWrittenModule`).
    const covered = env.context.covered;
    for (let used = scope.length; covered && used >= 2; used--) {
      const written = scope.slice(0, used).join(".");
      const whole = covered.scan.imports.find((item) => item.name === null && item.local !== item.module && item.module === written);
      const module = whole ? this.#imported(covered, whole, env.context) : null;
      if (module?.type === "module") return { ...found([module]), used };
    }
    const imported = this.#imports(head, env);
    if (imported.length > 0) return { ...found(imported), used: 1 };
    for (let used = scope.length; used >= 1; used--) {
      const module = this.#module(env.context, scope.slice(0, used).join("/"));
      if (module) return { ...found([module]), used };
    }
    const values = first(this.#step1(head, env), this.#step2(head, env)).filter((entity) => category(entity) === "value");
    const members = [...scope.slice(1), reference.name, ...reference.members].join(".");
    if (values.length > 0) return { ...problem("E207", `\`${head}\` is a value, not a module, class or routine: write \`${head}.${members}\`.`), used: 1 };
    const source = env.context.source;
    for (let used = scope.length; source && used >= 1; used--) {
      const directory = scope.slice(0, used).join("/");
      const prefix = source.path === "." ? `${directory}/` : `${source.path}/${directory}/`;
      if (![...this.#index.catalog.keys()].some((path) => path.startsWith(prefix))) continue;
      const lacking = [...scope, reference.name][used]!;
      const named = scope.slice(0, used).join("::");
      return { ...NOTHING, note: `\`${named}\` defines no \`${lacking}\`.`, fix: `Create ${lacking} in ${named}`, used };
    }
    return { ...NOTHING, used: 1 };
  }

  /** Whether a routine scope encloses the reference. */
  #inside(entity: Entity, env: Env): boolean {
    const id = identity(entity);
    return env.routines.some((routine) => identity({ type: "declaration", declaration: routine.declaration }) === id);
  }

  // The steps of the plain lookup.

  /** The enclosing routine's parameters, earlier assigned names and nested routines; then the nested routines of the routines around it. */
  #step1(name: string, env: Env): Entity[] {
    const innermost = env.routines.at(-1);
    if (!innermost) return [];
    const param = innermost.params.get(name);
    if (param) return [{ type: "parameter", param }];
    if (env.assigned.has(name)) return [{ type: "assigned", name }];
    for (const routine of [...env.routines].reverse()) {
      const nested = this.#children({ type: "declaration", declaration: routine.declaration }).filter((entity) => name === entityName(entity) && category(entity) === "routine");
      if (nested.length > 0) return nested;
    }
    return [];
  }

  /** The enclosing class's fields and methods, in PAL and in code. */
  #step2(name: string, env: Env): Entity[] {
    if (!env.owner) return [];
    return this.#membersOf({ type: "declaration", declaration: env.owner }, name);
  }

  /** This PAL file's declarations, the covered file's top-level symbols, and, for plain references, its imported names. */
  #step3(name: string, env: Env, imports: boolean): Entity[] {
    const module: Entity = { type: "module", file: env.context.covered, pal: env.context };
    const own = this.#children(module).filter((entity) => entityName(entity) === name && entity.type !== "anchor");
    if (own.length > 0) return own;
    return imports ? this.#imports(name, env) : [];
  }

  /** Other PAL files and catalogued symbols of the same source, outside the covered file; two or more is `E205`. */
  #step4(name: string, env: Env): Lookup {
    const source = env.context.source;
    if (!source) return NOTHING;
    const candidates = new Map<string, Entity>();
    for (const declaration of this.#index.topDeclarations.get(source.alias)?.get(name) ?? []) {
      if (declaration.file === env.context.file.path) continue;
      if (declaration.symbol && declaration.symbol.file === env.context.covered?.path) continue;
      candidates.set(identity({ type: "declaration", declaration }), { type: "declaration", declaration });
    }
    for (const { file, symbol } of this.#index.topSymbols.get(source.alias)?.get(name) ?? []) {
      if (file === env.context.covered?.path) continue;
      const entity = this.#upgrade({ type: "symbol", file, symbol });
      const key = identity(entity);
      if (!candidates.has(key)) candidates.set(key, entity);
    }
    const entities = [...candidates.values()];
    if (entities.length > 1) {
      return problem("E205", `\`${name}\` matches ${entities.map((entity) => `\`${where(entity)}\``).join(", ")}.`);
    }
    return found(entities);
  }

  /**
   * The covered file's imports of `name`, each resolved to what it names in
   * the source when it can be. PAL writes the real name, so an import under
   * an alias (`verify_email as ve`) matches by its imported name too.
   */
  #imports(name: string, env: Env): Entity[] {
    const covered = env.context.covered;
    if (!covered) return [];
    const entities = new Map<string, Entity>();
    for (const imported of covered.scan.imports.filter((item) => item.local === name || item.name === name)) {
      const entity = this.#imported(covered, imported, env.context);
      if (!entities.has(identity(entity))) entities.set(identity(entity), entity);
    }
    return [...entities.values()];
  }

  /** What an import names: a module or a symbol of the source; otherwise the import itself, an external name. */
  #imported(file: CatalogFile, imported: ImportedName, context: PalFileContext, seen = new Set<string>()): Entity {
    const source = this.#index.sources.get(file.source);
    const adapter = source ? this.#index.adapterFor(file.path) : null;
    if (!source || !adapter) return { type: "import", file, imported };
    const importer = source.path === "." ? file.path : file.path.slice(source.path.length + 1);
    for (const path of importPaths(this.#index, adapter, imported.module, importer, source)) {
      const module = this.#module(context, path, source.alias, adapter);
      if (module) {
        if (imported.name === null || imported.name === "*") return module;
        if (imported.name === "default") return { type: "import", file, imported };
        const member = this.#children(module).find((entity) => entityName(entity) === imported.name && entity.type !== "anchor");
        if (member) return member;
        // A barrel (`export * from "./website"`): the name from each module it re-exports, as refs reads it.
        if (module.type === "module" && module.file) {
          for (const star of module.file.scan.imports.filter((item) => item.name === "*" && (!item.local || item.local === "*"))) {
            const key = `${module.file.path}#${star.module}#${imported.name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const through = this.#imported(module.file, { ...imported, module: star.module }, context, seen);
            if (through.type !== "import") return through;
          }
          // A name the module imports and so re-exports (`from .user import PrivateUser` in a package's __init__).
          for (const named of module.file.scan.imports.filter((item) => item.name && item.name !== "*" && (item.local ?? item.name) === imported.name)) {
            const key = `${module.file.path}#${named.module}#${named.name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const through = this.#imported(module.file, { ...imported, module: named.module, name: named.name }, context, seen);
            if (through.type !== "import") return through;
          }
        }
      }
      if (imported.name === null || imported.name === "*" || imported.name === "default") continue;
      // The name may be a module of its own (the plugin's `importedModule`: a package's module imported by its name).
      const named = importedModule(adapter, path, imported.name);
      const submodule = named === null ? null : this.#module(context, named, source.alias, adapter);
      if (submodule) return submodule;
    }
    return { type: "import", file, imported };
  }

  /**
   * A name a module binds by importing it and so re-exports (`from .billing import charge` in a package's
   * `__init__.py`, `export { charge } from "./billing"`), or one of a module it re-exports whole
   * (`export * from "./billing"`): the definition it names, as the code's calls resolve through the same module
   * (refs' `descend`), so a stage capture spells `services::charge` resolves.
   */
  #reexported(entity: Entity, segment: string, context: PalFileContext): Entity[] {
    if (entity.type !== "module" || !entity.file) return [];
    const file = entity.file;
    const named = file.scan.imports.find((item) => item.local === segment && item.name !== "*");
    if (named) {
      const through = this.#imported(file, named, context);
      return through.type === "import" ? [] : [through];
    }
    for (const star of file.scan.imports.filter((item) => item.name === "*" && (!item.local || item.local === "*"))) {
      const through = this.#imported(file, { ...star, name: segment, local: segment }, context);
      if (through.type !== "import") return [through];
    }
    return [];
  }

  // Entities.

  /** The module at a source-relative path: its catalogued file and the PAL file that covers it. */
  #module(context: PalFileContext, path: string, alias = context.source?.alias, only?: LanguageAdapter): Entity | null {
    const source = alias ? this.#index.sources.get(alias) : undefined;
    // An import is resolved in its file's language; a PAL path may name a module of any of the source's languages.
    const adapters = only ? [only] : alias ? this.#index.adaptersOf(alias) : [];
    if (!source || !adapters.length) return null;
    // A module path names no extension: ask each of the source's languages, primary first.
    const file = adapters.map((adapter) => moduleFile(this.#index, source, adapter, path)).find((found) => found !== null) ?? null;
    if (file) return { type: "module", file, pal: this.#index.coveringPal.get(file.path) ?? null };
    const pal = this.#index.palByModule.get(`${alias}:${path}`);
    return pal ? { type: "module", file: null, pal } : null;
  }

  #aliasModule(alias: string): Entity[] {
    const [name, ...path] = alias.slice(1).split("/");
    const source = this.#index.sources.get(name!);
    if (!source) return [];
    const module = this.#module(this.#context, path.join("/"), source.alias);
    return module ? [module] : [];
  }

  /** What is defined directly inside an entity, PAL declarations first, merged with the code. */
  #children(entity: Entity): Entity[] {
    const result = new Map<string, Entity>();
    const add = (child: Entity) => {
      const key = identity(child);
      if (!result.has(key)) result.set(key, child);
    };
    switch (entity.type) {
      case "declaration": {
        for (const child of this.#index.childDeclarations.get(entity.declaration.id) ?? []) add({ type: "declaration", declaration: child });
        const symbol = entity.declaration.symbol;
        if (symbol) for (const child of this.#index.childSymbols.get(`${symbol.file}#${symbol.id}`) ?? []) add(this.#upgrade({ type: "symbol", file: symbol.file, symbol: child }));
        // A type's members declared in another file of its scope (`@owner`) are its members too.
        if (symbol) for (const member of membersElsewhere(this.#index, symbol.file, symbol.id)) add(this.#upgrade({ type: "symbol", file: member.file, symbol: member.symbol }));
        break;
      }
      case "symbol":
        for (const child of this.#index.childSymbols.get(`${entity.file}#${entity.symbol.id}`) ?? []) add(this.#upgrade({ type: "symbol", file: entity.file, symbol: child }));
        for (const member of membersElsewhere(this.#index, entity.file, entity.symbol.id)) add(this.#upgrade({ type: "symbol", file: member.file, symbol: member.symbol }));
        break;
      case "module":
        for (const declaration of entity.pal ? (this.#index.childDeclarations.get(entity.pal.id) ?? []) : []) add({ type: "declaration", declaration });
        for (const symbol of entity.file?.scan.symbols ?? []) if (symbol.parent === null) add(this.#upgrade({ type: "symbol", file: entity.file!.path, symbol }));
        // In a folder scope the module is the folder: the top-level names of its other files are the module's too.
        for (const sibling of entity.file ? siblingsOf(this.#index, entity.file) : []) {
          for (const symbol of sibling.scan.symbols) if (symbol.parent === null) add(this.#upgrade({ type: "symbol", file: sibling.path, symbol }));
        }
        break;
      case "import": {
        const resolved = this.#imported(entity.file, entity.imported, this.#context);
        if (resolved.type !== "import") return this.#children(resolved);
        break;
      }
    }
    return [...result.values()];
  }

  /** A class's members named `name`, then its bases': bases found by name in the source, when exactly one class has it. */
  #membersOf(owner: Entity, name: string, seen = new Set<string>()): Entity[] {
    const key = identity(owner);
    if (seen.has(key)) return [];
    seen.add(key);
    const own = this.#children(owner).filter((child) => entityName(child) === name);
    if (own.length > 0) return own;
    for (const base of this.#bases(owner)) {
      const inherited = this.#membersOf(base, name, seen);
      if (inherited.length > 0) return inherited;
    }
    return [];
  }

  #bases(owner: Entity): Entity[] {
    const symbol = owner.type === "symbol" ? { file: owner.file, symbol: owner.symbol } : owner.type === "declaration" && owner.declaration.symbol ? this.#index.symbol(owner.declaration.symbol) : null;
    if (!symbol) return [];
    const alias = this.#index.catalog.get(symbol.file)?.source;
    return symbol.symbol.bases.flatMap((written) => {
      const last = withoutTypeArguments(this.#index.adapterFor(symbol.file), written).split(".").at(-1)!;
      const classes = (this.#index.topSymbols.get(alias ?? "")?.get(last) ?? []).filter(({ symbol: candidate }) => category({ type: "symbol", file: "", symbol: candidate }) === "class");
      return classes.length === 1 ? [this.#upgrade({ type: "symbol", file: classes[0]!.file, symbol: classes[0]!.symbol })] : [];
    });
  }

  /** A code symbol that a PAL declaration maps to is that declaration. */
  #upgrade(entity: Entity): Entity {
    if (entity.type !== "symbol") return entity;
    const declaration = this.#index.bySymbol.get(`${entity.file}#${entity.symbol.id}`);
    return declaration ? { type: "declaration", declaration } : entity;
  }

  #target(entity: Entity): Target {
    switch (entity.type) {
      case "declaration":
        return { kind: "declaration", id: entity.declaration.id, symbol: entity.declaration.symbol };
      case "symbol":
        return { kind: "symbol", file: entity.file, id: entity.symbol.id, symbolKind: entity.symbol.kind };
      case "anchor":
        return { kind: "anchor", file: entity.file, name: entity.name, in: entity.in };
      case "module":
        return { kind: "module", file: entity.file?.path ?? null, pal: entity.pal?.file.path ?? null };
      case "import":
        return { kind: "import", file: entity.file.path, local: entity.imported.local, module: entity.imported.module, name: entity.imported.name };
      case "parameter":
        return { kind: "parameter", name: entity.param.name };
      case "assigned":
        return { kind: "assigned", name: entity.name };
      case "builtin":
        return { kind: "builtin", name: entity.name };
    }
  }

  /**
   * Another spelling of the stage's last name that resolves ("the
   * other kinds as a hint"). `&name` only for an anchor of this routine, or of
   * the top-level code for a file-level flow: no flow reaches into another body.
   * Then `value.name` on a typed value whose type has the member, unless the
   * stage already names its value, then `scope::name` when exactly one scope
   * resolves it.
   */
  #hint(reference: Reference, env: Env): string | null {
    const name = reference.members.at(-1) ?? reference.name;
    const routine = env.routines.at(-1);
    const home = routine ? routine.declaration.symbol?.id : null;
    // The routine being declared is no suggestion for a stage inside it (`store.clear_completed` in clear_completed).
    const self = (entities: Entity[]) => entities.length > 0 && entities.every((entity) => entity.type === "declaration" && entity.declaration === routine?.declaration);
    const spellings: [string, () => boolean][] = [
      [name, () => { const local = this.#local(name, env); return local.length > 0 && !self(local); }],
      [`::${name}`, () => { const lookup = this.#shared(name, env); return !lookup.problem && lookup.entities.length > 0; }],
      [`&${name}`, () => this.#anchored(name, env).entities.some((entity) => entity.type === "anchor" && entity.in === home)],
    ];
    for (const [spelling, resolves] of spellings) if (spelling !== reference.text && resolves()) return spelling;
    const spelled = (text: string) => text !== reference.text;
    const members = reference.kind === "member" ? [] : this.#memberHints(reference, name, env);
    return members.find(spelled) ?? this.#onlyOne(this.#scopeHints(reference, name, env).filter(spelled));
  }

  /** `value.name` for each parameter of the routine and PAL field of the class whose written type has the member. */
  #memberHints(reference: Reference, name: string, env: Env): string[] {
    const values: [string, Entity][] = [...(env.routines.at(-1)?.params ?? new Map<string, Param>())].map(([value, param]) => [value, { type: "parameter", param }]);
    for (const child of env.owner ? (this.#index.childDeclarations.get(env.owner.id) ?? []) : []) if (child.node.type === "field") values.push([child.node.name, { type: "declaration", declaration: child }]);
    return values
      .filter(([value, entity]) => {
        if (!this.#writtenType(entity)) return false;
        const lookup = this.#members({ ...reference, kind: "member", mark: null, alias: null, scope: [], name: value, members: [name] }, [entity], env);
        return !lookup.problem && lookup.entities.length > 0 && lookup.entities.every((target) => category(target) !== "value");
      })
      .map(([value]) => `${value}.${name}`);
  }

  /** `scope::name` for each class of this PAL file or the covered file, and each module or class the covered file imports, that resolves it. */
  #scopeHints(reference: Reference, name: string, env: Env): string[] {
    const module: Entity = { type: "module", file: env.context.covered, pal: env.context };
    const heads = new Set(this.#children(module).filter((entity) => category(entity) === "class").map(entityName));
    const names = env.context.covered ? namesOf(this.#index.adapterFor(env.context.covered.path)) : null;
    for (const imported of env.context.covered?.scan.imports ?? []) {
      if (!names!.name.test(imported.local)) continue;
      if (["module", "class"].includes(category(this.#imported(env.context.covered!, imported, env.context)))) heads.add(imported.local);
    }
    return [...heads].filter((head) => {
      const lookup = this.#scoped({ ...reference, kind: "scoped", mark: null, alias: null, scope: [head], name, members: [] }, env, true);
      return !lookup.problem && lookup.entities.length > 0;
    }).map((head) => `${head}::${name}`);
  }

  #onlyOne(spellings: string[]): string | null {
    return spellings.length === 1 ? spellings[0]! : null;
  }
}

function found(entities: Entity[]): Lookup {
  return { entities, problem: null };
}

function problem(code: Code, message: string): Lookup {
  return { entities: [], problem: { code, message } };
}

function first(...steps: Entity[][]): Entity[] {
  return steps.find((step) => step.length > 0) ?? [];
}

function category(entity: Entity): Category {
  switch (entity.type) {
    case "declaration":
      return entity.declaration.node.type === "routine" ? "routine" : ["class", "data", "enum", "protocol"].includes(entity.declaration.node.type) ? "class" : "value";
    case "symbol":
      return ["function", "method"].includes(entity.symbol.kind) ? "routine" : ["class", "interface", "type", "enum"].includes(entity.symbol.kind) ? "class" : "value";
    case "module":
      return "module";
    case "import":
      return "external";
    case "parameter":
    case "assigned":
      return "value";
    case "builtin":
      return "builtin";
    case "anchor":
      return "anchor";
  }
}

function entityName(entity: Entity): string {
  switch (entity.type) {
    case "declaration":
      return entity.declaration.node.name;
    case "symbol":
      return entity.symbol.name;
    case "anchor":
    case "assigned":
    case "builtin":
      return entity.name;
    case "parameter":
      return entity.param.name;
    case "import":
      return entity.imported.local;
    case "module":
      return "";
  }
}

function describe(entity: Entity): string {
  const kind = category(entity);
  return kind === "class" ? "class" : kind;
}

function describeName(entity: Entity): string {
  return entity.type === "declaration" ? entity.declaration.qualifiedName : entityName(entity);
}

function where(entity: Entity): string {
  if (entity.type === "declaration") return entity.declaration.symbol ? `${entity.declaration.symbol.file}::${entity.declaration.symbol.id}` : entity.declaration.id;
  if (entity.type === "symbol") return `${entity.file}::${entity.symbol.id}`;
  return entityName(entity);
}

/** One key per real thing: a declaration with a symbol is that symbol. */
function identity(entity: Entity): string {
  switch (entity.type) {
    case "declaration": {
      const symbol = entity.declaration.symbol;
      return symbol ? `s:${symbol.file}#${symbol.id}` : `d:${entity.declaration.id}`;
    }
    case "symbol":
      return `s:${entity.file}#${entity.symbol.id}`;
    case "module":
      return `m:${entity.file?.path ?? entity.pal?.file.path}`;
    case "import":
      return `i:${entity.file.path}#${entity.imported.local}`;
    case "anchor":
      return `a:${entity.file}#${entity.name}`;
    case "parameter":
      return `p:${entity.param.name}`;
    case "assigned":
      return `v:${entity.name}`;
    case "builtin":
      return `b:${entity.name}`;
  }
}
