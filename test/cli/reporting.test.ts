import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { commits, repository, write } from "../repository.js";
import { run } from "./run.js";

type Json = Record<string, any>;
const json = (root: string, ...args: string[]): Json => {
  const result = run(root, ...args, "--json");
  assert.ok(result.json, result.stderr);
  return result.json as Json;
};

function fixture(t: TestContext): string {
  const files: Record<string, string> = {
    "pal.toml": '[project]\nname = "report"\n[[sources]]\nalias = "todo"\npal = "pal/todo"\npath = "app"\nlanguages = ["python"]\n[[sources]]\nalias = "other"\npal = "pal/other"\npath = "other"\nlanguages = ["python"]\n',
    "other/ok.py": "def ok(): ...\n", "pal/other/ok.pal": "routine ok()\n",
  };
  for (const [path, slugs] of Object.entries({ "top": ["top_one", "top_two"], "auth/a": ["a"], "auth/b": ["b"], "integration/deep/x": ["x"] })) {
    files[`app/${path}.py`] = "def work(): ...\n";
    files[`pal/todo/${path}.pal`] = `routine work()\n${slugs.map((slug) => `  !! [${slug}] Must enforce ${slug}`).join("\n")}\n`;
  }
  files["pal/todo/missing/nested/module.pal"] = "routine work()\n  !! [missing] Must enforce missing\n";
  return repository(t, files);
}

test("coverage separates blank and unsupported workspaces from scanned code", (t) => {
  const root = repository(t, { "src/": "" });
  assert.equal(run(root, "init", "--yes").code, 0);
  write(root, { "src/main.mjs": "export function main() { return 1; }\n" });
  const blank = run(root, "verify", "--depth", "1");
  assert.equal(blank.code, 0);
  assert.match(blank.stdout, /0 registered sources.*0 code files/);
  assert.match(blank.stdout, /pal-cli init --help/);
  assert.doesNotMatch(blank.stdout, /PAL conformance and proof tags checked/);
  assert.equal(run(root, "verify", "--design", "--details", "--require-code").code, 1);
  rmSync(join(root, "src/main.mjs"));
  write(root, { "src/main.cts": "export = () => 1;\n", "src/main.test.mjs": "" });
  assert.equal(run(root, "init", "--source", "app=src:javascript").code, 0);
  assert.match(run(root, "verify").stdout, /No code scanned in src\. /);
  assert.equal(run(root, "verify", "--depth", "1", "--require-code").code, 1);
  write(root, { "src/main.mjs": "export function main() { return 1; }\n" });
  const check = run(root, "verify", "--depth", "1", "--require-code", "--json");
  assert.equal(check.code, 0, check.stderr || check.stdout);
  assert.deepEqual((check.json as Json).coverage, {
    sources: [{ alias: "app", path: "src", language: "javascript", code_files: 1, test_files: 1 }],
    code_files: 1, test_files: 1, mapped_files: 0, portable: true,
  });
});

