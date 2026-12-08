import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TEMPLATE_CAPTURES, TEMPLATE_FIXTURES } from "@pal-lang/sdk/tpl-engine";

/**
 * The tpl-engine guide's reference table names every property, capture and manifest field of the tpl-engine contract,
 * so a next engine's author finds the one that fits before asking for a new one; its kit table names every shared case.
 */
const SDK = new URL("./", import.meta.resolve("@pal-lang/sdk/package.json"));
const GUIDE = readFileSync(new URL("guides/tpl-engine.md", SDK), "utf8");
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const TYPES = {
  engine: strip(readFileSync(new URL("dist/src/tpl-engine.d.ts", SDK), "utf8")),
  index: strip(readFileSync(new URL("dist/src/index.d.ts", SDK), "utf8")),
};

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

/** The members of an interface, by name, declared at the start of a line of its body. */
function members(types: string, name: string): string[] {
  const start = types.search(new RegExp(`interface ${name}(?: extends [^{]*)? \\{`));
  assert.ok(start >= 0, `@pal-lang/sdk declares ${name}`);
  const out: string[] = [];
  let depth = 0, line = "", lineDepth = 1;
  const body = types.slice(types.indexOf("{", start));
  for (const [at, char] of [...body].entries()) {
    if (char === "{" || char === "(" || char === "<" || char === "[") depth++;
    if (char === "}" || char === ")" || (char === ">" && body[at - 1] !== "=") || char === "]") depth--;
    if (depth === 0) break;
    if (char !== "\n") { line += char; continue; }
    const declared = /^\s*(?:readonly\s+)?([A-Za-z_]\w*)\??\s*[:(]/.exec(line);
    if (declared && lineDepth === 1) out.push(declared[1]!);
    line = "";
    lineDepth = depth;
  }
  return out;
}

/** What `scan` returns, what a framework hands `readRegion` and what it returns, and what a framework is given. */
const SHAPES = ["TemplateScan", "TemplatePull", "TemplateRequest", "TemplateCondition", "TemplateLoad", "TemplateRegion", "RegionScan", "RegionBinding", "RegionReader"];
/** The manifest fields a template-engine plugin states beside the ones every plugin does (`plugin`, `kind`, `id`). */
const MANIFEST = ["contract", "for", "grammars", "needs"];

test("the tpl-engine guide's reference table has a row for every property, shape field, capture and manifest field", () => {
  const table = rows(section("Every property and capture"));
  const named = new Map(table.map((cells) => [cells[0]!.replace(/^`|`$/g, ""), cells]));
  const expected: string[] = [...members(TYPES.engine, "TemplateEngineSpec")];
  assert.ok(expected.length >= 7, `TemplateEngineSpec has ${expected.length} properties`);
  for (const shape of SHAPES) expected.push(...members(TYPES.engine, shape).map((one) => `${shape}.${one}`));
  // The hand-over a framework is told of: the reader of a template engine it needs.
  assert.ok(members(TYPES.index, "NeededPlugins").includes("regionReader"), "NeededPlugins has regionReader");
  expected.push("NeededPlugins.regionReader");
  expected.push(...Object.values(TEMPLATE_CAPTURES).map((one) => `@${one}`));
  const manifest = members(TYPES.index, "PluginManifest");
  for (const field of MANIFEST) assert.ok(manifest.includes(field), `PluginManifest has ${field}`);
  expected.push(...MANIFEST.map((field) => `pal.${field}`));
  const missing = [...new Set(expected)].filter((name) => !named.has(name));
  assert.deepEqual(missing, [], "each property has a row in the guide's table (packages/sdk/guides/tpl-engine.md)");
  // No row names what the contract does not have, and every row says all five things.
  assert.deepEqual([...named.keys()].filter((name) => !expected.includes(name)), []);
  assert.equal(table.length, named.size, "one row per property");
  for (const cells of table) {
    assert.equal(cells.length, 5, cells.join(" | "));
    assert.ok(cells.every((cell) => cell !== ""), `${cells[0]}: every column is filled`);
    // Its origin names the commit it comes from.
    assert.match(cells[2]!, /\b[0-9a-f]{7}\b/, `${cells[0]}: its first need names a commit`);
  }
  assert.ok(section("Every property and capture").includes("Read this table first."));
});

test("the tpl-engine guide's kit table names every shared case with what it requires, and the count it states", () => {
  const table = rows(section("Prove it: the conformance kit"));
  // A template case needs extensions, a host case queries, a region case readRegion; then the fact it is for, if any.
  const base = { template: "extensions", host: "queries", region: "regions" } as const;
  assert.deepEqual(table.map(([id, requires]) => [id!.replace(/^`|`$/g, ""), requires]),
    TEMPLATE_FIXTURES.map((one) => [one.id, [base[one.on], ...(one.requires && one.requires !== base[one.on] ? [one.requires] : [])].join(", ")]));
  assert.match(GUIDE, new RegExp(`runs the tpl-engine contract's\\s+${TEMPLATE_FIXTURES.length}\\s+shared cases`));
});
