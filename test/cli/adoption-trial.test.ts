import assert from "node:assert/strict";
import { test } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { context } from "../../src/cli/context.js";
import { docs } from "../../src/cli/docs.js";
import { loadMapping } from "../../src/cli/load.js";
import { capture } from "../../src/workflows/capture.js";
import { portableReview } from "../../src/workflows/portable-review.js";
import { verifyWorkflow } from "../../src/workflows/verify.js";
import { BACKEND, repository, toml, write } from "../repository.js";

// Adoption end to end: a capture that a reviewer can find and trust.

const apply = async (root: string, paths: string[]) => {
  const options = { root, cwd: root };
  const preview = JSON.parse(resultJson(await capture(paths, options)));
  const applied = await capture(paths, { ...options, apply: true, snapshot: preview.snapshot });
  assert.equal(applied.exitCode, 0, applied.text + applied.stderr.join("\n"));
  // After the diff, the outcome again under the next step, where the reader ends.
  assert.match(applied.text, /\nNext step\n {2}Applied: \d+ PAL files? written of \d+ proposed\.\n/);
};

const service = [
  "def require_role(user, role):",
  "    # pal-intent: role_gate an action is refused with 403 unless the user's role is one it allows",
  "    if user.role != role:",
  "        raise PermissionError(403)",
  "",
  "",
  "def now():",
  "    return 1",
  "",
  "",
  "class Pairings:",
  "    def lookup(self, code, user):",
  "        # pal-intent: admin_only @Pairings only an administrator looks up or approves a pairing",
  "        require_role(user, 'admin')",
  "        return code",
  "",
  "    def approve(self, code, user):",
  "        # pal-intent: admin_only @Pairings only an administrator looks up or approves a pairing",
  "        require_role(user, 'admin')",
  "        return now()",
  "",
  "    def disconnect(self, code):",
  "        stamp = now()",
  "        return stamp",
  "",
].join("\n");

