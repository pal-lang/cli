import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { QUESTION_NOTE, QUESTIONS } from "../../src/cli/help-text.js";
import { repository, toml } from "../repository.js";
import { runRaw as cli } from "./run.js";

// Plan 056 (survey views), 001 discovery and naming: refs and calls are top-level commands (the internal forms are
// kept, the same commands), one question table in root help, the docs index and docs topics, and every `none` in
// context that has a structural answer names the command that prints it.

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const files = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "app/__init__.py": "",
  "app/routes/__init__.py": "",
  "app/gates.py": "from fastapi import Depends, HTTPException\n\n\ndef current_user():\n    return None\n\n\n" +
    "def require_owner(user=Depends(current_user)):\n    # pal-intent: admin_gate Only a platform admin passes; anyone else gets 403.\n" +
    "    if not user or not user.get(\"admin\"):\n        raise HTTPException(status_code=403, detail=\"admins only\")\n    # /pal-intent: admin_gate\n    return user\n",
  "app/routes/apps.py": "from fastapi import APIRouter, Depends\n\nfrom app.gates import require_owner\nfrom app.helpers import helper\n\n" +
    "router = APIRouter(prefix=\"/api/apps\")\n\n\n@router.get(\"/\")\ndef list_apps(user=Depends(require_owner)):\n    return helper()\n",
  "app/helpers.py": "def helper():\n    return []\n\n\ndef lonely():\n    return 1\n",
  "app/other.py": "def helper():\n    return 2\n",
  "app/main.py": "from fastapi import FastAPI\n\nfrom app.routes import apps\n\napp = FastAPI()\napp.include_router(apps.router)\n",
  "tests/test_apps.py": "from app.routes.apps import list_apps\n\n\ndef test_list():\n    assert list_apps(None) == []\n",
  "pal/gates.pal": "routine require_owner(user)\n  !! [admin_gate] Only a platform admin passes; anyone else gets 403.\n",
};

/** A shell-like split of a printed command: words, and a single-quoted word as one. */
function words(command: string): string[] {
  return [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);
}

test("refs and calls run at the top level; the internal forms print byte-identical text, JSON and exit codes", (t) => {
  const root = repository(t, files);
  for (const args of [
    ["refs", "app/gates.py::require_owner"], ["refs", "app/gates.py::require_owner", "--up"], ["refs", "app/helpers.py::helper", "--down", "2"],
    ["refs", "h", "app/gates.py::require_owner", "--up", "--limit", "2"], ["calls", "app/routes/apps.py::list_apps"], ["calls", "app/gates.py::require_owner", "app/helpers.py::helper"],
    ["refs", "app/main.py::require_owner", "--up"], ["refs", "nosuch"], ["calls", "nosuch"], ["refs", "a", "b"], ["refs"],
  ]) {
    for (const json of [[], ["--json"]]) {
      const top = cli(root, ...json, ...args);
      const older = cli(root, ...json, "internal", ...args);
      const said = [...json, ...args].join(" ");
      assert.equal(older.code, top.code, said);
      assert.equal(older.raw, top.raw, said);
      assert.equal(older.rawErr, top.rawErr, said);
      if (!json.length && top.code === 0) assert.match(top.raw, new RegExp(`^${args[0]}: `), `the title names the command: ${said}`);
      if (json.length && top.code === 0) assert.equal((top.json as { command: string }).command, args[0]);
    }
  }
});

test("a symbol named in the wrong file: the one file that defines it is the command to run; several are listed", (t) => {
  const root = repository(t, files);
  for (const form of [[], ["internal"]]) {
    const one = cli(root, ...form, "refs", "app/main.py::require_owner", "--up");
    assert.equal(one.code, 2);
    assert.match(one.stderr, /^error: app\/main\.py::require_owner: `app\/main\.py` has no symbol `require_owner`\. Did you mean `app\/gates\.py::require_owner`\?\n\s*Run: pal-cli refs app\/gates\.py::require_owner --up\n$/, one.rawErr);
    const several = cli(root, ...form, "refs", "app/main.py::helper");
    assert.equal(several.code, 2);
    assert.match(several.stderr, /^error: app\/main\.py::helper: `app\/main\.py` has no symbol `helper`\. 2 files define it: app\/helpers\.py:1, app\/other\.py:1\.\n\s*More \(its arguments and an example\): pal-cli refs --help\n$/, several.rawErr);
  }
  // The printed command runs.
  assert.equal(cli(root, "refs", "app/gates.py::require_owner", "--up").code, 0);
  // context and calls name it the same way.
  assert.match(cli(root, "calls", "app/main.py::require_owner").stderr, /Run: pal-cli calls app\/gates\.py::require_owner\n$/);
});

