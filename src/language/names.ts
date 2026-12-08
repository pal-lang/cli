/**
 * Names as a language writes them, through its plugin's `identifier` (else core's default): one name, a dotted name
 * (the contract's reference text: names joined by `.`), and where a name stands whole in a text. Built once per
 * adapter; core holds no name syntax of its own.
 */
import type { CallSyntax, LanguageAdapter, TestIdSyntax, TitleRewrite } from "./contract.js";
import { CALL, defaultPackageOf as packageOf, IDENTIFIER, MEMBER_ACCESS, MODULE_SEPARATORS, PARAMETER_MARKS, TYPE_ARGUMENTS } from "@pal-lang/sdk/lang";

/** What names are read through: an adapter, or the spec it is built from (the same optional facts). */
export type NameFacts = Pick<LanguageAdapter, "identifier" | "parameterMarks" | "memberAccess" | "call" | "typeArguments">;

export interface Names {
  /** One name, whole. */
  readonly name: RegExp;
  /** A dotted name, whole: names joined by `.`. */
  readonly dotted: RegExp;
  /** The dotted name a text starts with. */
  readonly dottedStart: RegExp;
  /** A name at a place (sticky): set `lastIndex` first. */
  readonly nameAt: RegExp;
  /** A dotted name at a place (sticky): set `lastIndex` first. */
  readonly dottedAt: RegExp;
  /** What a written parameter carries before its name. */
  readonly marks: RegExp;
  /** The spellings of member access read as `.`. */
  readonly memberAccess: readonly string[];
  /** How a call is written after its callee. */
  readonly call: CallSyntax;
  /** The brackets that open a type's arguments. */
  readonly typeArguments: readonly string[];
}

const built = new WeakMap<NameFacts, Names>();
let fallback: Names | null = null;

function build(identifier: string, marks: string, adapter: NameFacts | null): Names {
  const one = `(?:${identifier})`;
  const dotted = `${one}(?:\\.${one})*`;
  let markPattern: RegExp;
  try { markPattern = new RegExp(marks, "u"); } catch { markPattern = new RegExp(PARAMETER_MARKS, "u"); }
  return {
    name: new RegExp(`^${one}$`, "u"),
    dotted: new RegExp(`^${dotted}$`, "u"),
    dottedStart: new RegExp(`^${dotted}`, "u"),
    nameAt: new RegExp(one, "uy"),
    dottedAt: new RegExp(dotted, "uy"),
    marks: markPattern,
    memberAccess: adapter?.memberAccess ?? MEMBER_ACCESS,
    call: adapter?.call ?? CALL,
    typeArguments: adapter?.typeArguments ?? TYPE_ARGUMENTS,
  };
}

/** The name patterns of a language: its plugin's, or core's defaults for a plugin that says nothing (or no plugin). */
export function namesOf(adapter: NameFacts | null | undefined): Names {
  if (!adapter) return fallback ??= build(IDENTIFIER, PARAMETER_MARKS, null);
  let names = built.get(adapter);
  if (names) return names;
  // A pattern that does not compile reads as core's default: the kit names the plugin's mistake.
  try { names = build(adapter.identifier ?? IDENTIFIER, adapter.parameterMarks ?? PARAMETER_MARKS, adapter); }
  catch { names = build(IDENTIFIER, adapter.parameterMarks ?? PARAMETER_MARKS, adapter); }
  built.set(adapter, names);
  return names;
}

/** A written parameter's bare name: without what the language writes before it (`*args` is `args`). */
export function bareParameter(adapter: NameFacts | null | undefined, name: string): string {
  return name.replace(namesOf(adapter).marks, "");
}

/**
 * The names a text holds, each whole and at its place, left to right: at each place the longest the language's name
 * pattern takes (`dotted`: names joined by `.`). A place no name starts at is passed by one character; a name that a
 * character before it would continue (a digit run into letters) is not listed.
 */