test("reporting: counts, depth, folder and direct-file buckets conserve findings", (t) => {
  const root = fixture(t);
  const args = ["verify", "--depth", "1", "--code", "E401"];
  const all = json(root, ...args);
  assert.equal(all.view, "summary");
  assert.equal(all.errors[0].items, 6);
  assert.equal(all.errors[0].files, 5);
  assert.deepEqual(all.errors[0].entries.map((n: Json) => [n.path, n.deeper]), [["@todo", 2]]);
  const source = json(root, ...args, "@todo");
  assert.deepEqual(source.errors[0].entries.map((n: Json) => [n.path, n.type, n.items, n.files]), [
    ["@todo", "files", 2, 1], ["@todo/auth", "directory", 2, 2], ["@todo/integration", "directory", 1, 1], ["@todo/missing", "directory", 1, 1],
  ]);
  assert.match(run(root, ...args, "@todo/auth").stdout, /\(files directly in this folder\)  2 items, 2 files/);
  assert.match(run(root, ...args, "@todo").stdout, /auth\/ {2}\d+ items?, \d+ files?\n/);
  const depth = json(root, ...args, "@todo", "--depth", "2");
  assert.equal(depth.errors[0].entries.find((n: Json) => n.path === "@todo/integration").entries[0].deeper, 0);
  const expanded = json(root, ...args, "--depth", "-1");
  const direct: Json[] = [];
  const collect = (nodes: Json[]) => { for (const n of nodes) { if (n.type === "files") direct.push(n); collect(n.entries ?? []); } };
  collect(expanded.errors[0].entries);
  assert.equal(direct.reduce((sum, n) => sum + n.items, 0), 6);
  assert.equal(direct.reduce((sum, n) => sum + n.files, 0), 5);
  assert.equal(json(root, ...args, "--depth", "3").errors[0].items, 6);
  assert.equal(json(root, ...args, "--depth", "5").errors[0].items, 6);
});

test("reporting: pages sort filenames and keep full counts and failure status", (t) => {
  const root = fixture(t);
  const args = ["verify", "--depth", "1", "@todo/auth", "--code", "E401", "--files", "--limit", "1"];
  const first = json(root, ...args);
  const bucket = first.errors[0].entries[0];
  assert.equal(bucket.page.total, 2);
  assert.deepEqual(bucket.entries.map((n: Json) => n.path), ["@todo/auth/a.py"]);
  assert.match(bucket.page.next, /verify.*--code E401.*@todo\/auth --files --offset 1 --limit 1/);
  const second = json(root, ...args, "--offset", "1");
  assert.equal(second.errors[0].items, 2);
  assert.equal(second.ok, false);
  assert.deepEqual(second.errors[0].entries[0].entries.map((n: Json) => n.path), ["@todo/auth/b.py"]);
  assert.equal(second.errors[0].entries[0].page.next, null);
  const empty = json(root, ...args, "--offset", "99");
  assert.equal(empty.errors[0].items, 2);
  assert.deepEqual(empty.errors[0].entries[0].entries, []);
  assert.equal(run(root, ...args, "--offset", "99").code, 1);
});

test("reporting: argv pages preserve a mixed batch from a subdirectory", (t) => {
  const root = fixture(t);
  write(root, {
    "app/auth/unselected.py": "def work(): ...\n",
    "pal/todo/auth/unselected.pal": "routine work()\n  !! [unselected] Must enforce unselected\n",
  });
  const cwd = join(root, "app", "auth");
  const scope = ["a.py", "b.py", "@other"];
  const first = json(cwd, "verify", "--depth", "1", "--code", "E401", "--depth", "2", ...scope, "--files", "--limit", "1");
  const bucket = first.errors[0].entries[0].entries[0].entries[0];
  assert.deepEqual(bucket.page.next_argv, ["pal-cli", "verify", "--code", "E401", "--depth", "2", ...scope, "--files", "--offset", "1", "--limit", "1"]);
  const next = json(cwd, ...bucket.page.next_argv.slice(1));
  assert.deepEqual(next.scope.targets, scope);
  assert.equal(next.errors[0].items, 2);

});

