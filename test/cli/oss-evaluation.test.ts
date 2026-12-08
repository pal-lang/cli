import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { context } from "../../src/cli/context.js";
import { loadMapping } from "../../src/cli/load.js";
import { capture } from "../../src/workflows/capture.js";
import { pluginAdd } from "../../src/cli/plugins.js";
import { parse } from "../../src/parser/parser.js";
import { format } from "../../src/parser/format.js";
import { doubtsFor } from "../../src/workflows/doubts.js";
import { recordPaths, repository, toml, write } from "../repository.js";
import { run } from "./run.js";

// Findings of applications nobody wrote for PAL: a FastAPI app whose routes sit under a prefix written as a setting,
// whose sign-in check is a type alias, and whose rules share routines.

const apply = async (root: string, paths: string[]) => {
  const options = { root, cwd: root };
  const preview = JSON.parse(resultJson(await capture(paths, options)));
  const applied = await capture(paths, { ...options, apply: true, snapshot: preview.snapshot });
  assert.equal(applied.exitCode, 0, applied.text + applied.stderr.join("\n"));
};

const APP = { alias: "app", pal: "pal", path: "app", language: "python" };

const api = {
  "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/config.py": "class Settings:\n    API = \"/api\"\n\n\nsettings = Settings()\n",
  "app/gates.py": [
    "from typing import Annotated",
    "from fastapi import Depends, HTTPException",
    "",
    "",
    "def current_user():",
    "    return {}",
    "",
    "",
    "CurrentUser = Annotated[dict, Depends(current_user)]",
    "",
    "",
    "def require_owner(user: CurrentUser):",
    "    if not user:",
    "        raise HTTPException(status_code=403, detail=\"Admins only here\")",
    "    return user",
    "",
  ].join("\n"),
  "app/main.py": "from fastapi import FastAPI\nfrom app.config import settings\nfrom app import routes\n\napp = FastAPI()\napp.include_router(routes.router, prefix=settings.API)\n",
  "app/routes.py": [
    "from fastapi import APIRouter, Depends",
    "from .gates import CurrentUser, require_owner",
    "",
    "router = APIRouter(prefix=\"/users\")",
    "",
    "",
    "# pal-intent: admins_remove only an admin may remove a user",
    "@router.delete(\"/{user_id}\", dependencies=[Depends(require_owner)])",
    "def remove(user_id: str, user: CurrentUser):",
    "    return user_id",
    "",
    "",
    "@router.get(\"/me\")",
    "def me(user: CurrentUser):",
    "    return user",
    "",
  ].join("\n"),
  "tests/test_routes.py": "from app.config import settings\n\n\ndef test_remove(client):\n    r = client.delete(f\"{settings.API}/users/1\")\n    assert r.json()[\"detail\"] == \"Admins only here\"\n",
};

test("a route under a prefix written as a setting is reached by a test naming that setting, guards and their tests included", async (t) => {
  const root = repository(t, api);
  await apply(root, ["app/routes.py"]);
  const shown = run(root, "survey", "--json").json as { sources: { entry_points: { label: string }[]; files: { file: string; raises: { rule?: string; rule_at?: string; tests_with_text?: string[] }[] }[] }[] };
  const [source] = shown.sources;
  const labels = (source!.entry_points ?? []).map(({ label }) => label);
  assert.ok(labels.includes("DELETE {settings.API}/users/{user_id}"), labels.join(", "));
  const guard = source!.files.find(({ file }) => file.endsWith("gates.py"))!.raises[0]!;
  // The guard's refusal belongs to the rule whose marked route names it, and the route's test holds its message.
  assert.equal(guard.rule, "admins_remove");
  assert.equal(guard.rule_at, "route");
  assert.deepEqual(guard.tests_with_text, ["tests/test_routes.py"]);
});

test("context on a route lists what the framework runs first, an alias's dependency included, with the rules marked there", async (t) => {
  const root = repository(t, {
    ...api,
    "app/gates.py": api["app/gates.py"].replace("def current_user():\n    return {}", "def current_user():\n    # pal-intent: signed_in a request without a sign-in is refused\n    return {}"),
  });
  await apply(root, ["app/routes.py", "app/gates.py"]);
  const shown = await context("app/routes.py::me", { root, cwd: root, brief: false });
  assert.match(shown.text, /^RUNS FIRST current_user \(@app\/gates\.py:5\) {2}\[signed_in\]$/m);
  assert.match(shown.text, /\(the framework runs these before GET \{settings\.API\}\/users\/me: their intents hold here too\)/);
});

test("context on a gate lists under CALLERS the routes the framework runs it for and the routines that call it, with their rules; an unused routine has none", async (t) => {
  const root = repository(t, {
    ...api,
    "app/helpers.py": "def trim(value):\n    return value.strip()\n\n\ndef unused(value):\n    return value\n",
    "app/admin.py": "from app.gates import require_owner\nfrom app.helpers import trim\n\n\ndef audit(user, name):\n    require_owner(user)\n    return trim(name)\n",
  });
  await apply(root, ["app/routes.py"]);
  // As printed: rows are laid out as they are (the renderer's verbatim mark taken off).
  const shown = async (target: string) => (await context(target, { root, cwd: root, brief: false })).text.replaceAll("\u0000", "");
  const gate = await shown("app/gates.py::require_owner");
  // Three users, as refs counts them: the decorator's own name of it is top-level code, counted and not listed
  // (the route's row says it), so the list of every one is named.
  assert.match(gate, /^CALLERS 3 users: 3 in code \(2 files\), 0 in tests$/m, gate);
  assert.match(gate, /^ {8}List \(every user in code\): pal-cli refs @app\/gates::require_owner --up all --code$/m, gate);
  // The routine that calls it, then the route that lists it as a dependency, with the rule marked on its handler.
  assert.match(gate, /^ {10}app\/admin\.py:6 +audit +certain$/m, gate);
  assert.match(gate, /^ {10}app\/routes\.py:8\n {12}fastapi route DELETE \{settings\.API\}\/users\/\{user_id\} runs it first\n {14}certain \[admins_remove\]$/m, gate);
  // The route is an entry that runs it as a guard; the walk up from the gate meets it one call away.
  assert.match(gate, /^ENTRIES reached from 1 entry, at most 5 calls away\n {10}DELETE +\{settings\.API\}\/users\/\{user_id\} +app\/routes\.py:8 +1 call +guard$/m, gate);
  assert.doesNotMatch(gate, /top-level code/, gate);
  // --brief keeps the counts line and drops the rows.
  const brief = (await context("app/gates.py::require_owner", { root, cwd: root, brief: true })).text.replaceAll("\u0000", "");
  assert.match(brief, /^CALLERS 3 users: 3 in code \(2 files\), 0 in tests$/m, brief);
  assert.doesNotMatch(brief, /^ {10}app\/admin\.py:6/m, brief);
  // A dependency reached through a type alias: every route whose parameter has the alias.
  const signedIn = await shown("app/gates.py::current_user");
  assert.match(signedIn, /fastapi route GET \{settings\.API\}\/users\/me runs it first/, signedIn);
  const helper = await shown("app/helpers.py::trim");
  assert.match(helper, /^CALLERS 1 user: 1 in code \(1 file\), 0 in tests\n[^\n]*\n {10}app\/admin\.py:7 +audit +certain$/m, helper);
  const unused = await shown("app/helpers.py::unused");
  assert.match(unused, /^CALLERS none found: no call, passed name or entry names it/m, unused);
  // A line inside the gate is inside the routine: the same users.
  assert.match((await context("app/gates.py:13", { root, cwd: root, brief: true })).text, /^CALLERS 3 users: 3 in code/m);
});

test("context on a gate bound at module level (gate = factory(...)) lists the routes that depend on it, by name or by its line", async (t) => {
  const root = repository(t, {
    ...api,
    "app/gates.py": api["app/gates.py"] + "\n\ndef require_any(*roles):\n    def check(user: CurrentUser):\n        return user\n\n    return check\n\n\nrequire_viewer = require_any(\"admin\", \"dev\")\n",
    "app/logs.py": "from fastapi import APIRouter, Depends\nfrom .gates import require_viewer\n\nrouter = APIRouter(prefix=\"/logs\")\n\n\n@router.get(\"/\", dependencies=[Depends(require_viewer)])\ndef logs():\n    return []\n\n\n@router.get(\"/events\", dependencies=[Depends(require_viewer)])\ndef events():\n    return []\n",
  });
  await apply(root, ["app/routes.py"]);
  const named = (await context("app/gates.py::require_viewer", { root, cwd: root, brief: false })).text.replaceAll("\u0000", "");
  assert.match(named, /^CALLERS 2 users: 2 in code \(1 file\), 0 in tests$/m, named);
  assert.match(named, /^ {10}app\/logs\.py:7 +fastapi route GET \/logs\/ runs it first +certain$/m, named);
  assert.match(named, /^ {10}app\/logs\.py:12 +fastapi route GET \/logs\/events runs it first +certain$/m, named);
  const line = readFileSync(join(root, "app/gates.py"), "utf8").split("\n").findIndex((text) => text.startsWith("require_viewer =")) + 1;
  assert.match((await context(`app/gates.py:${line}`, { root, cwd: root, brief: true })).text, /^CALLERS 2 users/m);
  // A line inside the routine that builds it is that routine's: not the gate's users.
  const inner = readFileSync(join(root, "app/gates.py"), "utf8").split("\n").findIndex((text) => text.includes("def check(")) + 1;
  assert.doesNotMatch((await context(`app/gates.py:${inner + 1}`, { root, cwd: root, brief: false })).text, /GET \/logs\/ runs it first/);
});

