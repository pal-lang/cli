import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, toml, write } from "../repository.js";
import { run } from "./run.js";

test("SDP lists the bundled recipes without setup, takes project topics and overrides, and ships no planning process", (t) => {
  const root = repository(t, {});
  const index = run(root, "sdp", "--json");
  assert.equal(index.code, 0, index.stderr);
  const ids = (index.json as { topics: { id: string }[] }).topics.map(({ id }) => id);
  assert.deepEqual(ids, ["conventions", "fastapi", "structure", "vue"]);
  assert.doesNotMatch(run(root, "sdp").stdout, /before making an engineering decision/);
  assert.match(run(root, "sdp").stdout, /PAL requires none of them/);
  assert.equal(run(root, "sdp", "development-workflow").code, 2);
  assert.match(run(root, "sdp", "structure").stdout, /bundled/);
  assert.match(run(root, "sdp", "structure").stdout, /smallest change/);
  assert.match(run(root, "sdp", "fastapi").stdout, /APIRouter/);
  assert.match(run(root, "sdp", "vue").stdout, /stateful Composition API/);
  assert.match(run(root, "sdp", "conventions").stdout, /project-owned Markdown/);
  write(root, { ".pal/sdp/structure.md": "# Local placement\nKeep ownership with the project.\n", ".pal/sdp/planning.md": "# How we plan\n" });
  assert.match(run(root, "sdp", "structure").stdout, /project \(this project.s \.pal\/sdp\/structure\.md, over any bundled one\)\n\n# Local placement/);
  assert.match(run(root, "sdp", "planning").stdout, /SDP planning · project \(this project.s \.pal\/sdp\/planning\.md, over any bundled one\)\n\n# How we plan/);
  assert.equal(run(root, "sdp", "unknown").code, 2);
  assert.equal(existsSync(join(root, "pal.toml")), false);
});

test("init keeps legacy guidance and makes SDP overrides trackable without exposing runtime state", (t) => {
  const root = repository(t, { ".gitignore": ".pal/\n", ".adf-docs/main.md": "Legacy project guidance.\n" });
  execFileSync("git", ["init", "-q"], { cwd: root });
  const result = run(root, "init", "--yes");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Existing \.adf-docs left in place/);
  const ignored = (path: string) => spawnSync("git", ["check-ignore", "-q", path], { cwd: root }).status;
  assert.equal(ignored(".pal/sdp/project-structure.md"), 1);
  assert.equal(ignored(".pal/cache/scans/a.json"), 0);
  assert.equal(ignored(".pal/checkpoints/worktree.json"), 0);
  assert.equal(run(root, "init").code, 0);
  assert.match(run(root, "init").stdout, /\.gitignore +unchanged/);
});

test("context names the practice recipe of a framework the code's source turns on, and none otherwise", (t) => {
  const app = { alias: "app", pal: "pal", path: "app", language: "python" };
  const code = { "pal/": "", "app/__init__.py": "", "app/items.py": "def read_item(item_id):\n    return item_id\n" };
  const fastapi = repository(t, { ...code, "pal.toml": toml({ ...app, frameworks: ["fastapi"] }) });
  const shown = run(fastapi, "context", "app/items.py:2");
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /^PLACING See \(a recipe for a change here, after the project's own instructions\): pal-cli sdp fastapi$/m);
  assert.deepEqual((run(fastapi, "context", "app/items.py:2", "--json").json as { practices: string[] }).practices, ["fastapi"]);
  // No framework, or one with no recipe: no line.
  const plain = repository(t, { ...code, "pal.toml": toml(app) });
  assert.doesNotMatch(run(plain, "context", "app/items.py:2").stdout, /PLACING/);
});
