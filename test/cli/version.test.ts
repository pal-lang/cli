import assert from "node:assert/strict";
import { test } from "node:test";
import { cliBuildIdentity } from "../../src/cli/version.js";
import { repository, write } from "../repository.js";
import { run } from "./run.js";

test("CLI version reports an installed content identity without a project", (t) => {
  const root = repository(t, {});
  const plain = run(root, "--version");
  const report = run(root, "version", "--json");
  assert.equal(plain.code, 0);
  assert.equal(report.code, 0, report.stderr);
  const fields = report.json as { version: string; build: string };
  assert.equal(fields.version, plain.stdout.trim());
  assert.match(fields.build, /^sha256:[0-9a-f]{64}$/);
  assert.match(run(root, "version").stdout, new RegExp(fields.build));
});

test("CLI identity follows runtime and guidance bytes across installation paths", (t) => {
  const files = { "dist/src/main.js": "let example = 1;\n", "docs/start.md": "# start\n" };
  const first = repository(t, files);
  const second = repository(t, files);
  const build = cliBuildIdentity(first);
  assert.equal(cliBuildIdentity(second), build);
  write(second, { "dist/test/version.test.js": "test();\n" });
  assert.equal(cliBuildIdentity(second), build);
  write(second, { "docs/start.md": "# updated\n" });
  assert.notEqual(cliBuildIdentity(second), build);
  write(first, { "dist/src/main.js": "let example = 2;\n" });
  assert.notEqual(cliBuildIdentity(first), build);
});