test("the question table: written once, printed in root help, the docs index and docs topics; each row runs", (t) => {
  const root = repository(t, files);
  // The rows, then the one line that says what <name> may be (a field too: plan 056/006).
  const rows = [...QUESTIONS.map(([question, command]) => `  ${question.padEnd(37)}${command}`), `  ${QUESTION_NOTE}`].join("\n");
  // The guide is bare pal-cli's (plan 057/008 N10: --help is the usage and the commands alone).
  const help = cli(root).stdout;
  assert.ok(help.includes(`\n\nBy question:\n${rows}\n\nWhat PAL gives you:`), help);
  assert.match(help, /^PAL keeps this project's agreed intents/);
  const index = cli(root, "docs").stdout;
  assert.ok(index.includes(`It is your briefing and your memory, not your task.\n\nBy question\n${rows}\n\nAsk PAL `), index);
  const topics = cli(root, "docs", "topics").stdout;
  assert.ok(topics.includes(`\n\nBy question\n${rows}\n\nDaily: `), topics);
  // JSON beside the existing keys: each question and its command.
  assert.deepEqual((cli(root, "docs", "topics", "--json").json as { questions: unknown }).questions, QUESTIONS.map(([question, command]) => ({ question, command })));
  assert.deepEqual((cli(root, "docs", "--json").json as { questions: unknown }).questions, QUESTIONS.map(([question, command]) => ({ question, command })));
  // Every row, with real values put in, runs (a domain and an entity need a glossary that declares them).
  writeFileSync(join(root, "pal/_categories.pal"), "[admin]\n   Who runs the platform.\n");
  writeFileSync(join(root, "pal/_domains.pal"), "[access] Access\n   Who may do what.\n   - admin\n");
  writeFileSync(join(root, "pal/_entities.pal"), "[Owner]\n   A person who owns an app.\n");
  const real: [RegExp, string][] = [[/'<words>'/, "admin"], [/--domain <name>/, "--domain access"], [/--entity <name>/, "--entity Owner"], [/<path>:<line>/, "app/gates.py:10"], [/<path>::<name>/, "app/routes/apps.py::list_apps"],
    [/<path>::<gate>/, "app/gates.py::require_owner"], [/<route path>/, "/api/apps/"], [/<path>/, "app/helpers.py"]];
  for (const [, command] of QUESTIONS) {
    const filled = real.reduce((text, [placeholder, value]) => text.replace(placeholder, value), command);
    assert.doesNotMatch(filled, /</, filled);
    const ran = cli(root, ...words(filled));
    assert.equal(ran.code, 0, `${filled}\n${ran.raw}${ran.rawErr}`);
  }
  // The AGENTS.md template names both commands under what PAL gives.
  const template = readFileSync(join(PACKAGE, "templates", "AGENTS.template.md"), "utf8");
  assert.match(template, /What PAL gives you:[\s\S]*- `pal-cli refs <path>::<name> --up`: who calls it; `pal-cli calls <path>::<name>`: what it calls,\n {2}in order\.\n\nWhat you give back/);
});

test("help: refs and calls each give examples and their guide; --up's default reads the same in help and topic", (t) => {
  const root = repository(t, files);
  const calls = cli(root, "calls", "--help").stdout;
  assert.match(calls, /Examples:\n {2}\$ pal-cli calls \S+\n {2}\$ pal-cli calls \S+\n\n[^\n]+\nMore \(the guide\): pal-cli docs calls\n/);
  const refs = cli(root, "refs", "--help").stdout.replace(/\n +/g, " ");
  assert.match(refs, /--up \[n\] +list up to n direct users \(0 to 30, or all\); with no number, 30; without the flag, 5/);
  assert.match(cli(root, "docs", "refs").stdout, /list up to n on that side: with no number, 30; without the flag, 5;/);
  assert.match(cli(root, "internal", "--help").stdout, /^refs and calls are also top-level commands; these forms are kept for older sessions\.\n/);
});

// A member name built-in types also have, on a receiver PAL cannot place, is counted with those names (plan 057/008 N3).
test("context: each none with a structural answer says where the facts are, and the blocks print them (plan 056/002)", (t) => {
  const root = repository(t, files);
  // In a routine PAL covers, with calls and users: FLOW none points to CALLS, IN FLOW none to CALLERS, and both print.
  // Read as printed (raw): a table row is not a wrapped sentence.
  const gate = cli(root, "context", "app/gates.py:10");
  assert.equal(gate.code, 0, gate.rawErr);
  // Every call it makes leaves the project or names nothing known: counted by name, no rows.
  assert.match(gate.raw, /\nFLOW {4}none: no PAL flow here; the written calls are under CALLS\nIN FLOW none \(code callers: CALLERS\)\nCALLS {3}2 calls: 0 certain, 1 on a name built-in types also have, 1 outside the project\n {8}on a name built-in types also have: 1 call \(user\.get 1\): only the name matches, through an\n {10}object no written type describes, which may be a built-in one\n {8}List \(those calls, with their candidates by name\):\n {10}pal-cli calls app\/gates\.py::require_owner --with-name-only\n {8}outside the project: 1 call \(HTTPException 1\)\n {8}in its signature, not counted \(a parameter's default runs where the routine is defined or\n {10}called\): 1 call \(Depends 1\)\n {8}List \(every call, with its PAL stages\): pal-cli calls app\/gates\.py::require_owner\n/);
  assert.match(gate.raw, /\nCALLERS 2 users: 2 in code \(1 file\), 0 in tests\n[^\n]*\n {10}app\/routes\/apps\.py:9 +fastapi route GET \/api\/apps\/ runs it first +certain\n {10}app\/routes\/apps\.py:10 +list_apps +certain\n/);
  assert.match(gate.raw, /\nENTRIES reached from 1 entry, at most 5 calls away\n {10}GET {2}\/api\/apps\/ {2}app\/routes\/apps\.py:9 {2}1 call {2}guard\n/);
  assert.match(gate.raw, /\nTESTS {3}no test function calls it directly; 1 test file reaches it within 3 calls\n {8}further away: tests\/test_apps\.py\n/);
  assert.doesNotMatch(gate.raw, /\nREFS |See \(who calls it\)|See \(the written calls, in order\)/);
  // No PAL file covers it: the file's place in survey, said once; the blocks print all the same.
  const helper = cli(root, "context", "app/helpers.py:2");
  assert.match(helper.raw, /\nPAL {5}none: no PAL file covers this code\n {8}See \(this file's place, users and tests\): pal-cli survey app\/helpers\.py\n/);
  // The file's place is said once (the flow of the request that reaches it, under ENTRIES, is another step).
  assert.equal(helper.raw.match(/pal-cli survey (?!--view)/g)?.length, 1);
  // helper calls nothing: FLOW none is bare, CALLS says so; its user is listed.
  assert.match(helper.raw, /\nFLOW {4}none\nIN FLOW none \(code callers: CALLERS\)\nCALLS {3}none: this routine calls nothing\nCALLERS 1 user: 1 in code \(1 file\), 0 in tests\n/);
  // A routine nothing calls and that calls nothing: each block says what it looked for.
  const lonely = cli(root, "context", "app/helpers.py::lonely");
  assert.match(lonely.raw, /\nCALLERS none found: no call, passed name or entry names it \(search before treating it as unused\)\nENTRIES none within 5 calls up: nothing a framework calls reaches it by certain calls\nTESTS {3}none reach it within 3 certain calls \(survey counts a file as untested on the same measure\)\n/);
  // A line in no routine of a file PAL covers: CALLERS none names survey.
  const top = cli(root, "context", "app/gates.py:1");
  assert.match(top.raw, /\nCALLERS none: this line is in no routine \(callers are a routine's users\)\n {8}See \(this file's place, users and tests\): pal-cli survey app\/gates\.py\n/);
  // A test file is no product file survey walks: no survey step.
  assert.doesNotMatch(cli(root, "context", "tests/test_apps.py:1").stdout, /pal-cli survey/);
  // Each step runs.
  for (const output of [gate, helper, lonely, top]) {
    for (const step of output.stdout.split("\n").flatMap((line) => /^\s+(?:See|List) \([^)]*\): (pal-cli (?:calls|refs|survey) .+)$/.exec(line)?.[1] ?? [])) {
      assert.equal(cli(root, ...words(step)).code, 0, step);
    }
  }
});