test("a doubt goes to the nearest rule: the marker right after it inside a wider rule, or the marker it follows", async (t) => {
  const code = [
    "# pal-intent: admins_only @module only an admin creates accounts",
    "def create(user, email, taken):",
    "    # pal-note: [doubt] the wording differs between paths",
    "    # pal-intent: one_email one account per email",
    "    if email in taken:",
    "        raise ValueError(email)",
    "    # pal-intent: welcome_mail a new account gets a welcome mail",
    "    # pal-note: [doubt] the mail holds the password",
    "    return send(email)",
    "",
    "",
    "def send(email):",
    "    return email",
    "",
  ].join("\n");
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/accounts.py": code });
  await apply(root, ["app/accounts.py"]);
  const loaded = await loadMapping({ root, cwd: root });
  assert.ok("mapping" in loaded);
  const lines = (slug: string) => doubtsFor(loaded.mapping, slug).map(({ line }) => line);
  assert.deepEqual([lines("admins_only"), lines("one_email"), lines("welcome_mail")], [[], [3], [8]]);
});

test("three refusals merged into one helper keep the value the rule states: no changed-value claim", async (t) => {
  const check = "    # pal-intent: gate @module a request is refused with 403 unless it is allowed\n    if not ok:\n        raise PermissionError(403)\n";
  const before = ["def read(ok):", check + "    return 1", "", "", "def change(ok):", check + "    return 2", "", "", "def drop(ok):", check + "    return 3", ""].join("\n");
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/items.py": before });
  await apply(root, ["app/items.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  const helper = "def allow(ok):\n" + check + "\n\n";
  const call = "    allow(ok)\n";
  write(root, { "app/items.py": [helper + "def read(ok):", call + "    return 1", "", "", "def change(ok):", call + "    return 2", "", "", "def drop(ok):", call + "    return 3", ""].join("\n") });
  assert.doesNotMatch(run(root, "status").stdout, /Changes a value the intent's wording states/);
});

test("an unknown symbol names the near one, and a target still in its quotes says so", async (t) => {
  const root = repository(t, api);
  await apply(root, ["app/routes.py"]);
  const typo = await context("remov", { root, cwd: root, brief: false });
  assert.match(typo.stderr.join("\n") + typo.text, /Did you mean `remove`\?/);
  const quoted = await context("'!admins_remove'", { root, cwd: root, brief: false });
  assert.match(quoted.stderr.join("\n") + quoted.text, /still has its quotes/);
  const slug = await context("!admins_delete", { root, cwd: root, brief: false });
  assert.match(slug.stderr.join("\n") + slug.text, /Near: '!admins_remove'\.\n  List \(every intent\): pal-cli decisions/);
});

// Turn 2.

test("a rule written without its !, a bare file name and a near file name each say what to write", async (t) => {
  const root = repository(t, api);
  await apply(root, ["app/routes.py"]);
  const problem = async (target: string) => { const out = await context(target, { root, cwd: root, brief: false }); return out.stderr.join("\n") + out.text; };
  assert.match(await problem("admins_remove"), /`admins_remove` is an intent: write it '!admins_remove'/);
  assert.match(await problem("[admins_remove]"), /names an intent: write it '!admins_remove'/);
  assert.match(await problem("routes.py:7"), /Did you mean `@app\/routes\.py:7`\?/);
  assert.match(await problem("app/route.py"), /Did you mean `@app\/routes\.py`\?/);
  assert.match(await problem("app/routes.py:999"), /the file has \d+ lines\./);
});

test("a doubt after a routine's closing marker goes to that routine's rule, and a doubt beside no rule reaches approve preview", async (t) => {
  const code = [
    "def reset(token, user):",
    "    # pal-intent: valid_link a reset needs a valid link",
    "    if not token:",
    "        raise ValueError(token)",
    "    # /pal-intent: valid_link",
    "    user.password = token",
    "    # pal-note: [doubt] the link can be used again",
    "    return user",
    "",
    "",
    "def other():",
    "    # pal-note: [doubt] nobody decided this",
    "    return 1",
    "",
  ].join("\n");
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/reset.py": code });
  await apply(root, ["app/reset.py"]);
  const loaded = await loadMapping({ root, cwd: root });
  assert.ok("mapping" in loaded);
  assert.deepEqual(doubtsFor(loaded.mapping, "valid_link").map(({ line }) => line), [7]);
  assert.match(run(root, "approve", "preview", ".").stdout, /Also tell the human\n {2}This doubt sits beside no intent, so no intent's wording carries it to the human: name it in the same message \(a doubt beside an intent goes with that intent\)\.\n {2}\[doubt\] ‘nobody decided this’ at app\/reset\.py:12/);
});

test("with no test runner set, status's next step names no --run, and approve preview of changed says why not", async (t) => {
  const root = repository(t, api);
  await apply(root, ["app/routes.py"]);
  const status = run(root, "status").stdout;
  assert.doesNotMatch(status, /verify [^\n]*--run/);
  assert.match(run(root, "approve", "preview", "changed").stdout + run(root, "approve", "preview", "changed").stderr, /`changed` moves with every edit/);
});

test("the same edit at three places names where the rule's code is now, and a dropped marker is filed under its own rule only", async (t) => {
  const check = "    # pal-intent: own @module only the owner may act on it\n    if not owner:\n        raise PermissionError(403)\n";
  const marked = "    # pal-intent: own @module only the owner may act on it\n    allow(owner)\n";
  const body = (part: string, audit: string) => ["def read(owner):", part + "    return 1", "", "", "def change(owner):", part + "    return 2", "", "", "def drop(owner):", part + "    return 3", "", "",
    "def audit(owner):", audit + "    log(owner)", "    return 4", "", "", "def report(owner):", "    # pal-intent: logged @module every action is logged", "    log(owner)", "    return 5", "", "",
    "def log(owner):", "    return owner", ""].join("\n");
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/items.py": body(check, "    # pal-intent: logged @module every action is logged\n") });
  await apply(root, ["app/items.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/items.py": "def allow(owner):\n    if not owner:\n        raise PermissionError(403)\n\n\n" + body(marked, "") });
  const details = run(root, "review", "!own", "--details").stdout;
  assert.match(details, /changed since its last review, now app\/items\.py:\d+(?:-\d+)?, app\/items\.py:\d+(?:-\d+)?, app\/items\.py:\d+/, details);
  const review = run(root, "review", "app/items.py").stdout;
  assert.match(review, /Intent \[logged\][\s\S]*audit no longer holds the marker of \[logged\]/, review);
  assert.doesNotMatch(review, /Intent \[own\][^\n]*\n(?:(?!\s*Intent )[^\n]*\n)*[^\n]*audit no longer holds the marker/, review);
});

// Turn 3.

test("a flow stage is the call on every path, not one inside a branch: capture and status agree on an unowned marker", async (t) => {
  const code = [
    "def check(password, stored):",
    "    return password == stored",
    "",
    "",
    "def sign_in(user, password):",
    "    found = lookup(user)",
    "    # pal-intent: same_time an unknown user still runs a password check",
    "    if not found:",
    "        check(password, \"dummy\")",
    "        return None",
    "    ok = check(password, found)",
    "    return ok",
    "",
    "",
    "def lookup(user):",
    "    return user",
    "",
  ].join("\n");
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/auth.py": code });
  await apply(root, ["app/auth.py"]);
  const status = run(root, "status", "app/auth.py").stdout;
  assert.doesNotMatch(status, /its place does not/, status);
});

test("a new helper whose callers pass different arguments says so; a whole file names the rules marked around its uses elsewhere", async (t) => {
  const check = "    # pal-intent: own @module only the owner may act on it\n    if not owner:\n        raise PermissionError(403)\n";
  const body = (part: (flag: string) => string) => ["def read(owner):", part("False") + "    return 1", "", "", "def change(owner):", part("True") + "    return 2", ""].join("\n");
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "", "app/items.py": body(() => check),
    "app/extra.py": "def router():\n    return 1\n",
    "app/main.py": "from app import extra\n\n# pal-intent: dev_only the extra routes exist only in development\nif DEV:\n    extra.router()\n",
  });
  await apply(root, ["app/items.py", "app/main.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  const marked = (flag: string) => `    # pal-intent: own @module only the owner may act on it\n    allow(owner, change=${flag})\n`;
  write(root, { "app/items.py": "def allow(owner, *, change):\n    if not owner:\n        raise PermissionError(403)\n\n\n" + body(marked) });
  const review = run(root, "review", "app/items.py").stdout;
  assert.match(review, /its callers pass different arguments \(read: allow\(owner, change=False\); change: allow\(owner, change=True\)\)/);
  assert.match(review, /Needs human decision[\s\S]*its callers pass different arguments/, review);
  const context = await (await import("../../src/cli/context.js")).context("app/extra.py", { root, cwd: root, brief: false });
  assert.match(context.text, /USED BY[^\n]*\n\s+\[dev_only\] “the extra routes exist only in development”\n\s+at (?:@app\/|app\/)main\.py:5 \(router\)/, context.text);
  // A line of a file no PAL file covers, and decisions on that file, name the same rule.
  const line = await (await import("../../src/cli/context.js")).context("app/extra.py:2", { root, cwd: root, brief: false });
  assert.match(line.text, /USED BY[^\n]*\n\s+\[dev_only\]/, line.text);
  assert.match(run(root, "decisions", "app/extra.py").stdout, /Intents marked where other files use this code \(they may decide when it runs\)\n\s+\[dev_only\]/);
  // A word search across decisions, and a file name that is no symbol.
  const slugs = (...words: string[]) => (run(root, "decisions", "--match", words.join(" "), "--json").json as { rules: { slug: string }[] }).rules.map(({ slug }) => slug);
  assert.ok(slugs("DEVELOPMENT", "extra").includes("dev_only"));
  assert.match(run(root, "decisions", "--match", "DEVELOPMENT extra").stdout, /^ {2}app\/main\.py {2}\d+ intents?\n(?: {4}.*\n)*? {4}app\/main\.py:\d+ +\[dev_only\][^\n]*\n {6,}“the extra routes exist only in development/m);
  assert.ok(!slugs("development").includes("own"));
  const missing = await (await import("../../src/cli/context.js")).context("nosuch.py", { root, cwd: root, brief: false });
  assert.match(missing.stderr.join("\n") + missing.text, /`nosuch\.py` names no file PAL reads/);
});

test("verify with no test runner says what to do instead of --run", async (t) => {
  const root = repository(t, { ...api, "tests/test_routes.py": "# pal-proof: admins_remove/refused a non-admin is refused\ndef test_refused():\n    assert True\n" });
  write(root, { "app/routes.py": (api["app/routes.py"] as string).replace("# pal-intent: admins_remove only an admin may remove a user", "# pal-intent: admins_remove only an admin may remove a user") });
  await apply(root, ["app/routes.py", "tests/test_routes.py"]);
  assert.match(run(root, "verify", ".").stdout, /Proof tests not run here: name them in your report\./);
});

// Plan 002 (a Next.js app), turn 1.

test("an import under a tsconfig path alias, through an export * barrel, links a route to its permission check and rule", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript" }),
    "pal/": "",
    "tsconfig.json": '{\n  // the project\'s aliases\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] }, },\n}\n',
    "src/permissions/index.ts": "export * from './team';\nexport * from './website';\n",
    "src/permissions/team.ts": "export function canEditTeam(user: string) {\n  return !!user;\n}\n",
    "src/permissions/website.ts": "export async function canDeleteWebsite(user: string, id: string) {\n  // pal-intent: website_delete only an owner may delete a website\n  return user === id;\n}\n",
    "src/app/api/websites/route.ts": "import { canDeleteWebsite } from '@/permissions';\n\nexport async function DELETE(user: string, id: string) {\n  if (!(await canDeleteWebsite(user, id))) {\n    return 401;\n  }\n  return 200;\n}\n",
  });
  await apply(root, ["src/permissions/website.ts"]);
  const out = await context("src/app/api/websites/route.ts:4", { root, cwd: root, brief: false });
  assert.match(out.text, /RELIES ON \[website_delete\][\s\S]*called at @web\/app\/api\/websites\/route\.ts:4 {2}if \(!\(await canDeleteWebsite\(user, id\)\)\) \{/, out.text);
});

// Plan 002, turn 2.

test("a flow stage through a barrel resolves, a swapped deciding call is the human's, and a security doubt reaches status", async (t) => {
  const route = (check: string) => `import { ${check} } from '@/permissions';\n\nexport async function POST(user: string, id: string) {\n  // pal-intent: share_create only an editor may create a share link\n  if (!(await ${check}(user, id))) {\n    return 401;\n  }\n  return 200;\n}\n`;
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript" }),
    "pal/": "",
    "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }\n',
    "src/permissions/index.ts": "export * from './team';\nexport * from './entity';\n",
    "src/permissions/team.ts": "export function canEditTeam(user: string) {\n  return !!user;\n}\n",
    "src/permissions/entity.ts": "export async function canUpdateEntity(user: string, id: string) {\n  return user === id;\n}\n\nexport async function canManageShare(user: string, id: string) {\n  // pal-note: [doubt] {categories: security} managers only, members lost this\n  return user === id && id.length > 3;\n}\n",
    "src/app/api/share/route.ts": route("canUpdateEntity"),
  });
  await apply(root, ["src/app/api/share/route.ts"]);
  assert.doesNotMatch(run(root, "status", "src/app/api/share/route.ts").stdout, /stage_pending|pending/);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "src/app/api/share/route.ts": route("canManageShare") });
  const review = run(root, "review", "src/app/api/share/route.ts").stdout;
  assert.match(review, /Needs human decision[\s\S]*the call it decides with changed: canUpdateEntity\(…\) → canManageShare\(…\)/, review);
  assert.match(run(root, "status").stdout, /Security note \(1\), in category security, at src\/permissions\/entity\.ts:6/);
  assert.match(run(root, "decisions", "share").stderr + run(root, "decisions", "share").stdout, /not a search word\.\n  See \(intents by their words\): pal-cli decisions --match 'share'/);
});