const files = { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/pairings.py": service };

test("a class rule marked in two methods governs those methods, not the whole class", async (t) => {
  const root = repository(t, files);
  await apply(root, ["backend/app/pairings.py"]);
  const loaded = await loadMapping({ root, cwd: root });
  assert.ok("mapping" in loaded);
  const intent = loaded.mapping.intents.intents.find(({ slug }) => slug === "admin_only")!;
  const derived = intent.spans.filter(({ from }) => from === "derived").map(({ start, end }) => [start, end]);
  // lookup (12-15) and approve (17-20); disconnect (22-24) is not this rule's code.
  assert.deepEqual(derived, [[12, 15], [17, 20]]);
});

test("review counts the rows the human's first agreement closes, and lists them with --details", async (t) => {
  const root = repository(t, files);
  await apply(root, ["backend/app/pairings.py"]);
  const reviewed = await portableReview("review", ["backend/app"], { root, cwd: root });
  assert.match(reviewed.text, /Open items[^:\n]*: \d+ for the human[^\n]*\n *Agreeing also records \d+ code places as they are today/);
  assert.doesNotMatch(reviewed.text, /Dependency impact · \[admin_only\] now/);
  const detailed = await portableReview("review", ["backend/app"], { root, cwd: root, details: true });
  // --details lists the rows themselves, under their own title, not as the folded count.
  assert.match(detailed.text, /^Closes with the human's agreement \(kept as they are today; nothing for you to close\)$/m);
});

test("capture names a marker moved over a flow PAL already writes, where verify reports it", async (t) => {
  const code = (close: boolean) => [
    "def now():", "    return 1", "", "", "def network(x):", "    return x", "", "", "def registration(x):", "    return x", "", "",
    "def complete(pairing_id):",
    "    # pal-intent: one_key a key is registered at most once",
    "    stamp = now()",
    "    net = network(pairing_id)",
    "    reg = registration(net)",
    ...(close ? ["    # /pal-intent: one_key"] : []),
    "    return reg", "",
  ].join("\n");
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/keys.py": code(false) });
  await apply(root, ["backend/app/keys.py"]);
  write(root, { "backend/app/keys.py": code(true) });
  const preview = JSON.parse(resultJson(await capture(["backend/app/keys.py"], { root, cwd: root })));
  assert.equal(preview.skipped.length, 1);
  assert.match(preview.skipped[0].detail, /the marker moved: its position puts the intent on the stage line of `now`, `network`, `registration`; PAL declares it on the stage line of `now`/);
  const verified = await verifyWorkflow(["backend/app"], { root, cwd: root });
  assert.match(verified.text, /move it so that its span holds exactly the code of `now`/);
});

test("verify says how much of the code PAL maps beside its verdict", async (t) => {
  const root = repository(t, { ...files, "backend/app/other.py": "def other():\n    return 2\n" });
  await apply(root, ["backend/app/pairings.py"]);
  const verified = await verifyWorkflow(["backend/app"], { root, cwd: root });
  assert.match(verified.text, /PAL maps 1 of 2 code files: its checks speak only for those/);
});

test("context names the call that decides a rule the code relies on", async (t) => {
  const root = repository(t, { ...files, "backend/app/routes.py": "from app.pairings import require_role\n\n\ndef revoke(user):\n    require_role(user, 'owner')\n    return 1\n" });
  await apply(root, ["backend/app/pairings.py"]);
  const shown = await context("backend/app/routes.py::revoke", { root, cwd: root, brief: false });
  assert.match(shown.text, /RELIES ON \[role_gate\]/);
  assert.match(shown.text, /called at @backend\/routes\.py:5 {2}require_role\(user, 'owner'\)/);
});

test("an unknown docs topic names the near one", async (t) => {
  const root = repository(t, {});
  const shown = await docs("writing/proof", { root });
  assert.match(shown.stderr.join("\n") + shown.text, /See \(near\): pal-cli docs writing\/proofs\n/);
});

test("context on a routine with no PAL routine of its own says so, not another routine's name", async (t) => {
  const root = repository(t, { ...files, "backend/app/routes.py": "def first(user):\n    # pal-intent: first_only only the first route is marked\n    return 1\n\n\ndef second(user):\n    return 2\n" });
  await apply(root, ["backend/app/routes.py"]);
  const shown = await context("backend/app/routes.py::second", { root, cwd: root, brief: false });
  // The other routine is named, never described (plan 056/006: "declares routine first(user)" read as second's own).
  assert.match(shown.text.replace(/\n +/g, " "), /^PAL +\S+ +no PAL routine for second \(PAL describes 1 other routine of this file: first\); its calls, callers and tests are below/m);
  assert.doesNotMatch(shown.text, /first\(user\)/);
});

test("a value another rule's marker governs is not hinted as this rule's", async (t) => {
  const code = [
    "def submit(device):",
    "    # pal-intent: not_archived an archived device is refused with 409",
    "    if device.archived:",
    "        raise ValueError(409)",
    "    # pal-intent: one_active one active operation per device; another gets 409",
    "    if device.busy:",
    "        raise ValueError(409)",
    "    return device", "",
  ].join("\n");
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/ops.py": code });
  await apply(root, ["backend/app/ops.py"]);
  const status = await portableReview("status", [], { root, cwd: root });
  assert.doesNotMatch(status.text, /states 409, and backend\/app\/ops\.py:\d+ has it outside the marker's span/);
});

test("survey lists the files with no PAL file by their raises once adoption has started", async (t) => {
  const root = repository(t, { ...files, "backend/app/quiet.py": "def quiet():\n    return 1\n",
    "backend/app/loud.py": "def loud(x):\n    if x:\n        raise ValueError('no')\n    raise KeyError('never')\n" });
  await apply(root, ["backend/app/pairings.py"]);
  const { runPublic } = await import("./run.js");
  const out = runPublic(root, "survey", "--section", "adoption").stdout;
  assert.match(out, /no PAL file, most refusals first: backend\/app\/loud\.py \(2 refusals\), backend\/app\/quiet\.py/);
  assert.match(out, /2 of 3 refusals sit in files with no PAL file/);
});

test("context lists the refusals no rule's marker governs, and decisions says where a rule is marked", async (t) => {
  const root = repository(t, { ...files, "backend/app/terminal.py": "def open_shell(user, origin):\n    if origin != 'ok':\n        raise PermissionError('origin')\n    return 1\n" });
  await apply(root, ["backend/app/pairings.py"]);
  const shown = await context("backend/app/terminal.py", { root, cwd: root, brief: false });
  assert.match(shown.text, /REFUSES 1 place here no intent's marker governs[^\n]*\n {10}@backend\/terminal\.py:3 {2}raise PermissionError\('origin'\)/);
  const marked = await context("backend/app/pairings.py::require_role", { root, cwd: root, brief: false });
  assert.doesNotMatch(marked.text, /REFUSES/);
  const decided = await portableReview("decisions", ["!role_gate"], { root, cwd: root });
  assert.match(decided.text, /Marked at: backend\/app\/pairings\.py:3/);
});

test("capture's preview shows a marker region closed in another block before the apply", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "",
    "backend/app/wide.py": "def a(x):\n    # pal-intent: wide a rule that opens here\n    if x:\n        y = 1\n        # /pal-intent: wide\n    return 2\n" });
  const preview = await capture(["backend/app/wide.py"], { root, cwd: root });
  assert.match(preview.text, /E601 [^\n]*closes the marker on line 2, which is in another block/);
});

test("approve preview names a rule's own places in each of its files", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "",
    "backend/app/a.py": "def f(x):\n    # pal-intent: other_rule another rule here\n    if x:\n        raise ValueError(1)\n    # pal-intent: shared @source one rule in two files\n    return x\n",
    "backend/app/b.py": "def g(x):\n    # pal-intent: shared @source one rule in two files\n    return x\n" });
  await apply(root, ["backend/app"]);
  const { previewApproval } = await import("../../src/workflows/approve.js");
  const shown = await previewApproval(["."], { root, cwd: root });
  const block = shown.text.split("\n\n").find((part) => part.replace(/^To agree\n/, "").trimStart().startsWith("Intent [shared]")) ?? "";
  assert.match(block, /Also agrees its existing code: [^\n]*backend\/app\/a\.py:6[^\n]*backend\/app\/b\.py:3/);
  assert.doesNotMatch(block, /a\.py:3/);
});