test("reporting: code filters cannot hide failures, basic mode and file details stay distinct", (t) => {
  const root = fixture(t);
  const filtered = json(root, "verify", "--depth", "1", "--code", "E306");
  assert.equal(filtered.matching.errors, 0);
  assert.ok(filtered.totals.errors > 0);
  assert.equal(filtered.ok, false);
  assert.equal(filtered.verification, undefined);
  assert.equal(run(root, "verify", "--depth", "1", "--code", "E306").code, 1);
  const basic = json(root, "verify", "--design", "--depth", "1", "--code", "E401");
  assert.equal(basic.ok, true);
  assert.equal(basic.verification, undefined);
  assert.match(run(root, "verify", "--design", "--depth", "1", "--details").stdout, /^verify: workspace --details --depth 1 --design\n\n(?:--details adds[^\n]*\n\n)?Summary\n  Map \(design check\): /);
  const file = json(root, "verify", "--depth", "1", "app/top.py");
  const pal = json(root, "verify", "--depth", "1", "pal/todo/top.pal");
  assert.equal(file.view, "detail");
  assert.equal(file.errors.length, 2);
  assert.deepEqual(file.errors, pal.errors);
  assert.match(run(root, "verify", "--depth", "1", "pal/todo/top.pal").stdout, /E401  Intent has no enforcement point\.\n {4}at pal\/todo\/top\.pal:2/);
  const passed = json(root, "verify", "--depth", "1", "@other");
  assert.equal(passed.ok, true);
  assert.match(passed.verification, /proof tags checked.*Run tests separately.*review their assertions/);
  const text = run(root, "verify", "--depth", "1", "@other", "--details");
  assert.equal(text.code, 0);
  assert.match(text.stdout.split("\n")[0]!, /^verify: other --details --depth 1$/);
  // The old header's verdict sentence is the plain view's Summary line now.
  assert.match(text.stdout, /\nSummary\n {2}Map: agrees with the code\n/);
  const detail = json(root, "verify", "--depth", "1", "--details");
  assert.equal(detail.view, "detail");
  assert.equal(detail.errors.length, detail.totals.errors);
});

test("reporting: missing modules are reachable by expected code and PAL paths", (t) => {
  const root = fixture(t);
  for (const target of ["@todo/missing", "app/missing", "pal/todo/missing"]) {
    const check = json(root, "verify", "--depth", "1", target);
    assert.equal(check.totals.errors, 2, target);
    const status = json(root, "status", target);
    assert.equal(status.counts.implement, 2, target);
  }
  assert.equal(json(root, "verify", "--depth", "1", "@todo/missing/nested/module.py").view, "detail");
  assert.match(run(root, "status", "@todo/missing/nested/module.py").stdout, /create app\/missing\/nested\/module.py/i);
  const palDir = json(root, "verify", "--depth", "1", "pal/todo/auth", "--files");
  assert.equal(palDir.errors[0].entries[0].entries[0].path, "pal/todo/auth/a.pal");
});

test("reporting: invalid options and syntax/configuration findings cannot disappear", (t) => {
  const root = fixture(t);
  for (const command of ["verify", "--design", "--depth", "1", "status"]) {
    for (const options of [["--depth", "0"], ["--depth", "-2"], ["--depth", "1.5"], ["--depth", "x"], ["--files", "--limit", "0"], ["--offset", "1"], ["--files", "--offset", "-1"]]) {
      assert.equal(run(root, command, ...options).code, 2, `${command} ${options}`);
    }
  }
  assert.equal(run(root, "verify", "--design", "--depth", "1", "--code", "E999").code, 2);
  write(root, { "pal/todo/top.pal": "routine broken(:\n" });
  // A PAL file that does not parse stops a check of its own scope; a check of another scope counts it, never hides it.
  const syntax = run(root, "verify", "@todo", "--code", "E401", "--json");
  assert.equal(syntax.code, 2);
  assert.ok((syntax.json as Json).errors.some((item: Json) => /^E1/.test(item.code)));
  const elsewhere = run(root, "verify", "@other", "--code", "E401", "--json");
  assert.equal(elsewhere.code, 0, elsewhere.stdout);
  assert.ok((elsewhere.json as Json).elsewhere.codes.some((code: string) => /^E1/.test(code)));
  rmSync(join(root, "pal.toml"));
  const config = run(root, "verify", "--design", "--depth", "1", "--code", "E401", "--json");
  assert.equal(config.code, 2);
  assert.equal((config.json as Json).errors[0].code, "E001");
});

