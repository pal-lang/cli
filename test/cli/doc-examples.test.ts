import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// A topic quotes command output in ```text blocks, after a `$ pal-cli ...` line. Each quoted line must still be
// what some command prints: its words come from the source's string literals, or they are the example's own data
// (a slug, a path, a rule's words written elsewhere in the topic). A sentence reworded in the source and not in
// the topic leaves words neither explains, and the test names the line. It cannot tell pieces recombined in a
// new order; the commands' own tests cover the order.

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);

/**
 * The rule sentences and test names of the example projects the topics quote, where the topic does not write
 * them out, and the words their test runner prints for a failure.
 */
const EXAMPLE_DATA = [
  "columns are id,title,completed and rows keep the supplied order",
  "a title starting with =, +, - or @ gets a leading apostrophe",
  "coupon needs fifty dollars",
  "another code takes nothing off",
  "Expected values to be strictly equal:",
  "CSV has id,title,completed columns and rows in supplied order with lowercase boolean values",
  "titles whose first non-whitespace character is =, +, -, or @ gain a leading apostrophe",
  "spreadsheet-like titles receive a leading apostrophe",
  "Only superusers may create a user directly.",
  "Anyone may sign up without being signed in.",
  "Admins create, edit and deactivate organizations and manage their members.",
  "A customer company decides which of its people may sign in and what each of them may reach.",
  "Who may sign in",
  "Loan rules are enforced by check_out and renew: the limit of 10 copies and 2 renewals.",
];

function sourcePieces(): string[] {
  const source = walk(join(PACKAGE, "src")).filter((file) => file.endsWith(".ts")).map((file) => readFileSync(file, "utf8")).join("\n");
  const pieces = new Set<string>();
  // Each quote kind on its own, so a "..." inside a `${...}` of a template literal is read too.
  for (const pattern of [/`((?:[^`\\]|\\.)*)`/g, /"((?:[^"\\\n]|\\.)*)"/g, /'((?:[^'\\\n]|\\.)*)'/g]) {
    for (const [, body] of source.matchAll(pattern)) {
      for (const part of body!.split(/\$\{(?:[^{}]|\{[^{}]*\})*\}/)) {
        for (const line of part.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1").split("\n")) {
          // The renderer prints a sentence's "; <label>: <command>" tail as its own line and a Next line without
          // its period, so each clause counts on its own, without its final period; a nested template literal
          // leaves the code before its closing brace on the clause, which is dropped.
          const clauses = [line, ...line.split(/;\s+/)].map((one) => one.replace(/^[^A-Za-z]*\}:?\s*/, "").replace(/\.$/, ""));
          for (const clause of [line, ...clauses]) if (/[A-Za-z]{2,}.*[A-Za-z]{2,}/.test(clause)) pieces.add(clause.trim());
        }
      }
    }
  }
  return [...pieces];
}

const wordsOf = (text: string) => (text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).join(" ");
const DATA = EXAMPLE_DATA.map(wordsOf);

/**
 * The runs of three or more words in a quoted output line that neither the source nor the topic explains.
 * A run at either end of the line may be a sentence the topic wrapped or cut: it counts when a source
 * string holds the same words.
 */
function unexplained(line: string, pieces: readonly string[], own: string, words: readonly string[] = pieces.map(wordsOf)): string[] {
  // ASCII topics write the output's middle dot as a hyphen.
  const text = line.replace(/ - /g, " · ");
  const known: boolean[] = new Array(text.length).fill(false);
  // Values: a token with a digit or code punctuation (a path, a slug, a count, a call).
  for (const token of text.matchAll(/\S+/g)) {
    if (/[0-9_/[\]@(){}=:.]/.test(token[0]) && !/^[A-Za-z]+[:.,]$/.test(token[0])) known.fill(true, token.index, token.index + token[0].length);
  }
  for (const piece of pieces) {
    for (let at = text.indexOf(piece); at >= 0; at = text.indexOf(piece, at + 1)) known.fill(true, at, at + piece.length);
  }
  const all = [...text.matchAll(/[A-Za-z][A-Za-z'-]*/g)];
  const free = all.filter((word) => !known[word.index]);
  const runs: (typeof free)[] = [];
  for (const word of free) {
    const last = runs.at(-1)?.at(-1);
    if (last && /^[\s,;-]*$/.test(text.slice(last.index + last[0].length, word.index))) runs.at(-1)!.push(word);
    else runs.push([word]);
  }
  const atEnd = (run: (typeof free)) => run[0] === all[0] || run.at(-1) === all.at(-1);
  return runs.filter((run) => run.length >= 3).flatMap((run) => {
    const said = run.map((word) => word[0]).join(" ");
    if (` ${own} `.includes(` ${said} `) || DATA.some((data) => ` ${data} `.includes(` ${said} `))) return [];
    return atEnd(run) && words.some((piece) => ` ${piece} `.includes(` ${said} `)) ? [] : [said];
  });
}

/** Lines that echo PAL or code rather than a sentence pal-cli writes: a diff line (audit's with its line number), a marker, a rule. */
const ECHO = /^\s*[+-]?\s*(?:\d+\s+)?(?:@@|!!|\?\?|routine |return )|pal-(?:intent|proof|anchor|note):/;

test("every output line a topic quotes is still printed by pal-cli", () => {
  const pieces = sourcePieces();
  const words = pieces.map(wordsOf);
  const problems: string[] = [];
  for (const file of walk(join(PACKAGE, "docs")).filter((path) => path.endsWith(".md"))) {
    const text = readFileSync(file, "utf8");
    // The topic's own words: the rule texts and names its code and PAL examples write.
    const own = (text.replace(/```text\n[\s\S]*?```/g, "").match(/[A-Za-z][A-Za-z'-]*/g) ?? []).join(" ");
    for (const [, block] of text.matchAll(/```text\n([\s\S]*?)```/g)) {
      let output = false;
      for (const line of block!.split("\n")) {
        if (line.startsWith("$ ")) output = true;
        else if (output && line.trim() && line.trim() !== "..." && !ECHO.test(line)) {
          const left = unexplained(line, pieces, own, words);
          if (left.length) problems.push(`${file.slice(PACKAGE.length + 1)}: "${line.trim()}" (${left.join(" | ")})`);
        }
      }
    }
  }
  assert.deepEqual(problems, [], "a quoted output line no command prints any more");
});

test("the example check names a line whose sentence the source no longer has", () => {
  const pieces = sourcePieces();
  assert.deepEqual(unexplained("Conformance (the map, not the tests): complete, passed", pieces, ""), ["map not the"]);
  assert.deepEqual(unexplained("Closed 1 open item of yours: the map agrees with the code.", pieces, ""), []);
  assert.deepEqual(unexplained("Proof tests: 2 planned - 1 passed - 1 not passed (below)", pieces, ""), []);
});
