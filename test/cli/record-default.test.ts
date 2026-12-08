import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { recordPaths, commits, git, repository, write } from "../repository.js";
import { runRaw } from "./run.js";

const main = fileURLToPath(new URL("../../src/cli/main.js", import.meta.url));

test("saved workflow is Git-independent before the first record", (t) => {
  const fixture = impactFixture();
  const root = repository(t, {});
  commits(root, [fixture]);
  write(root, { [sharePath]: shareText.replace("payload(todo)", "payload(todo).trim()") });
  const config = fixture["pal.toml"] + '\n[base]\nref = "missing"\n';
  write(root, { "pal.toml": config });
  const copy = repository(t, { ...fixture, "pal.toml": config, [sharePath]: shareText.replace("payload(todo)", "payload(todo).trim()") });

  assert.equal(runRaw(root, "status").code, 0);
  assert.equal(runRaw(copy, "status").code, 0);
  for (const command of ["status", "decisions", "review", "verify"]) {
    const args = [command, ".", "--json"];
    const withoutGit = spawnSync(process.execPath, [main, ...args], {
      cwd: copy, encoding: "utf8", env: { ...process.env, PATH: "" },
    });
    assert.equal(withoutGit.status, 0, withoutGit.stderr);
    const current = runRaw(root, ...args);
    assert.equal(current.code, 0, current.stderr);
    git(root, "commit", "--allow-empty", "-m", "advance HEAD");
    assert.deepEqual(runRaw(root, ...args).json, current.json);
    assert.deepEqual(JSON.parse(withoutGit.stdout), current.json);
  }
  assert.equal(runRaw(root, "status", "--base", "HEAD").code, 2);
});

test("audit requires a resolvable commit and does not create local state", (t) => {
  const root = repository(t, {});
  const [base] = commits(root, [impactFixture()]);
  write(root, { [sharePath]: shareText.replace("payload(todo)", "payload(todo).trim()") });
  const audit = runRaw(root, "audit", "--base", base!, "--json", "--details");
  assert.equal(audit.code, 0, audit.stderr);
  assert.equal((audit.json as { command: string }).command, "audit");
  // Nothing under .pal/ but the command log, which records every run.
  assert.deepEqual(existsSync(join(root, ".pal")) ? readdirSync(join(root, ".pal")).filter((name) => name !== "log") : [], []);
  // No --base compares with HEAD: the uncommitted changes.
  assert.equal(runRaw(root, "audit", "--json").code, 0);
  assert.equal(runRaw(root, "audit", "--base", "missing").code, 2);
  const noGit = repository(t, impactFixture());
  assert.equal(runRaw(noGit, "audit", "--base", "HEAD").code, 2);
});

test("copied agreement works without Git and a malformed record cannot affect an audit", (t) => {
  const fixture = impactFixture();
  const root = repository(t, {});
  commits(root, [fixture]);
  const preview = runRaw(root, "approve", "preview", ".", "--name", "baseline");
  assert.equal(preview.code, 0, preview.stderr);
  const record = runRaw(root, "approve", "record", "baseline");
  assert.equal(record.code, 0, record.stderr);
  const paths = recordPaths(root);
  assert.ok(paths.length);
  const copy = repository(t, { ...fixture, ...Object.fromEntries(paths.map((path) => [path, readFileSync(join(root, path), "utf8")])) });
  const recordPath = paths[0]!;
  const original = runRaw(root, "decisions", "--json");
  assert.equal(original.code, 0, original.stderr);
  assert.deepEqual(runRaw(copy, "decisions", "--json").json, original.json);
  write(root, { [recordPath]: "broken" });
  for (const command of ["status", "decisions", "review", "verify"]) {
    assert.equal(runRaw(root, command, "--json").code, 2);
  }
  assert.equal(runRaw(root, "audit", "--base", "HEAD", "--json").code, 0);
  assert.equal(readFileSync(join(root, recordPath), "utf8"), "broken");
});
