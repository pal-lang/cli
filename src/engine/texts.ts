/**
 * Names bound once to a literal, as the lang plugins report them (`texts`): a use of such a name is that literal. Core
 * looks a name up where the language would: the routine it is used in, then the file's top level, then the file it is
 * imported from by name. Language neutral: the plugin says what is bound once and to what; core reads no syntax.
 */
import type { TextBinding } from "../language/contract.js";
import type { CatalogFile } from "./catalog.js";
import type { Mapping } from "./mapping.js";
import { bareParameter, namesOf } from "../language/names.js";
import { importedModuleFile } from "./refs.js";

/** A binding and the file it is written in. */
export interface FoundText extends TextBinding { file: string }

/**
 * The literal a name is bound to once, read from `routine` in `file` (`null`: top-level code): its own binding there,
 * else the file's top-level one, else the top-level one of the file it imports the name from. `null` when there is none
 * (bound twice, bound to no literal, a parameter, a library's name), or the plugin reports no texts.
 */
export function textOf(mapping: Mapping, file: CatalogFile, routine: string | null, name: string): FoundText | null {
  const written = name.trim();
  // A plain name, as a use of a binding is written (no member, no call), as the file's language writes names.
  const adapter = mapping.index.adapterFor(file.path);
  if (!namesOf(adapter).name.test(written)) return null;
  const own = file.scan.texts ?? [];
  // A parameter of the routine, or a binding of the routine PAL saw but cannot read as one literal, hides the outer one.
  if (routine !== null) {
    const here = own.find((one) => one.in === routine && one.name === written);
    if (here) return { ...here, file: file.path };
    const symbol = file.scan.symbols.find((one) => one.id === routine);
    if (symbol?.params.some((param) => bareParameter(adapter, param.name) === written)) return null;
    if ((file.scan.localTypes ?? []).some((one) => one.in === routine && one.name === written)) return null;
  }
  const top = own.find((one) => one.in === null && one.name === written);
  if (top) return { ...top, file: file.path };
  const imported = file.scan.imports.find((item) => item.local === written && item.name !== null && item.name !== "*");
  if (!imported) return null;
  const path = importedModuleFile(mapping.index, file, imported);
  const home = path ? mapping.catalog.get(path) : undefined;
  const there = home?.scan.texts?.find((one) => one.in === null && one.name === imported.name);
  return there && home ? { ...there, file: home.path } : null;
}
