import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { commits, repository, write } from "../repository.js";
import { unwrap } from "./run.js";

// What a run whose files did not change must not do again, said by counting (PAL_TIMING=1), never by timing.

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");

const DEPS = [
  "from fastapi import HTTPException",
  "",
  "",
  "def require_owner(user):",
  "    # pal-intent: admin_only Only an admin lists the items.",
  "    if not user.admin:",
  "        raise HTTPException(403, \"admin only\")",
  "    return user",
  "",
].join("\n");

const MAIN_PY = [
  "from fastapi import Depends, FastAPI",
  "",
  "from app.gates import require_owner",
  "",
  "app = FastAPI()",
  "",
  "",
  "@app.get(\"/items\", dependencies=[Depends(require_owner)])",
  "def list_items():",
  "    return helper()",
  "",
  "",
  "def helper():",
  "    return []",
  "",
].join("\n");

const FILES = {
  ".gitignore": "/.pal/*\n",
  "pal.toml": [
    "[project]", "name = \"items\"", "",
    "[[sources]]", "alias = \"api\"", "pal = \"pal/api\"", "path = \"app\"", "languages = [\"python\"]",
    "tests = [\"tests/**/*.py\"]", "frameworks = [\"fastapi\"]", "",
  ].join("\n"),
  "pal/_map.pal": "",
  "pal/api/_map.pal": "",
  "app/__init__.py": "",
  "app/gates.py": DEPS,
  "app/main.py": MAIN_PY,
  "tests/test_items.py": "from app.main import list_items\n\n\ndef test_list_items():\n    assert list_items() == []\n",
};

/** Files settled long enough for the scan catalog to vouch for them. */
function settle(root: string, ...paths: string[]): void {
  const old = new Date(Date.now() - 60_000);
  for (const path of paths) utimesSync(join(root, path), old, old);
}

function project(t: TestContext): string {
  const root = repository(t, FILES);
  settle(root, ...Object.keys(FILES));
  return root;
}

/** A command's output and its work counters, from the `pal-timing` lines. */
function counted(root: string, ...args: string[]): { stdout: string; counts: Record<string, number> } {
  const result = spawnSync(process.execPath, [MAIN, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, PAL_TIMING: "1" } });
  assert.notEqual(result.status, 2, result.stderr);
  const counts: Record<string, number> = {};
  for (const line of result.stderr.split("\n").filter((one) => one.startsWith("pal-timing "))) {
    for (const [, n, name] of line.matchAll(/(\d+) ([a-z][a-z ]*[a-z])(?=,|\))/g)) counts[name!] = Number(n);
  }
  assert.ok("files scanned" in counts, `no counters in stderr: ${result.stderr}`);
  return { stdout: unwrap(result.stdout), counts };
}

test("PAL_TIMING=1 prints one line per phase, with milliseconds and the work counted", (t) => {
  const root = project(t);
  const result = spawnSync(process.execPath, [MAIN, "status"], { cwd: root, encoding: "utf8", env: { ...process.env, PAL_TIMING: "1" } });
  const phases = result.stderr.split("\n").filter((line) => line.startsWith("pal-timing ")).map((line) => line.split(" ")[1] === "read" ? "read cache" : line.split(" ")[1]);
  assert.deepEqual(phases, ["start", "walk", "read cache", "parse", "graph", "rules", "render"]);
  assert.match(result.stderr, /^pal-timing parse \d+ ms \(\d+ files scanned, \d+ files parsed for queries\)$/m);
  const quiet = spawnSync(process.execPath, [MAIN, "status"], { cwd: root, encoding: "utf8", env: { ...process.env, PAL_TIMING: "" } });
  assert.doesNotMatch(quiet.stderr, /pal-timing/, "silent without PAL_TIMING=1");
});

test("a second run of an unchanged tree scans and parses 0 files and builds no reference graph or entry points", (t) => {
  const root = project(t);
  const first = counted(root, "context", "app/gates.py:6");
  assert.ok(first.counts["files scanned"]! > 0 && first.counts["graphs built"] === 1 && first.counts["entry point sets built"] === 1, JSON.stringify(first.counts));
  for (const args of [["context", "app/gates.py:6"], ["status"], ["status", "app/gates.py"], ["internal", "refs", "@api/gates::require_owner"], ["survey"], ["survey", "app/main.py"]]) {
    counted(root, ...args);
    const again = counted(root, ...args);
    assert.equal(again.counts["files scanned"], 0, `${args.join(" ")} scans nothing`);
    assert.equal(again.counts["files parsed for queries"], 0, `${args.join(" ")} parses nothing`);
    assert.equal(again.counts["graphs built"], 0, `${args.join(" ")} builds no graph`);
    assert.equal(again.counts["entry point sets built"], 0, `${args.join(" ")} finds the entry points in the cache`);
    assert.equal(again.counts["site files resolved"], 0, `${args.join(" ")} resolves no site again`);
    // Context's test reach and typed uses (plan 056/002), like every derived fact, are read, not computed again.
    assert.equal(again.counts["derived facts computed"], 0, `${args.join(" ")} computes no derived fact again`);
  }
});

test("editing one function body scans and parses that file alone and resolves only its sites again", (t) => {
  const root = project(t);
  counted(root, "context", "app/gates.py:6");
  write(root, { "app/main.py": MAIN_PY.replace("    return []", "    items = []\n    return items") });
  settle(root, "app/main.py");
  const edited = counted(root, "context", "app/gates.py:6");
  assert.equal(edited.counts["files scanned"], 1);
  assert.equal(edited.counts["files parsed for queries"], 1, "the framework's queries parse the edited file once");
  assert.equal(edited.counts["site files resolved"], 1, "the other files keep their resolution");
  assert.equal(edited.counts["graphs built"], 1);
});

