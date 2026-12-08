import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FOCUSED } from "../focused-fixture.js";
import { STRUCTURE } from "../structure-fixture.js";
import { CYCLE_FILES } from "../cycle-fixture.js";
import { repository, toml, write } from "../repository.js";
import { run as runCli } from "./run.js";

// Round 5 of the output rules (docs workflow/reading): a printed step runs as printed (G27), a place is always
// path:line (G28), a case waiting under agreed words is counted apart from intents (G30), and the context topic
// names every section label context can print (G32).

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The commands an output prints as steps: `pal-cli …` to the end of a line, after a label or alone under one. */
function printedSteps(text: string): string[] {
  return [...new Set(text.split("\n").flatMap((line) => {
    const found = /(?:^|: |^\s+)(pal-cli(?: \S+)+)\s*$/.exec(line);
    return found ? [found[1]!] : [];
  }))];
}

/** A shell-like split of a printed command: words, and a single-quoted word as one. */
function words(command: string): string[] {
  return [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);
}

const routes = [
  "from fastapi import APIRouter, Depends",
  "",
  "from app.gates import require_owner",
  "",
  "router = APIRouter(prefix=\"/api/apps\")",
  "",
  "",
  "@router.get(\"/\")",
  "def list_apps(user=Depends(require_owner)):",
  "    return []",
  "",
].join("\n");
const routeFiles = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "app/__init__.py": "",
  "app/routes/__init__.py": "",
  "app/gates.py": "from fastapi import Depends, HTTPException\n\n\ndef current_user():\n    return None\n\n\n" +
    "def require_owner(user=Depends(current_user)):\n    # pal-intent: admin_gate Only a platform admin passes; anyone else gets 403.\n" +
    "    if not user or not user.get(\"admin\"):\n        raise HTTPException(status_code=403, detail=\"admins only\")\n    # /pal-intent: admin_gate\n    return user\n",
  "app/routes/apps.py": routes,
  "app/main.py": "from fastapi import FastAPI\n\nfrom app.routes import apps\n\napp = FastAPI()\napp.include_router(apps.router)\n",
  "pal/gates.pal": "routine require_owner(user)\n  !! [admin_gate] Only a platform admin passes; anyone else gets 403.\n",
};

