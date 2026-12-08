/**
 * A module's scope as its language states it (`moduleScope`): a file alone, or, for `directory`, every catalogued file
 * of its folder in the same source and language. Only a language that states `directory` reaches past
 * its own file here; for any other every answer is the file itself, as before the fact.
 */
import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { CodeSymbol, LanguageAdapter } from "../language/contract.js";
import { moduleScope } from "../language/scope.js";
import type { CatalogFile } from "./catalog.js";
import type { MappingIndex } from "./mapping.js";

type Placed = { file: string; symbol: CodeSymbol };

interface Scopes {
  /** The files of each folder scope, by `<source>\0<language>\0<folder>`, in catalog order. */
  folders: Map<string, CatalogFile[]>;
  /** Members declared in another file of their owner's scope, by `<owner file>#<owner id>`. */
  members: Map<string, Placed[]> | null;
}

const built = new WeakMap<MappingIndex, Scopes>();

function scopesOf(index: MappingIndex): Scopes {
  let scopes = built.get(index);
  if (!scopes) {
    const folders = new Map<string, CatalogFile[]>();
    for (const file of index.catalog.values()) {
      const adapter = index.adapterFor(file.path);
      if (moduleScope(adapter) !== "directory") continue;
      const key = folderKey(file.source, adapter!, posix.dirname(file.path));
      const list = folders.get(key);
      if (list) list.push(file);
      else folders.set(key, [file]);
    }
    built.set(index, (scopes = { folders, members: null }));
  }
  return scopes;
}

function folderKey(source: string, adapter: LanguageAdapter, folder: string): string {
  return `${source}\0${adapter.languageId}\0${folder}`;
}

/** Whether a file's language states a folder scope. */
export function folderScoped(index: MappingIndex, path: string): boolean {
  return moduleScope(index.adapterFor(path)) === "directory";
}

/**
 * The other files of a file's scope: none for a language whose scope is a file; the files of its folder otherwise. A
 * test file sees every file of its folder, a product file only the product files.
 */
export function siblingsOf(index: MappingIndex, file: CatalogFile): readonly CatalogFile[] {
  const adapter = index.adapterFor(file.path);
  if (moduleScope(adapter) !== "directory") return [];
  const all = scopesOf(index).folders.get(folderKey(file.source, adapter!, posix.dirname(file.path))) ?? [];
  return all.filter((one) => one.path !== file.path && (file.test || !one.test));
}

/**
 * A module-level symbol named `name` (and, with `where`, of that kind) in another file of a file's scope, the first in
 * catalog order; `null` in a file scope.
 */
export function siblingTop(index: MappingIndex, file: CatalogFile, name: string, where: (symbol: CodeSymbol) => boolean = () => true): Placed | null {
  for (const sibling of siblingsOf(index, file)) {
    const found = sibling.scan.symbols.find((symbol) => symbol.parent === null && symbol.name === name && where(symbol));
    if (found) return { file: sibling.path, symbol: found };
  }
  return null;
}

/** A module's own top-level symbol named `name` (with `where`, of that kind), else, in a folder scope, one of the other files of the folder. */
export function moduleTop(index: MappingIndex, module: CatalogFile, name: string, where: (symbol: CodeSymbol) => boolean = () => true): Placed | null {
  const own = module.scan.symbols.find((symbol) => symbol.parent === null && symbol.name === name && where(symbol));
  return own ? { file: module.path, symbol: own } : siblingTop(index, module, name, where);
}

/**
 * The module a source-relative path names in a language whose scope is a folder: the folder's first product file,
 * standing for the folder's scope; `null` when the language's scope is a file or the folder holds none of its files.
 */
export function folderModule(index: MappingIndex, source: Source, adapter: LanguageAdapter, path: string): CatalogFile | null {
  if (moduleScope(adapter) !== "directory") return null;
  const folder = posix.normalize(source.path === "." ? path : `${source.path}/${path}`);
  return scopesOf(index).folders.get(folderKey(source.alias, adapter, folder === "" ? "." : folder))?.find((one) => !one.test) ?? null;
}

/**
 * The type a member of `file` names as its owner (`CodeSymbol.parent`) when no symbol of its file has that id: a
 * top-level symbol of that id in another file of the scope. `null` in a file scope.
 */
export function ownerElsewhere(index: MappingIndex, file: CatalogFile, owner: string): Placed | null {
  for (const sibling of siblingsOf(index, file)) {
    const found = sibling.scan.symbols.find((symbol) => symbol.parent === null && symbol.id === owner);
    if (found) return { file: sibling.path, symbol: found };
  }
  return null;
}

/**
 * The members of a type declared in other files of its scope (a method whose `@owner` names a type of a sibling file),
 * each with its file, in catalog order; none in a file scope.
 */
export function membersElsewhere(index: MappingIndex, ownerFile: string, ownerId: string): readonly Placed[] {
  if (!folderScoped(index, ownerFile)) return [];
  const scopes = scopesOf(index);
  if (!scopes.members) {
    const members = new Map<string, Placed[]>();
    for (const files of scopes.folders.values()) {
      for (const file of files) {
        const ids = new Set(file.scan.symbols.map((symbol) => symbol.id));
        for (const symbol of file.scan.symbols) {
          if (symbol.parent === null || ids.has(symbol.parent)) continue;
          const owner = ownerElsewhere(index, file, symbol.parent);
          if (!owner) continue;
          const key = `${owner.file}#${owner.symbol.id}`;
          const list = members.get(key);
          if (list) list.push({ file: file.path, symbol });
          else members.set(key, [{ file: file.path, symbol }]);
        }
      }
    }
    scopes.members = members;
  }
  return scopes.members.get(`${ownerFile}#${ownerId}`) ?? [];
}