test("docs topics lists every topic by name", async (t) => {
  const root = repository(t, {});
  const shown = await docs("topics", { root });
  // The question table first (plan 056), then the daily topics.
  assert.match(shown.text, /^TOPICS {2}\d+, by task; each row is the command that prints the topic\n\nBy question\n {2}What was agreed about this\? +pal-cli decisions[\s\S]*?\n\nDaily: [^\n]*\n {2}pal-cli docs workflow\/start /);
  // Writing PAL by hand is one group, after the daily, task and look-up ones.
  const titles = (shown.fields.groups as { title: string }[]).map(({ title }) => title.split(":")[0]);
  assert.deepEqual(titles.slice(0, 5), ["Daily", "When the task is a whole project, a PR, or work without pal-cli", "Look up", "Writing PAL by hand", "Setup"]);
  assert.match(shown.text, /\n {2}pal-cli docs workflow\/adopt +\S/);
  assert.match(shown.text, /\n {2}pal-cli docs test-runner +\S/);
});

test("context lists the calls into code that refuses, on lines no marker governs", async (t) => {
  const root = repository(t, { ...files, "backend/app/shell.py": "from app.pairings import require_role\n\n\ndef open_shell(user):\n    require_role(user, 'admin')\n    return 1\n" });
  await apply(root, ["backend/app/pairings.py"]);
  const shown = await context("backend/app/shell.py::open_shell", { root, cwd: root, brief: false });
  assert.match(shown.text, /CHECKS {2}1 call here into code that refuses[^\n]*\n\u0000 {10}backend\/app\/shell\.py:5 {2}require_role\(user, 'admin'\)\n {12}require_role refuses at @?backend\/(?:app\/)?pairings\.py:\d+:\n\u0000 {14}raise PermissionError\(403\)/);
});

