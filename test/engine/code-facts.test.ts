import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConditionSite } from "../../src/language/contract.js";
import { factHash, spanFacts, useFactContext } from "../../src/workflows/code-facts.js";

// A condition written inside a query string reaches the record only when the language plugin gives it (kind `query`):
// core reads no query language of its own, and keys it apart from a clause of code.

const site = (line: number, kind?: "query"): ConditionSite => ({ in: "delete", text: kind ? "WHERE id = ? AND owner_id = ?" : "if owner_id", line,
  body: { start: { line, col: 1 }, end: { line, col: 40 } }, shape: kind ? ["eq", "and", "eq"] : [], operators: kind ? ["=", "AND", "="] : [], names: [], ...(kind ? { kind } : {}) });

test("a query condition is read from the plugin's facts only, keyed apart from the clauses of code", (t) => {
  const text = "def delete(db, owner_id, todo_id):\n    cursor = db.execute(\"DELETE FROM todos WHERE id = ? AND owner_id = ?\", (todo_id, owner_id))\n    return cursor.rowcount > 0";
  const facts = (queries: ConditionSite[]) => {
    useFactContext({ assertions: () => null, adapter: () => null, callsAt: () => [], ownedElsewhere: () => false, headerEnd: () => null, live: () => true,
      conditionsAt: () => [], queriesAt: (_file, line) => queries.filter((one) => one.line === line) });
    try {
      return spanFacts("intent:owner_only", { hash: "h", slugs: ["owner_only"], ranges: [{ file: "app/store.py", hash: "r", text }] }, [{ start: 1, end: 3, lines: [1, 2, 3] }]);
    } finally { useFactContext(null); }
  };
  t.after(() => useFactContext(null));
  // No plugin gives it: the query's text is a string, and no condition is read from it.
  assert.equal(facts([]).conds, undefined);
  // A plugin that reads the query language gives it: one condition, keyed `q:` and its operators as written.
  assert.deepEqual(facts([site(2, "query")]).conds, [factHash("q:= AND =")]);
  assert.notDeepEqual(facts([site(2, "query")]).conds, [factHash("= AND =")]);
});
