import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { LANG_CONTRACT } from "@pal-lang/sdk/lang";
import type { AdapterSpec } from "../../src/language/contract.js";
import { conformanceCase, FIXTURES } from "../../src/language/conformance.js";
import { host } from "../../src/language/host.js";
import { adapterFromSpec } from "../../src/language/queries.js";
import { pluginTrust } from "../../src/cli/plugins.js";
import { PYTHON_GRAMMAR, repository } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * A made-up language that never raises: it refuses by returning an error value (`return Err(…)`) and by aborting
 * (`panic(…)`), and says so with `@refusal` and its kind. Written over the Python grammar, as a local lang plugin.
 */
const PLUGIN = `export default {
  languageId: "rill",
  fileExtensions: [".rl"],
  lineComment: "#",
  grammar: ${JSON.stringify(PYTHON_GRAMMAR)},
  queries: ${JSON.stringify(`
(function_definition name: (identifier) @name) @definition.function
(import_from_statement module_name: (_) @import.module name: (dotted_name) @import.name) @import
(call function: (identifier) @reference.call arguments: (argument_list))
(call function: (identifier) @reference.call arguments: (argument_list (_) @reference.argument))
(function_definition name: (identifier) @test.title (#match? @test.title "^test")) @test.unit
((return_statement (call function: (identifier) @_error)) @refusal (#eq? @_error "Err") (#set! refusal.kind "value"))
((expression_statement (call function: (identifier) @_stop)) @refusal (#eq? @_stop "panic") (#set! refusal.kind "abort"))
`)},
  layout: { blocks: ["module", "block"], clauses: [] },
  moduleFiles: ["{path}.rl"],
  importCandidates: (module, from, root) => {
    const path = module.split(".").join("/");
    const top = root.split("/").at(-1) + "/";
    return path.startsWith(top) ? [path, path.slice(top.length)] : [path];
  },
  refusalAssertion: "\\\\bassert_aborts\\\\(",
  topic: "# lang/rill: a made-up language that refuses by values and aborts",
};
`;

const STORE = `def find(store, key):
    # pal-intent: missing_key_refused A key the store does not hold is refused.
    if key not in store:
        return Err("not found")
    return Ok(store[key])


def boot(config):
    if config is None:
        panic("no config")
    return config


def total(items):
    return sum(items)
`;

function project(t: TestContext): string {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal"\npath = "app"\nlanguages = ["rill"]\ntests = ["tests/**/*.rl"]\n',
    "app/store.rl": STORE,
    "pal/store.pal": "routine find(store, key)\n  !! [missing_key_refused] A key the store does not hold is refused.\n",
    "tests/test_store.rl": "from app.store import boot\n\n\ndef test_boot_needs_config():\n    assert_aborts(boot(None))\n",
  });
  const folder = join(root, ".pal/plugins/lang/rill");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), `${JSON.stringify({ name: "rill-local", version: "0.1.0", type: "module", exports: "./index.js", pal: { plugin: 1, kind: "lang", id: "rill", contract: LANG_CONTRACT, languages: ["rill"] } })}\n`);
  writeFileSync(join(folder, "index.js"), PLUGIN);
  return root;
}

/** The project's plugin store home for this test, set for the commands it runs. */
function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pal-home-"));
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = dir;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("a made-up language that refuses only by returned values and aborts passes conformance refusals/kinds", async (t) => {
  const root = project(t);
  const spec = (await import(pathToFileURL(join(root, ".pal/plugins/lang/rill/index.js")).href)).default as AdapterSpec;
  const adapter = await adapterFromSpec(spec, host);
  assert.ok(adapter.features.includes("refusals"));
  const sources = join(root, "conformance");
  mkdirSync(join(sources, "refusals"), { recursive: true });
  writeFileSync(join(sources, "refusals/kinds.rl"), `def find(items, key):\n    if key not in items:\n        return Err("not found")\n    return Ok(items[key])\n\n\ndef boot(config):\n    if config is None:\n        panic("no config")\n    return config\n\n\ndef total(items):\n    return Ok(sum(items))\n`);
  conformanceCase(adapter, FIXTURES.find((one) => one.id === "refusals/kinds")!, { sources, extension: ".rl" });
  // No raise in the language: the raise case finds none, so a plugin that only refuses this way does not pass it.
  writeFileSync(join(sources, "refusals/raise.rl"), "def withdraw(account, amount):\n    return Err(\"insufficient funds\")\n\n\ndef balance(account):\n    return account\n");
  assert.throws(() => conformanceCase(adapter, FIXTURES.find((one) => one.id === "refusals/raise")!, { sources, extension: ".rl" }), /refusals in withdraw/);
  await assert.rejects(adapterFromSpec({ ...spec, queries: "((return_statement) @refusal (#set! refusal.kind \"error\"))" }, host)
    .then((one) => one.scan("x.rl", new TextEncoder().encode("def f():\n    return 1\n"), false)), /refusal\.kind "error" is no refusal kind; the kinds are raise, value, abort, response/);
});

test("its refusals are listed, covered by the coverage view, and hinted where no intent is marked", async (t) => {
  const root = project(t);
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "rill", { home: store })).exitCode, 0);

  const json = run(root, "survey", "--json");
  assert.equal(json.code, 0, json.stderr);
  const file = (json.json as Json).sources[0].files.find((one: Json) => one.file === "app/store.rl");
  assert.deepEqual(file.raises.map((one: Json) => [one.line, one.in, one.text, one.rule ?? null, one.tests_with_class ?? []]), [
    [4, "find", "return Err(\"not found\")", "missing_key_refused", []],
    [10, "boot", "panic(\"no config\")", null, ["tests/test_store.rl"]],
  ]);
  assert.deepEqual(file.refusals, [
    { line: 4, text: "return Err(\"not found\")", in: "find", kind: "value" },
    { line: 10, text: "panic(\"no config\")", in: "boot", kind: "abort" },
  ], "the same places with their kind");

  // Two kinds in the source: each row says its kind; the code's own statement stays as written.
  const lens = run(root, "survey", "--section", "refusals");
  assert.equal(lens.code, 0, lens.stderr);
  assert.match(lens.stdout, /\nREFUSALS {2}2\n/);
  assert.match(lens.stdout, /app\/store\.rl:4 {2}in find · returns an error value · intent \[missing_key_refused\]\n {6}return Err\("not found"\)\n/);
  assert.match(lens.stdout, /app\/store\.rl:10 {2}in boot · aborts · no intent\n {6}panic\("no config"\)\n {6}tests holding it: tests\/test_store\.rl \(that it refuses, not its message\)\n/);
  assert.match(lens.stdout, /\n {9}\(that it refuses, not its message\): a test that only asserts the code refused here\n/, "the key says it");
  assert.equal(run(root, "survey", "--section", "raises").stdout, lens.stdout, "raises, the lens's older name, opens the same lens");

  const coverage = run(root, "survey", "--view", "coverage");
  assert.equal(coverage.code, 0, coverage.stderr);
  assert.match(coverage.stdout, /1 of 2 refusals have an intent governing them/);

  const context = run(root, "context", "app/store.rl");
  assert.equal(context.code, 0, context.stderr);
  assert.match(context.stdout, /REFUSES 1 place here no intent's marker governs/);
  assert.match(context.stdout, /app\/store\.rl:10 {2}panic\("no config"\) {3}\(aborts\)/);
  assert.doesNotMatch(context.stdout, /app\/store\.rl:4 +return Err/);

  const flow = run(root, "survey", "--view", "flow", "app/store.rl::boot");
  assert.equal(flow.code, 0, flow.stderr);
  assert.match(flow.stdout, /refuses here, no intent marked: panic\("no config"\) at app\/store\.rl:10 · aborts\n/);
  const files = run(root, "survey", "--section", "files");
  assert.match(files.stdout, /\n {6}refusals +4 {2}find · returns an error value {2}return Err\("not found"\)\n +10 {2}boot · aborts +panic\("no config"\)\n/);
  assert.deepEqual((json.json as Json).sources[0].refusal_kinds, ["value", "abort"]);
});
