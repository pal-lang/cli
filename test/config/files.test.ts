import { test } from "node:test";
import assert from "node:assert/strict";
import { RepoFiles } from "../../src/config/files.js";
import { repository } from "../repository.js";

test("walk skips .git and what .gitignore files ignore, nested files and negations included", (t) => {
  const root = repository(t, {
    ".gitignore": "*.gen.py\nbuild/\n!keep.gen.py\n",
    ".git/hooks/x.py": "",
    "app/a.py": "",
    "app/a.gen.py": "",
    "app/keep.gen.py": "",
    "app/build/out.py": "",
    "app/sub/.gitignore": "local.py\n",
    "app/sub/local.py": "",
    "app/sub/other.py": "",
    "app/other/local.py": "",
    "app/b.ts": "",
  });
  const files = new RepoFiles(root);
  assert.deepEqual(files.walk(".", ".py"), ["app/a.py", "app/keep.gen.py", "app/other/local.py", "app/sub/other.py"]);
  assert.deepEqual(files.walk("app/sub", ".py"), ["app/sub/other.py"], "rules of the directories above the walk still apply");
  assert.deepEqual(files.walk("app", [".py", ".ts"]), ["app/a.py", "app/b.ts", "app/keep.gen.py", "app/other/local.py", "app/sub/other.py"]);
});
