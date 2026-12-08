import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BACKEND, WEB, repository, toml, write } from "../repository.js";
import { STRUCTURE } from "../structure-fixture.js";
import { run } from "./run.js";

type Json = Record<string, any>;

test("an analyzer's callers need the source to name it and the program it runs to be approved, and stay apart from PAL refs", (t) => {
  const source = { ...BACKEND, tests: ["backend/tests/*.py"] };
  const config = toml(source, WEB);
  const selected = toml({ ...source, analyzers: ["pyright"] }, WEB);
  const code = "@decorate\ndef target():\n    return 1\n";
  const root = repository(t, {
    "pal.toml": config,
    "pal/backend/_map.pal": "",
    "pal/web/_map.pal": "",
    "backend/app/service.py": code,
    "backend/app/users.py": "from service import target\ntarget()\n",
    "backend/tests/test_service.py": "from service import target\ndef test_value():\n    assert target() == 1\n",
    "frontend/src/ui.ts": "export function target() {}\n",
    "server.mjs": `
      import assert from "node:assert/strict";
      import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
      import { pathToFileURL } from "node:url";
      import { createProtocolConnection, StreamMessageReader, StreamMessageWriter } from ${JSON.stringify(import.meta.resolve("vscode-languageserver-protocol/node"))};
      mkdirSync(".pal", { recursive: true });
      writeFileSync(".pal/provider-started", "yes");
      const mode = readFileSync(".mode", "utf8").trim();
      if (mode === "exit") process.exit(1);
      const server = createProtocolConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
      const pos = (line, character) => ({ line, character });
      const range = (line, character) => ({ start: pos(line, character), end: pos(line, character + 6) });
      server.onRequest("initialize", () => ({ capabilities: { referencesProvider: true, positionEncoding: "utf-16" } }));
      server.onRequest("textDocument/documentSymbol", () => [{ name: "target", kind: 12,
        range: { start: pos(0,0), end: pos(2,12) }, selectionRange: range(1, 4) }]);
      server.onRequest("textDocument/references", ({ position }) => {
        assert.deepEqual(position, pos(1,4));
        if (mode === "empty") return [];
        if (mode === "invalid") return { broken: true };
        if (mode === "changed") appendFileSync("backend/app/service.py", "\\n");
        const location = (file, line, col) => ({ uri: pathToFileURL(file).href, range: range(line,col) });
        return [location("backend/tests/test_service.py", 2, 11), location("frontend/src/ui.ts", 0, 16),
          location("backend/app/users.py", 1, 0), location("backend/app/users.py", 1, 0)];
      });
      server.onRequest("shutdown", () => null);
      server.onNotification("exit", () => process.exit(0));
      server.listen();
    `,
  });
  const home = repository(t, {});
  const oldHome = process.env["PAL_HOME"];
  const oldPath = process.env["PATH"];
  process.env["PAL_HOME"] = home;
  process.env["PATH"] = dirname(process.execPath);
  t.after(() => {
    if (oldHome === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = oldHome;
    process.env["PATH"] = oldPath;
  });
  /** The project's own Pyright: a script in one of the places the analyzer looks. */
  const install = (dir: string) => {
    mkdirSync(join(root, dir), { recursive: true });
    const file = join(root, dir, "pyright-langserver");
    writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, "server.mjs"))}\n`);
    chmodSync(file, 0o755);
  };
  const mode = (value: string) => writeFileSync(join(root, ".mode"), value);
  const symbol = "@backend/service::target";
  const refs = (...args: string[]) => {
    const result = run(root, "refs", ...args, "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as Json;
  };
  const trust = () => run(root, "plugin", "trust", "analyzer", "pyright");
  mode("success");
  const initial = refs(symbol);
  assert.equal(initial.analyzer, undefined);
  assert.match(trust().stderr, /finds no program to run in this project/);
  install("node_modules/.bin");
  write(root, { "pal.toml": selected });
  const missing = refs(symbol);
  assert.match(missing.analyzer.reason, /^Approve the program it runs, .*node_modules\/\.bin\/pyright-langserver --stdio, with pal-cli plugin trust analyzer pyright\.$/);
  assert.deepEqual(missing.up, initial.up);
  assert.match(run(root, "plugin", "show", "analyzer", "pyright").stdout, /Would run: .*pyright-langserver --stdio \(found in node_modules\/\.bin\/pyright-langserver\)/);
  const trusted = trust();
  assert.equal(trusted.code, 0, trusted.stderr);
  assert.match(trusted.stdout, /It runs: .*pyright-langserver --stdio \(found in node_modules\/\.bin\/pyright-langserver\)/);
  assert.equal(refs(symbol, "--up", "0").analyzer, undefined);
  assert.equal(refs("h", symbol, "--up").analyzer, undefined);
  assert.equal(run(root, "verify", "--design").code, 0);
  assert.equal(existsSync(join(root, ".pal/provider-started")), false);
  const other = repository(t, { "pal.toml": toml({ ...source, analyzers: ["pyright"] }), "pal/backend/_map.pal": "", "backend/app/service.py": code });
  assert.match(run(other, "refs", symbol).stdout, /unavailable · The pyright program is not installed for this project/);

  const valid = refs(symbol, "--up", "1");
  assert.deepEqual(valid.analyzer, { analyzer: "pyright", outcome: "ok", total: 2, sites: [{ file: "@backend/users.py", line: 2, col: 1 }] });
  assert.match(run(root, "refs", symbol, "--up", "1").stdout, /UP \(analyzer pyright, advisory\)\n  \S*users\.py:2:1/);
  const full = refs(symbol);
  assert.deepEqual(full.up, initial.up);
  assert.deepEqual(full.analyzer.sites.find(({ file }: Json) => file === "backend/tests/test_service.py"),
    { file: "backend/tests/test_service.py", line: 3, col: 12 });
  for (const [kind, expected] of [["empty", "ok"], ["invalid", "unavailable"], ["changed", "unavailable"]] as const) {
    mode(kind);
    const evidence = refs(symbol).analyzer;
    assert.equal(evidence.outcome, expected, JSON.stringify(evidence));
    if (kind === "empty") assert.equal(evidence.total, 0);
    if (kind === "invalid") assert.match(evidence.reason, /invalid response/);
    if (kind === "changed") assert.match(evidence.reason, /changed during the query/);
  }
  // Another program than the approved one is not run until it is approved.
  mode("success");
  install(".venv/bin");
  assert.match(refs(symbol).analyzer.reason, /It would now run .*\.venv\/bin\/pyright-langserver --stdio, not the approved .*node_modules.*: review it, then pal-cli plugin trust analyzer pyright\./);
  assert.equal(trust().code, 0);
  assert.equal(refs(symbol).analyzer.outcome, "ok");
  write(root, { "pal.toml": selected.replace('"pyright"', '"unsupported"') });
  assert.match(run(root, "refs", symbol).stderr, /No analyzer plugin `unsupported`/);
});

test("refs follows aliases and cycles, reports exact caps and stays inside the source", (t) => {
  const root = repository(t, {
    "pal.toml": toml(BACKEND, WEB),
    "backend/app/service.py": "def target():\n    return leaf()\n\ndef leaf():\n    return target()\n",
    "backend/app/users.py": "from service import target as aliased\n\ndef caller():\n    aliased(); aliased()\n\ndef outer():\n    caller()\n",
    "frontend/src/other.ts": "export function target() {}\nexport function elsewhere() { target(); }\n",
    "pal/backend/service.pal": "routine target(value: str)\n...\n",
    "pal/web/_map.pal": "...\n",
  });
  const symbol = "@backend/service::target";
  const query = (...args: string[]): Json => {
    const result = run(root, "refs", ...args, "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as Json;
  };
  const vertical = query(symbol, "--up", "1", "--down", "0");
  assert.equal(vertical.up.total, 2);
  assert.equal(vertical.up.truncated, 1);
  assert.equal(vertical.down, undefined);
  const caller = vertical.up.files[0].symbols[0];
  assert.equal(caller.id, "@backend/users::caller");
  assert.deepEqual(caller.sites.map(({ line, kind, match }: Json) => [line, kind, match]), [[4, "call", "certain"], [4, "call", "certain"]]);
  assert.notEqual(caller.sites[0].col, caller.sites[1].col);
  assert.deepEqual(query("@backend/service.pal::target", "--up", "1", "--down", "0"), vertical);

  const walk = query("h", symbol, "--up");
  assert.equal(walk.total, 3);
  assert.deepEqual(walk.levels.map(({ files }: Json) => files.flatMap(({ symbols }: Json) => symbols.map(({ id }: Json) => id))), [
    ["@backend/users::caller", "@backend/service::leaf"], ["@backend/users::outer"],
  ]);
  const counts = query("h", symbol, "--up", "--limit", "0");
  assert.deepEqual([counts.total, counts.truncated, counts.levels], [3, 3, []]);
  assert.equal(query("h", symbol).total, 1);
  // A bare --up lists the callers one level (no longer an error).
  assert.equal(run(root, "internal", "refs", symbol, "--up").code, 0);
  for (const args of [[symbol, "--up", "31"], ["h", symbol, "--up", "2"], ["h", symbol, "--up", "--down"], [symbol, "--limit", "1"]]) {
    assert.equal(run(root, "refs", ...args).code, 2, args.join(" "));
  }

  const ctx = run(root, "context", symbol, "--json").json as Json;
  assert.equal(ctx.refs.up.total, 2);
  const summary = run(root, "status", "--json").json as Json;
  const details = run(root, "status", "--details", "--json").json as Json;
  assert.equal(details.snapshot, summary.snapshot);
  assert.equal(details.implement.find(({ kind }: Json) => kind === "signature_mismatch").refs.total, 2);
});

test("refs preserves mixed site certainty and accepts a symbol named h", (t) => {
  const root = repository(t, {
    "pal.toml": toml(WEB),
    "pal/web/_map.pal": "...\n",
    "frontend/src/main.ts": [
      "export class A { save() {} }",
      "export class B { save() {} }",
      "export function h(typed: A, unknown) {",
      "  typed.save();",
      "  unknown.save();",
      "}",
    ].join("\n"),
  });
  const result = run(root, "refs", "h", "--json");
  assert.equal(result.code, 0, result.stderr);
  const view = result.json as Json;
  assert.equal(view.mode, "v");
  assert.equal(view.down.total, 2);
  const [a, b] = view.down.files[0].symbols;
  assert.deepEqual(a.sites.map(({ match }: Json) => match), ["certain", "name"]);
  assert.deepEqual(b.sites.map(({ match }: Json) => match), ["name"]);
  // Labelled by its certain site, as the heading counts it (one certain call makes it a certain user); the text says the rest.
  assert.equal(a.match, "certain");
  assert.equal(b.match, "name");
  assert.match(run(root, "refs", "h").stdout, /main\.ts::A\.save · certain \(1 of its 2 sites name-only\) · /);
});

test("refs groups anonymous test callbacks and Vue event bindings without changing script calls", (t) => {
  const source = { ...WEB, language: "javascript", tests: ["frontend/src/*.test.js"] };
  const component = [
    '<script setup>',
    'import { shareTask as imported } from "./share.js";',
    'function shareTodo(todo) { imported(todo); }',
    '</script>',
    '<template>',
    '  <button @click="shareTodo(todo)" />',
    '  <form v-on:submit.prevent="  shareTodo" />',
    '  <button @change="imported(todo)" />',
    '  <div v-for="({ shareTodo }, i) in rows"><button @click="shareTodo()" /></div>',
    '  <template #default="{ shareTodo }"><button @click="shareTodo()" /></template>',
    '  <button @click="shareTodo(); imported(todo)" />',
    '  <button @[event]="shareTodo" />',
    '  {{ shareTodo(todo) }}',
    '</template>',
  ].join("\r\n");
  const root = repository(t, {
    "pal.toml": toml(source),
    "pal/web/_map.pal": "...\n",
    "frontend/src/App.vue": component,
    "frontend/src/share.js": "export function shareTask(todo) { return todo; }\n",
    "frontend/src/vitest.test.js": 'import {test, describe} from "vitest"; import {shareTask} from "./share.js"; describe("group", () => test("vitest case", () => shareTask("d")));',
    "frontend/src/jest.test.js": 'import {shareTask} from "./share.js"; it("jest case", () => shareTask("e"));',
    "frontend/src/share.test.js": [
      'import test from "node:test";',
      'import { shareTask } from "./share.js";',
      'shareTask("outside");',
      'test("first case", () => { shareTask("a"); });',
      'test("second case", async () => {',
      '  shareTask("b");',
      '  shareTask("c");',
      '});',
    ].join("\n"),
  });
  const refs = (...args: string[]): Json => {
    const result = run(root, "refs", ...args, "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as Json;
  };
  const share = refs("shareTask", "--up", "10", "--down", "0");
  assert.equal(share.up.total, 7);
  const tests = share.up.files.find(({ file }: Json) => file.endsWith("share.test.js"));
  assert.equal(tests.count, 3);
  assert.deepEqual(tests.symbols.map(({ origin, lines }: Json) => [origin.kind, origin.label, lines]), [
    ["test", "first case", [4]], ["test", "second case", [6, 7]],
  ]);
  for (const [file, title] of [["vitest.test.js", "group > vitest case"], ["jest.test.js", "jest case"]] as const) {
    const origin = share.up.files.find((group: Json) => group.file.endsWith(file)).symbols[0].origin;
    assert.equal(origin.label, title);
  }
  const todo = refs("@web/App.vue::shareTodo");
  const incoming = todo.up.files[0].symbols;
  assert.equal(todo.up.total, 5);
  assert.deepEqual(incoming.map(({ origin, sites }: Json) => [origin.label, sites[0].kind, sites[0].line, sites[0].col]), [
    ["@click", "event", 6, component.split("\r\n")[5]!.indexOf("shareTodo") + 1],
    ["v-on:submit.prevent", "event", 7, component.split("\r\n")[6]!.indexOf("shareTodo") + 1],
    ["@click", "event", 11, component.split("\r\n")[10]!.indexOf("shareTodo") + 1],
    ["@[event]", "event", 12, component.split("\r\n")[11]!.indexOf("shareTodo") + 1],
    ["interpolation", "binding", 13, component.split("\r\n")[12]!.indexOf("shareTodo") + 1],
  ]);
  assert.equal(todo.down.total, 1);
  assert.equal(share.up.files.find(({ file }: Json) => file.endsWith("App.vue")).symbols.some(({ origin }: Json) => origin?.kind === "event"), true);
  const calls = run(root, "calls", "@web/App.vue::shareTodo", "--json").json as Json;
  assert.equal(calls.sites.length, 1);
  assert.equal(calls.sites[0].line, 3);
  const horizontal = refs("h", "shareTask", "--up");
  assert.deepEqual(horizontal.levels.map(({ level }: Json) => level), [1, 2]);
  assert.equal(horizontal.total, 12);
});

test("refs finds React tags across named and default imports and reports handler bindings separately", (t) => {
  const root = repository(t, {
    "pal.toml": toml(WEB),
    "pal/web/_map.pal": "...\n",
    "frontend/src/widgets.tsx": "export default function Button() { return <button />; }\n",
    "frontend/src/actions.ts": "export function save() {}\n",
    "frontend/src/App.jsx": `import Button from "./widgets";
import { save as submit } from "./actions";
export function App() {
  return <Button onClick={submit} />;
}
`,
  });
  for (const [target, col, kind] of [["widgets::Button", 11, "binding"], ["actions::save", 27, "event"]]) {
    const result = run(root, "refs", `@web/${target}`, "--json");
    assert.equal(result.code, 0, result.stderr);
    const site = (result.json as Json).up.files[0].symbols[0].sites[0];
    assert.deepEqual(site, { file: "@web/App.jsx", line: 4, col, kind, match: "certain" });
  }
});

test("refs reads the current Angular templateUrl and reports exact HTML sites without scanning HTML as source", (t) => {
  const root = repository(t, {
    "pal.toml": toml(WEB),
    "pal/web/_map.pal": "...\n",
    "frontend/src/card.ts": `import * as ng from "@angular/core";
@ng.Component({ templateUrl: "./card.html" })
export class Card {
  save() {}
  archive() {}
}
`,
    "frontend/src/card.html": '<button (click)="save()">Save</button>\n',
    "frontend/src/linked.ts": `import { Component } from "@angular/core";
@Component({ templateUrl: "./linked.html" })
export class Linked {
  save() {}
}
`,
    "frontend/outside.html": '<button (click)="save()">Outside</button>\n',
    "frontend/src/fake.ts": `import { Component } from "./fake-core";
@Component({ templateUrl: "./card.html" })
export class Fake {
  save() {}
}
`,
  });
  symlinkSync("../outside.html", join(root, "frontend/src/linked.html"));
  const up = (id: string) => {
    const result = run(root, "refs", `@web/${id}`, "--json");
    assert.equal(result.code, 0, result.stderr);
    return (result.json as Json).up;
  };
  assert.deepEqual(up("card::Card.save").files[0].symbols[0].sites, [
    { file: "@web/card.html", line: 1, col: 18, kind: "event", match: "certain" },
  ]);
  assert.equal(up("fake::Fake.save").total, 0);
  assert.equal(up("linked::Linked.save").total, 0);
  writeFileSync(join(root, "frontend/src/card.html"), '\n<button (click)="archive()">Archive</button>\n');
  assert.equal(up("card::Card.save").total, 0);
  assert.deepEqual(up("card::Card.archive").files[0].symbols[0].sites, [
    { file: "@web/card.html", line: 2, col: 18, kind: "event", match: "certain" },
  ]);
});

test("refs --code and --tests list one side and count the other; --up all lists every one; the cap's error names all", (t) => {
  const root = repository(t, STRUCTURE);
  const code = run(root, "refs", "app/service.py::keep", "--up", "all", "--code");
  assert.equal(code.code, 0, code.stderr);
  assert.match(code.raw, /^refs: app\/service\.py::keep --up all --code\n/, "the title names the flags as typed");
  assert.match(code.raw, /\nUP \(1 of 1 user in code · 2 in tests not shown\)\n {2}app\/service\.py \(1 user, 1 site\)\n/);
  assert.doesNotMatch(code.raw, /tests\/test_service\.py::/);
  const tests = run(root, "refs", "app/service.py::keep", "--up", "all", "--tests");
  assert.match(tests.raw, /\nUP \(2 of 2 users in tests · 1 in code not shown\)\n/);
  assert.match(tests.raw, /tests\/test_service\.py::test_keep_returns_item · certain/);
  assert.equal((run(root, "refs", "app/service.py::keep", "--up", "all", "--code", "--json").json as Json).up.not_shown, 2);
  // A cut list names the command that lists every one, and that command runs (G27).
  const cut = run(root, "refs", "app/service.py::keep", "--up", "1");
  assert.match(cut.raw, /\nUP \(1 of 3 users\) · 2 omitted\n {2}List \(all of them\): pal-cli refs app\/service\.py::keep --up all\n/);
  assert.match(run(root, "refs", "app/service.py::keep", "--up", "all").raw, /\nUP \(3 of 3 users\)\n/);
  // Numbers keep their range; the error names all.
  const over = run(root, "refs", "app/service.py::keep", "--up", "31");
  assert.equal(over.code, 2);
  assert.match(over.rawErr, /--up: expected a whole number from 0 to 30, or all\./);
  const both = run(root, "refs", "app/service.py::keep", "--code", "--tests");
  assert.equal(both.code, 2);
  assert.match(both.rawErr, /--code and --tests each leave the other out/);
  // Horizontal: the walk goes through code only, up to the route that reaches it.
  const walk = run(root, "refs", "h", "app/service.py::keep", "--up", "--code");
  assert.match(walk.raw, /\nUP, horizontal \(3 of 3 symbols in code\)\n/);
  assert.match(walk.raw, /Level 3\n {2}app\/routes\.py \(1 symbol, 1 site\)\n {4}framework fastapi route POST \/items · certain · app\/routes\.py:8:1\n/);
  // Nothing found says what was looked for, never "0 of 0".
  const none = run(root, "refs", "app/store.py::Store.load", "--up", "--code");
  assert.match(none.raw, /\nUP \(no users found in code: no call, passed name or entry names it · 1 in tests not shown\)\n/);
  assert.doesNotMatch(none.raw, /0 of 0/);
});

test("refs on a class takes it whole: the users of its name and the certain users of its methods, what its methods use; typed uses are named, listed with --typed", (t) => {
  const root = repository(t, STRUCTURE);
  const whole = run(root, "refs", "app/store.py::Store");
  assert.equal(whole.code, 0, whole.stderr);
  // keep calls a method on what open_store returns; open_store builds one; the test builds one and calls load.
  assert.match(whole.raw, /\nUP, the class and its methods \(3 of 3 users · 2 typed uses: --typed\)\n/);
  for (const user of ["app/service.py::keep · certain · app/service.py:5:5", "app/store.py::open_store · certain · app/store.py:17:12",
    "tests/test_service.py::test_store_load · certain · tests/test_service.py:15:12"]) assert.ok(whole.raw.includes(user), user);
  // DOWN through its methods, never "0 direct dependencies"; the class's own members are neither users nor dependencies.
  assert.match(whole.raw, /\nDOWN, through its methods \(1 of 1 dependency\)\n {2}app\/store\.py \(1 dependency, 1 site\)\n {4}app\/store\.py::audit · certain · app\/store\.py:6:16\n/);
  assert.doesNotMatch(whole.raw, /Store\.save · certain|Store\.__init__ ·/);
  // JSON keeps the class name's own sides under up and down, and adds the whole class's.
  const shown = run(root, "refs", "app/store.py::Store", "--json").json as Json;
  assert.equal(shown.up.total, 2, "the class name itself: open_store and the test");
  assert.equal(shown.class_up.total, 3);
  assert.equal(shown.down.total, 0);
  assert.equal(shown.class_down.total, 1);
  // --typed lists the annotations, kind typed; alone, only those.
  const typed = run(root, "refs", "app/store.py::Store", "--typed");
  assert.match(typed.raw, /^refs: app\/store\.py::Store --typed\n/);
  assert.doesNotMatch(typed.raw, /\nUP|\nDOWN/);
  assert.match(typed.raw, /\nTYPED USES \(2 places name it as a type, in 2 files\)\n {2}app\/service\.py \(1 place\)\n {4}app\/service\.py::describe · typed · app\/service\.py:10:21\n {2}app\/store\.py \(1 place\)\n {4}app\/store\.py::open_store · typed · app\/store\.py:16:21\n/);
  assert.equal((run(root, "refs", "app/store.py::Store", "--typed", "--json").json as Json).typed.total, 2);
  // With --code and --typed: the users in code, the tests counted, the typed uses listed (not counted as users).
  assert.match(run(root, "refs", "app/store.py::Store", "--up", "all", "--code", "--typed").raw, /\nUP, the class and its methods \(2 of 2 users in code · 1 in tests not shown\)\n/);
});

test("a call on a call's result is two calls: the inner function gains its user, the method is certain through the written return type", (t) => {
  const root = repository(t, STRUCTURE);
  // open_store().save(item): open_store is called, and save is Store.save, as `-> Store` says.
  assert.match(run(root, "refs", "app/store.py::open_store", "--up").raw, /\nUP \(1 of 1 user\)\n {2}app\/service\.py \(1 user, 1 site\)\n {4}app\/service\.py::keep · certain · app\/service\.py:5:5\n/);
  assert.match(run(root, "refs", "app/store.py::Store.save", "--up").raw, /\nUP \(1 of 1 user\)\n {2}app\/service\.py \(1 user, 1 site\)\n {4}app\/service\.py::keep · certain · app\/service\.py:5:5\n/);
  const calls = run(root, "calls", "app/service.py::keep", "--json").json as Json;
  assert.deepEqual(calls.sites.map(({ text, match, target }: Json) => [text, match, target?.id]), [["open_store()", "certain", "@app/store::open_store"], ["open_store().save(item)", "certain", "@app/store::Store.save"]]);
  // A function with no written return type (or an async one): the method is a name-only match, as before.
  write(root, { "app/store.py": STRUCTURE["app/store.py"]!.replace("def open_store() -> Store:", "def open_store():") });
  assert.match(run(root, "refs", "app/store.py::Store.save", "--up").raw, /\nUP \(1 of 1 user · 0 certain, 1 name-only\)\n/);
  assert.match(run(root, "refs", "app/store.py::open_store", "--up").raw, /\nUP \(1 of 1 user\)\n/, "the inner call stays its own site");
});

// Plan 056/006 section 4: a call of a class reaches its constructor; --certain; a class's walk certain only; long
// site lists shown in part; --limit all; a name bound to a call holds what the call returns.
const many = Array.from({ length: 7 }, () => "    audit(key)\n").join("");
const CTORS: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/sink.py": "class Sink:\n    def write_line(self, text):\n        return text\n",
  "app/repo.py": "class Base:\n    def __init__(self):\n        self.ready = True\n\n\nclass Repo(Base):\n    def __init__(self, name):\n        super().__init__()\n        self.name = name\n\n" +
    "    def find(self, key):\n        return audit(key)\n\n    def report(self, sink):\n        return sink.write_line(self.name)\n\n\nclass Other(Base):\n    def __init__(self):\n        super().__init__()\n\n\n" +
    "def audit(key):\n    return key\n\n\ndef make_repo() -> Repo:\n    return Repo(\"main\")\n",
  "app/use.py": "from app.repo import Repo, audit, make_repo\n\n\ndef build():\n    return Repo(\"a\")\n\n\ndef bound(key):\n    repo = make_repo()\n    return repo.find(key)\n\n\n" +
    `def loose(thing):\n    return thing.find(1)\n\n\ndef many(key):\n${many}    return key\n`,
  "tests/__init__.py": "",
  "tests/test_repo.py": "from app.repo import Repo\n\n\ndef test_build():\n    assert Repo(\"t\").name == \"t\"\n",
};

test("a call of a class is a call of its constructor: refs, context's CALLERS and TESTS count it certain; no name-only call names a constructor", (t) => {
  const root = repository(t, CTORS);
  const up = run(root, "refs", "app/repo.py::Repo.__init__", "--up", "all");
  assert.equal(up.code, 0, up.stderr);
  assert.match(up.raw, /\nUP \(3 of 3 users\)\n/, up.raw);
  for (const user of ["app/use.py::build · certain", "app/repo.py::make_repo · certain", "tests/test_repo.py::test_build · certain"]) assert.ok(up.raw.includes(user), user);
  // super().__init__() names every constructor by name: none of them is a user of another.
  assert.doesNotMatch(up.raw, /· name-only/);
  assert.match(run(root, "refs", "app/repo.py::Base.__init__", "--up").raw, /\nUP \(no users found: no call, passed name or entry names it\)\n/);
  const context = run(root, "context", "app/repo.py::Repo.__init__").raw;
  assert.match(context, /\nCALLERS 3 users: 2 in code \(2 files\), 1 in tests \(1 file\)\n/, context);
  assert.match(context, /\nTESTS {3}1 test function calls it directly\n {10}tests\/test_repo\.py:4 {2}test_build\n/, context);
});

test("refs --certain lists and walks certain links only and counts the name-only ones; a name bound to a call holds what it returns", (t) => {
  const root = repository(t, CTORS);
  // repo = make_repo(); repo.find(key): make_repo is written `-> Repo`, so find is Repo.find, certain.
  const all = run(root, "refs", "app/repo.py::Repo.find", "--up").raw;
  assert.match(all, /\nUP \(2 of 2 users · 1 certain, 1 name-only\)\n/, all);
  assert.match(all, /app\/use\.py::bound · certain/);
  const certain = run(root, "refs", "app/repo.py::Repo.find", "--up", "--certain");
  assert.match(certain.raw, /^refs: app\/repo\.py::Repo\.find --up 30 --down 0 --certain\n/);
  assert.match(certain.raw, /\nUP \(1 of 1 user · 1 name-only not shown\)\n {2}List \(with the name-only ones\): pal-cli refs app\/repo\.py::Repo\.find --up 30 --down 0\n/, certain.raw);
  assert.doesNotMatch(certain.raw, /loose/);
  assert.equal((run(root, "refs", "app/repo.py::Repo.find", "--up", "--certain", "--json").json as Json).up.name_only_hidden, 1);
  // A class's horizontal walk is certain only: said, counted, and the command that walks the name-only ones too.
  const walk = run(root, "refs", "h", "app/repo.py::Repo", "--down").raw;
  assert.match(walk, /\n {2}\(the walk follows certain links only, as the class's counts do: 1 name-only match left out\)\n {2}List \(with the name-only matches\): pal-cli refs h app\/repo\.py::Repo --with-name-only\n/, walk);
  assert.doesNotMatch(walk, /write_line/);
  assert.match(run(root, "refs", "h", "app/repo.py::Repo", "--with-name-only").raw, /app\/sink\.py::Sink\.write_line · name-only/);
});

test("a row with more than 6 sites shows 3 and how many more, with one step that prints every site; --limit all in a horizontal walk", (t) => {
  const root = repository(t, CTORS);
  const cut = run(root, "refs", "app/repo.py::audit", "--up");
  assert.match(cut.raw, /app\/use\.py::many · certain · app\/use\.py:18:5, app\/use\.py:19:5, app\/use\.py:20:5, … 4 more\n? *sites\n/, cut.raw);
  assert.match(cut.raw, /\n {2}List \(every site\): pal-cli refs app\/repo\.py::audit --up 30 --down 0 --details\n/, cut.raw);
  const every = run(root, "refs", "app/repo.py::audit", "--up", "--details").raw;
  assert.match(every, /app\/use\.py:24:5/);
  assert.doesNotMatch(every, /more sites|List \(every site\)/);
  // JSON keeps every site.
  const json = run(root, "refs", "app/repo.py::audit", "--up", "--json").json as Json;
  assert.equal(json.up.files.flatMap((file: Json) => file.symbols).find((symbol: Json) => symbol.id.endsWith("::many")).sites.length, 7);
  // A walk cut by its limit names the walk with no limit, which cuts nothing and names no step of its own.
  const one = run(root, "refs", "h", "app/repo.py::audit", "--up", "--limit", "1").raw;
  assert.match(one, /\n {2}List \(all of them\): pal-cli refs h app\/repo\.py::audit --up --limit all\n/, one);
  const whole = run(root, "refs", "h", "app/repo.py::audit", "--up", "--limit", "all");
  assert.equal(whole.code, 0, whole.stderr);
  assert.match(whole.raw, /^refs: h app\/repo\.py::audit --up --limit all\n/);
  assert.doesNotMatch(whole.raw, /List \(all of them\)/);
  assert.match(run(root, "refs", "h", "app/repo.py::audit", "--limit", "101").rawErr, /--limit: expected a whole number from 0 to 100, or all\./);
});

