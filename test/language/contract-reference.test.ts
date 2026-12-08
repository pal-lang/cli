import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CAPTURES, LANG_DEFAULTS, MAIN_CAPTURES } from "@pal-lang/sdk/lang";

/**
 * The lang guide's reference table names every property and capture of the contract, so a next language's author
 * finds the one that fits before asking for a new one; its defaults table is the contract's own (`LANG_DEFAULTS`).
 */
const SDK = new URL("./", import.meta.resolve("@pal-lang/sdk/package.json"));
const GUIDE = readFileSync(new URL("guides/lang.md", SDK), "utf8");
const TYPES = readFileSync(new URL("dist/src/lang.d.ts", SDK), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** A section of the guide, from its heading to the next. */
function section(heading: string): string {
  const at = GUIDE.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `the guide has a section "${heading}"`);
  const next = GUIDE.indexOf("\n## ", at + 1);
  return GUIDE.slice(at, next < 0 ? undefined : next);
}

/** The rows of a section's table: their cells, the header, the rule and subject rows left out. */
function rows(text: string): string[][] {
  return text.split("\n").filter((line) => line.startsWith("| `"))
    .map((line) => line.slice(2, -2).split(/(?<!\\) \| /).map((cell) => cell.trim()));
}

/** The members of an interface of the contract's types, by name, each with its inline object type's members. */
function members(name: string): Map<string, string[]> {
  const start = TYPES.indexOf(`interface ${name} {`);
  assert.ok(start >= 0, `@pal-lang/sdk/lang declares ${name}`);
  const out = new Map<string, string[]>();
  let depth = 0, field = "", line = "", lineDepth = 1;
  const body = TYPES.slice(TYPES.indexOf("{", start));
  for (const [at, char] of [...body].entries()) {
    if (char === "{" || char === "(" || char === "<" || char === "[") depth++;
    // `=>` of a function type closes nothing.
    if (char === "}" || char === ")" || (char === ">" && body[at - 1] !== "=") || char === "]") depth--;
    if (depth === 0) break;
    if (char !== "\n") { line += char; continue; }
    // A member is declared at the start of a line, at the depth the line starts at.
    const declared = /^\s*(?:readonly\s+)?([A-Za-z_]\w*)\??\s*[:(]/.exec(line);
    if (declared && lineDepth === 1) { field = declared[1]!; out.set(field, []); }
    else if (declared && lineDepth === 2 && field) out.get(field)!.push(declared[1]!);
    line = "";
    lineDepth = depth;
  }
  return out;
}

const SHAPES: Record<string, string> = {
  ManifestSpec: "manifests[].", ManifestRead: "ManifestRead.", SpanLayout: "layout.", StringLiteral: "stringLiteral.",
  NumberLiteral: "numberLiteral.", CallSyntax: "call.", TestIdSyntax: "testId.", TitleRewrite: "testId.rewrite[].",
  Refine: "refine.", SourceSetup: "sourceSetup.", Grammar: "Grammar.", ScanParts: "ScanParts.",
};

/** The optional facts of a marker and a note that `pal-cli` reads from comments, each with a row in the guide. */
const COMMENT_FACTS: Record<string, string[]> = {
  Marker: ["categories", "entities"], MarkerText: ["categories", "entities"], CodeNote: ["categories", "entities"],
};

/** The captures of the optional queries the spec takes as text (`dynamicAccess`, `environmentReads`). */
const QUERY_CAPTURES = ["@dynamic", "@dynamic.name", "@dynamic.target", "@env", "@env.name"];

test("the lang guide's reference table has a row for every AdapterSpec property, every shape's field and every capture", () => {
  const table = rows(section("Every property and capture"));
  const named = new Map(table.map((cells) => [cells[0]!.replace(/^`|`$/g, ""), cells]));
  const expected: string[] = [];
  const spec = members("AdapterSpec");
  assert.ok(spec.size >= 65, `AdapterSpec has ${spec.size} properties`);
  for (const [field, inner] of spec) expected.push(field, ...inner.map((one) => `${field}.${one}`));
  for (const [shape, prefix] of Object.entries(SHAPES)) {
    for (const field of members(shape).keys()) if (!(shape === "SpanLayout" && field === "lineComment")) expected.push(`${prefix}${field}`);
  }
  // Facts `pal-cli` reads from comments and hands to a plugin's reader: the plugin states none, but may read them.
  for (const [shape, fields] of Object.entries(COMMENT_FACTS)) {
    const declared = members(shape);
    for (const field of fields) {
      assert.ok(declared.has(field), `@pal-lang/sdk/lang declares ${shape}.${field}`);
      expected.push(`${shape}.${field}`);
    }
  }
  expected.push(...CAPTURES.map((one) => one.startsWith("definition.") ? "@definition.<kind>" : `@${one}`), ...MAIN_CAPTURES.map((one) => `@${one}`), ...QUERY_CAPTURES);
  const missing = [...new Set(expected)].filter((name) => !named.has(name));
  assert.deepEqual(missing, [], "each property and capture has a row in the guide's table (packages/sdk/guides/lang.md)");
  // No row names what the contract does not have, and every row says all five things.
  assert.deepEqual([...named.keys()].filter((name) => !expected.includes(name)), []);
  for (const cells of table) {
    assert.equal(cells.length, 5, cells.join(" | "));
    assert.ok(cells.every((cell) => cell !== ""), `${cells[0]}: every column is filled`);
  }
});

test("the lang guide prints the contract's defaults as they are in @pal-lang/sdk/lang", () => {
  const table = rows(section("The contract's defaults"));
  assert.deepEqual(table.map(([fact, value]) => [fact!.replace(/^`|`$/g, ""), value!.replaceAll("\\|", "|")]),
    LANG_DEFAULTS.map((one) => [one.fact, one.default]));
});
