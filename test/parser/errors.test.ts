import { test } from "node:test";
import assert from "node:assert/strict";
import { CODES, parse, type Code } from "../../src/index.js";

/** [code, what it shows, source, line of the diagnostic]. */
const CASES: [Code, string, string, number][] = [
  ["E101", "a tab in indentation", "routine f(x)\n\treturn x|a\n", 2],
  ["E101", "items of one block at different indentations", "routine f(x)\n  y = x|a\n   return y|b\n", 3],
  ["E101", "a statement line indented below a statement", "routine f(x)\n  y = x|a\n    z = y|b\n", 3],
  ["E101", "stage lines of one flow at different indentations", "routine f(x)\n  return x\n    | a\n     | b\n", 4],
  ["E102", "an unknown keyword", "routine f(x)\n  frobnicate x\n", 2],
  ["E102", "a bare reference as a statement", "routine f(x)\n  x\n", 2],
  ["E102", "an intent with nothing after it", "routine f(x)\n  return x|a\n  !! [late] governs nothing\n", 3],
  ["E103", "an arithmetic operator", "routine f(cart)\n  return cart|apply_discount(cart.total * 0.9)\n", 2],
  ["E103", "a comparison", "routine f(a, b)\n  c = a == b\n", 2],
  ["E103", "a subscript", "routine f(a)\n  return a|b[0]\n", 2],
  ["E103", "a nested call", "routine f(a)\n  return a|b(c(d))\n", 2],
  ["E103", "a lambda", "routine f(items)\n  return items|filter(lambda i: i.qty > 0)|save\n", 2],
  ["E103", "string interpolation", 'routine f(a)\n  return a|log(f"{a}")\n', 2],
  ["E103", "a call where none is allowed", "routine f(a: make(T))\n", 1],
  ["E103", "`or` outside a parameter type", "routine f(a)\n  return a or b\n", 2],
  ["E103", "`|` in a return type", "routine f(a) -> A | B\n", 1],
  ["E103", "`or` in a field type", "data D\n  value: A or B\n", 2],
  ["E104", "an intent without a slug", "!! handle errors well\n", 1],
  ["E104", "an intent without text", "!! [rule]\nroutine f()\n", 1],
  ["E104", "a proof case without text", "!! [rule:prove] text\n   ?? [one]\nroutine f()\n", 2],
  ["E104", "a proof case without a name", "!! [rule:prove] text\n   ?? text only\nroutine f()\n", 2],
  ["E105", "an invalid slug", "!! [Same-Error] text\nroutine f()\n", 1],
  ["E105", "an invalid case name", "!! [rule:prove] text\n   ?? [Case1] text\nroutine f()\n", 2],
  ["E105", "a modifier other than :prove", "!! [rule:check] text\nroutine f()\n", 1],
  ["E106", "a proof case outside an intent block", "?? [case] text\nroutine f()\n", 1],
  ["E106", "a ^^ line outside an intent block", "^^ [reason]\nroutine f()\n", 1],
  ["E107", "a lower bound of zero", "!! [rule:prove{0,2}] text\nroutine f()\n", 1],
  ["E107", "a lower bound above the upper bound", "!! [rule:prove{3,2}] text\nroutine f()\n", 1],
  ["E107", "an upper bound below the written cases", "!! [rule:prove{,1}] text\n   ?? [a] one\n   ?? [b] two\nroutine f()\n", 1],
  ["E108", "a duplicate case name", "!! [rule:prove] text\n   ?? [a] one\n   ?? [a] two\nroutine f()\n", 3],
  ["E109", "an unclosed parenthesis at end of file", "routine f(a,\n  b\n", 1],
  ["E110", "a category named twice in a slot", "!! [rule] {categories: tax, tax} text\nroutine f()\n", 1],
  ["E110", "a slot key written twice", "!! [rule] {entities: A} {entities: B} text\nroutine f()\n", 1],
  ["E110", "an unknown slot key", "!! [rule] {category: tax} text\nroutine f()\n", 1],
  ["E110", "a slot without its closing brace", "!! [rule] {categories: tax text\nroutine f()\n", 1],
  ["E110", "an invalid category name", "!! [rule] {categories: Tax} text\nroutine f()\n", 1],
  ["E110", "a slot on a proof case", "!! [rule:prove] text\n   ?? [a] {categories: tax} one\nroutine f()\n", 2],
  ["E110", "a slot after a ^^ line's bracket", "!! [rule] text\n   ^^ [reason] {categories: tax}\nroutine f()\n", 2],
  ["E110", "a slot on an intent's first text line", "!! [rule]\n   {categories: tax} text\nroutine f()\n", 2],
  ["E111", "a receiver written as a parameter", "class C\n  routine m(self, x)\n", 2],
  ["E111", "a receiver in a protocol method", "protocol P\n  routine m(this)\n", 2],
  ["E112", "a line ending with `|`", "routine f(x)\n  return x|a|\n", 2],
  ["E112", "a stage line ending with `|`", "routine f(x)\n  return x\n    | a |\n", 3],
  ["E112", "a stage line that is only `|`", "routine f(x)\n  return x\n    |\n", 3],
  ["E113", "`return` at file level", "return main\n", 1],
  ["E114", "a stage line that follows no flow", "| a | b\n", 1],
  ["E114", "a stage line below a bare return", "routine f(x)\n  return\n    | a\n", 3],
  ["E115", "`?` as a field type", "data D\n  value: ?\n", 2],
  ["E115", "`?` as a return type", "routine f(x) -> ?\n", 1],
  ["E115", "`?` as an alternative", "routine f(x: A or ?)\n", 1],
  ["E116", "a target that is not in the block", "routine f(x)\n  !! y [rule] text\n  return x|a\n", 2],
  ["E116", "a target written with arguments", "routine f(x)\n  !! a(x) [rule] text\n  return x|a(x)\n", 2],
  ["E116", "a directed intent between stage lines", "routine f(x)\n  return x\n    | a\n    !! b [rule] text\n    | b\n", 4],
  ["E117", "a colon after a header", "routine f(x):\n  return x|a\n", 1],
  ["E118", "a kind mark on an assigned value", "routine f(x)\n  y = &x\n", 2],
  ["E118", "a kind mark on a parameter", "routine f(&x)\n", 1],
  ["E118", "a kind mark on an argument", "routine f(x)\n  return x|a(&b)\n", 2],
  ["E119", "a ^^ line below the intent's cases", "!! [rule] text\n   ?? [a] one\n   ^^ [reason]\nroutine f()\n", 3],
  ["E119", "a slug twice on a ^^ line", "!! [rule] text\n   ^^ [reason, reason]\nroutine f()\n", 2],
  ["E119", "words after a ^^ line's bracket", "!! [rule] text\n   ^^ [reason] because\nroutine f()\n", 2],
  ["E118", "a kind mark separated from its name", "routine f(x)\n  return x|& a\n", 2],
  ["E118", "a kind mark combined with `::`", "routine f(x)\n  return x|&a::b\n", 2],
  ["E118", "a leading `::` combined with `.`", "routine f(x)\n  return x|::a.b\n", 2],
  ["E207", "`::` after a value", "routine f(x)\n  return x|a.b::c\n", 2],
];

for (const [code, what, source, line] of CASES) {
  test(`${code}: ${what}`, () => {
    const { diagnostics } = parse(source);
    assert.deepEqual(
      diagnostics.map((item) => [item.code, item.line]),
      [[code, line]],
      `${JSON.stringify(source)} gave ${JSON.stringify(diagnostics)}`,
    );
    assert.ok(diagnostics[0]!.message.startsWith(CODES[code]));
  });
}

test("every E1xx code and E207 has a case", () => {
  const covered = new Set(CASES.map(([code]) => code));
  for (const code of Object.keys(CODES).filter((key) => /^E1|^E207$/.test(key))) assert.ok(covered.has(code as Code), `${code} has no case`);
});
