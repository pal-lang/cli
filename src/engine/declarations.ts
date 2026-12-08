import type { CodeSymbol, SymbolKind } from "../language/contract.js";
import { type Diagnostic, fileDiagnostic } from "../model/codes.js";
import type { Constant, Declaration, EnumMember, Field, Item } from "../parser/ast.js";
import type { PalFileContext } from "./mapping.js";

export type DeclarationNode = Declaration | Constant | Field | EnumMember;

/** A symbol of a catalogued file. */
export interface SymbolRef {
  /** Repository-relative path of the real file. */
  file: string;
  /** The adapter's symbol id: `CheckoutService.submit_order`. */
  id: string;
}

export interface MappedDeclaration {
  /** `@backend/auth/register.pal::register`, `@backend/checkout/service.pal::CheckoutService.submit_order`. */
  id: string;
  /** The PAL file, repository-relative. */
  file: string;
  /** Enclosing declaration names and this one, joined by `.`. */
  qualifiedName: string;
  node: DeclarationNode;
  /** The enclosing declaration's id; `null` at file level. */
  parent: string | null;
  /** The symbol it maps to in the covered file; `null` when there is none (`declared`). */
  symbol: SymbolRef | null;
  /**
   * A type declared in another file of its scope, named here to hold the members the covered file declares for it
   * (their `@owner`): it has no symbol in the covered file, and needs none.
   */
  holds?: true;
}

/**
 * The symbol kinds each PAL form can map to. PAL's words are its own
 *; what each is in a language is the adapter's business, so any
 * kind that can hold the form counts.
 */
const KINDS: Record<DeclarationNode["type"], readonly SymbolKind[]> = {
  routine: ["function", "method"],
  class: ["class"],
  data: ["class", "interface", "type"],
  enum: ["enum", "class"],
  protocol: ["interface", "class", "type"],
  constant: ["variable", "field", "enum_member"],
  field: ["field", "variable"],
  member: ["enum_member", "field"],
};

/** The forms whose missing symbol is `E204` (`decl_missing`,); fields and members are the members check's. */
const REQUIRED = new Set<DeclarationNode["type"]>(["routine", "class", "data", "enum", "protocol", "constant"]);

/**
 * Maps every declaration, constant, field and enum member of a PAL file to
 * the symbol of the same qualified name and a fitting kind in its covered
 * file. `E204` for a required form with no symbol, when the file covers one.
 */
export function mapDeclarations(context: PalFileContext, diagnostics: Diagnostic[]): MappedDeclaration[] {
  const mapped: MappedDeclaration[] = [];
  const covered = context.covered;
  const symbols = new Map<string, CodeSymbol>();
  for (const symbol of covered?.scan.symbols ?? []) if (!symbols.has(symbol.id)) symbols.set(symbol.id, symbol);

  const visit = (items: readonly Item[], prefix: string, parent: string | null): void => {
    for (const item of items) {
      if (!isDeclarationNode(item)) continue;
      const qualifiedName = prefix ? `${prefix}.${item.name}` : item.name;
      const id = `${context.id}::${qualifiedName}`;
      const found = symbols.get(qualifiedName);
      const fits = found !== undefined && KINDS[item.type].includes(found.kind);
      const symbol = fits && covered ? { file: covered.path, id: qualifiedName } : null;
      const holds = found === undefined && !!covered?.scan.symbols.some((one) => one.parent === qualifiedName);
      mapped.push({ id, file: context.file.path, qualifiedName, node: item, parent, symbol, ...(holds ? { holds: true as const } : {}) });
      if (symbol === null && !holds && covered && isRequired(item)) {
        const other = found ? ` \`${qualifiedName}\` there is a ${found.kind}, which a ${item.type} cannot be.` : "";
        diagnostics.push(fileDiagnostic("E204", context.file.path, item.pos.line, item.pos.col, `\`${qualifiedName}\` has no symbol in \`${covered.path}\`.${other} Implement it there (decl_missing).`));
      }
      if ("body" in item && item.body) visit(item.body, qualifiedName, id);
    }
  };
  visit(context.file.parse.file.items, "", null);
  return mapped;
}

/** Whether a missing symbol is `E204` (`decl_missing`) when the file covers one. */
export function isRequired(node: DeclarationNode): boolean {
  return REQUIRED.has(node.type);
}

export function isDeclarationNode(item: Item): item is DeclarationNode {
  return ["routine", "class", "data", "enum", "protocol", "constant", "field", "member"].includes(item.type);
}