test("two markers of one rule in one routine are told to name that routine as owner", async (t) => {
  const code = "def now():\n    return 1\n\n\ndef save(x):\n    return x\n\n\ndef run(op):\n    # pal-intent: twice a rule marked twice in one routine\n    started = now()\n    save(op)\n    # pal-intent: twice a rule marked twice in one routine\n    save(started)\n    return started\n";
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/twice.py": code });
  const preview = JSON.parse(resultJson(await capture(["backend/app/twice.py"], { root, cwd: root })));
  const detail = preview.skipped.map(({ detail }: { detail: string }) => detail).join("\n");
  assert.match(detail, /@run on every marker \(both sit in run\)/);
});

test("context names markers written but not captured", async (t) => {
  const root = repository(t, { ...files, "backend/tests/test_pairings.py": "# pal-proof: role_gate/viewer a viewer gets 403\ndef test_viewer():\n    assert True\n" });
  await apply(root, ["backend/app/pairings.py"]);
  write(root, { "backend/app/fresh.py": "def gate(x):\n    # pal-intent: fresh_rule a rule not captured yet\n    if x:\n        raise ValueError(1)\n" });
  const shown = await context("backend/app/fresh.py", { root, cwd: root, brief: false });
  assert.match(shown.text, /MARKERS \[fresh_rule\] written here, not in PAL yet/);
});

test("context writes a marker hint in the code's own comment token and prints no other routine's PAL", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND, { alias: "web", pal: "pal/web", path: "web", language: "typescript" }),
    "pal/backend/_map.pal": "", "pal/web/_map.pal": "",
    "web/limits.ts": "export function cap(n: number): number {\n  if (n > 32) throw new Error('over');\n  return n;\n}\n",
    "backend/app/routes.py": "def first(user):\n    # pal-intent: first_only only the first route is marked\n    return 1\n\n\ndef second(user):\n    return 2\n" });
  const ts = await context("web/limits.ts::cap", { root, cwd: root, brief: false });
  assert.match(ts.text, /to add an intent: write \/\/ pal-intent:/);
  await apply(root, ["backend/app/routes.py"]);
  const other = await context("backend/app/routes.py::second", { root, cwd: root, brief: false });
  assert.doesNotMatch(other.text, /!! \[first_only\]/);
});

test("declared refusal calls count as raises in survey and context", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal/web", path: "web", language: "typescript" }) + '\n[survey]\nrefusals = ["error"]\n',
    "pal/web/_map.pal": "",
    "web/protocol.ts": "export function error(code: string, status: number): Response {\n  return new Response(code, { status });\n}\n",
    "web/terminal.ts": "import { error } from './protocol';\nexport function connect(n: number): Response {\n  if (n >= 32) return error('terminal_capacity', 429);\n  return new Response('ok');\n}\n" });
  const shown = await context("web/terminal.ts", { root, cwd: root, brief: false });
  assert.match(shown.text, /REFUSES 1 place[^\n]*\n {10}@web\/terminal\.ts:3 {2}if \(n >= 32\) return error\('terminal_capacity', 429\);/);
  const { runPublic } = await import("./run.js");
  assert.match(runPublic(root, "survey", "web/terminal.ts").stdout, /REFUSALS {2}1\n(?:[^\n]*\n)*? {2}web\/terminal\.ts:3 {2}in connect\n {6}if \(n >= 32\) return error\('terminal_capacity', 429\);\n/);
});