// Plan 002, turn 3.

test("a route file's context names each handler's deciding rule, and decisions on a file folds source-wide rules", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript" }),
    "pal/": "",
    "src/request.ts": "export function parse(req: string) {\n  // pal-intent: signed_in @source every request needs a signed-in user\n  if (!req) {\n    throw new Error('no');\n  }\n  return req;\n}\n",
    "src/rules.ts": "export function canDelete(user: string) {\n  // pal-intent: delete_owner_only only the owner may delete\n  return user === 'owner';\n}\n\nexport function canView(user: string) {\n  // pal-intent: view_members only members may view\n  return !!user;\n}\n",
    "src/route.ts": "import { parse } from './request';\nimport { canDelete, canView } from './rules';\n\nexport function GET(req: string) {\n  const user = parse(req);\n  if (!canView(user)) {\n    return 401;\n  }\n  return 200;\n}\n\nexport function DELETE(req: string) {\n  const user = parse(req);\n  if (!canDelete(user)) {\n    return 401;\n  }\n  return 200;\n}\n",
  });
  await apply(root, ["src/request.ts", "src/rules.ts"]);
  const out = await context("src/route.ts", { root, cwd: root, brief: false });
  assert.match(out.text, /DECIDES[^\n]*\n\s+GET \(src\/route\.ts:4\)\n\s+\[view_members\] through the call\n[\s\x00]+if \(!canView\(user\)\) \{\n\s+DELETE \(src\/route\.ts:12\)\n\s+\[delete_owner_only\] through the call\n[\s\x00]+if \(!canDelete\(user\)\) \{/, out.text);
  assert.doesNotMatch(out.text, /DECIDES[^\n]*\n[^\n]*signed_in/);
});

// Plan 003, turn 3.

test("a swapped deciding call stays the human's after the new helper carries the rule's marker too", async (t) => {
  const rule = "    # pal-intent: limits @module only a manager at or above the target may act\n";
  const before = ["def allowed(user):", "    return bool(user)", "", "", "def can_manage(user, target):", "    return user >= target", "", "", "def above(user, target):", "    return user > target", "", "",
    "def edit(user, target):", rule + "    return allowed(user) and can_manage(user, target)", "", "", "def remove(user, target):", rule + "    return allowed(user) and can_manage(user, target)", ""].join("\n");
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/users.py": before });
  await apply(root, ["app/users.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  const after = before.replace(rule + "    return allowed(user) and can_manage(user, target)", rule + "    return in_org(user) and can_manage(user, target)")
    .replace(/(def remove[\s\S]*?)return allowed\(user\) and can_manage\(user, target\)/, "$1return in_org(user) and above(user, target)")
    + "\n\n" + rule.replace("    ", "") + "def in_org(user):\n    return allowed(user) and user\n";
  write(root, { "app/users.py": after });
  const review = run(root, "review", "app/users.py").stdout;
  assert.match(review, /Needs human decision[\s\S]*the call it decides with changed: can_manage\(…\) → above\(…\)/, review);
});

test("context lists no CHECKS call whose refusal a rule's marker governs, and a bare word read as a code name says so", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/users.py": "def apply_update(user):\n    # pal-intent: prospect_locked an invited user cannot be edited yet\n    if user.prospect:\n        raise PermissionError(403)\n    return user\n\n\ndef update(user):\n    apply_update(user)\n    return user\n",
  });
  await apply(root, ["app/users.py"]);
  const out = await context("app/users.py:9", { root, cwd: root, brief: false });
  assert.match(out.text, /RELIES ON \[prospect_locked\]/, out.text);
  assert.doesNotMatch(out.text, /CHECKS/, out.text);
  const decisions = run(root, "decisions", "update").stdout;
  assert.match(decisions, /`update` is read as the code name app\/users\.py::update \(function, line 8\), not a search word\.\n {2,4}See \(the intents' wording, searched\): pal-cli decisions --match update/, decisions);
  assert.doesNotMatch(run(root, "review", "resolve", "--help").stdout, /assessed/);
});

test("survey says a file with no function has a PAL file, and counts test files by certain link", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "",
    "app/__init__.py": "",
    "app/extra.py": "def router():\n    return 1\n",
    "app/main.py": "from app import extra\n\n# pal-intent: dev_only the extra routes exist only in development\nif DEV:\n    extra.router()\n",
    "tests/test_extra.py": "from app.extra import router\n\n\ndef test_router():\n    assert router() == 1\n",
  });
  await apply(root, ["app/main.py"]);
  const survey = run(root, "survey").stdout;
  assert.match(run(root, "survey", "--section", "adoption").stdout, /PAL {6}maps 1 of \d+ code files?: no file that defines a function or class has a PAL file yet; 1 file with no function or class has one \(app\/main\.py\)/, survey);
  assert.match(survey, /tests {4}1 test file scanned \(tests\/\*\*\/\*\.py\): 1 reaches the code within 3 certain calls/, survey);
});

