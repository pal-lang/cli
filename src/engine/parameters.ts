/**
 * What the calls of a routine pass for each of its parameters with a default: which certain calls from code pass it (by
 * position, or by name as the lang plugin's `argumentPrefix` marks it), which leave it out, and which may pass it
 * through a spread; and the call sites that match the routine by name only (any of them may pass anything). Tests are
 * not counted. `refs` prints these facts; a path handed through a parameter's literal default reads them. Language
 * neutral: the plugin says how an argument names its parameter; core reads no syntax.
 */
import { namesIn } from "../language/names.js";
import { argumentValue } from "../language/literals.js";
import type { SymbolRef } from "./declarations.js";
import { repoFile } from "./ids.js";
import type { Mapping } from "./mapping.js";
import { refSide } from "./ref-graph.js";

export interface ParameterUse { name: string; passed: string[]; missing: string[]; maybe: string[] }

export interface ParameterUses {
  /** Per parameter with a default, in written order. */
  rows: ParameterUse[];
  /** Call sites from code that match the routine by name only (`path:line`). */
  byName: string[];
  /** Certain call sites from code (`path:line`). */
  calls: string[];
}

const uses = new WeakMap<Mapping, Map<string, ParameterUses | null>>();

/** The facts for one routine, computed once per mapping; `null` when it has no parameter with a default. */
export function parameterUses(mapping: Mapping, ref: SymbolRef): ParameterUses | null {
  let known = uses.get(mapping);
  if (!known) uses.set(mapping, known = new Map());
  const key = `${ref.file}#${ref.id}`;
  if (known.has(key)) return known.get(key)!;
  const made = compute(mapping, ref);
  known.set(key, made);
  return made;
}

function compute(mapping: Mapping, ref: SymbolRef): ParameterUses | null {
  const symbol = mapping.index.symbol(ref)?.symbol;
  if (!symbol) return null;
  const params = symbol.params;
  const optional = params.map((param, index) => ({ param, index })).filter(({ param }) => param.default !== null && param.variadic === null);
  if (!optional.length) return null;
  const side = refSide(mapping, ref, "up", 1000);
  const sites = side.files.flatMap((file) => file.symbols.flatMap((one) => one.sites.filter((site) => site.kind === "call")));
  const fromCode = (site: { file: string }) => !mapping.catalog.get(repoFile(mapping, site.file))?.test;
  const byName = sites.filter((site) => site.match !== "certain" && fromCode(site)).map((site) => `${repoFile(mapping, site.file)}:${site.line}`);
  const located = sites.filter((site) => site.match === "certain").flatMap((site) => {
    const file = mapping.catalog.get(repoFile(mapping, site.file));
    const at = file?.scan.referenceSites.find((one) => one.call && one.position.line === site.line && one.position.col === site.col);
    return file && at && !file.test ? [{ where: `${repoFile(mapping, site.file)}:${site.line}`, args: at.args, adapter: mapping.index.adapterFor(file.path) }] : [];
  });
  // An argument that starts with a parameter's name, whole, as the routine's language writes names (`limit=5`).
  const language = mapping.index.adapterFor(ref.file);
  const names = (param: { name: string }) => ({ test: (arg: string) => {
    const lead = arg.length - arg.trimStart().length;
    const first = namesIn(language, arg)[0];
    return first !== undefined && first.index === lead && first.text === param.name;
  } });
  const rows = optional.map(({ param, index }) => {
    const passed: string[] = []; const missing: string[] = []; const maybe: string[] = [];
    for (const call of located) {
      const marked = call.args.filter((arg) => argumentValue(call.adapter, arg) !== arg.trim());
      const positional = call.args.length - marked.length;
      const named = marked.some((arg) => names(param).test(arg));
      // A marked argument that names no parameter (a spread of a list or a mapping) may pass it.
      const spread = marked.some((arg) => !params.some((one) => names(one).test(arg)));
      (positional > index || named ? passed : spread ? maybe : missing).push(call.where);
    }
    return { name: param.name, passed, missing, maybe };
  });
  return { rows, byName, calls: located.map((call) => call.where) };
}