test("a run from the cache prints what a run without it prints, after an edit too", (t) => {
  const root = project(t);
  const commands = [["context", "app/gates.py:6"], ["survey"], ["survey", "--section", "entry-points"], ["internal", "refs", "@api/main::list_items"], ["status", "app/main.py"]];
  const fresh = () => commands.map((args) => {
    rmSync(join(root, ".pal", "cache"), { recursive: true, force: true });
    return counted(root, ...args).stdout;
  });
  const cold = fresh();
  const warm = commands.map((args) => counted(root, ...args).stdout);
  assert.deepEqual(warm, cold);
  write(root, { "app/main.py": MAIN_PY.replace("def helper():", "def helper():\n    \"\"\"No items yet.\"\"\"") });
  settle(root, "app/main.py");
  const afterEdit = commands.map((args) => counted(root, ...args).stdout);
  assert.deepEqual(afterEdit, fresh());
});

// Many agreed rules that state a value, each in its own file: what one run does per rule, or per open item.
const RULES = ["title", "label", "note", "tag", "slug", "caption"];
const ruleFiles = (words: string, limit: string): Record<string, string> => Object.fromEntries(RULES.flatMap((name) => [
  [`src/${name}.js`, `export function check_${name}(value) {\n  // pal-intent: ${name}_size @module a ${name} ${words} 1 to ${limit} characters\n` +
    `  const text = value.trim();\n  if (!text || text.length > 200) throw new Error("bad");\n  return text;\n}\n`],
  [`pal/web/${name}.js.pal`, `!! [${name}_size] a ${name} ${words} 1 to ${limit} characters\n\nroutine check_${name}(value)\n`],
]));
const WEB = {
  ".gitignore": "/.pal/*\n",
  "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n',
  "pal/_map.pal": "",
  "pal/web/_map.pal": "",
};

function agreedRules(t: TestContext): string {
  const root = repository(t, { ...WEB, ...ruleFiles("is", "200") });
  const recorded = spawnSync(process.execPath, [MAIN, "approve", ".", "--record"], { cwd: root, encoding: "utf8" });
  assert.equal(recorded.status, 0, recorded.stdout);
  counted(root, "status");
  return root;
}

test("a run with every rule reworded reads the code for their old values once, not once per rule", (t) => {
  const root = agreedRules(t);
  write(root, ruleFiles("has", "300"));
  const status = counted(root, "status", ".");
  assert.match(status.stdout, /Open items: 6 for the human/);
  assert.equal(status.counts["tree passes"], 1, "one pass of the tree for all six reworded rules");
  // The answer is the one a pass per rule gave: each rule's old value is named where the code still holds it.
  // (Every file holds 200: the first six lines in file order, then "...".)
  const places = [...RULES].sort().map((name) => `src/${name}.js:4`).join(", ");
  for (const name of RULES) assert.ok(status.stdout.includes(`[${name}_size] changed 200 to 300: the old value still appears at ${places}, ....`), status.stdout);
  const unchanged = agreedRules(t);
  write(unchanged, ruleFiles("has", "200"));
  assert.equal(counted(unchanged, "status", ".").counts["tree passes"], 1, "a wording that keeps its values still needs one pass");
});

test("a warm run reads no governed source file for the rules' code evidence and records nothing again", (t) => {
  const root = agreedRules(t);
  counted(root, "status", ".");
  const again = counted(root, "status", ".");
  assert.equal(again.counts["source files read"], 0, "the rules' code, routine code and proof tests come from the store");
  assert.equal(again.counts["tree passes"], 0, "no rule was reworded: no value search");
  assert.equal(again.counts["files listed"], counted(root, "review", ".").counts["files listed"], "status maps the tree once, as review does");
});

test("verify maps the tree more than once in a run and reads each scan and stored fact once", (t) => {
  const root = project(t);
  counted(root, "verify", ".");
  const again = counted(root, "verify", ".");
  assert.equal(again.counts["scans read"], counted(root, "status").counts["scans read"], "one read per catalogued file, as a command that maps the tree once");
  assert.equal(again.counts["files scanned"], 0);
});

/**
 * Every file under `.pal`, with its size and modification time: what a read-only run must leave as it was. The command
 * log (`.pal/log`) records every run, a read-only one too, and is left aside.
 */
function palFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${item.name}`;
      if (path === ".pal/log") continue;
      if (item.isDirectory()) walk(path);
      else { const { size, mtimeMs } = statSync(join(root, path)); out.push(`${path} ${size} ${mtimeMs}`); }
    }
  };
  walk(".pal");
  return out.sort();
}

test("audit reads the stored scans of both sides, scans only the files that differ from them, and writes nothing", (t) => {
  const root = project(t);
  commits(root, [{}]);
  write(root, { "app/main.py": MAIN_PY.replace("return []", "return [1]") });
  settle(root, "app/main.py");
  counted(root, "status", ".");
  const before = palFiles(root);
  const audit = counted(root, "audit", "--base", "HEAD");
  assert.equal(audit.counts["files scanned"], 1, "the base's app/main.py differs from every stored scan; the rest are read");
  assert.ok(audit.counts["files parsed for queries"]! <= 1, "at most that file is parsed for the framework's queries");
  assert.deepEqual(palFiles(root), before, "audit stores nothing: no scan, catalog, fact or base entry");
  const again = counted(root, "audit", "--base", "HEAD");
  assert.equal(again.counts["files scanned"], 1);
  assert.equal(again.stdout, audit.stdout);
});