// Plan 003, turn 4.

test("init proposes a TypeScript front end by its nested tsconfig, not the root's config scripts as JavaScript", (t) => {
  const root = repository(t, {
    "package.json": "{}\n", "vite.config.js": "export default {};\n", "tailwind.config.js": "export default {};\n",
    "resources/assets/tsconfig.json": "{}\n", "resources/assets/js/app.ts": "export function start() {\n  return 1;\n}\n",
    "resources/assets/js/app.spec.ts": "import { start } from './app';\n\nstart();\n",
  });
  const result = run(root, "init", "--yes", "--json").json as { sources: { path: string; language: string; tests: string[] }[] };
  assert.deepEqual(result.sources.map(({ path, language }) => [path, language]), [["resources/assets", "typescript"]]);
  assert.ok(result.sources[0]!.tests.includes("resources/assets/**/*.spec.ts"), JSON.stringify(result.sources[0]!.tests));
});

test("an exclude ending in /** also covers hidden folders, and a declared refusal says PAL does not follow it by name", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, exclude: ["app/docs/**"] }) + "\n[survey]\nrefusals = [\"authorize\"]\n", "pal/": "",
    "app/docs/.vitepress/theme.py": "def theme():\n    return 1\n",
    "app/playlists.py": "def authorize(ability, item):\n    return item\n\n\ndef delete(item):\n    authorize('delete', item)\n    return 1\n",
  });
  assert.doesNotMatch(run(root, "survey", "--section", "files").stdout, /vitepress/);
  const out = await context("app/playlists.py:6", { root, cwd: root, brief: false });
  assert.match(out.text, /REFUSES[\s\S]*authorize: a refusal \[survey\] declares; a name the framework dispatches at run time is not followed/, out.text);
  assert.match(run(root, "survey", "--part", "kore").stderr, /Did you mean core\?/);
  assert.match(run(root, "docs", "workflw").stderr, /See \(near\): pal-cli docs workflow/);
});

// Plan 004, turn 1.

test("a refusal moved into a helper whose condition names more is the human's: both conditions are shown", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/comments.py": "def update(comment, user):\n    # pal-intent: author_or_admin only the author or an admin may change a comment\n    if comment.user_id != user.id and not user.admin:\n        raise PermissionError(403)\n    return comment\n",
  });
  await apply(root, ["app/comments.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, {
    "app/permissions.py": "def denied(message):\n    # pal-intent: denied_message a refusal names the missing permission\n    if not message:\n        raise ValueError(500)\n    return message\n\n\ndef require_author_or_admin(author_id, user):\n    if author_id != user.id and not (user.admin and user.can_manage):\n        raise PermissionError(403)\n",
    "app/comments.py": "from app.permissions import require_author_or_admin\n\n\ndef update(comment, user):\n    # pal-intent: author_or_admin only the author or an admin may change a comment\n    require_author_or_admin(comment.user_id, user)\n    return comment\n",
  });
  const review = run(root, "review", "app/comments.py").stdout;
  assert.match(review, /Needs human decision[\s\S]*the condition it refuses on moved into require_author_or_admin\(…\), which also names can_manage/, review);
});

test("a condition changed in the routine that holds a closed region is said as changed, not moved into that routine", async (t) => {
  const code = (cond: string) => `def delete_role(role, child, assignment):\n    # pal-intent: role_delete_blocked a role in use cannot be deleted\n    if child:\n        raise ValueError(409)\n\n    if ${cond}:\n        raise ValueError(409)\n    # /pal-intent: role_delete_blocked\n\n    role.delete()\n`;
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/roles.py": code("assignment") });
  await apply(root, ["app/roles.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/roles.py": code("assignment and role.active") });
  const review = run(root, "review", "app/roles.py").stdout;
  assert.doesNotMatch(review, /moved into delete_role/, review);
  assert.match(review, /Needs human decision[\s\S]*condition changed since its last review, now `assignment and role\.active`/, review);
});

test("a condition added around a rule's refusal is the human's; a new check beside it stays the agent's", async (t) => {
  const code = (body: string) => `def delete_role(role, child, assignment):\n    # pal-intent: role_delete_blocked a role in use cannot be deleted\n    if child:\n        raise ValueError(409)\n\n${body}    # /pal-intent: role_delete_blocked\n\n    role.delete()\n`;
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/roles.py": code("    if assignment:\n        raise ValueError(409)\n") });
  await apply(root, ["app/roles.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/roles.py": code("    if role.active:\n        count = assignment.count()\n        if count:\n            raise ValueError(409)\n") });
  const review = run(root, "review", "app/roles.py").stdout;
  assert.match(review, /Needs human decision[\s\S]*a condition added around its refusal since its last review, now `role\.active`: the refusal happens only when it holds/, review);
  run(root, "verify", "app/roles.py");
  assert.match(run(root, "status", "app/roles.py").stdout, /1 for the human/);
  write(root, { "app/roles.py": code("    if assignment:\n        raise ValueError(409)\n    if role.locked:\n        raise ValueError(423)\n") });
  const beside = run(root, "review", "app/roles.py").stdout;
  assert.doesNotMatch(beside, /added around its refusal|Needs human decision/, beside);
});

test("a number written in place of a variable is no stated value, and --match finds a rule by its word's stem", async (t) => {
  const code = (uses: string) => `def save(uses_left):\n    return uses_left\n\n\n# pal-intent: invite_permission inviting needs the invite permission, else 403\ndef invite(user, body):\n    if not user.can_invite:\n        raise PermissionError(403)\n    return save(uses_left=${uses})\n`;
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/invitations.py": code("body.uses") });
  await apply(root, ["app/invitations.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/invitations.py": code("1") });
  const review = run(root, "review", "app/invitations.py").stdout;
  assert.doesNotMatch(review, /written in place of/, review);
  assert.ok((run(root, "decisions", "--match", "invitation", "--json").json as { rules: { slug: string }[] }).rules.some(({ slug }) => slug === "invite_permission"));
});

test("resolve --all closes what it can and leaves the items whose proof tests have not passed", async (t) => {
  const rules = (error: string) => `def a(x):\n    # pal-intent: rule_a a refuses zero\n    if x == 0:\n        raise ${error}(0)\n    return x\n\n\ndef b(y):\n    # pal-intent: rule_b b refuses negatives\n    if y < 0:\n        raise ${error}(1)\n    return y\n`;
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "",
    "app/rules.py": rules("ValueError"),
    "tests/test_rules.py": "from app.rules import a\n\n\n# pal-proof: rule_a/zero zero is refused\ndef test_zero():\n    a(0)\n",
  });
  await apply(root, ["app/rules.py", "tests/test_rules.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/rules.py": rules("TypeError") });
  run(root, "review", "app/rules.py");
  const resolved = run(root, "review", "resolve", "app/rules.py", "--all", "--disposition", "preserved", "--rationale", "the refusals still hold");
  assert.equal(resolved.code, 0, resolved.stderr + resolved.stdout);
  assert.match(resolved.stdout, /Closed 1 review item; left open 1 item whose proof tests need a passing run first/, resolved.stdout);
});

test("FastAPI: a router subclass carries its guards and prefix, a dependency factory is named, and Vue's $t is no unbound handler", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"] }), "pal/": "",
    "app/__init__.py": "",
    "app/routers.py": "from fastapi import APIRouter, Depends\n\n\ndef current_user():\n    return 1\n\n\nclass UserAPIRouter(APIRouter):\n    def __init__(self, prefix=\"\"):\n        super().__init__(prefix=prefix, dependencies=[Depends(current_user)])\n",
    "app/permissions.py": "from fastapi import Depends\n\n\ndef require(perm):\n    return Depends(perm)\n",
    "app/routes.py": "from app.routers import UserAPIRouter\nfrom app.permissions import require\n\nrouter = UserAPIRouter(prefix=\"/households\")\n\n\n@router.get(\"/members\", dependencies=[require(\"manage\")])\ndef members():\n    return []\n",
    "app/main.py": "from fastapi import FastAPI\nfrom app import routes\n\napp = FastAPI()\napp.include_router(routes.router)\n",
  });
  const survey = run(root, "survey", "app/routes.py").stdout;
  assert.match(survey, /GET \/households\/members/, survey);
  assert.match(survey, /current_user/, survey);
  assert.match(survey, /require/, survey);
  const web = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript" }), "pal/": "",
    "src/Hooks.vue": "<template><button @click=\"$t('save')\">x</button></template>\n<script setup lang=\"ts\">\nconst a = 1;\n</script>\n",
  });
  assert.doesNotMatch(run(web, "status").stdout, /template handler/);
});

// Plan 004, turn 2.

