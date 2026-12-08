import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { CodeSymbol, LanguageAdapter } from "../language/contract.js";
import { PAL_SIGNATURE as SIGNATURE } from "@pal-lang/sdk/lang";
import type { Mapping } from "./mapping.js";

/** The source a repository path lies in: the source that catalogued it, else the first whose `path` holds it. */
export function sourceOf(mapping: Mapping, path: string): Source | null {
  const sources = mapping.workspace.config?.sources ?? [];
  const alias = mapping.catalog.get(path)?.source;
  if (alias) return sources.find((source) => source.alias === alias) ?? null;
  return sources.find((source) => source.path === "." || path === source.path || path.startsWith(`${source.path}/`)) ?? null;
}

/** A real file by its source: `backend/app/checkout/service.py` is `@backend/checkout/service.py`. */
export function codeFile(mapping: Mapping, path: string): string {
  const source = sourceOf(mapping, path);
  if (!source || (source.path !== "." && !path.startsWith(`${source.path}/`))) return path;
  return `@${source.alias}/${source.path === "." ? path : path.slice(source.path.length + 1)}`;
}

/** The repository path of `@backend/checkout/service.py`; any other text is returned as it is. */
export function repoFile(mapping: Mapping, file: string): string {
  const match = /^@([^/]+)\/(.*)$/.exec(file);
  const source = match ? mapping.workspace.config?.sources.find((candidate) => candidate.alias === match[1]) : undefined;
  if (!match || !source) return file;
  return source.path === "." ? match[2]! : `${source.path}/${match[2]}`;
}

/** `@backend/checkout/service.py` is the module `@backend/checkout/service`. */
export function moduleId(mapping: Mapping, file: string): string {
  const source = sourceOf(mapping, repoFile(mapping, file));
  const adapter = source ? mapping.index.adapterFor(repoFile(mapping, file)) : undefined;
  return adapter?.exactModuleExtensions?.includes(posix.extname(file)) ? file : file.replace(/\.[^./]+$/, "");
}

/** `@backend/checkout/service::CheckoutService.submit_order`. */
export function symbolId(mapping: Mapping, path: string, id: string): string {
  return `${moduleId(mapping, codeFile(mapping, path))}::${id}`;
}

/** The `@<alias>/…` file of a symbol id: `@backend/users/emails::verify_email` is in `@backend/users/emails.py`; `null` when no catalogued file is that module. */
export function fileOfSymbol(mapping: Mapping, id: string): string | null {
  const module = id.slice(0, id.indexOf("::"));
  for (const path of mapping.catalog.keys()) {
    const file = codeFile(mapping, path);
    if (moduleId(mapping, file) === module) return file;
  }
  return null;
}

/**
 * A routine's name and parameters in PAL's own notation, the one a PAL file writes a routine in, each part as the code
 * writes it: `verify_email(email: str)`, `run(*args, **options)`; `defaults: false` leaves the defaults out.
 */
export function signatureOf(symbol: CodeSymbol, defaults = true): string {
  const params = symbol.params.map((param) => {
    const mark = param.variadic === "rest" ? SIGNATURE.rest : param.variadic === "keywords" ? SIGNATURE.keywords : "";
    return `${mark}${param.name}${param.type ? `${SIGNATURE.type}${param.type}` : ""}${defaults && param.default ? `${SIGNATURE.default}${param.default}` : ""}`;
  });
  return `${symbol.name}(${params.join(", ")})`;
}

/**
 * A symbol's signature as outline and hover print it: the language plugin's `formatSignature`, else PAL's notation
 * (`async name(a: T = d) -> R` for a routine, `Name(Base, Base)` for a type with bases, its name otherwise).
 * `defaults: false` and `async: false` leave those parts of PAL's notation out (hover's shorter form).
 */
export function printedSignature(adapter: LanguageAdapter | null | undefined, symbol: CodeSymbol, parts: { defaults?: boolean; async?: boolean } = {}): string {
  if (adapter?.formatSignature) return adapter.formatSignature(symbol);
  if (symbol.kind === "function" || symbol.kind === "method") {
    return `${parts.async !== false && symbol.async ? SIGNATURE.async : ""}${signatureOf(symbol, parts.defaults !== false)}${symbol.returnType ? `${SIGNATURE.returns}${symbol.returnType}` : ""}`;
  }
  return symbol.bases.length ? `${symbol.name}(${symbol.bases.join(", ")})` : symbol.name;
}
