import { test } from "node:test";
import assert from "node:assert/strict";
import { symbolOf } from "../../src/engine/glossary.js";
import { buildMapping, type MappingIndex } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { definition } from "../../src/lsp/features.js";
import { BACKEND, offline, repository, toml } from "../repository.js";

const ONE = { ...BACKEND, pal: "pal" };

async function mapped(files: Record<string, string>, t: Parameters<typeof repository>[0]) {
  // The source's PAL root exists (E002 otherwise), empty but for what a test writes.
  const root = repository(t, { "pal/backend/": "", ...files });
  const mapping = buildMapping(await loadWorkspace(root, { install: offline }));
  return { mapping, codes: mapping.diagnostics.map(({ code, file, line, col }) => `${code} ${file}:${line}:${col}`) };
}

const GLOSSARY = {
  "pal/_categories.pal": "[tax] Tax\n   How tax is calculated.\n\n[accounting]\n   The books.\n",
  "pal/_domains.pal": "[finance] Finance\n   Money the business earns.\n   - tax\n   - accounting\n   - security\n",
  "pal/_entities.pal": "[Invoice] = @backend/billing/models::Invoice\n   A bill.\n\n[FiscalYear]\n   The twelve months.\n",
};

test("the glossary files are read into the mapping's glossary: declared then built-in categories, domains, entities with their symbols", async (t) => {
  const { mapping, codes } = await mapped({ "pal.toml": toml(BACKEND), ...GLOSSARY, "backend/app/billing/models.py": "\n\nclass Invoice:\n    total = 0\n" }, t);
  assert.deepEqual(codes, []);
  const { glossary } = mapping;
  assert.deepEqual([...glossary.categories.values()].map(({ name, shown, builtin, declaredAt }) => [name, shown, builtin, declaredAt?.line ?? null]),
    [["tax", "Tax", false, 1], ["accounting", "Accounting", false, 4], ["security", "Security", true, null], ["vulnerability", "Vulnerability", true, null]]);
  assert.deepEqual([...glossary.domains.values()].map(({ name, categories }) => [name, categories]), [["finance", ["tax", "accounting", "security"]]]);
  assert.deepEqual(glossary.domainsOf("security"), ["finance"]);
  assert.deepEqual(glossary.entities.get("invoice")!.symbols, [{ ref: "@backend/billing/models::Invoice", file: "backend/app/billing/models.py", line: 3, symbol: "Invoice" }]);
  assert.deepEqual(glossary.entities.get("fiscalyear")!.symbols, []);
  assert.deepEqual(glossary.files, { categories: "pal/_categories.pal", domains: "pal/_domains.pal", entities: "pal/_entities.pal" });
  // They are no PAL file of the mapping: no role, no covering, no map.
  assert.deepEqual(mapping.workspace.files.map(({ path }) => path), []);
  // The editor goes from an entity's head to the code symbols it is.
  assert.deepEqual(definition(mapping, "pal/_entities.pal", { line: 0, character: 3 }), [{ path: "backend/app/billing/models.py", start: { line: 2, character: 0 }, end: { line: 2, character: 0 } }]);
  assert.deepEqual(definition(mapping, "pal/_entities.pal", { line: 3, character: 3 }), []);
});

test("E212 names the nearest declared name; W202 a declared category in no domain; W203 a domain with no category", async (t) => {
  const { codes, mapping } = await mapped({
    "pal.toml": toml(BACKEND),
    "pal/_categories.pal": "[tax]\n   x\n\n[stack]\n   y\n",
    "pal/_domains.pal": "[finance]\n   Money.\n   - taxes\n   - tax\n\n[empty]\n   Nothing yet.\n",
    "backend/app/main.py": "",
  }, t);
  assert.deepEqual(codes, ["E212 pal/_domains.pal:3:6", "W203 pal/_domains.pal:6:1", "W202 pal/_categories.pal:4:1"]);
  const e212 = mapping.diagnostics.find(({ code }) => code === "E212")!;
  assert.match(e212.message, /`\[finance\]` lists `taxes`, which no category is: declare `\[taxes\]` in pal\/_categories.pal, or list one that is. Did you mean `tax`\?/);
  assert.match(mapping.diagnostics.find(({ code }) => code === "W202")!.message, /`\[stack\]` is under no domain of pal\/_domains.pal: list it under one as `- stack`/);
  assert.match(mapping.diagnostics.find(({ code }) => code === "W203")!.message, /`\[empty\]` groups no category: list its categories/);
});

test("no W202 without a domains file; a built-in category needs no declaring", async (t) => {
  const { codes } = await mapped({ "pal.toml": toml(BACKEND), "pal/_categories.pal": "[tax]\n   x\n", "pal/backend/_map.pal": "", "backend/app/main.py": "" }, t);
  assert.deepEqual(codes, []);
});