test("FastAPI: a package's `from . import x` mounts, a prefix bound to a literal, and a factory's returned dependency run first", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"] }), "pal/": "",
    "app/__init__.py": "",
    "app/main.py": "from fastapi import FastAPI\nfrom app.routes import router\n\napp = FastAPI()\napp.include_router(router)\n",
    "app/permissions.py": "from fastapi import Depends\n\n\nclass RequirePermission:\n    def __init__(self, perm):\n        self.perm = perm\n\n    def __call__(self):\n        # pal-intent: permission_refused a missing permission answers 403\n        if not self.perm:\n            raise PermissionError(403)\n\n\ndef require(perm):\n    return Depends(RequirePermission(perm))\n",
    "app/routes/__init__.py": "from fastapi import APIRouter\n\nfrom . import recipes\n\nrouter = APIRouter(prefix=\"/api\")\nrouter.include_router(recipes.router)\n",
    "app/routes/recipes/__init__.py": "from fastapi import APIRouter\n\nfrom . import shared\n\nprefix = \"/recipes\"\n\nrouter = APIRouter()\nrouter.include_router(shared.router, prefix=prefix)\n",
    "app/routes/recipes/shared.py": "from fastapi import APIRouter\nfrom app.permissions import require\n\nrouter = APIRouter(prefix=\"/shared\")\n\n\n@router.get(\"/{token}\", dependencies=[require(\"view\")])\ndef shared(token: str):\n    return token\n",
  });
  await apply(root, ["app/permissions.py"]);
  assert.match(run(root, "survey", "app/routes/recipes/shared.py").stdout, /GET \/api\/recipes\/shared\/\{token\}/);
  const out = await context("app/routes/recipes/shared.py:8", { root, cwd: root, brief: false });
  assert.match(out.text, /RUNS FIRST[\s\S]*RequirePermission[^\n]*\[permission_refused\]/, out.text);
});

test("a method reached through a typed cached property, and a stage re-exported by a package, resolve", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/__init__.py": "",
    "app/schema/__init__.py": "from .user import PrivateUser\n",
    "app/schema/user.py": "class PrivateUser:\n    @staticmethod\n    def get_directory(user_id):\n        return user_id\n",
    "app/service.py": "class RecipeService:\n    def update_one(self, slug):\n        # pal-intent: lock_owner_only only the owner may lock a recipe\n        if not slug:\n            raise PermissionError(403)\n        return slug\n",
    "app/controller.py": "from functools import cached_property\nfrom app.service import RecipeService\n\n\nclass Base:\n    @cached_property\n    def service(self) -> RecipeService:\n        return RecipeService()\n\n\nclass Controller(Base):\n    def update(self, slug):\n        return self.service.update_one(slug)\n",
    "app/media.py": "from app.schema import PrivateUser\n\n\ndef get_user_image(user_id, file_name):\n    # pal-intent: media_confined a file request stays inside its user's folder\n    user_dir = PrivateUser.get_directory(user_id)\n    if file_name.startswith(\"..\"):\n        raise ValueError(400)\n    return user_dir\n",
  });
  await apply(root, ["app/service.py", "app/media.py"]);
  const out = await context("app/controller.py:13", { root, cwd: root, brief: false });
  assert.match(out.text, /RELIES ON \[lock_owner_only\]/, out.text);
  assert.doesNotMatch(run(root, "verify", "app/media.py").stdout + run(root, "verify", "app/media.py").stderr, /E301/);
  // The wording alone, numbered, for the message to the human.
  const preview = run(root, "approve", "preview", ".", "--wording").stdout;
  assert.match(preview, /^ *1\. /m, preview);
  assert.doesNotMatch(preview, /Also agrees its existing code/);
});

test("a new helper called from another file's marked code names that rule, and the moved condition keeps its parentheses", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/timeline.py": "def update(event, user):\n    # pal-intent: event_author_or_admin only the author or an admin may change an event\n    if event.user_id != user.id and not user.admin:\n        raise PermissionError(403)\n    return event\n",
    "app/permissions.py": "def denied(message):\n    # pal-intent: denied_message a refusal names the missing permission\n    if not message:\n        raise ValueError(500)\n    return message\n",
  });
  await apply(root, ["app/timeline.py", "app/permissions.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, {
    "app/permissions.py": "def denied(message):\n    # pal-intent: denied_message a refusal names the missing permission\n    if not message:\n        raise ValueError(500)\n    return message\n\n\ndef require_author_or_admin(author_id, user):\n    if author_id != user.id and not (user.admin and user.can_manage):\n        raise PermissionError(403)\n",
    "app/timeline.py": "from app.permissions import require_author_or_admin\n\n\ndef update(event, user):\n    # pal-intent: event_author_or_admin only the author or an admin may change an event\n    require_author_or_admin(event.user_id, user)\n    return event\n",
  });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /not \(user\.admin and user\.can_manage\)`/, review);
  assert.match(review, /require_author_or_admin is called by code that enforces \[event_author_or_admin\]/, review);
  assert.doesNotMatch(review, /its marker now governs lines/, review);
});

// Plan 004, turn 3.

test("FastAPI: a controller's base-class dependencies, re-exported with *, run first; a refusal behind a gate names the rules that call it", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"] }), "pal/": "",
    "app/__init__.py": "",
    "app/base/__init__.py": "from .controllers import *\n",
    "app/base/controllers.py": "from fastapi import Depends\n\n\ndef current_user():\n    return 1\n\n\nclass BaseUserController:\n    user: int = Depends(current_user)\n",
    "app/permissions.py": "from fastapi import Depends\n\n\nclass RequirePermission:\n    def __init__(self, perm):\n        self.perm = perm\n\n    def __call__(self):\n        if not self.perm:\n            raise PermissionError(403)\n\n\ndef require(perm):\n    return Depends(RequirePermission(perm))\n",
    "app/routes.py": "from fastapi import APIRouter\nfrom app.base import BaseUserController\nfrom app.permissions import require\n\nrouter = APIRouter(prefix=\"/x\")\n\n\n@controller(router)\nclass Things(BaseUserController):\n    # pal-intent: manage_permission changing things needs the manage permission (403)\n    @router.post(\"/a\", dependencies=[require(\"manage\")])\n    def post_a(self):\n        return 1\n",
    "app/main.py": "from fastapi import FastAPI\nfrom app.routes import router\n\napp = FastAPI()\napp.include_router(router)\n",
  });
  await apply(root, ["app/routes.py"]);
  assert.match(run(root, "survey", "app/routes.py").stdout, /current_user/);
  const out = await context("app/permissions.py", { root, cwd: root, brief: false });
  assert.match(out.text, /behind require, which code marked with \[manage_permission\] calls/, out.text);
});

test("pytest classes named *Tests hold test units, and the first agreement records the stages no rule governs", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "",
    "app/fields.py": "def check(name):\n    # pal-intent: name_required a provider needs a name\n    if not name:\n        raise ValueError(422)\n    return name\n",
    "app/helpers.py": "def clean(text):\n    return text.strip()\n\n\ndef load(text):\n    return clean(text)\n",
    "pal/helpers.pal": "routine clean(text)\n\nroutine load(text)\n  return text|clean\n",
    "tests/test_fields.py": "from app.fields import check\n\n\nclass ProviderTests:\n    # pal-proof: name_required/empty an empty name is refused\n    def test_empty(self):\n        check('')\n",
  });
  await apply(root, ["app/fields.py", "tests/test_fields.py"]);
  assert.doesNotMatch(run(root, "status").stdout, /proof_missing/);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  assert.doesNotMatch(run(root, "review", ".").stdout, /Flow stages/);
});

// Plan 004, turn 4.

test("an override moved into a helper that returns a narrower condition is the human's, and a clean status says where agreement stands", async (t) => {
  const service = (check: string) => `${check.includes("is_site_admin") ? "from app.permissions import is_site_admin\n\n\n" : ""}def can_delete(user, recipe):\n    # pal-intent: delete_owner only the owner or a site admin may delete a recipe\n    if ${check}:\n        return True\n    return recipe.owner == user.id\n`;
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/permissions.py": "def unrelated():\n    return 1\n",
    "app/recipes.py": service("user.admin"),
  });
  await apply(root, ["app/recipes.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  assert.match(run(root, "status").stdout, /All 1 intent agreed\./);
  write(root, {
    "app/permissions.py": "def unrelated():\n    return 1\n\n\ndef is_site_admin(user):\n    return user.admin and user.can_manage\n",
    "app/recipes.py": service("is_site_admin(user)"),
  });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Needs human decision[\s\S]*moved into is_site_admin\(…\), which also names can_manage/, review);
});

test("a rule whose code calls many helpers folds their dependency rows into one line", async (t) => {
  const helpers = ["a", "b", "c", "d", "e", "f"];
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/helpers.py": helpers.map((name) => `def ${name}(x):\n    return x\n`).join("\n\n"),
    "app/rule.py": `from app.helpers import ${helpers.join(", ")}\n\n\ndef act(x):\n    # pal-intent: one_use an invitation works once\n    if not x:\n        raise ValueError(400)\n    return ${helpers.map((name) => `${name}(x)`).join(" + ")}\n`,
  });
  await apply(root, ["app/rule.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  // The rule reworded: every helper its code calls must still hold for the new words.
  const pal = readFileSync(join(root, "pal/rule.pal"), "utf8").replace("an invitation works once", "an invitation link works only once");
  write(root, { "pal/rule.pal": pal });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Dependency impact · \[one_use\] · 6 helpers its code calls \(a, b, c, …\)/, review);
});