test("a source that throws and calls a declared refusal says each refusal's kind on its row; one kind says none", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal/web", path: "web", language: "typescript" }) + '\n[survey]\nrefusals = ["error"]\n',
    "pal/web/_map.pal": "",
    "web/protocol.ts": "export function error(code: string, status: number): Response {\n  return new Response(code, { status });\n}\nexport function note(n: number): void {\n  console.log(n);\n}\n",
    "web/terminal.ts": "import { error, note } from './protocol';\nexport function connect(n: number): Response {\n  if (n >= 32) return error('terminal_capacity', 429);\n  if (n < 0) throw new Error('negative');\n  note(n);\n  return new Response('ok');\n}\n",
    "web/route.ts": "import { connect } from './terminal';\nexport function open(n: number): Response {\n  return connect(n);\n}\n" });
  const { runPublic } = await import("./run.js");
  const lens = runPublic(root, "survey", "--section", "refusals").stdout;
  assert.match(lens, /\nREFUSALS {2}2\n/);
  assert.match(lens, /web\/terminal\.ts:3 {2}in connect · returns an error value\n {8}if \(n >= 32\) return error\('terminal_capacity', 429\);\n/);
  assert.match(lens, /web\/terminal\.ts:4 {2}in connect · raises\n {8}throw new Error\('negative'\);\n/);
  const shown = await context("web/terminal.ts", { root, cwd: root, brief: false });
  assert.match(shown.text, /@web\/terminal\.ts:3 {2}if \(n >= 32\) return error\('terminal_capacity', 429\); {3}\(returns an error value\)/);
  assert.match(shown.text, /@web\/terminal\.ts:4 {2}throw new Error\('negative'\); {3}\(raises\)/);
  const json = runPublic(root, "survey", "--json").json as { sources: { files: { file: string; refusals: { line: number; kind: string }[] }[] }[] };
  assert.deepEqual(json.sources[0]!.files.find((one) => one.file === "web/terminal.ts")!.refusals.map((one) => [one.line, one.kind]), [[3, "value"], [4, "raise"]]);
  assert.deepEqual((json.sources[0] as unknown as { refusal_kinds: string[] }).refusal_kinds, ["raise", "value"]);
  // Every other row that names a refusal says its kind the same way: a file's rows, a flow's, a check's.
  const files = runPublic(root, "survey", "--section", "files").stdout;
  assert.match(files, /\n {6}refusals +3 {2}connect · returns an error value {2}if \(n >= 32\) return error\('terminal_capacity', 429\);\n +4 {2}connect · raises +throw new Error\('negative'\);\n/);
  const flow = runPublic(root, "survey", "--view", "flow", "web/route.ts::open").stdout;
  assert.match(flow, /refuses here, no intent marked: if \(n >= 32\) return error\('terminal_capacity', 429\); at web\/terminal\.ts:3 · returns an error\s+value\n/);
  assert.match(flow, /refuses here, no intent marked: throw new Error\('negative'\); at web\/terminal\.ts:4 · raises\n/);
  const checks = (await context("web/route.ts", { root, cwd: root, brief: false })).text;
  assert.match(checks, /\n {12}connect refuses \(returns an error value\) at @?web\/terminal\.ts:3:\n/);
});

test("a doubt noted beside a rule is shown with it in approve preview and decisions", async (t) => {
  const code = "def edit(device):\n    # pal-note: [doubt] nothing writes inspection_lease_until, so this check may never fire\n    # pal-intent: no_edit_busy a device cannot be edited while an inspection holds it\n    if device.get('inspection_lease_until'):\n        raise ValueError(409)\n    return device\n";
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/devices.py": code });
  await apply(root, ["backend/app/devices.py"]);
  const { previewApproval } = await import("../../src/workflows/approve.js");
  const preview = await previewApproval(["."], { root, cwd: root });
  assert.match(preview.text, /Intent \[no_edit_busy\][^]*Doubt noted: ‘nothing writes inspection_lease_until, so this check may never fire’ at backend\/app\/devices\.py:2/);
  const decided = await portableReview("decisions", ["!no_edit_busy"], { root, cwd: root });
  assert.match(decided.text, /Notes:\n +\[doubt\] ‘nothing writes inspection_lease_until/);
});

