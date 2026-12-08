import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { git, repository, write } from "../repository.js";
import { run } from "./run.js";


test("report hints preserve a root override when the current directory belongs to another project", (t) => {
  const parent = repository(t, {});
  const root = join(parent, "project's files");
  write(root, {
    "pal.toml": '[project]\nname="override"\n[[sources]]\nalias="todo"\npal="pal/todo"\npath="app"\nlanguages=["python"]\n',
    "app/a.py": "def work(): ...\n", "app/b.py": "def work(): ...\n",
    "pal/todo/a.pal": "routine work()\n  !! [a] Must enforce a\n", "pal/todo/b.pal": "routine work()\n  !! [b] Must enforce b\n",
    "pal/skills/cli.md": "# cli: override project reference\nOnly this project has this reference.\n",
  });
  const other = repository(t, { "pal.toml": '[project]\nname="other"\n[[sources]]\nalias="other"\npal="pal/other"\npath="src"\nlanguages=["python"]\n', "src/": "", "pal/other/_map.pal": "" });
  git(root, "init");
  git(root, "add", ".");
  git(root, "commit", "-m", "baseline");
  for (const args of [["verify", "--depth", "1"], ["audit", "--base", "HEAD"]]) {
    const initial = run(other, ...args, "--root", root, "--json").json as any;
    assert.match(initial.navigation.next.cli, /--root/);
    assert.match(initial.navigation.help.cli, /--root/);
    const follow = (cli: string) => JSON.parse(spawnSync("/bin/sh", ["-c", `${cli} --json`], { cwd: other, encoding: "utf8" }).stdout);
    const next = follow(initial.navigation.next.cli);
    assert.equal(next.scope.target, "@todo");
    assert.match(follow(initial.navigation.help.cli).topic.text, /Only this project/);
  }
});
