/**
 * Rungs: computed from a declaration's own block, or from a
 * file's top-level items, never written. Own intents are every intent in the
 * block wherever it attaches, including those between stage lines; intents of
 * nested declarations' blocks belong to those declarations.
 */
import type { Expression, Item, Rung } from "./ast.js";

function hasOpenSlot(expression: Expression | null): boolean {
  if (!expression) return false;
  if (expression.type === "omission") return true;
  if (expression.type === "ref") return (expression.args ?? []).some((arg) => arg.type === "omission");
  if (expression.type === "literal") return false;
  return hasOpenSlot(expression.input) || expression.stages.some((stage) => hasOpenSlot(stage));
}

function rungFrom(intents: boolean, statements: boolean, open: boolean): Rung {
  if (!statements) return intents ? "rung-5" : "rung-6";
  if (intents) return open ? "rung-2" : "rung-1";
  return open ? "rung-4" : "rung-3";
}

function facts(items: Item[]) {
  let intents = false;
  let statements = false;
  let open = false;
  for (const item of items) {
    if (item.type === "intent") intents = true;
    if (item.type === "omission") open = true;
    if (item.type === "statement") {
      statements = true;
      if (item.expression?.type === "flow" && item.expression.intents.length) intents = true;
      if (hasOpenSlot(item.expression)) open = true;
    }
  }
  return { intents, statements, open };
}

/** The rung of a declaration with this block; no block is an implicit `...` body. */
export function rungOf(body: Item[] | null): Rung {
  if (!body) return "rung-6";
  const { intents, statements, open } = facts(body);
  return rungFrom(intents, statements, open);
}

/** The rung of a file's top-level statements, or `null` when it has none. */
export function fileRung(items: Item[]): Rung | null {
  const { intents, statements, open } = facts(items);
  return statements ? rungFrom(intents, statements, open) : null;
}
