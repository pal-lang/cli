import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ENTRY_KINDS, FRAMEWORK_CAPTURES, FRAMEWORK_FIXTURES } from "@pal-lang/sdk/framework";

/**
 * The framework guide's reference table names every property, capture and kind of the framework contract, so a next
 * framework's author finds the one that fits before asking for a new one; its kit table names every shared case.
 */
const SDK = new URL("./", import.meta.resolve("@pal-lang/sdk/package.json"));
const GUIDE = readFileSync(new URL("guides/framework.md", SDK), "utf8");
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const TYPES = {
  framework: strip(readFileSync(new URL("dist/src/framework.d.ts", SDK), "utf8")),
  lang: strip(readFileSync(new URL("dist/src/lang.d.ts", SDK), "utf8")),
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

/** Properties set on a pattern, not captured: their rows name them without `@`. */
const PROPERTIES = ["entry.http.wraps", "redirect.method"];
/** The component shapes the spec's `components` and `nativeComponents` take, from the lang contract. */
const SHAPES = ["ComponentFormat", "SourceBlock", "ComponentBinding", "ComponentReference", "NativeComponent"];
/** The manifest fields a framework plugin states beside the ones every plugin does (`plugin`, `kind`, `id`). */
const MANIFEST = ["contract", "for", "grammars", "needs"];

test("the framework guide's reference table has a row for every property, entry field, capture, kind and component shape field", () => {
  const table = rows(section("Every property and capture"));
  const named = new Map(table.map((cells) => [cells[0]!.replace(/^`|`$/g, ""), cells]));
  const expected: string[] = [...members(TYPES.framework, "FrameworkSpec")];
  assert.ok(expected.length >= 8, `FrameworkSpec has ${expected.length} properties`);
  expected.push(...members(TYPES.framework, "HttpFacet").map((one) => `http.${one}`));
  expected.push(...members(TYPES.framework, "EntryCandidate").map((one) => `EntryCandidate.${one}`));
  // A guard's object form is written on one line: its fields from there.
  const guard = /readonly guards: readonly \(string \| \{([^}]*)\}\)\[\];/.exec(TYPES.framework);
  assert.ok(guard, "EntryCandidate.guards has an object form");
  expected.push(...[...guard[1]!.matchAll(/readonly (\w+)\??:/g)].map(([, one]) => `EntryCandidate.guards[].${one}`));
  for (const shape of ["HttpEntry", "FrameworkProject"]) expected.push(...members(TYPES.framework, shape).map((one) => `${shape}.${one}`));
  expected.push(...ENTRY_KINDS.map((kind) => `kind "${kind}"`));
  const captures = Object.values(FRAMEWORK_CAPTURES) as string[];
  for (const property of PROPERTIES) assert.ok(captures.includes(property), `${property} is one of FRAMEWORK_CAPTURES`);
  expected.push(...captures.map((one) => PROPERTIES.includes(one) ? one : `@${one}`));
  for (const shape of SHAPES) expected.push(...members(TYPES.lang, shape).map((one) => `${shape}.${one}`));
  const manifest = members(TYPES.index, "PluginManifest");
  for (const field of MANIFEST) assert.ok(manifest.includes(field), `PluginManifest has ${field}`);
  expected.push(...MANIFEST.map((field) => `pal.${field}`));
  // A package that lists several plugins: the list, and what one of its entries adds to the one-plugin form.
  assert.deepEqual(members(TYPES.index, "PackageManifest"), ["plugin", "plugins"]);
  assert.deepEqual(members(TYPES.index, "PluginEntry"), ["main"]);
  expected.push("pal.plugins", "pal.plugins[].main", ...members(TYPES.index, "NeededPlugins").map((one) => `NeededPlugins.${one}`));
  const missing = [...new Set(expected)].filter((name) => !named.has(name));
  assert.deepEqual(missing, [], "each property has a row in the guide's table (packages/sdk/guides/framework.md)");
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

test("the framework guide's kit table names every shared case with what it requires, and the count it states", () => {
  const table = rows(section("Prove it: the conformance kit"));
  assert.deepEqual(table.map(([id, requires]) => [id!.replace(/^`|`$/g, ""), requires]),
    FRAMEWORK_FIXTURES.map((one) => [one.id, one.requires.join(", ")]));
  const count = String(FRAMEWORK_FIXTURES.length);
  assert.match(GUIDE, new RegExp(`proves the plugin on\\s+${count}\\s+cases`));
  assert.match(GUIDE, new RegExp(`runs the framework contract's\\s+${count}\\s+shared cases`));
});