// Plan 005 (BookStack, Laravel PHP), turn 1.

test("a lone ... with stage lines below is the open input of a flow: it parses and formats as written", () => {
  const text = "routine login(user)\n  ...\n    !! [waits_for_mfa] a user awaiting MFA is not signed in\n    | awaiting | needs_mfa\n    | ...\n";
  const parsed = parse(text);
  assert.deepEqual(parsed.diagnostics, []);
  const routine = parsed.file.items[0] as { body: { type: string; expression?: { type: string; input: { type: string }; intents: unknown[] } }[] };
  assert.equal(routine.body[0]!.expression?.type, "flow");
  assert.equal(routine.body[0]!.expression?.input.type, "omission");
  assert.equal(routine.body[0]!.expression?.intents.length, 1);
  const formatted = format(text);
  assert.ok(formatted.ok && formatted.text === text, JSON.stringify(formatted));
  // A lone ... with nothing below stays an omission item.
  assert.equal((parse("routine f()\n  ...\n").file.items[0] as { body: { type: string }[] }).body[0]!.type, "omission");
});

const PHP_PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "plugins", "lang", "php");

test("PHP: a promoted or typed property reaches its class's method, a check refuses through its helper, and $this->user is no call of user()", { skip: !existsSync(PHP_PLUGIN) && "needs the PHP plugin's folder beside this package" }, async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "php" }), "pal/": "",
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Repos/PageRepo.php": "<?php\nnamespace App\\Repos;\n\nclass PageRepo\n{\n    public function move($page)\n    {\n        // pal-intent: move_needs_create moving needs create rights where the page goes\n        if (!$page) {\n            throw new \\Exception('not allowed');\n        }\n    }\n}\n",
    "app/Repos/ChapterRepo.php": "<?php\nnamespace App\\Repos;\n\nclass ChapterRepo\n{\n    public function move($chapter)\n    {\n        return $chapter;\n    }\n}\n",
    "app/Http/Controller.php": "<?php\nnamespace App\\Http;\n\nclass Controller\n{\n    protected function checkOwnable($item)\n    {\n        if (!$item) {\n            $this->deny();\n        }\n    }\n\n    protected function deny()\n    {\n        throw new \\Exception('403');\n    }\n}\n",
    "app/Controllers/PageController.php": "<?php\nnamespace App\\Controllers;\n\nuse App\\Http\\Controller;\nuse App\\Repos\\PageRepo;\n\nclass PageController extends Controller\n{\n    public function __construct(protected PageRepo $pageRepo)\n    {\n    }\n\n    public function move($page)\n    {\n        $this->checkOwnable($page);\n        $this->pageRepo->move($page);\n    }\n}\n",
    "app/Guard.php": "<?php\nnamespace App;\n\nclass Guard\n{\n    protected $user;\n\n    public function user()\n    {\n        // pal-intent: token_expiry an expired token is refused\n        if ($this->user === null) {\n            throw new \\Exception('expired');\n        }\n        return $this->user;\n    }\n\n    public function logout()\n    {\n        $this->user = null;\n    }\n}\n",
  });
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  const previous = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => { rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env["PAL_HOME"]; else process.env["PAL_HOME"] = previous; });
  const added = await pluginAdd("lang", PHP_PLUGIN, { root, home, trust: true });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  await apply(root, ["app/Repos/PageRepo.php", "app/Guard.php"]);
  const calls = run(root, "calls", "PageController.move").stdout;
  assert.match(calls, /\$this->pageRepo->move\(\$page\)\s+member\s+pageRepo\.move\s+certain/, calls);
  const out = await context("app/Controllers/PageController.php", { root, cwd: root, brief: false });
  assert.match(out.text, /PageController\.move \(app\/Controllers\/PageController\.php:13\)\s+\[move_needs_create\] through the call[\s\x00]+\$this->pageRepo->move\(\$page\)/, out.text);
  assert.match(out.text, /CHECKS .*\n.*checkOwnable\(\$page\);\n\s+Controller\.checkOwnable refuses at \S+:\d+ \(through deny\):\n[\s\x00]+throw new \\Exception\('403'\)/, out.text);
  const guard = await context("app/Guard.php", { root, cwd: root, brief: false });
  assert.doesNotMatch(guard.text, /Guard\.logout/, guard.text);
});

test("rows the human's agreement keeps are said as kept, no closing step follows them, and --match matches a word's start", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/helpers.py": "def clean(x):\n    return x\n",
    "app/pages.py": "from app.helpers import clean\n\n\ndef restore(page):\n    # pal-intent: old_not_restorable a revision older than a year cannot be restored\n    if page.old:\n        raise ValueError(400)\n    return clean(page)\n\n\ndef purge(page):\n    # pal-intent: removed_purged removed pages are purged after a month\n    if page.removed:\n        raise ValueError(410)\n    return page\n",
  });
  await apply(root, ["app/pages.py"]);
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Agreeing also records \d+ code places as they are today\.\n\s+List \(each of them\): pal-cli review \. --details/, review);
  assert.doesNotMatch(review, /^Closes on verify$/m, review);
  assert.doesNotMatch(review, /review resolve/, review);
  const details = run(root, "review", ".", "--details").stdout;
  assert.doesNotMatch(details, /^Closes on verify$/m, details);
  const matched = run(root, "decisions", ".", "--match", "restor", "--json").json as { rules: { slug: string }[] };
  assert.ok(matched.rules.some(({ slug }) => slug === "old_not_restorable"), JSON.stringify(matched.rules));
  const move = run(root, "decisions", ".", "--match", "move", "--json").json as { rules: { slug: string }[] };
  assert.ok(!move.rules.some(({ slug }) => slug === "removed_purged"), JSON.stringify(move.rules));
});

test("approve preview of files includes a rule declared for the whole source and marked in them; context names a file PAL does not map", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, exclude: ["app/lang/**"] }),
    "pal/_map.pal": "!! [import_needs_permission] importing needs the import permission\n",
    "app/lang/errors.py": "MESSAGES = {}\n",
    "app/imports.py": "def run(user):\n    # pal-intent: import_needs_permission @source importing needs the import permission\n    if not user.can_import:\n        raise PermissionError(403)\n    return user\n",
  });
  const preview = run(root, "approve", "preview", "app/imports.py", "--wording").stdout;
  assert.match(preview, /importing needs the import permission/, preview);
  const out = run(root, "context", "app/lang/errors.py:1");
  assert.match(out.stdout + out.stderr, /is a file PAL does not map \(excluded in pal\.toml, or no source's language\): search the code for what reads it/);
});


// Plan 005, turn 2.

test("a new helper an inherited call reaches names the rules marked at its callers, and a routine-code row is located where it changed", async (t) => {
  const marked = (name: string) => [
    "from app.base import Base",
    "",
    "",
    `class ${name}(Base):`,
    "    def move(self, item):",
    "        # pal-intent: move_needs_delete @source moving an item needs delete rights on it",
    "        self.check_owner(item)",
    "        return item",
    "",
  ].join("\n");
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/base.py": "class Base:\n    def check_owner(self, item):\n        # pal-intent: owner_only only the owner passes\n        if not item.owner:\n            raise PermissionError(403)\n",
    "app/books.py": marked("Books"), "app/pages.py": marked("Pages"),
  });
  await apply(root, ["app/books.py", "app/pages.py", "app/base.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, {
    "app/base.py": "class Base:\n    def check_owner(self, item):\n        # pal-intent: owner_only only the owner passes\n        if not item.owner:\n            raise PermissionError(403)\n\n    def check_move(self, item):\n        if not item.admin:\n            raise PermissionError(403)\n",
    "app/pages.py": marked("Pages").replace("self.check_owner(item)", "self.check_move(item)").replace("        return item", "        item.moved = True\n        return item"),
  });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Base\.check_move is called by code that enforces \[move_needs_delete\]/, review);
  assert.match(review, /\[move_needs_delete\] {2}app\/pages\.py:\d+ {2}Routine code · \[move_needs_delete\] outside its marker, same routine/, review);
  assert.doesNotMatch(review, /app\/books\.py:\d+ {2}Routine code/, review);
  const status = run(root, "status").stdout;
  assert.match(status, /New: new routine in app\/base\.py: Base\.check_move is called by code that enforces \[move_needs_delete\]/, status);
});

