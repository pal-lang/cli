import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { run } from "./run.js";

const PACKAGE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "package.json"), "utf8")) as { version: string };

function repository(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pal-fmt-"));
  writeFileSync(join(root, "pal.toml"), "");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("--version prints the package version", () => {
  const result = run(tmpdir(), "--version");
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), PACKAGE.version);
});

test("fmt --check reports unformatted files and exits 1; fmt rewrites them; then --check exits 0", (t) => {
  const root = repository({ "pal/app/main.pal": "routine  main( )\n    return args|run\n", "pal/app/ok.pal": "routine ok()\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const check = run(join(root, "pal"), "fmt", "--check");
  assert.equal(check.code, 1);
  assert.match(check.stdout, /not formatted pal\/app\/main\.pal/);
  assert.equal(readFileSync(join(root, "pal/app/main.pal"), "utf8"), "routine  main( )\n    return args|run\n");

  const write = run(root, "fmt");
  assert.equal(write.code, 0);
  // What it did to each file, in words: how many lines it changed, and the rest left as they were.
  assert.equal(write.stdout, "formatted pal/app/main.pal: 2 lines changed\npal/app/ok.pal is already formatted\n");
  assert.equal(readFileSync(join(root, "pal/app/main.pal"), "utf8"), "routine main()\n  return args|run\n");
  const json = run(root, "fmt", "--json");
  assert.deepEqual((json.json as { files: unknown[] }).files, [{ file: "pal/app/main.pal", status: "unchanged" }, { file: "pal/app/ok.pal", status: "unchanged" }]);
  assert.equal(run(root, "fmt").stdout, "2 PAL files are already formatted\n");

  const clean = run(root, "fmt", "--check");
  assert.equal(clean.code, 0);
  assert.match(clean.stdout, /PAL files? (is|are) already formatted/);
});

test("fmt --json gives each formatted file the lines it changed, by addition; several files left as they were are counted", (t) => {
  const root = repository({ "pal/app/main.pal": "routine  main( )\n    return args|run\n", "pal/app/ok.pal": "routine ok()\n", "pal/app/two.pal": "routine two()\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const check = run(root, "fmt", "--check", "--json");
  assert.deepEqual((check.json as { files: unknown[] }).files[0], { file: "pal/app/main.pal", status: "unformatted", lines: [1] });
  const write = run(root, "fmt", "--json");
  assert.deepEqual((write.json as { files: unknown[] }).files[0], { file: "pal/app/main.pal", status: "formatted", changed: 2 });
  writeFileSync(join(root, "pal/app/main.pal"), "routine  main( )\n    return args|run\n");
  assert.equal(run(root, "fmt").stdout, "formatted pal/app/main.pal: 2 lines changed\nthe other 2 PAL files are already formatted\n");
});

test("fmt reports syntax errors with file, line and column, writes nothing, and exits 2", (t) => {
  const root = repository({ "pal/bad.pal": "routine  f(x):\n  return x|a\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, "fmt", "pal/bad.pal");
  assert.equal(result.code, 2);
  assert.match(result.stderr, /^pal\/bad\.pal:1:14: E117 /m);
  assert.equal(readFileSync(join(root, "pal/bad.pal"), "utf8"), "routine  f(x):\n  return x|a\n");
});

test("--json prints the shared envelope; --root selects the repository", (t) => {
  const root = repository({ "pal/a.pal": "routine a( )\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(tmpdir(), "fmt", "--check", "--json", "--root", root);
  assert.equal(result.code, 1);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.deepEqual(output, {
    schema: "pal/1",
    command: "fmt",
    base: null,
    files: [{ file: "pal/a.pal", status: "unformatted", lines: [1] }],
    problems: [],
    errors: [],
    warnings: [],
  });
});

test("a usage error exits 2", () => {
  assert.equal(run(tmpdir(), "fmt", "--nonsense").code, 2);
  assert.equal(run(tmpdir(), "fmt", "missing.pal").code, 2);
});