test("G27: every step refs --up prints runs as printed, and a route entry's id is explained, not refused bare", (t) => {
  const root = repository(t, routeFiles);
  const up = run(root, "refs", "app/routes/apps.py::list_apps", "--up");
  assert.equal(up.code, 0, up.raw);
  assert.match(up.raw, /^refs: app\/routes\/apps\.py::list_apps --up 30 --down 0\n/);
  assert.match(up.raw, /framework fastapi route GET/);
  // The entry is not a symbol: no step asks for its callers.
  assert.doesNotMatch(up.raw, /pal-cli (?:internal )?refs \S*#entry:/);
  assert.match(up.raw, /The first caller is a framework entry point \(the framework calls it\): nothing in the code calls/);
  const steps = printedSteps(up.raw);
  assert.ok(steps.length >= 1, up.raw);
  for (const step of steps) {
    const ran = run(root, ...words(step));
    assert.notEqual(ran.code, 2, `${step}\n${ran.raw}`);
  }
  // The same for the gate's own callers, which the route runs first.
  const gate = run(root, "refs", "app/gates.py::require_owner", "--up");
  for (const step of printedSteps(gate.raw)) assert.notEqual(run(root, ...words(step)).code, 2, step);
  // The id refs lists for an entry, given back: what it is, and one labelled command.
  const entry = /(app\/routes\/apps\.py#entry:\d+:\d+)/.exec(JSON.stringify(JSON.parse(run(root, "--json", "refs", "app/routes/apps.py::list_apps", "--up").raw)))?.[1];
  assert.ok(entry, "the JSON names the entry's id");
  const asked = run(root, "refs", entry!, "--up");
  assert.equal(asked.code, 2);
  assert.match(asked.rawErr, /a framework entry point \(the framework calls it\), not a symbol/);
  assert.match(asked.rawErr, /Open \(its place\): pal-cli context app\/routes\/apps\.py:\d+/);
});

test("G27: an error with no step of its own ends in one labelled command", (t) => {
  const root = repository(t, routeFiles);
  for (const args of [["refs", "nosuchname"], ["internal", "refs", "nosuchname"], ["context", "app/gates.py::nosuch"], ["refs"], ["internal", "refs"], ["calls"], ["calls", "nosuchname"]]) {
    const result = run(root, ...args);
    assert.equal(result.code, 2, args.join(" "));
    assert.match(result.rawErr, /^\s*(?:Next|Then|Run|Wait|List|See|Open|How|More)(?: \([^)]*\))?: pal-cli /m, `${args.join(" ")}:\n${result.rawErr}`);
  }
  // A missing argument says in words what to give.
  assert.match(run(root, "internal", "refs").rawErr, /It needs the symbol to look up, written path::name/);
  for (const form of [["refs"], ["internal", "refs"]]) {
    assert.match(run(root, ...form).rawErr, /It needs the symbol to look up, written path::name[\s\S]*?\nMore \(its arguments and an example\): pal-cli refs --help\n$/, form.join(" "));
  }
});

test("G27: every step refs --down, calls and context print runs as printed, the older forms' steps too", (t) => {
  const root = repository(t, routeFiles);
  const outputs = [
    run(root, "refs", "app/routes/apps.py::list_apps", "--down"), run(root, "refs", "app/gates.py::require_owner"),
    run(root, "refs", "h", "app/gates.py::require_owner", "--up", "--limit", "3"), run(root, "calls", "app/gates.py::require_owner"),
    run(root, "internal", "refs", "app/gates.py::require_owner"), run(root, "internal", "calls", "app/gates.py::require_owner"),
    run(root, "context", "app/gates.py:10"), run(root, "context", "app/routes/apps.py:9"), run(root, "context", "app/main.py:5"),
  ];
  const steps = new Set<string>();
  for (const output of outputs) {
    assert.equal(output.code, 0, output.raw);
    // One spelling: whichever form was typed, every step names the top-level command.
    assert.doesNotMatch(output.raw, /pal-cli internal/);
    for (const step of printedSteps(output.raw)) steps.add(step);
  }
  assert.ok([...steps].some((step) => /^pal-cli calls /.test(step)), [...steps].join("\n"));
  // CALLERS lists the users itself; refs is named for the users and dependencies of each one listed.
  assert.ok([...steps].some((step) => /^pal-cli refs \S+/.test(step)), [...steps].join("\n"));
  assert.ok([...steps].some((step) => /^pal-cli survey /.test(step)), [...steps].join("\n"));
  for (const step of steps) {
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}\n${ran.raw}${ran.rawErr}`);
  }
  // G18: no refs output names the command that printed it as a step.
  for (const args of [["refs", "app/gates.py::require_owner"], ["refs", "app/gates.py::require_owner", "--up"], ["refs", "app/gates.py::require_owner", "--up", "all"],
    ["refs", "app/gates.py::require_owner", "--up", "1"], ["refs", "app/gates.py::require_owner", "--certain"], ["refs", "app/gates.py::require_owner", "--details"],
    ["refs", "h", "app/gates.py::require_owner", "--up"], ["refs", "h", "app/gates.py::require_owner", "--up", "--limit", "1"], ["refs", "h", "app/gates.py::require_owner", "--up", "--limit", "all"],
    ["refs", "app/routes/apps.py::list_apps", "--down"], ["refs", "app/routes/apps.py::list_apps", "--down", "all", "--code"]]) {
    const output = run(root, ...args);
    assert.equal(output.code, 0, output.raw);
    const self = `pal-cli ${output.raw.split("\n")[0]!.replace(/^refs: /, "refs ")}`;
    assert.ok(!printedSteps(output.raw).includes(self), `${self} names itself:\n${output.raw}`);
  }
});

test("G27: every step context's structure blocks (CALLS, CALLERS, ENTRIES, TESTS, TYPED USES) print runs as printed", (t) => {
  const root = repository(t, STRUCTURE);
  const steps = new Set<string>();
  for (const args of [["context", "app/service.py::keep"], ["context", "app/store.py::Store"], ["context", "app/store.py:6"], ["context", "app/service.py::describe"],
    ["context", "app/service.py::keep", "--brief"], ["context", "app/store.py::Store", "--details"], ["context", "app/routes.py:9"]]) {
    const output = run(root, ...args);
    assert.equal(output.code, 0, output.raw);
    for (const step of printedSteps(output.raw)) steps.add(step);
  }
  for (const wanted of [/^pal-cli calls app\/service\.py::keep$/, /^pal-cli refs \S+ --up all --(?:code|tests)$/, /^pal-cli refs app\/store\.py::Store --down all$/, /^pal-cli refs app\/store\.py::Store --typed$/]) {
    assert.ok([...steps].some((step) => wanted.test(step)), `${wanted}\n${[...steps].join("\n")}`);
  }
  for (const step of steps) {
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}\n${ran.raw}${ran.rawErr}`);
  }
});