test("a doubt shows under its own rule only, not every rule of the routine", async (t) => {
  const code = "def gate(user, path):\n    # pal-intent: signed_in a request needs a signed-in user\n    if not user:\n        raise ValueError(401)\n    # pal-note: [doubt] no route has this path parameter, so this may never fire\n    # pal-intent: same_space a path workspace must match the selected one\n    if path != user:\n        raise ValueError(404)\n    return user\n";
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/gate.py": code });
  await apply(root, ["backend/app/gate.py"]);
  const { previewApproval } = await import("../../src/workflows/approve.js");
  const preview = (await previewApproval(["."], { root, cwd: root })).text.split("\n\n");
  assert.match(preview.find((part) => part.replace(/^To agree\n/, "").trimStart().startsWith("Intent [same_space]")) ?? "", /Doubt noted: ‘no route has this path parameter/);
  assert.doesNotMatch(preview.find((part) => part.replace(/^To agree\n/, "").trimStart().startsWith("Intent [signed_in]")) ?? "", /Doubt noted/);
});

test("capture writes a destructured parameter as an omission, which verify accepts", async (t) => {
  const root = repository(t, { "pal.toml": toml({ alias: "web", pal: "pal/web", path: "web", language: "typescript" }), "pal/web/_map.pal": "",
    "web/api.ts": "export function api(path: string, { retries }: { retries: number }): string {\n  // pal-intent: bounded_retries a request is retried at most three times\n  if (retries > 3) throw new Error('too many');\n  return path;\n}\n" });
  const preview = JSON.parse(resultJson(await capture(["web/api.ts"], { root, cwd: root })));
  assert.match(preview.files[0].pal_diff, /\+routine api\(path, \.\.\.\)/);
  await apply(root, ["web/api.ts"]);
  const verified = await verifyWorkflow(["web"], { root, cwd: root });
  assert.doesNotMatch(verified.text, /E202|E103/);
});

test("a target holding a line break is reported, not a crash", async (t) => {
  const root = repository(t, files);
  const shown = await context(["backend/app/pairings.py", "backend/app/pairings.py\nbackend/app/other.py"], { root, cwd: root, brief: true });
  assert.doesNotMatch(shown.text + shown.stderr.join("\n"), /TypeError/);
});

test("capture leaves out a return type that names the routine's own type parameter", async (t) => {
  const root = repository(t, { "pal.toml": toml({ alias: "web", pal: "pal/web", path: "web", language: "typescript" }), "pal/web/_map.pal": "",
    "web/api.ts": "export interface Thing { id: string }\nexport function api<T>(path: string): T {\n  // pal-intent: json_only a response must be JSON\n  if (!path) throw new Error('no path');\n  return JSON.parse(path) as T;\n}\nexport function other(): Thing {\n  // pal-intent: other_rule a thing has an id\n  if (!globalThis) throw new Error('x');\n  return { id: '1' };\n}\n" });
  const preview = JSON.parse(resultJson(await capture(["web/api.ts"], { root, cwd: root })));
  assert.match(preview.files[0].pal_diff, /\+routine api\(path\)\n/);
  assert.match(preview.files[0].pal_diff, /\+routine other\(\) -> Thing\n/);
  await apply(root, ["web/api.ts"]);
  assert.doesNotMatch((await verifyWorkflow(["web"], { root, cwd: root })).text, /E202/);
});

test("survey's raises name the rule that governs them, here or at the caller, and those are not left to map", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "",
    "backend/app/body.py": "def body(text):\n    if len(text) > 64:\n        raise ValueError('body_too_large')\n    return text\n",
    "backend/app/relay.py": "from app.body import body\n\n\ndef relay(text):\n    # pal-intent: body_limit a body over 64 bytes is refused\n    data = body(text)\n    return data\n" });
  await apply(root, ["backend/app/relay.py"]);
  const { runPublic } = await import("./run.js");
  const out = runPublic(root, "survey", "backend/app/body.py").stdout;
  assert.match(out, /\n {2}backend\/app\/body\.py:3 {2}in body · intent \[body_limit\] \(caller\)\n/);
  assert.doesNotMatch(runPublic(root, "survey").stdout, /raises sit in files with no PAL file/);
});
