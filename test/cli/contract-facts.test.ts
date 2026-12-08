import assert from "node:assert/strict";
import { test } from "node:test";
import { baseId } from "@pal-lang/sdk/lang";
import { htmlLoads, htmlRequests, TAG, VALUE } from "@pal-lang/sdk/html";
import { capture } from "../../src/workflows/capture.js";
import { REQUIREMENT_NAME } from "@pal-lang/sdk/lang";
import { repository, toml } from "../repository.js";
import { run } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("a requirement string is named by the manifest's requirementName; without one, by the default", (t) => {
  // PEP 508: `name@ url` names `name`; the default pattern keeps the `@` with it, and would name no container.
  const root = repository(t, {
    "pal.toml": toml({ alias: "ws", pal: "pal", path: "packages", language: "python" }),
    "pal/": "",
    "packages/a/pyproject.toml": "[project]\nname = \"a\"\ndependencies = [\"b@ file:///opt/b\", \"httpx>=0.27\"]\n",
    "packages/a/a/__init__.py": "",
    "packages/a/a/cli.py": "def main():\n    return 0\n",
    "packages/b/pyproject.toml": "[project]\nname = \"b\"\n",
    "packages/b/b/__init__.py": "",
    "packages/b/b/lib.py": "def greet():\n    return 1\n",
  });
  const [source] = JSON.parse(run(root, "survey", "--json").stdout).sources as Json[];
  assert.deepEqual(source.containers.map((one: Json) => [one.name, one.uses.map((use: Json) => [use.container, use.declared])]), [["a", [["b", true]]], ["b", []]]);
  assert.equal(new RegExp(REQUIREMENT_NAME, "u").exec("b@ file:///opt/b")?.[1], "b@", "the default reads what core read before");
  assert.equal(new RegExp(REQUIREMENT_NAME, "u").exec("  requests>=2")?.[1], "requests");
});

test("a marker above a clause, and a region closed in another clause, are said without a language's keywords", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "src", language: "typescript", tests: ["src/**/*.test.ts"] }), "pal/": "",
    "src/size.ts": [
      "export function size(x: number) {", "  if (x > 1) {", "    return 1;", "    // pal-intent: big_refused big values are refused", "  } else if (x > 10) {",
      "    throw new Error(\"big\");", "  }", "  return 0;", "}", "",
    ].join("\n"),
    "src/split.ts": [
      "export function split(x: number) {", "  // pal-intent: split_region values over ten are refused", "  if (x > 10) {", "    throw new Error(\"over\");",
      "    // /pal-intent: split_region", "  }", "  return x;", "}", "",
    ].join("\n"),
  });
  const above = await capture(["src/size.ts"], { root, cwd: root });
  const said = above.text + above.stderr.join("\n");
  assert.match(said, /Put the marker on its own line directly above the statement that enforces it \(above the statement, not above a clause of it: inside a clause, above the clause's first statement\)\./, said);
  assert.doesNotMatch(said, /above `\} else` or `\} catch`/);
  const split = await capture(["src/split.ts"], { root, cwd: root });
  const words = split.text + split.stderr.join("\n");
  assert.match(words, /close the region inside the block it opens in \(a clause of the same statement is another block\), or drop the closing marker\./, words);
  assert.doesNotMatch(words, /before an elif or else/);
});

test("@pal-lang/sdk/html reads plain HTML: forms, links, fetches and loads, in order, with values masked by the engine", () => {
  const text = [
    "<form method=\"post\" action=\"/items/new\">", "<a href=\"/items/{{ item.id }}\">open</a>", "<a href=\"https://example.com\">away</a>",
    "<script src=\"/static/site.js\"></script>", "<link rel=\"stylesheet\" href=\"/static/site.css\">", "<script src=\"{{ base }}/x.js\"></script>",
    "<script>fetch('/api/items', { method: 'delete' });</script>", "",
  ].join("\n");
  // What an engine does first: its values written as VALUE, its tags as TAG, offsets and newlines kept.
  const masked = text.replace(/\{\{[\s\S]*?\}\}/g, (value) => VALUE.repeat(value.length)).replace(/\{%[\s\S]*?%\}/g, (tag) => TAG.repeat(tag.length));
  const conditions = (offset: number) => (offset > text.indexOf("<script>") ? [{ text: "if live", line: 7 }] : []);
  const requests = htmlRequests(masked, text, { conditions });
  assert.deepEqual(requests.map(({ offset: _offset, ...request }) => request), [
    { kind: "form", method: "POST", path: "/items/new", parts: ["items", "new"], line: 1, conditions: [] },
    { kind: "link", method: "GET", path: "/items/{{ item.id }}", parts: ["items", null], line: 2, conditions: [] },
    { kind: "fetch", method: "DELETE", path: "/api/items", parts: ["api", "items"], line: 7, conditions: [{ text: "if live", line: 7 }] },
  ]);
  assert.deepEqual(htmlLoads(masked, text), [
    { kind: "script", path: "/static/site.js", line: 4, conditions: [] },
    { kind: "style", path: "/static/site.css", line: 5, conditions: [] },
  ]);
  // A load through the engine's own call is said with it.
  const through = "<script src=\"{{ asset('/static/app.js') }}\"></script>\n";
  const loads = htmlLoads(through.replace(/\{\{[\s\S]*?\}\}/g, (value) => VALUE.repeat(value.length)), through, {
    through: (value) => { const found = /^\{\{\s*(\w+)\('([^']+)'\)\s*\}\}$/.exec(value); return found ? { name: found[1]!, path: found[2]! } : null; },
  });
  assert.deepEqual(loads, [{ kind: "script", path: "/static/app.js", line: 1, conditions: [], through: "asset" }]);
});

test("baseId drops the #n suffixes core gives a name's later definitions in one scope", () => {
  assert.equal(baseId("Cart.total#2"), "Cart.total");
  assert.equal(baseId("run#3.inner"), "run.inner");
  assert.equal(baseId("total"), "total");
  assert.equal(baseId("Cart.total#2.inner#4"), "Cart.total.inner");
});