test("markers of one rule with different owners say what to write; a mistyped symbol names the near one; --wording carries doubts", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/a/one.py": "def one(x):\n    # pal-intent: shared_limit @package a list holds at most ten items\n    if len(x) > 10:\n        raise ValueError(400)\n    return x\n",
    "app/b/two.py": "def two(x):\n    # pal-intent: shared_limit @source a list holds at most ten items\n    if len(x) > 10:\n        raise ValueError(400)\n    return x\n",
    "app/c.py": "def check(x):\n    # pal-note: [doubt] ten may be too few for imports\n    # pal-intent: import_limit an import holds at most ten items\n    if len(x) > 10:\n        raise ValueError(400)\n    return x\n",
  });
  const captured = await capture(["app/a/one.py", "app/b/two.py"], { root, cwd: root });
  assert.match(captured.text + captured.stderr.join("\n") + JSON.stringify(captured.fields ?? {}), /Every marker of one intent writes the same owner: @package when its files share a folder, @source when they do not/);
  await apply(root, ["app/c.py"]);
  const typo = run(root, "context", "app/c.py::chek");
  assert.match(typo.stdout + typo.stderr, /has no symbol `chek`\. Did you mean `[^`]*app\/c\.py::check`\?/);
  const wording = run(root, "approve", "preview", "app/c.py", "--wording").stdout;
  assert.match(wording, /1\. Intent \(new: not agreed yet\)\n {5}“an import holds at most ten items[\s\S]*ten may be too few for imports/, wording);
});

// Plan 005, turn 3.

test("PHP: a proof tag or marker under a method's #[...] attributes belongs to that method", { skip: !existsSync(PHP_PLUGIN) && "needs the PHP plugin's folder beside this package" }, async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "php", tests: ["tests/**/*.php"] }), "pal/": "",
    "app/Limits.php": "<?php\nnamespace App;\n\nclass Limits\n{\n    #[Pure]\n    // pal-intent: file_limit an upload holds at most ten files\n    public function check($n)\n    {\n        if ($n > 10) {\n            throw new \\Exception('too many');\n        }\n    }\n}\n",
    "tests/LimitsTest.php": "<?php\nnamespace Tests;\n\nclass LimitsTest extends TestCase\n{\n    #[Group('slow')]\n    // pal-proof: file_limit/eleven_refused eleven files are refused\n    public function test_eleven_refused(): void\n    {\n        $this->assertTrue(true);\n    }\n}\n",
  });
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  const previous = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => { rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env["PAL_HOME"]; else process.env["PAL_HOME"] = previous; });
  assert.equal((await pluginAdd("lang", PHP_PLUGIN, { root, home, trust: true })).exitCode, 0);
  const preview = await capture(["app", "tests"], { root, cwd: root });
  const text = preview.text + preview.stderr.join("\n");
  assert.doesNotMatch(text, /E604/, text);
  assert.match(text, /\?\? \[eleven_refused\] eleven files are refused/, text);
});

test("a helper that gained a caller still reaches the rule along its recorded path; a new helper's row names its callers' rules", async (t) => {
  const callers = (n: number) => Array.from({ length: n }, (_, i) => `def use_${i}(x):\n    return gate(x)\n`).join("\n\n");
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/gate.py": "def gate(x):\n    if not x:\n        raise PermissionError(403)\n    return x\n",
    "app/a_many.py": `from app.gate import gate\n\n\n${callers(62)}`,
    "app/z_rule.py": "from app.gate import gate\n\n\ndef wrap(x):\n    return gate(x)\n\n\ndef guarded(x):\n    # pal-intent: needs_gate a guarded call passes the gate first\n    return wrap(x)\n",
    "app/base.py": "class Base:\n    def check_owner(self, item):\n        # pal-intent: owner_only only the owner passes\n        if not item.owner:\n            raise PermissionError(403)\n",
    "app/pages.py": "from app.base import Base\n\n\nclass Pages(Base):\n    def move(self, item):\n        # pal-intent: move_needs_delete moving an item needs delete rights on it\n        self.check_owner(item)\n        return item\n",
  });
  await apply(root, ["app/z_rule.py", "app/base.py", "app/pages.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, {
    "app/a_many.py": `from app.gate import gate\n\n\n${callers(63)}`,
    "app/base.py": "class Base:\n    def check_owner(self, item):\n        # pal-intent: owner_only only the owner passes\n        if not item.owner:\n            raise PermissionError(403)\n\n    def check_move(self, item):\n        if not item.admin:\n            raise PermissionError(403)\n",
    "app/pages.py": "from app.base import Base\n\n\nclass Pages(Base):\n    def move(self, item):\n        # pal-intent: move_needs_delete moving an item needs delete rights on it\n        self.check_move(item)\n        return item\n",
  });
  const review = run(root, "review", ".", "--details").stdout;
  assert.doesNotMatch(review, /\[needs_gate\]/, review);
  // The new helper is an item of the rule its callers enforce, not of the rules its own file marks.
  assert.match(review, /Base\.check_move is called by code that enforces \[move_needs_delete\]/, review);
  assert.doesNotMatch(review, /Routines · app\/base\.py/, review);
});

test("a marker added beside agreed code reopens nothing; review says verify closes the agent item; an unknown slug far from any says so", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "",
    "app/accounts.py": "def register(user):\n    # pal-intent: email_unique an email holds one account\n    if user.taken:\n        raise ValueError(409)\n    user.save()\n    user.attach_default_role()\n    return user\n",
    "tests/test_accounts.py": "from app.accounts import register\n\n\n# pal-proof: email_unique/taken_refused a taken email is refused\ndef test_taken():\n    assert register\n",
  });
  await apply(root, ["app/accounts.py", "tests/test_accounts.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  const marked = readFileSync(join(root, "app/accounts.py"), "utf8").replace("    user.attach_default_role()", "    # pal-intent: default_role a new account gets the default role\n    user.attach_default_role()");
  write(root, { "app/accounts.py": marked });
  const review = run(root, "review", ".").stdout;
  assert.doesNotMatch(review, /· \[email_unique\] ·/, review);
  write(root, { "app/accounts.py": marked.replace("    user.save()", "    user.save(force=True)") });
  const edited = run(root, "review", ".").stdout;
  assert.match(edited, /\[email_unique\] {2}app\/accounts\.py:\d+ {2}changed since its last review/, edited);
  assert.match(edited, /Open items: none for the human; 1 for you\n[\s\S]*Run \(yours close once the map agrees\): pal-cli verify \./, edited);
  const unknown = run(root, "context", "'!no_such_rule'".slice(1, -1));
  assert.match(unknown.stdout + unknown.stderr, /No intent's name is close\.\n  List \(every intent\): pal-cli decisions\n/);
  assert.doesNotMatch(unknown.stdout + unknown.stderr, /Near:/);
});

test("context on a routine names the folder's rules marked in other routines on one line, and CHECKS says what PAL does not follow", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/ctl/queries.py": "def find_visible(slug):\n    if not slug:\n        raise LookupError(404)\n    return slug\n",
    "app/ctl/pages.py": [
      "from app.ctl.queries import find_visible", "", "",
      "def create(user):", "    # pal-intent: create_needs_create @package creating needs create rights", "    if not user.can_create:", "        raise PermissionError(403)", "    return user", "", "",
      "def move(user, slug):", "    page = find_visible(slug)", "    # pal-intent: move_needs_delete @package moving needs delete rights", "    if not user.can_delete:", "        raise PermissionError(403)", "    return page", "",
    ].join("\n"),
    "app/ctl/books.py": "def move(user):\n    # pal-intent: move_needs_delete @package moving needs delete rights\n    if not user.can_delete:\n        raise PermissionError(403)\n    return user\n",
  });
  await apply(root, ["app/ctl/pages.py", "app/ctl/books.py"]);
  const out = await context("app/ctl/pages.py::move", { root, cwd: root, brief: false });
  assert.match(out.text, /\[move_needs_delete\]/, out.text);
  assert.doesNotMatch(out.text, /\[create_needs_create\] marked/, out.text);
  assert.match(out.text, /also package-wide, marked elsewhere in this file: \[create_needs_create\]/, out.text);
  assert.match(out.text, /CHECKS[\s\S]*find_visible\(slug\)[\s\S]*a name the framework dispatches at run time may reach an intent too/, out.text);
});

// Plan 005, turn 4.

test("capture keeps a new rule under its own bodyless routine when new siblings are drafted, and drafts -> self as the class", { skip: !existsSync(PHP_PLUGIN) && "needs the PHP plugin's folder beside this package" }, async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "php" }),
    "pal/Svc.php.pal": "class Svc\n  routine callback(token) -> array\n  ...\n",
    "app/Svc.php": [
      "<?php", "namespace App;", "", "class Svc", "{",
      "    protected function settings(): array", "    {", "        // pal-intent: settings_needed settings are read before a sign-in", "        if (!$this->config()) {", "            throw new \\Exception('no settings');", "        }", "        return [];", "    }", "",
      "    public static function fromJson(array $data): self", "    {", "        // pal-intent: json_needs_name a module needs a name", "        if (!isset($data['name'])) {", "            throw new \\Exception('no name');", "        }", "        return new self();", "    }", "",
      "    protected function callback($token): array", "    {", "        // pal-intent: debug_dump with the debug option on, the details are shown instead of signing in", "        if ($this->config()['dump']) {", "            throw new \\Exception('dump');", "        }", "        return [];", "    }", "",
      "    protected function config(): array", "    {", "        return [];", "    }", "}", "",
    ].join("\n"),
  });
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  const previous = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => { rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env["PAL_HOME"]; else process.env["PAL_HOME"] = previous; });
  assert.equal((await pluginAdd("lang", PHP_PLUGIN, { root, home, trust: true })).exitCode, 0);
  await apply(root, ["app/Svc.php"]);
  const pal = readFileSync(join(root, "pal/Svc.php.pal"), "utf8");
  assert.match(pal, /routine callback\(token\) -> array\n\s+!! \[debug_dump\]/, pal);
  assert.match(pal, /routine settings\(\) -> array\n\s+!! \[settings_needed\]/, pal);
  assert.match(pal, /routine fromJson\(data\) -> Svc\n/, pal);
  assert.equal(run(root, "verify", ".").code, 0, run(root, "verify", ".").stdout);
});

test("a marker written in a helper reopens none of the rules that rely on it; a mistyped plugin or part names the one meant", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/gate.py": "def gate(x):\n    if not x:\n        raise PermissionError(403)\n    return x\n",
    "app/rules.py": "from app.gate import gate\n\n\ndef read(x):\n    # pal-intent: read_gated reading passes the gate\n    return gate(x)\n\n\ndef write(x):\n    # pal-intent: write_gated writing passes the gate\n    return gate(x)\n",
  });
  await apply(root, ["app/rules.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/gate.py": "def gate(x):\n    # pal-intent: gate_refuses an empty value is refused\n    if not x:\n        raise PermissionError(403)\n    return x\n" });
  const review = run(root, "review", ".").stdout;
  assert.doesNotMatch(review, /Dependency impact · \[(read|write)_gated\]/, review);
  const plugin = run(root, "plugin", "trust", "lang", "pytho");
  assert.match(plugin.stdout + plugin.stderr, /Did you mean `python`\?/);
  const part = run(root, "survey", "--part", "nope");
  assert.doesNotMatch(part.stdout + part.stderr, /Did you mean/);
});

// Plan 006 (outline, Koa TypeScript, a policy DSL), turn 1.

const TS = { alias: "app", pal: "pal", path: "src", language: "typescript", tests: ["src/**/*.test.ts"] };

test("a policy declared in top-level code: a new helper its callbacks call names their rules, the moved condition is quoted whole, and context says what a by-name call cannot show", async (t) => {
  const policy = (body: string, helper = "") => [
    "declare const allow: any, User: any, Collection: any, router: any, authorize: any;",
    helper,
    "// pal-intent: write_needs_member writing needs a read-write collection and no viewer",
    "allow(User, \"write\", Collection, (user: any, collection: any) => {",
    body,
    "    throw new Error(\"no\");",
    "  }",
    "  return true;",
    "});",
    "",
    "router.post(\"documents.update\", async (ctx: any) => {",
    "  authorize(ctx.user, \"update\", ctx.document);",
    "});",
    "",
  ].join("\n");
  const old = "  if (\n    collection.permission !== \"rw\" ||\n    user.isViewer\n  ) {";
  const root = repository(t, { "pal.toml": toml(TS), "pal/": "", "src/policy.ts": policy(old) });
  await apply(root, ["src/policy.ts"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "src/policy.ts": policy("  if (needsMembership(user, collection)) {", "function needsMembership(user: any, collection: any) {\n  return collection.permission !== \"rw\" || !user.isMember;\n}\n") });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /needsMembership is called by code that enforces \[write_needs_member\]/, review);
  assert.match(review, /moved into needsMembership\(…\), which also names isMember: now `collection\.permission !== "rw" \|\| !user\.isMember`/, review);
  const out = await context("src/policy.ts:14", { root, cwd: root, brief: false });
  assert.match(out.text, /outside every named routine and marker[^\n]*\n[^\n]*named by a string here/, out.text);
  const topic = run(root, "docs", "workflow", "boundaries");
  assert.equal(topic.code, 0, topic.stderr);
});

test("a test whose title is built at run time is not planned as runnable; a case added since the agreement is no removed tag", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(TS), "pal/": "",
    "src/limits.ts": "export function check(n: number) {\n  // pal-intent: ten_max a list holds at most ten items\n  if (n > 10) {\n    throw new Error(\"too many\");\n  }\n  return n;\n}\n",
    "src/limits.test.ts": "import { check } from \"./limits\";\n\nfor (const n of [11]) {\n  // pal-proof: ten_max/eleven eleven items are refused\n  it(`refuses ${n} items`, () => {\n    expect(() => check(n)).toThrow();\n  });\n}\n",
  });
  await apply(root, ["src/limits.ts", "src/limits.test.ts"]);
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, /title built at run time/, verify);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  const pal = readFileSync(join(root, "pal/limits.pal"), "utf8").replace(/(\?\? \[eleven\][^\n]*\n)/, "$1      ?? [twelve] twelve items are refused\n");
  write(root, { "pal/limits.pal": pal });
  const status = run(root, "status", "src/limits.test.ts").stdout;
  assert.doesNotMatch(status, /A proof tag was removed/, status);
});

// Plan 006, turn 2.

test("capture drafts a flow around a helper PAL cannot name (`and`), names the scan's E604 reason, and context folds rules on an unmarked line", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(TS), "pal/": "",
    "src/utils.ts": "export function and(a: boolean, b: boolean) {\n  return a && b;\n}\n",
    "src/share.ts": [
      "import { and } from \"./utils\";", "",
      "export function canShare(user: any) {", "  // pal-intent: share_needs_member sharing needs a member", "  if (!user.member) {", "    throw new Error(\"no\");", "  }", "  return and(user.a, user.b);", "}", "",
      "export function size(x: number) {", "  if (x > 1) {", "    return 1;", "    // pal-intent: big_refused big values are refused", "  } else if (x > 10) {", "    throw new Error(\"big\");", "  }", "  return 0;", "}", "",
      "export const LIMIT = 10;", "",
    ].join("\n"),
  });
  const preview = await capture(["src/share.ts"], { root, cwd: root });
  const text = preview.text + preview.stderr.join("\n");
  assert.doesNotMatch(text, /E102|E103/, text);
  assert.match(text, /\[share_needs_member\]/, text);
  assert.match(text, /`pal-intent: big_refused` at `[^`]+` governs no code: it has nothing after it in its block/, text);
  write(root, { "src/share.ts": readFileSync(join(root, "src/share.ts"), "utf8").replace("    // pal-intent: big_refused big values are refused\n", "") });
  await apply(root, ["src/share.ts"]);
  const out = await context("src/share.ts:20", { root, cwd: root, brief: false });
  assert.match(out.text, /outside every named routine and marker/, out.text);
  assert.doesNotMatch(out.text, /\[share_needs_member\] marked/, out.text);
  const split = run(root, "decisions", "--match", "share", "member");
  assert.match(split.stdout + split.stderr, /quote several words: pal-cli decisions --match 'share member'/);
});