test("E213: an entity's code symbol that resolves to nothing, or names an alias no source has, in the resolver's own words", async (t) => {
  const { codes, mapping } = await mapped({
    "pal.toml": toml(BACKEND),
    "pal/_entities.pal": "[Invoice] = @backend/billing/models::Bill\n   A bill.\n\n[Order] = @shop/orders::Order\n   An order.\n\n[Line] = @backend/nowhere::Line\n   A line.\n",
    "backend/app/billing/models.py": "class Invoice:\n    pass\n",
  }, t);
  assert.deepEqual(codes, ["E213 pal/_entities.pal:1:13", "E213 pal/_entities.pal:4:11", "E213 pal/_entities.pal:7:10"]);
  const messages = mapping.diagnostics.map(({ message }) => message);
  assert.match(messages[0]!, /`\[Invoice\]` = `@backend\/billing\/models::Bill`: it resolves to nothing. `@backend\/billing\/models` defines no `Bill`./);
  assert.match(messages[1]!, /no source in `pal.toml` has the alias `shop`/);
  assert.match(messages[2]!, /it resolves to nothing. `@backend\/nowhere` is no module of the source./);
  assert.deepEqual(mapping.glossary.entities.get("invoice")!.unresolved, ["@backend/billing/models::Bill"]);
});

test("pal/<alias>/_categories.pal beside a module _categories.py is that module's PAL file; with no such module it is E203 naming where glossary files live", async (t) => {
  const covered = await mapped({ "pal.toml": toml(BACKEND), "pal/backend/_categories.pal": "routine pick()\n", "backend/app/_categories.py": "def pick():\n    pass\n" }, t);
  assert.deepEqual(covered.codes, []);
  assert.deepEqual(covered.mapping.workspace.files.map(({ path, role, covers }) => [path, role, covers]), [["pal/backend/_categories.pal", "module", "backend/app/_categories.py"]]);
  const missing = await mapped({ "pal.toml": toml(BACKEND), "pal/backend/_domains.pal": "routine pick()\n", "backend/app/main.py": "" }, t);
  assert.deepEqual(missing.codes, ["E203 pal/backend/_domains.pal:1:1"]);
  assert.match(missing.mapping.diagnostics[0]!.message, /module_missing\)\. Glossary files live only in `pal\/`: `pal\/_domains.pal`\.$/);
});

test("with one source whose PAL root is pal/, pal/_categories.pal is the glossary; a real _categories.py at the source root still maps as before", async (t) => {
  const { codes, mapping } = await mapped({ "pal.toml": toml(ONE), "pal/_categories.pal": "[tax]\n   x\n", "backend/app/_categories.py": "def pick():\n    pass\n" }, t);
  assert.deepEqual(codes, []);
  assert.ok(mapping.catalog.has("backend/app/_categories.py"));
  assert.deepEqual(mapping.workspace.files, []);
  assert.deepEqual([...mapping.glossary.categories.keys()], ["tax", "security", "vulnerability"]);
});

test("glossary errors are ordinary mapping errors at their place: syntax per file, never blocking", async (t) => {
  const { codes } = await mapped({ "pal.toml": toml(BACKEND), "pal/_categories.pal": "tax\n[tax]\n   x\n[tax]\n   y\n", "backend/app/main.py": "" }, t);
  assert.deepEqual(codes, ["E210 pal/_categories.pal:1:1", "E211 pal/_categories.pal:4:1"]);
});

test("E213 with several targets names each one's place; a resolver's own problem is passed through as it is", () => {
  // No project reaches this through the catalog (it keeps one symbol per name and file), so the targets are given.
  const lines: Record<string, number> = { "backend/app/a.py": 3, "backend/app/b.py": 9 };
  const index = { sources: new Map([["backend", {}]]), symbol: ({ file, id }: { file: string; id: string }) => ({ file, symbol: { id, range: { start: { line: lines[file] } } } }) } as unknown as MappingIndex;
  const two = { targets: [{ kind: "symbol" as const, file: "backend/app/a.py", id: "Invoice", symbolKind: "class" as const }, { kind: "symbol" as const, file: "backend/app/b.py", id: "Invoice", symbolKind: "class" as const }], problem: null, note: null };
  assert.deepEqual(symbolOf("@backend/x::Invoice", "@backend/x", two, index), { problem: "it resolves to 2 symbols: `backend/app/a.py:3`, `backend/app/b.py:9`. Name one." });
  assert.deepEqual(symbolOf("@backend/x::Invoice", "@backend/x", { targets: [two.targets[0]!], problem: null, note: null }, index), { ref: "@backend/x::Invoice", file: "backend/app/a.py", line: 3, symbol: "Invoice" });
  assert.deepEqual(symbolOf("@backend/x::Invoice", "@backend/x", { targets: [], problem: "`Invoice` matches `a`, `b`.", note: null }, index), { problem: "`Invoice` matches `a`, `b`." });
});
