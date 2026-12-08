import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { recordPaths, ENV, commits, git, repository, write } from "../repository.js";

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");

/** A `PATH` holding nothing, so `git` cannot be found. */
function emptyPath(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pal-nogit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pal(cwd: string, args: string[], path?: string) {
  const result = spawnSync(process.execPath, [MAIN, ...args], { cwd, encoding: "utf8", env: path === undefined ? process.env : { ...process.env, PATH: path } });
  // A capture snapshot binds the preview to this checkout's path, so two checkouts' tokens differ by design.
  const out = `${result.stdout}\n--stderr--\n${result.stderr}`.replaceAll(cwd, "<root>").replace(/(--snapshot )[\da-f]{64}/g, "$1<token>");
  return { code: result.status, out };
}

function copy(t: TestContext, from: string, { git: keepGit = true, pal: keepPal = true } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "pal-copy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(from, root, { recursive: true, filter: (source) => {
    const name = source.slice(from.length + 1).split("/")[0];
    return (keepGit || name !== ".git") && (keepPal || name !== ".pal");
  } });
  return root;
}

/** What `init` ignores: local PAL state. */
const GITIGNORE = "/.pal/*\n!/.pal/sdp/\n";

const python = {
  ".gitignore": GITIGNORE,
  "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "src"\nlanguages = ["python"]\ntests = ["src/test_*.py"]\n',
  "pal/app/calc.pal": "routine calc(x)\n  !! [add] increase the value\n    ?? [positive] a positive value grows\n  return x\nroutine halve(x)\n  !! [halve] halve the value\n  return x\n",
  "src/calc.py": "def calc(x):\n    # pal-intent: add increase the value\n    return x + 1\n\n\ndef halve(x):\n    # pal-intent: halve halve the value\n    return x / 2\n",
  "src/test_calc.py": "from calc import calc\n\n\n# pal-proof: add/positive a positive value grows\ndef test_positive():\n    assert calc(1) == 2\n",
};

const typescript = {
  ".gitignore": GITIGNORE,
  "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["typescript"]\ntests = ["src/*.test.ts"]\n',
  "pal/web/share.pal": "routine shareTodo(todo)\n  !! [share_todo] sharing opens a native sheet\n    ?? [native] a title is shared\n  return todo\nroutine shareAgain(todo)\n  !! [retry_share] sharing can be retried\n  return todo\n",
  "src/share.ts": "export function shareTodo(todo: { title: string }) {\n  // pal-intent: share_todo sharing opens a native sheet\n  return todo.title;\n}\n\nexport function shareAgain(todo: { title: string }) {\n  // pal-intent: retry_share sharing can be retried\n  return shareTodo(todo);\n}\n",
  "src/share.test.ts": 'import { shareTodo } from "./share";\n// pal-proof: share_todo/native a title is shared\ntest("sends title", () => shareTodo({ title: "A" }));\n',
};

/** The daily commands of contract H1, run in this order; `audit` is checked separately. */
function daily(file: string, symbol: string, intent: string): string[][] {
  return [
    ["status"], ["status", "--json"], ["review"], ["review", "--details", "--json"], ["decisions"], ["decisions", "--json"],
    ["verify"], ["verify", `!${intent}`, "--json"], ["context", file], ["context", `!${intent}`],
    ["refs", symbol], ["calls", symbol], ["internal", "refs", symbol], ["internal", "calls", symbol], ["capture", file], ["fmt", "--check"], ["outline"], ["survey"],
    ["note", "anything"], ["docs"], ["docs", "workflow"], ["sdp"], ["language", "list"], ["version", "--json"],
    ["approve", "preview", ".", "--name", "portable"], ["init"],
  ];
}

for (const [name, fixture, file, symbol, intent, renamed] of [
  ["Python", python, "src/calc.py", "calc", "add", ["add", "add_one"]],
  ["TypeScript", typescript, "src/share.ts", "shareTodo", "share_todo", ["share_todo", "share_task"]],
] as const) {
  test(`${name}: daily commands give identical output with Git, without .git and without git on PATH`, (t) => {
    const origin = repository(t, {});
    commits(origin, [fixture]);
    // An in-flight change gives review and status something to say.
    const palFile = Object.keys(fixture).find((path) => path.endsWith(".pal"))!;
    write(origin, { [palFile]: fixture[palFile as keyof typeof fixture].replace(`[${renamed[0]}]`, `[${renamed[1]}]`) });
    const withGit = copy(t, origin);
    const noRepository = copy(t, origin, { git: false });
    const noBinary = copy(t, origin);
    const path = emptyPath(t);
    for (const args of daily(file, symbol, renamed[1])) {
      const expected = pal(withGit, args);
      assert.notEqual(expected.code, null, args.join(" "));
      assert.deepEqual(pal(noRepository, args), expected, `without .git: ${args.join(" ")}`);
      assert.deepEqual(pal(noBinary, args, path), expected, `without git on PATH: ${args.join(" ")}`);
    }
    // Daily output never sends the agent to Git.
    assert.doesNotMatch(pal(withGit, ["status"]).out, /\bgit\b|branch|commit/i);
    assert.equal(pal(withGit, ["audit", "--base", "HEAD"]).code, 0);
    for (const [root, env] of [[noRepository, undefined], [noBinary, path]] as const) {
      const audit = pal(root, ["audit", "--base", "HEAD"], env);
      assert.equal(audit.code, 2);
      assert.match(audit.out, /Git|commit/);
    }
  });
}

test("a clone of a mid-way commit reports the committed PAL state, with or without the PAL record", (t) => {
  const origin = repository(t, {});
  commits(origin, [typescript]);
  assert.equal(pal(origin, ["approve", "preview", ".", "--name", "baseline"]).code, 0);
  assert.equal(pal(origin, ["approve", "record", "baseline"]).code, 0);
  git(origin, "add", "--all");
  git(origin, "commit", "--quiet", "--message", "agree baseline");
  // Start a change: reword one intent and move a marker. Commit only the wording, with the record.
  const reworded = typescript["pal/web/share.pal"].replace("sharing can be retried", "sharing can be retried once");
  write(origin, {
    "pal/web/share.pal": reworded,
    "src/share.ts": typescript["src/share.ts"].replace("sharing can be retried", "sharing can be retried once"),
  });
  git(origin, "add", "pal/web/share.pal", "src/share.ts");
  git(origin, "commit", "--quiet", "--message", "half of the change");
  write(origin, { "src/share.ts": readFileSync(join(origin, "src/share.ts"), "utf8").replace("  // pal-intent: share_todo sharing opens a native sheet\n  return todo.title;", "  const title = todo.title;\n  // pal-intent: share_todo sharing opens a native sheet\n  return title;") });
  const committed = copy(t, origin, { pal: false });
  git(committed, "checkout", "--quiet", "--", ".");
  const clone = mkdtempSync(join(tmpdir(), "pal-clone-"));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["clone", "--quiet", origin, clone], { env: ENV }).status, 0);
  for (const args of [["status"], ["review", "--details"], ["decisions"], ["decisions", "--json"]]) {
    assert.deepEqual(pal(clone, args).out, pal(committed, args).out, args.join(" "));
  }
  assert.match(pal(clone, ["decisions"]).out, /retried once/);

  // Without the record, the clone starts fresh from the same markers: nothing is agreed.
  git(clone, "rm", "--quiet", ...recordPaths(clone));
  git(clone, "commit", "--quiet", "--message", "drop the record");
  const fresh = copy(t, clone, { pal: false });
  const decisions = pal(fresh, ["decisions", "--json"]);
  assert.equal(decisions.code, 0, decisions.out);
  assert.doesNotMatch(decisions.out, /"agreed"\s*:\s*true|"status"\s*:\s*"agreed"/);
  assert.deepEqual(pal(fresh, ["decisions"]), pal(copy(t, fresh, { pal: false }), ["decisions"]));
});