test("G27: every step the focused views (flow, access, impact, coverage) and their pointers print runs as printed", (t) => {
  const root = repository(t, FOCUSED);
  runCli(root, "approve", ".");
  runCli(root, "approve", ".", "--record");
  const steps = new Set<string>();
  for (const args of [["survey", "--view", "flow", "app/routes.py:9"], ["survey", "--view", "flow", "app/routes.py:9", "--depth", "3"], ["survey", "--view", "flow", "app/store.py::save"],
    ["survey", "--view", "flow"], ["survey", "--view", "access"], ["survey", "--view", "access", "app/routes.py"], ["survey", "--view", "impact", "app/service.py::place_order"],
    ["survey", "--view", "impact", "app/store.py:2", "--tests"], ["survey", "--view", "impact", "changed"], ["survey", "--view", "impact"], ["survey", "--view", "coverage"],
    ["survey", "--view", "coverage", "app"], ["context", "app/store.py::save"], ["survey"]]) {
    const output = run(root, ...args);
    assert.equal(output.code, 0, `${args.join(" ")}\n${output.raw}${output.rawErr}`);
    for (const step of printedSteps(output.raw)) steps.add(step);
  }
  for (const wanted of [/^pal-cli survey --view flow app\/routes\.py:9 --depth 2$/, /^pal-cli survey --view impact changed$/, /^pal-cli survey app --section refusals$|^pal-cli survey app\S* --section refusals$/,
    /^pal-cli survey --view flow app\/routes\.py:9$/]) assert.ok([...steps].some((step) => wanted.test(step)), `${wanted}\n${[...steps].join("\n")}`);
  for (const step of steps) {
    if (/ --run\b/.test(step)) continue;
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}\n${ran.raw}${ran.rawErr}`);
  }
  // Their errors end in one labelled command.
  for (const args of [["survey", "--view", "flow", "app/routes.py"], ["survey", "--view", "impact", "app/nowhere.py"], ["survey", "--view", "coverage", "--format", "mermaid"],
    ["survey", "--view", "access", "--depth", "2"], ["survey", "--tests"]]) {
    const result = run(root, ...args);
    assert.equal(result.code, 2, args.join(" "));
    assert.equal((result.rawErr.match(/^\s*(?:Next|Then|Run|Wait|List|See|Open|How|More)(?: \([^)]*\))?: pal-cli /gm) ?? []).length, 1, `${args.join(" ")}:\n${result.rawErr}`);
  }
});

const jsToml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const items = "export function readItem(user, item) {\n  // pal-intent: owner_reads only the owner reads an item; anyone else gets 403\n" +
  "  if (item.owner !== user.id) throw new Error(\"403\");\n  // /pal-intent: owner_reads\n  return item;\n}\n";
const pal = "routine readItem(user, item)\n  !! [owner_reads] only the owner reads an item; anyone else gets 403\n     ?? [a_stranger] a stranger gets 403\n";
const tests = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readItem } from "./items.js";\n' +
  '// pal-proof: owner_reads/a_stranger a stranger gets 403\n// pal-proof: owner_reads/a-stranger a stranger gets 403\n' +
  'test("a stranger reads nothing", () => assert.throws(() => readItem({ id: 1 }, { owner: 2 })));\n';

test("G28: a place is printed whole (path:line), never a bare :line, in status, verify and audit", (t) => {
  const root = repository(t, { "pal.toml": jsToml, "pal/web/items.js.pal": pal, "src/items.js": items, "src/items.test.js": tests });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const bare = /(?<![\w./@\-:'"`(\[]):\d+\b/;
  for (const args of [["status", "."], ["verify", "."], ["survey", "src/items.js"], ["context", "src/items.js:3"]]) {
    const result = run(root, ...args);
    // Code lines are printed as written: a line of the project's code is not a place PAL names.
    const prose = result.raw.split("\n").filter((line) => !/^\s*[> ]? ?\d+  /.test(line));
    assert.deepEqual(prose.filter((line) => bare.test(line)), [], `${args.join(" ")}:\n${result.raw}`);
  }
  const status = run(root, "status", ".").raw;
  assert.match(status, /delete this duplicate proof tag; its valid tag stays:\n\s+src\/items\.test\.js:5 \(the valid tag: src\/items\.test\.js:4\)/, status);
});