// Plan 006, turn 3.

test("status and context name a policy file's top-level declarations left unmarked beside marked ones; capture warns of proof tags on run-time titles", async (t) => {
  const policy = [
    "declare const allow: any, User: any, Collection: any;",
    "// pal-intent: read_needs_member reading needs a membership",
    "allow(User, \"read\", Collection, (user: any) => user.member);",
    "",
    "allow(User, \"share\", Collection, (user: any) => user.admin);",
    "",
    "// pal-intent: update_needs_admin updating needs an admin",
    "allow(User, \"update\", Collection, (user: any) => user.admin);",
    "",
  ].join("\n");
  const root = repository(t, {
    "pal.toml": toml(TS), "pal/": "",
    "src/policy.ts": policy,
    "src/policy.test.ts": "for (const role of [\"admin\"]) {\n  // pal-proof: update_needs_admin/admin_updates an admin updates\n  it(`lets ${role} update`, () => {\n    expect(true).toBe(true);\n  });\n}\n",
  });
  const preview = await capture(["src/policy.ts", "src/policy.test.ts"], { root, cwd: root });
  assert.match(preview.text, /Proof tags on tests whose title is built at run time[^\n]*src\/policy\.test\.ts:2/, preview.text);
  await apply(root, ["src/policy.ts", "src/policy.test.ts"]);
  const status = run(root, "status").stdout;
  assert.match(status, /1 top-level call carries no marker beside marked calls of the same name, each perhaps an intent to map \(src\/policy\.ts 1 allow\(\.\.\.\)\)\.\n\s+See \(their lines\): pal-cli context src\/policy\.ts/, status);
  const file = await context("src/policy.ts", { root, cwd: root, brief: false });
  assert.match(file.text, /UNMARKED[^\n]*\n\s+allow\(\.\.\.\) at line 5 \(2 marked\)/, file.text);
  const line = await context("src/policy.ts:5", { root, cwd: root, brief: false });
  assert.doesNotMatch(line.text, /^PAL\s+pal\/policy\.pal:\d+\s+routine /m, line.text);
});

// Plan 006, turn 4.

test("a status that changes nothing leaves the record untouched; context names a working command for folder rules; decisions --all names every rule in force", async (t) => {
  const marked = (name: string, slug: string) => `def ${name}(user):\n    # pal-intent: ${slug} @package ${slug.replace(/_/g, " ")} holds\n    if not user.ok:\n        raise PermissionError(403)\n    return user\n`;
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/ctl/a.py": marked("a", "rule_one") + "\n\n" + marked("a2", "rule_two"),
    "app/ctl/b.py": marked("b", "rule_three") + "\n\n" + marked("b2", "rule_four"),
    "app/ctl/c.py": marked("c", "rule_five"),
    "app/ctl/d.py": "def d(user):\n    return user\n",
  });
  await apply(root, ["app/ctl"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  const old = new Date(Date.now() - 3_600_000);
  const records = recordPaths(root).map((path) => join(root, path));
  assert.ok(records.length);
  for (const record of records) utimesSync(record, old, old);
  run(root, "status");
  for (const record of records) assert.equal(statSync(record).mtimeMs, old.getTime());
  const out = await context("app/ctl/c.py::c", { root, cwd: root, brief: false });
  assert.doesNotMatch(out.text, /pal-cli decisions package/, out.text);
  const all = run(root, "decisions", "app/ctl/c.py", "--all").stdout;
  assert.doesNotMatch(all, /and \d+ more · agreed/, all);
});
