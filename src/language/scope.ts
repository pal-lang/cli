/**
 * Who owns a routine, what a receiver is and where a module-level name is seen, through the lang plugin's facts (else
 * the contract's defaults in `@pal-lang/sdk/lang`): core holds no language's rule of ownership, receivers or imports.
 */
import type { CodeSymbol, LanguageAdapter, ModuleScope } from "./contract.js";
import { defaultImportedModule as joinedModule, defaultSelfTypes as receiverWords, MEMBER_KINDS, MODULE_SCOPE, MODULES_BY_PATH } from "@pal-lang/sdk/lang";

type ScopeFacts = Pick<LanguageAdapter, "receivers" | "selfTypes" | "memberKinds" | "moduleScope" | "importedModule" | "modulesByPath">;

const kinds = new WeakMap<Pick<ScopeFacts, "memberKinds">, ReadonlySet<string>>();
const DEFAULT_KINDS: ReadonlySet<string> = new Set(MEMBER_KINDS);

/** The symbol kinds that own members in the language: its plugin's `memberKinds`, else core's default. */
export function memberKinds(adapter: Pick<ScopeFacts, "memberKinds"> | null | undefined): ReadonlySet<string> {
  if (!adapter?.memberKinds) return DEFAULT_KINDS;
  let set = kinds.get(adapter);
  if (!set) kinds.set(adapter, (set = new Set(adapter.memberKinds)));
  return set;
}

const definitions = new WeakMap<Pick<ScopeFacts, "memberKinds">, ReadonlySet<string>>();
const ROUTINE_KINDS: readonly string[] = ["function", "method"];
const DEFAULT_DEFINITIONS: ReadonlySet<string> = new Set([...ROUTINE_KINDS, ...MEMBER_KINDS]);

/**
 * The definitions code is taken in, a line's own definition: a routine (the contract's `function` and `method`), or a
 * type that owns members in the language (`memberKinds`).
 */
export function definitionKinds(adapter: Pick<ScopeFacts, "memberKinds"> | null | undefined): ReadonlySet<string> {
  if (!adapter?.memberKinds) return DEFAULT_DEFINITIONS;
  let set = definitions.get(adapter);
  if (!set) definitions.set(adapter, (set = new Set([...ROUTINE_KINDS, ...adapter.memberKinds])));
  return set;
}

/** Where a module-level name is seen without an import: the plugin's `moduleScope`, else its own file. */
export function moduleScope(adapter: ScopeFacts | null | undefined): ModuleScope {
  return adapter?.moduleScope ?? MODULE_SCOPE;
}

/** The module a name imported from the module at `path` may itself be: the plugin's `importedModule`, else core's default. */
export function importedModule(adapter: ScopeFacts | null | undefined, path: string, name: string): string | null {
  return adapter?.importedModule ? adapter.importedModule(path, name) : joinedModule(path, name);
}

/** Whether code reaches a module it imports whole by the module's written name: the plugin's `modulesByPath`, else yes. */
export function modulesByPath(adapter: ScopeFacts | null | undefined): boolean {
  return adapter?.modulesByPath ?? MODULES_BY_PATH;
}

/** The words that, as a method's return type, name its own type: the plugin's `selfTypes`, else its `receivers`. */
export function selfTypes(adapter: ScopeFacts | null | undefined): readonly string[] {
  return adapter?.selfTypes ?? receiverWords(adapter?.receivers ?? []);
}

/**
 * Whether `head` is a receiver in the routine `within`: a word of the plugin's `receivers`, or the name a routine around
 * the site gives its receiver (`CodeSymbol.receiver`, from `@param.receiver`), the innermost routine that names one.
 */
export function isReceiver(adapter: ScopeFacts | null | undefined, symbols: ReadonlyMap<string, CodeSymbol>, within: string | null, head: string): boolean {
  return !!adapter?.receivers.includes(head) || receiverAround(symbols, within) === head;
}

/** The name the innermost routine around `within` gives its receiver (`CodeSymbol.receiver`); none when no routine there names one. */
export function receiverAround(symbols: ReadonlyMap<string, CodeSymbol>, within: string | null): string | undefined {
  for (let scope = within ? symbols.get(within) : undefined; scope; scope = scope.parent ? symbols.get(scope.parent) : undefined) {
    if (scope.receiver !== undefined) return scope.receiver;
  }
  return undefined;
}

/**
 * Whether a symbol is declared outside the type that owns it (`@owner`): its parent is no symbol of its file, or one
 * whose range does not hold it. Containment never gives such a parent.
 */
export function declaredOutside(symbols: ReadonlyMap<string, CodeSymbol>, symbol: CodeSymbol): boolean {
  if (symbol.parent === null) return false;
  const parent = symbols.get(symbol.parent);
  if (!parent) return true;
  const { start, end } = symbol.range;
  const holds = (parent.range.start.line < start.line || (parent.range.start.line === start.line && parent.range.start.col <= start.col))
    && (end.line < parent.range.end.line || (end.line === parent.range.end.line && end.col <= parent.range.end.col));
  return !holds;
}