test("switching branches keeps each branch's own open items, with .pal retained", (t) => {
  const root = repository(t, {});
  commits(root, [typescript]);
  // Branch A: rename an intent everywhere and close the review.
  git(root, "checkout", "--quiet", "-b", "a");
  for (const path of ["pal/web/share.pal", "src/share.ts", "src/share.test.ts"]) {
    write(root, { [path]: readFileSync(join(root, path), "utf8").replaceAll("share_todo", "share_task") });
  }
  // The rename's review items stay open on branch a (its fixture has no runnable tests): the test is about
  // each branch keeping its own state, not about closing them.
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "rename on a");
  // Branch B: edit the same intent differently, in PAL only, and leave it open.
  git(root, "checkout", "--quiet", "main");
  git(root, "checkout", "--quiet", "-b", "b");
  write(root, { "pal/web/share.pal": typescript["pal/web/share.pal"].replace("[retry_share] sharing can be retried", "[retry_share] sharing retries") });
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "reword on b");
  const seen = new Map<string, string>();
  for (const branch of ["a", "b", "a", "b", "a"]) {
    git(root, "checkout", "--quiet", branch);
    const now = ["status", "review"].map((command) => pal(root, [command]).out).join("\n");
    if (seen.has(branch)) assert.equal(now, seen.get(branch), `revisit ${branch}`);
    else seen.set(branch, now);
    // Each branch agrees with a checkout that never saw the other branch.
    const isolated = copy(t, root, { pal: false });
    assert.equal(["status", "review"].map((command) => pal(isolated, [command]).out).join("\n"), now, `isolated ${branch}`);
  }
  assert.doesNotMatch(seen.get("a")!, /sharing retries/);
  assert.match(seen.get("b")!, /sharing retries/);
  assert.doesNotMatch(seen.get("b")!, /share_task/);
});

test("deleting local PAL state leaves open and agreed items unchanged", (t) => {
  for (const fixture of [python, typescript]) {
    const root = repository(t, fixture);
    const palFile = Object.keys(fixture).find((path) => path.endsWith(".pal"))!;
    const [from, to] = fixture === python ? ["add", "add_one"] : ["share_todo", "share_task"];
    assert.equal(pal(root, ["approve", "preview", ".", "--name", "baseline"]).code, 0);
    assert.equal(pal(root, ["approve", "record", "baseline"]).code, 0);
    assert.equal(pal(root, ["status"]).code, 0);
    // An unclosed rename in PAL only: history pairs it, and so does the marker it left behind.
    write(root, { [palFile]: readFileSync(join(root, palFile), "utf8").replace(`[${from}]`, `[${to}]`) });
    const commands = [["status"], ["review", "--details"], ["decisions"], ["verify"]];
    const expected = commands.map((args) => pal(root, args));
    assert.match(expected[1]!.out, new RegExp(`Intent slug mismatch · PAL \\[${to}\\] → code marker \\[${from}\\]`));
    for (const removed of [[".pal/cache"], [".pal/bindings.json"], [".pal/cache", ".pal/bindings.json"], [".pal"]]) {
      for (const path of removed) rmSync(join(root, path), { recursive: true, force: true });
      commands.forEach((args, index) => assert.deepEqual(pal(root, args), expected[index], `${removed.join(", ")}: ${args.join(" ")}`));
    }
  }
});