test("status reporting groups work and PAL changes, retains global warnings and removed-file details", (t) => {
  const files: Record<string, string> = { "pal.toml": '[project]\nname="gone"\n[[sources]]\nalias="todo"\npal="pal/todo"\npath="app"\nlanguages=["python"]\n', "app/gone.py": "def gone(): ...\n", "pal/todo/gone.pal": "routine gone()\n" };
  const removed = repository(t, {});
  commits(removed, [files]);
  rmSync(join(removed, "pal/todo/gone.pal"));
  assert.equal(json(removed, "audit", "--base", "HEAD", "pal/todo/gone.pal").pal_changes[0].pal.line, null);
  assert.equal(json(removed, "audit", "--base", "HEAD", "app/gone.py").pal_changes.length, 1);
});

test("reporting: default file pages are bounded even at collapsed displayed directories", (t) => {
  const root = fixture(t);
  const files: Record<string, string> = {};
  for (let i = 0; i < 53; i++) {
    const name = `event_${String(i).padStart(2, "0")}`;
    files[`app/logs/${name}.py`] = "def work(): ...\n";
    files[`pal/todo/logs/${name}.pal`] = `routine work()\n  !! [${name}] Must enforce ${name}\n`;
  }
  write(root, files);
  const first = json(root, "verify", "--depth", "1", "@todo", "--code", "E401", "--files");
  const logs = first.errors[0].entries.find((n: Json) => n.path === "@todo/logs");
  assert.equal(logs.deeper, 0);
  assert.equal(logs.entries[0].entries.length, 50);
  assert.equal(logs.entries[0].page.total, 53);
  assert.equal(logs.items, 53);
  const next = logs.entries[0].page.next as string;
  const continued = run(root, ...next.split(" ").slice(1), "--json");
  assert.equal(continued.code, 1);
  const page = (continued.json as Json).errors[0].entries[0];
  assert.equal(page.entries.length, 3);
  assert.equal(page.page.next, null);
  assert.equal(page.items, 53);
});

test("reporting: workspace and source map findings stay reachable: the workspace lists them, a directory inside the maps counts them elsewhere", (t) => {
  const root = fixture(t);
  write(root, { "pal/_map.pal": "!! [workspace_rule] Must enforce workspace rule\n", "pal/todo/_map.pal": "!! [source_rule] Must enforce source rule\n" });
  const whole = json(root, "verify", "--depth", "1", ".", "--code", "E401", "--depth", "-1", "--files");
  assert.equal(whole.matching.errors, 8);
  // A directory inside the maps: its own two intents; a map's intent with no marker anywhere is the workspace's.
  const scoped = json(root, "verify", "--depth", "1", "@todo/auth", "--code", "E401");
  assert.equal(scoped.matching.errors, 2);
  assert.ok(scoped.elsewhere.codes.includes("E401"));
  assert.equal(json(root, "verify", "--depth", "1", "pal/todo/auth", "--code", "E401").matching.errors, 2);
  assert.deepEqual(json(root, "verify", "--depth", "1", "app/auth/a.py").errors, json(root, "verify", "--depth", "1", "pal/todo/auth/a.pal").errors);
  const paths: string[] = [];
  const collect = (nodes: Json[]) => { for (const n of nodes) { if (n.type === "file") paths.push(n.path); collect(n.entries ?? []); } };
  collect(whole.errors[0].entries);
  assert.ok(paths.includes("pal/_map.pal"));
  assert.ok(paths.includes("pal/todo/_map.pal"));
  for (const path of paths) assert.equal(json(root, "verify", "--depth", "1", path).view, "detail", path);
  // The source holds its map whole: the source rule's finding is its own, the workspace rule's is not.
  assert.equal(json(root, "verify", "--depth", "1", "@todo", "--code", "E401").matching.errors, 7);
  assert.equal(json(root, "verify", "--depth", "1", "@other", "--code", "E401").matching.errors, 0);
});
