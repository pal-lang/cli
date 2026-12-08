import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RepoFiles } from "../../src/config/files.js";
import { repository, toml } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("docs plugins/<kind> serves one guide per kind from @pal-lang/sdk, which also installs as a skill", (t) => {
  const root = repository(t, {});
  const header = (kind: string) => {
    const shown = run(root, "docs", `plugins/${kind}`);
    assert.equal(shown.code, 0, shown.stderr);
    assert.doesNotMatch(shown.stdout, /^---\nname:/, "the skill frontmatter is not part of the topic");
    return shown.stdout.split("\n")[0];
  };
  assert.equal(header("lang"), "# plugins/lang: write a language plugin (an adapter)");
  assert.equal(header("framework"), "# plugins/framework: write a framework plugin");
  assert.equal(header("analyzer"), "# plugins/analyzer: write an analyzer plugin");
  assert.equal(header("tpl-engine"), "# plugins/tpl-engine: write a template-engine plugin");
  assert.equal(header("hub"), "# plugins/hub: write a hub plugin");
  assert.deepEqual((run(root, "docs", "plugins", "--json").json as Json).topics.map(({ id }: Json) => id), ["plugins/lang", "plugins/framework", "plugins/analyzer", "plugins/tpl-engine", "plugins/hub"]);
  assert.equal(run(root, "how-to-skill", "framework").code, 2);
  const guides = new URL("./guides/", import.meta.resolve("@pal-lang/sdk/package.json"));
  for (const kind of ["lang", "framework", "analyzer", "tpl-engine", "hub"]) {
    assert.match(readFileSync(new URL(`${kind}.md`, guides), "utf8"), new RegExp(`^---\\nname: pal-plugin-${kind}\\ndescription: `), kind);
  }
  for (const kind of ["lang", "framework", "analyzer", "tpl-engine", "hub"]) {
    const text = run(root, "docs", `plugins/${kind}`).stdout;
    for (const topic of [`.pal/plugins/${kind}/<id>/`, `~/.pal/plugins/${kind}/<id>/`, `pal-cli plugin trust ${kind} <id>`, `pal-plugin-${kind}-<id>`, '"plugin": 1']) assert.ok(text.includes(topic), `${kind}: ${topic}`);
  }
});

/** The fenced blocks of one language in a section of a skill. */
function blocks(text: string, section: string, language: string): string[] {
  const start = text.indexOf(`## ${section}`);
  const end = text.indexOf("\n## ", start + 1);
  const part = text.slice(start, end < 0 ? undefined : end);
  return [...part.matchAll(new RegExp("```" + language + "\\n([\\s\\S]*?)```", "g"))].map((match) => match[1]!);
}

test("the framework skill's own template and worked example make a working local plugin", (t) => {
  const skill = run(repository(t, {}), "docs", "plugins/framework").stdout;
  const manifest = blocks(skill, "The package", "json")[0]!.replaceAll("<id>", "nightly").replaceAll("<lang>", "python");
  const [queries] = blocks(skill, "Worked example", "scheme");
  const [index] = blocks(skill, "Worked example", "js");
  const root = repository(t, {
    "pal.toml": toml({ alias: "jobs", pal: "pal", path: "jobs", language: "python", frameworks: ["nightly"] }),
    "pal/": "",
    "jobs/__init__.py": "",
    "jobs/run.py": [
      "from scheduler import app",
      "",
      "def check():",
      "    return True",
      "",
      '@app.job("nightly", requires=[check])',
      "def rebuild_index():",
      "    return None",
      "",
    ].join("\n"),
  });
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => {
    rmSync(home, { recursive: true, force: true });
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
  });
  const folder = join(root, ".pal/plugins/framework/nightly");
  mkdirSync(join(folder, "queries"), { recursive: true });
  writeFileSync(join(folder, "package.json"), manifest);
  writeFileSync(join(folder, "queries/python.scm"), queries!);
  writeFileSync(join(folder, "index.js"), index!);

  const untrusted = run(root, "survey");
  assert.match(untrusted.stderr, /E006 .*local plugin `framework\/nightly` is not trusted/);
  assert.equal(run(root, "plugin", "trust", "framework", "nightly").code, 0);
  const surveyed = run(root, "survey", "--json");
  assert.equal(surveyed.code, 0, surveyed.stderr);
  const [source] = (surveyed.json as Json).sources;
  assert.deepEqual(source.entry_points.map(({ kind, label, handler, guards }: Json) => [kind, label, handler, guards]),
    [["job", "nightly", "@jobs/run::rebuild_index", ["@jobs/run::check"]]]);
  assert.deepEqual(source.entry_warnings, []);
  assert.deepEqual(source.unreferenced, []);
  assert.match(run(root, "survey").stdout, /\n {2}\S*run\.py\n +6 +nightly +rebuild_index +check\n/);
});

test("init keeps .pal/plugins tracked: a new block, and older blocks gain or swap the line", (t) => {
  const fresh = repository(t, { "app/main.py": "" });
  assert.equal(run(fresh, "init", "--yes").code, 0);
  assert.match(readFileSync(join(fresh, ".gitignore"), "utf8"), /!\/\.pal\/sdp\/\n!\/\.pal\/plugins\/\n!\/\.pal\/plugins\/\*\*\/node_modules\/\n/);
  const older = repository(t, { "app/main.py": "", ".gitignore": "dist/\n# PAL runtime state and shared SDP overrides\n!/.pal/\n/.pal/*\n!/.pal/sdp/\n" });
  assert.equal(run(older, "init", "--yes").code, 0);
  assert.equal(readFileSync(join(older, ".gitignore"), "utf8"), "dist/\n# PAL runtime state and shared SDP overrides\n!/.pal/\n/.pal/*\n!/.pal/sdp/\n!/.pal/plugins/\n!/.pal/plugins/**/node_modules/\n");
  const pluginsBlock = repository(t, { "app/main.py": "", ".gitignore": "node_modules/\n# PAL runtime state and shared SDP overrides\n!/.pal/\n/.pal/*\n!/.pal/sdp/\n!/.pal/plugins/\n" });
  assert.equal(run(pluginsBlock, "init", "--yes").code, 0);
  assert.equal(readFileSync(join(pluginsBlock, ".gitignore"), "utf8"), "node_modules/\n# PAL runtime state and shared SDP overrides\n!/.pal/\n/.pal/*\n!/.pal/sdp/\n!/.pal/plugins/\n!/.pal/plugins/**/node_modules/\n");
  // A plugin's own dependencies stay tracked, though the project ignores node_modules/.
  assert.equal(new RepoFiles(pluginsBlock).isIgnoredFile(".pal/plugins/framework/x/node_modules/dep/index.js"), false);
  const files = new RepoFiles(older);
  assert.equal(files.isIgnoredFile(".pal/plugins/framework/x/index.js"), false);
  assert.equal(files.isIgnoredFile(".pal/cache/catalog.json"), true);
});