export function namesIn(adapter: NameFacts | null | undefined, text: string, dotted = false): { text: string; index: number }[] {
  const names = namesOf(adapter);
  const pattern = dotted ? names.dottedAt : names.nameAt;
  const out: { text: string; index: number }[] = [];
  for (let at = 0; at < text.length;) {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found && found[0].length) {
      // A name a character before it continues (`1abc`: `abc` after a digit) is part of no whole name.
      const first = String.fromCodePoint(found[0].codePointAt(0)!);
      const before = at > 0 ? text.slice(at - 1, at) : "";
      if (!before || !names.name.test(`${first}${before}`)) out.push({ text: found[0], index: at });
      at += found[0].length;
    } else at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  }
  return out;
}

/** Whether a name stands whole in a text: one of the names it holds, not part of a longer one. */
export function holdsName(adapter: NameFacts | null | undefined, text: string, name: string): boolean {
  if (!text.includes(name)) return false;
  return namesIn(adapter, text).some((one) => one.text === name);
}

/** A written callee without its arguments: cut where the language opens a call (`make(x)` is `make`). */
export function calleeOf(adapter: NameFacts | null | undefined, written: string): string {
  const at = written.indexOf(namesOf(adapter).call.open);
  return at < 0 ? written : written.slice(0, at);
}

/** A written type or base without its type arguments: cut at the first bracket the language opens them with. */
export function withoutTypeArguments(adapter: NameFacts | null | undefined, written: string): string {
  let cut = written.length;
  for (const open of namesOf(adapter).typeArguments) {
    const at = written.indexOf(open);
    if (at >= 0 && at < cut) cut = at;
  }
  return written.slice(0, cut);
}

/** A reference's written text with each spelling of member access the language has read as `.` (`a?.b` is `a.b`). */
export function plainAccess(adapter: NameFacts | null | undefined, text: string): string {
  let out = text;
  for (const spelling of namesOf(adapter).memberAccess) out = out.replaceAll(spelling, ".");
  return out;
}

/** What module names are read through: an adapter, or the spec it is built from. */
type ModuleFacts = Pick<LanguageAdapter, "moduleSeparators" | "packageOf">;

/** Whether a module is `pattern` or a module below it, by the language's `moduleSeparators` (`motor.motor_asyncio` is below `motor`). */
export function withinModule(adapter: ModuleFacts | null | undefined, module: string, pattern: string): boolean {
  return module === pattern || (adapter?.moduleSeparators ?? MODULE_SEPARATORS).some((separator) => separator !== "" && module.startsWith(`${pattern}${separator}`));
}

/** A module's package, its top name, by the language's `packageOf` (`httpx` for `httpx._client`). */
export function packageName(adapter: ModuleFacts | null | undefined, module: string): string {
  return (adapter?.packageOf ?? packageOf)(module);
}

/** A module name's parts, by the language's `moduleSeparators`; an empty part (a leading separator) is left out. */
export function moduleParts(adapter: ModuleFacts | null | undefined, module: string): string[] {
  let parts = [module];
  for (const separator of adapter?.moduleSeparators ?? MODULE_SEPARATORS) if (separator !== "") parts = parts.flatMap((part) => part.split(separator));
  return parts.filter((part) => part !== "");
}

const rewrites = new WeakMap<readonly TitleRewrite[], { pattern: RegExp; with: string }[]>();
/**
 * A test's title as its language's runner spells it in the test's name (`testId.rewrite`, in order; `go test` writes a
 * space as `_`); the title as written when the plugin states none. A pattern that does not compile is left out.
 */
export function rewriteTitle(testId: TestIdSyntax | null | undefined, title: string): string {
  const list = testId?.rewrite;
  if (!list?.length) return title;
  let compiled = rewrites.get(list);
  if (!compiled) {
    compiled = list.flatMap((one) => { try { return [{ pattern: new RegExp(one.pattern, "gu"), with: one.with }]; } catch { return []; } });
    rewrites.set(list, compiled);
  }
  return compiled.reduce((text, one) => text.replace(one.pattern, () => one.with), title);
}