test("G30: --require-agreed counts intents and cases apart: an agreed intent with a new case is not an unagreed intent", (t) => {
  const root = repository(t, { "pal.toml": jsToml, "pal/web/items.js.pal": pal.replace("     ?? [a_stranger] a stranger gets 403\n", ""), "src/items.js": items,
    "src/items.test.js": tests.replace(/\/\/ pal-proof:[^\n]*\n\/\/ pal-proof:[^\n]*\n/, "") });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, { "pal/web/items.js.pal": pal });
  const gate = run(root, "verify", ".", "--require-agreed");
  assert.equal(gate.code, 1, gate.raw);
  assert.match(gate.stdout, /Agreement \(--require-agreed\): 1 of 1 intent's words are agreed; 1 case is not agreed yet \(\[owner_reads\]\/a_stranger, new\): this check fails\./, gate.stdout);
  assert.doesNotMatch(gate.raw, /of \d+ intents? in scope (?:is|are) not agreed/);
  // Beside the case, one phrase; never "NEW: needs their yes".
  const wording = run(root, "approve", ".", "--wording").raw;
  assert.match(wording, /Case \(new: not agreed yet\)/);
  assert.doesNotMatch(wording, /needs their yes/);
});

test("G32: the context topic and the reading topic name every section label the context renderer can print", () => {
  const source = readFileSync(join(PACKAGE, "src", "cli", "context.ts"), "utf8");
  const labels = new Set([
    ...[...source.matchAll(/\b(?:line|head)\("([A-Z][A-Z ]*[A-Z])"/g)].map((match) => match[1]!),
    ...[...source.matchAll(/`(?:\$\{index === 0 \? ")?([A-Z]{3,}(?: [A-Z]{2,})*)[ "`]/g)].map((match) => match[1]!),
    ...[...source.matchAll(/"([A-Z]{3,}(?: [A-Z]{2,})+)"/g)].map((match) => match[1]!),
  ]);
  for (const known of ["TARGET", "PAL", "INTENTS", "COVERS", "CHECKS", "REFUSES", "DECIDES", "PROVES", "MARKED", "NOTE", "USED BY", "RELIES ON", "RUNS FIRST", "WORK", "YOURS"]) {
    assert.ok(labels.has(known), `the label scan finds ${known}: ${[...labels].join(", ")}`);
  }
  const topic = readFileSync(join(PACKAGE, "docs", "context.md"), "utf8");
  const reading = readFileSync(join(PACKAGE, "docs", "workflow", "reading.md"), "utf8");
  for (const label of labels) {
    assert.match(topic, new RegExp(`^${label} `, "m"), `docs context has a row for ${label}`);
    assert.ok(reading.includes(label), `docs workflow/reading names ${label}`);
  }
});

test("G27: every step survey prints around a cycle (the overview, each part, a member's file, the structure and files lenses, the codebase view) runs as printed", (t) => {
  const root = repository(t, CYCLE_FILES);
  const steps = new Set<string>();
  for (const args of [["survey"], ["survey", "app", "--part", "core"], ["survey", "app", "--part", "control"], ["survey", "app", "--part", "shared"], ["survey", "app", "--part", "periphery"],
    ["survey", "app/services/b.py"], ["survey", "app/util.py"], ["survey", "app", "--section", "structure"], ["survey", "--section", "files"],
    ["survey", "--view", "codebase", "app", "--part", "core"]]) {
    const output = run(root, ...args);
    assert.equal(output.code, 0, `${args.join(" ")}\n${output.raw}${output.rawErr}`);
    for (const step of printedSteps(output.raw)) steps.add(step);
  }
  // The cycle's list is among them, scoped to its source whatever screen printed it.
  assert.ok(steps.has("pal-cli survey app --section structure"), [...steps].join("\n"));
  for (const step of steps) {
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}\n${ran.raw}${ran.rawErr}`);
  }
});
