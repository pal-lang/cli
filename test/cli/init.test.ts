import { trustAdapter } from "../repository.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adapterPackage, repository, write } from "../repository.js";
import { run } from "./run.js";

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TEMPLATE = readFileSync(join(PACKAGE, "templates", "AGENTS.template.md"), "utf8");
const SDP_IGNORE = "# PAL runtime state and shared SDP overrides\n!/.pal/\n/.pal/*\n!/.pal/sdp/\n!/.pal/plugins/\n!/.pal/plugins/**/node_modules/\n";
const WORKSPACE_MAP = "# Add one line per cross-stack intent, for example:\n# !! [api_envelope] every API response body is {data, error, trace_id}\n";
const SOURCE_ROOT_MAP = "# Add stack-wide intents and root flows, for example:\n# !! [use_<framework>] <framework> serves <what>\n...\n";

/** Every file under `root` with its bytes, `.git` and the command log (`.pal/log`, one file per run) aside. */
function tree(root: string, dir = ""): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.name === ".git" || path === ".pal/log") continue;
    if (entry.isDirectory()) for (const [file, text] of tree(root, path)) files.set(file, text);
    else files.set(path, readFileSync(join(root, path)).toString("base64"));
  }
  return files;
}

const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
type Json = Record<string, any>;

test("init reports a test directory added after source registration without rewriting globs", (t) => {
  const root = repository(t, { "src/": "" });
  assert.equal(run(root, "init", "--source", "app=src:python").code, 0);
  const before = read(root, "pal.toml");
  write(root, { "tests/test_service.py": "def test_service(): ...\n" });
  const drift = run(root, "init", "--yes", "--json");
  assert.equal(drift.code, 0, drift.stderr);
  assert.deepEqual((drift.json as Json).test_discovery, [{ source: "app", suggested_tests: ["tests/**/*.py"], sample: "tests/test_service.py" }]);
  assert.equal(read(root, "pal.toml"), before);
  write(root, { "pal.toml": before.replace("src/**/test_*.py", "tests/test_service.py") });
  assert.equal((run(root, "init", "--yes", "--json").json as Json).test_discovery, undefined);
});

const PYTHON = {
  "pyproject.toml": "[project]\nname = \"shop\"\n",
  "app/__init__.py": "",
  "app/main.py": "def run(): ...\n",
  "tests/test_shop.py": "def test_run(): ...\n",
};
const TYPESCRIPT = {
  "package.json": "{}\n",
  "tsconfig.json": "{}\n",
  "src/index.ts": "export const answer = 42;\n",
  "src/index.test.ts": "it('answers', () => {});\n",
};
const TWO_SOURCES = {
  "backend/pyproject.toml": "",
  "backend/app/__init__.py": "",
  "backend/app/main.py": "def create_app(): ...\n",
  "backend/tests/test_app.py": "",
  "frontend/package.json": "{}\n",
  "frontend/tsconfig.json": "{}\n",
  "frontend/src/main.ts": "export const root = 1;\n",
  "frontend/node_modules/left-pad/package.json": "{}\n",
  "frontend/node_modules/left-pad/index.js": "module.exports = 1;\n",
};

/** A root project's alias comes from the temporary directory's name, so it is left out of the comparison. */
const withoutRootAlias = (sources: Json[]) => sources.map(({ alias, pal, ...rest }) => (alias === pal.slice(4) && pal.startsWith("pal/pal_repo_") ? rest : { alias, pal, ...rest }));

for (const [layout, files, sources] of [
  ["Python", PYTHON, [{ path: "app", language: "python", bootstrap: "app/main.py", tests: ["tests/**/*.py"] }]],
  ["TypeScript", TYPESCRIPT, [{ path: "src", language: "typescript", bootstrap: "src/index.ts", tests: ["src/**/*.test.ts", "src/**/*.test.tsx", "src/**/*.test.mjs"] }]],
  // Node 24 runs TypeScript directly: an entry file without tsconfig.json still makes a TypeScript source.
  ["TypeScript without tsconfig", { "package.json": "{}\n", "src/index.ts": "export {};\n", "test/index.test.ts": "" },
    [{ path: "src", language: "typescript", bootstrap: "src/index.ts", tests: ["src/**/*.test.ts", "src/**/*.test.tsx", "src/**/*.test.mjs", "test/**/*.ts", "test/**/*.mjs"] }]],
  ["Node ESM", {
    "package.json": "{}\n",
    "src/main.mjs": "export const answer = 42;\n",
    "tests/smoke.mjs": "import test from 'node:test';\n",
  }, [{ path: "src", language: "javascript", bootstrap: "src/main.mjs", tests: ["src/**/*.test.js", "src/**/*.test.jsx", "src/**/*.test.mjs", "tests/**/*.js", "tests/**/*.mjs"] }]],
  [
    "two sources, with node_modules",
    TWO_SOURCES,
    [
      { alias: "backend", pal: "pal/backend", path: "backend/app", language: "python", bootstrap: "backend/app/main.py", tests: ["backend/tests/**/*.py"] },
      { alias: "frontend", pal: "pal/frontend", path: "frontend/src", language: "typescript", bootstrap: "frontend/src/main.ts", tests: ["frontend/src/**/*.test.ts", "frontend/src/**/*.test.tsx", "frontend/src/**/*.test.mjs"] },
    ],
  ],
] as const) {
  test(`init --yes, ${layout}: every file of 18 §2, a valid project, and a second run changes nothing`, (t) => {
    const root = repository(t, files);
    const first = run(root, "init", "--yes", "--json");
    assert.equal(first.code, 0, first.stderr);
    const result = first.json as Json;
    assert.deepEqual(withoutRootAlias(result.sources), sources);
    assert.deepEqual(result.files.map((file: Json) => [file.path, file.action]), [["pal.toml", "created"], ["pal/_map.pal", "created"], ...result.sources.map((source: Json) => [`${source.pal}/_map.pal`, "created"]), [".gitignore", "created"], ["AGENTS.md", "created"]]);
    assert.equal(read(root, "pal/_map.pal"), WORKSPACE_MAP);
    assert.equal(read(root, `${result.sources[0].pal}/_map.pal`), SOURCE_ROOT_MAP);
    assert.equal(read(root, ".gitignore"), SDP_IGNORE);
    assert.equal(read(root, "AGENTS.md"), TEMPLATE);
    assert.ok(!existsSync(join(root, ".adf-docs")));
    assert.equal(run(root, "verify", "--design", "--details").code, 0, "the project checks right after init");

    const before = tree(root);
    const second = run(root, "init", "--yes", "--json");
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(new Set((second.json as Json).files.map((file: Json) => file.action)), new Set(["kept", "unchanged"]));
    assert.deepEqual((second.json as Json).differences, []);
    assert.deepEqual(tree(root), before, "byte for byte");
  });
}

test("init: the detected alias of a root project is the repository's directory name", (t) => {
  const root = repository(t, PYTHON);
  const alias = (run(root, "init", "--yes", "--json").json as Json).sources[0].alias;
  assert.equal(alias, basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "_"));
  assert.match(read(root, "pal.toml"), new RegExp(`alias = "${alias}"\\npal = "pal/${alias}"\\npath = "app"\\nlanguages = \\["python"\\]\\nbootstrap = "app/main.py"\\ntests = \\["tests/\\*\\*/\\*.py"\\]`));
});

test("init without --yes and without a terminal shows the sources and writes nothing", (t) => {
  const root = repository(t, TWO_SOURCES);
  const result = run(root, "init");
  assert.equal(result.code, 2);
  assert.match(result.stderr, /pal\.toml would hold these sources/);
  assert.match(result.stderr, /alias = "frontend"/);
  assert.match(result.stderr, /--yes/);
  assert.ok(!existsSync(join(root, "pal.toml")) && !existsSync(join(root, "AGENTS.md")) && !existsSync(join(root, "pal")));
});

test("init --source: the given sources are written without asking; a bad --source exits 2", (t) => {
  const root = repository(t, TWO_SOURCES);
  const result = run(root, "init", "--source", "api=backend/app:python", "--json");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual((result.json as Json).sources, [{ alias: "api", pal: "pal/api", path: "backend/app", language: "python", bootstrap: "backend/app/main.py", tests: ["backend/tests/**/*.py"] }]);
  assert.deepEqual((result.json as Json).differences, [], "a run that writes pal.toml reports no difference");
  assert.ok(existsSync(join(root, "pal/api/_map.pal")));
  for (const spec of ["api", "API=backend/app:python", "api=nowhere:python", "api=backend/app:cobol"]) {
    const bad = run(repository(t, TWO_SOURCES), "init", "--source", spec);
    assert.equal(bad.code, 2, spec);
    assert.match(bad.stderr, /--source/, spec);
  }
});

test("init scaffolds an empty workspace and registers an empty source later", (t) => {
  const root = repository(t, {});
  for (const command of ["verify", "status"]) {
    const result = run(root, command);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /to set PAL up here, run `pal-cli init`/);
  }
  const preview = run(root, "init");
  assert.equal(preview.code, 2);
  assert.match(preview.stderr, /workspace with no sources.*--yes/s);
  assert.equal(existsSync(join(root, "pal.toml")), false);
  const empty = run(root, "init", "--yes", "--json");
  assert.equal(empty.code, 0, empty.stderr);
  assert.deepEqual((empty.json as Json).sources, []);
  assert.equal(read(root, "pal/_map.pal"), WORKSPACE_MAP);
  assert.equal(run(root, "fmt", "--check").code, 0);
  for (const args of [["verify", "--details"], ["status"]]) {
    const result = run(root, ...args);
    assert.equal(result.code, 0, result.stderr);
  }
  mkdirSync(join(root, "frontend/src"), { recursive: true });
  const first = run(root, "init", "--source", "frontend=frontend/src:typescript", "--json");
  assert.equal(first.code, 0, first.stderr);
  assert.equal((first.json as Json).sources[0].language, "typescript");
  assert.equal(read(root, "pal/frontend/_map.pal"), SOURCE_ROOT_MAP);
});

test("init: an outer project overlapping an inner one is not proposed, and says so", (t) => {
  const root = repository(t, { "package.json": "{}\n", "tsconfig.json": "{}\n", "index.ts": "export {};\n", ...Object.fromEntries(Object.entries(TYPESCRIPT).map(([path, text]) => [`packages/web/${path}`, text])) });
  const result = run(root, "init", "--yes", "--json").json as Json;
  assert.deepEqual(result.sources.map((source: Json) => source.path), ["packages/web/src"]);
  assert.match(result.skipped[0], /typescript code at \. \(index\.ts outside it\) holds the proposed source packages\/web\/src: the files outside them are not mapped/);
});

/** A Python backend under src/backend and a TypeScript frontend under src/frontend/src, one pyproject.toml at the root. */
const NESTED = {
  "pyproject.toml": '[project]\nname = "shop"\n\n[project.scripts]\nshop = "backend.server:run"\n\n[tool.pytest.ini_options]\ntestpaths = ["tests/unit", "tests/e2e"]\n',
  "src/backend/__init__.py": "",
  "src/backend/main.py": "def main(): ...\n",
  "src/backend/server.py": "def run(): ...\n",
  "src/backend/api/__init__.py": "",
  "src/backend/api/routes.py": "def index(): ...\n",
  "tests/unit/test_routes.py": "def test_index(): ...\n",
  "tests/e2e/test_shop.py": "def test_shop(): ...\n",
  "tests/fixtures.py": "",
  "src/frontend/package.json": "{}\n",
  "src/frontend/tsconfig.json": "{}\n",
  "src/frontend/scripts/seed.py": "print('seed')\n",
  "src/frontend/src/main.ts": "export const root = 1;\n",
  "src/frontend/src/main.test.cjs": "test('root', () => {});\n",
  "src/frontend/tests/app.test.ts": "it('runs', () => {});\n",
  "src/frontend/tests/smoke.mjs": "import test from 'node:test';\n",
  "src/frontend/tests/legacy.cjs": "const test = require('node:test');\n",
  "src/frontend/tests/helpers.js": "export const wait = 1;\n",
};

test("init: a Python src/ around a nested frontend is narrowed to its backend, with pytest testpaths and the [project.scripts] bootstrap", (t) => {
  const root = repository(t, NESTED);
  const result = run(root, "init", "--yes", "--json");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual((result.json as Json).sources, [
    { alias: "backend", pal: "pal/backend", path: "src/backend", language: "python", bootstrap: "src/backend/server.py", tests: ["tests/unit/**/*.py", "tests/e2e/**/*.py"] },
    {
      alias: "frontend", pal: "pal/frontend", path: "src/frontend/src", language: "typescript", bootstrap: "src/frontend/src/main.ts",
      tests: ["src/frontend/src/**/*.test.ts", "src/frontend/src/**/*.test.tsx", "src/frontend/src/**/*.test.mjs", "src/frontend/src/**/*.test.cjs",
        "src/frontend/tests/**/*.ts", "src/frontend/tests/**/*.js", "src/frontend/tests/**/*.mjs", "src/frontend/tests/**/*.cjs"],
    },
  ]);
  assert.deepEqual((result.json as Json).skipped, []);
  assert.equal(run(root, "verify", "--design", "--details").code, 0, "the project checks right after init");
  const status = run(root, "status", "--json");
  assert.equal(status.code, 0, status.stderr);
});

test("init --source: pytest testpaths from pytest.ini or setup.cfg, and main.py or a package's __main__.py as bootstrap", (t) => {
  const backend = { "pyproject.toml": '[project]\nname = "shop"\n', "src/backend/__init__.py": "", "src/backend/main.py": "", "tests/test_a.py": "", "e2e/test_b.py": "", "src/frontend/src/main.ts": "" };
  const ini = repository(t, { ...backend, "pytest.ini": "[pytest]\ntestpaths =\n    tests\n    e2e\n    missing\n" });
  const given = run(ini, "init", "--source", "api=src/backend:python", "--json");
  assert.equal(given.code, 0, given.stderr);
  assert.deepEqual((given.json as Json).sources, [{ alias: "api", pal: "pal/api", path: "src/backend", language: "python", bootstrap: "src/backend/main.py", tests: ["tests/**/*.py", "e2e/**/*.py"] }]);

  const cfg = repository(t, { ...backend, "setup.cfg": "[metadata]\nname = shop\n\n[tool:pytest]\ntestpaths = e2e\n" });
  assert.deepEqual((run(cfg, "init", "--source", "api=src/backend:python", "--json").json as Json).sources[0].tests, ["e2e/**/*.py"]);

  const plain = repository(t, { "pyproject.toml": "", "src/backend/main.py": "", "src/backend/tests/test_a.py": "" });
  assert.deepEqual((run(plain, "init", "--source", "api=src/backend:python", "--json").json as Json).sources[0].tests, ["src/backend/**/test_*.py"], "without a tests directory or testpaths");

  const packaged = repository(t, { "pyproject.toml": '[project]\nname = "svc"\n', "src/svc/__init__.py": "", "src/svc/__main__.py": "", "src/svc/core.py": "" });
  assert.equal((run(packaged, "init", "--yes", "--json").json as Json).sources[0].bootstrap, "src/svc/__main__.py");
});

test("init reports detected sources, then appends an explicit source and keeps existing PAL files", (t) => {
  const config = '[[sources]]\nalias = "backend"\npal = "pal/backend"\npath = "backend/app"\nlanguages = ["python"]\n';
  const root = repository(t, { ...TWO_SOURCES, "pal.toml": config, "pal/backend/_map.pal": "!! [mine] my decision\n" });
  const result = run(root, "init", "--json");
  assert.equal(result.code, 0, result.stderr);
  const json = result.json as Json;
  assert.equal(read(root, "pal.toml"), config);
  assert.equal(read(root, "pal/backend/_map.pal"), "!! [mine] my decision\n");
  assert.deepEqual(json.files.slice(0, 3).map((file: Json) => [file.path, file.action]), [["pal.toml", "kept"], ["pal/_map.pal", "created"], ["pal/backend/_map.pal", "kept"]]);
  assert.deepEqual(json.differences, ["typescript code at frontend/src is in no [[sources]] table of pal.toml"]);
  assert.match(run(root, "init").stdout, /^DETECTED SOURCES NOT REGISTERED\n {2}typescript code at frontend\/src/m);
  const conflict = run(root, "init", "--source", "backend=frontend/src:typescript", "--json");
  assert.equal(conflict.code, 2);
  assert.match(conflict.stderr, /@backend already refers to backend\/app/);
  const overlap = run(root, "init", "--source", "frontend=frontend/src:typescript", "--source", "overlap=backend:python");
  assert.equal(overlap.code, 2);
  assert.match(overlap.stderr, /overlaps/);
  assert.equal(read(root, "pal.toml"), config);
  assert.equal(existsSync(join(root, "pal/frontend")), false);

  const given = run(root, "init", "--source", "frontend=frontend/src:typescript", "--json");
  assert.equal(given.code, 0, given.stderr);
  assert.deepEqual((given.json as Json).files[0], { path: "pal.toml", action: "updated" });
  assert.deepEqual((given.json as Json).sources.map((source: Json) => source.language), ["python", "typescript"]);
  assert.ok(read(root, "pal.toml").startsWith(config));
  assert.equal(read(root, "pal/backend/_map.pal"), "!! [mine] my decision\n");
  assert.equal(read(root, "pal/frontend/_map.pal"), SOURCE_ROOT_MAP);
  const snapshot = tree(root);
  assert.equal(run(root, "init", "--source", "frontend=frontend/src:typescript").code, 0);
  assert.deepEqual(tree(root), snapshot);
});

test("init leaves the config intact when a flat layout or a blocked map prevents registration", (t) => {
  const flat = '[[sources]]\nalias = "backend"\npal = "pal"\npath = "backend/app"\nlanguages = ["python"]\n';
  const root = repository(t, { ...TWO_SOURCES, "pal.toml": flat, "pal/_map.pal": "..." });
  const args = ["init", "--source", "frontend=frontend/src:typescript"];
  const snapshot = tree(root);
  const migration = run(root, ...args);
  assert.equal(migration.code, 2);
  assert.match(migration.stderr, /moving the existing source's PAL files/);
  assert.deepEqual(tree(root), snapshot);

  const config = flat.replace('pal = "pal"', 'pal = "pal/backend"');
  write(root, { "pal.toml": config, "pal/frontend": "blocks the directory" });
  assert.equal(run(root, ...args).code, 2);
  assert.equal(read(root, "pal.toml"), config);
  assert.equal(existsSync(join(root, "pal.toml.init.tmp")), false);
  write(root, { "pal/frontend": null });
  assert.equal(run(root, ...args).code, 0);
  assert.equal(read(root, "pal/frontend/_map.pal"), SOURCE_ROOT_MAP);
});

test("init extends an inline sources array and uses an existing adapter pin", (t) => {
  const config = [
    "sources = [",
    '  { alias = "backend", pal = "pal/backend", path = "backend", languages = ["python"] } # keep me',
    "]",
    "[plugins.lang]",
    'custom = "pal-plugin-lang-custom@1.0.0"',
    "",
  ].join("\r\n");
  const root = repository(t, { "backend/": "", "frontend/src/": "", "pal.toml": config });
  const result = run(root, "init", "--source", "frontend=frontend/src:custom", "--json");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual((result.json as Json).sources.map((source: Json) => source.alias), ["backend", "frontend"]);
  const after = read(root, "pal.toml");
  assert.ok(after.includes("# keep me\r\n"));
  assert.ok(after.endsWith('[plugins.lang]\r\ncustom = "pal-plugin-lang-custom@1.0.0"\r\n'));
  assert.equal(after.replaceAll("\r\n", "").includes("\n"), false);
});

test("init updates only what PAL owns: the AGENTS.md section, the .gitignore block and leaves legacy guidance alone", (t) => {
  const own = "# My project\n\nOur rules.\n";
  const root = repository(t, { ...PYTHON, "AGENTS.md": own, ".gitignore": "node_modules/\n.pal/\n", ".adf-docs/main.md": "edited\n", ".adf-docs/stale.md": "old\n" });
  const first = run(root, "init", "--yes", "--json").json as Json;
  const actions = Object.fromEntries(first.files.map((file: Json) => [file.path, file.action]));
  assert.deepEqual([actions["AGENTS.md"], actions[".gitignore"], actions[".adf-docs/"]], ["appended", "updated", undefined]);
  const section = /<!-- pal:begin -->[\s\S]*?<!-- pal:end -->/.exec(TEMPLATE)![0];
  assert.equal(read(root, "AGENTS.md"), `${own}\n${section}\n`);
  assert.equal(read(root, ".gitignore"), `node_modules/\n.pal/\n${SDP_IGNORE}`);
  assert.equal(read(root, ".adf-docs/main.md"), "edited\n");
  assert.equal(read(root, ".adf-docs/stale.md"), "old\n");

  write(root, { "AGENTS.md": `${own}\n<!-- pal:begin -->\nold PAL text\n<!-- pal:end -->\n\n## After\n` });
  const again = run(root, "init", "--json").json as Json;
  assert.equal(again.files.find((file: Json) => file.path === "AGENTS.md").action, "updated");
  assert.equal(read(root, "AGENTS.md"), `${own}\n${section}\n\n## After\n`);
});

test("init guides agents to the CLI and preserves existing IDE configuration", (t) => {
  const config = '{"mcpServers":{}}';
  const root = repository(t, { ...PYTHON, ".cursor/mcp.json": config });
  const result = run(root, "init", "--yes", "--json").json as Json;
  assert.equal(result.mcp, undefined);
  assert.equal(read(root, ".cursor/mcp.json"), config);
  assert.match(run(root, "init").stdout, /pal-cli docs workflow/);
});

test("the AGENTS.md section opens with what PAL is, why it exists and how to treat it, before any command", () => {
  const section = /<!-- pal:begin -->[\s\S]*?<!-- pal:end -->/.exec(TEMPLATE)![0];
  const flat = section.replace(/\s+/g, " ");
  // The introduction is the block's first part and is never trimmed to make room: without what PAL stands for, the
  // problem it solves for the human and how an agent treats its output, the commands below it are followed blindly.
  // It was squeezed out twice by a line cap while commands were added; the cap below is on the whole block and the
  // order here is what keeps the introduction first.
  const order = ["PAL (Progressive Agreement Language)", "written for the human first", "Why it exists.", "The human owns the decisions",
    "PAL is a static mapper, not an authority", "anchor points", "They can be incomplete or wrong", "open the code it points to",
    "means PAL traced nothing there, not that nothing exists", "most of all when you bring PAL into an existing project",
    "Keep this with you.", "save these there now", "What PAL gives you:"];
  let at = -1;
  for (const words of order) {
    const next = flat.indexOf(words, at + 1);
    assert.ok(next > at, `the block says "${words}" in its place`);
    at = next;
  }
  assert.ok(section.split("\n").length < 80, `${section.split("\n").length} lines`);
  for (const line of section.split("\n")) assert.ok(line.length <= 100, `${line.length} columns: ${line}`);
});

test("init discovers a pinned package's project convention and applies its defaults only when registering", (t) => {
  const root = repository(t, {
    "pal.toml": '[plugins.lang]\nfixture = "pal-plugin-lang-fixture@1.0.0"\nlegacy = "pal-plugin-lang-legacy@1.0.0"\nmissing = "pal-plugin-lang-missing@1.0.0"\n',
    "project/fixture.manifest": "",
    "project/code/start.fx": "",
    "project/spec/behavior.fx": "",
    "legacy/": "",
  });
  const home = join(root, ".adapter-home");
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
  });
  const installed = (id: string) => join(home, "plugins", "lang", `pal-plugin-lang-${id}@1.0.0`, "node_modules", `pal-plugin-lang-${id}`);
  adapterPackage(installed("fixture"), { name: "pal-plugin-lang-fixture", version: "1.0.0", languages: ["fixture"], extension: ".fx", form: "spec" });
  adapterPackage(installed("legacy"), { name: "pal-plugin-lang-legacy", version: "1.0.0", languages: ["legacy"], extension: ".old" });
  const entry = join(installed("fixture"), "index.js");
  writeFileSync(entry, readFileSync(entry, "utf8").replace("  languageId,", `  languageId,
  sourceSetup: {
    projectFiles: ["fixture.manifest"],
    detect: (files, project) => files.kind(project + "/code") === "dir" ? project + "/code" : null,
    defaults: (_files, source) => ({ bootstrap: source + "/start.fx", tests: [source.slice(0, source.lastIndexOf("/")) + "/spec/**/*.fx"] }),
  },`));
  trustAdapter(root, { package: "pal-plugin-lang-fixture", version: "1.0.0" }, home);
  trustAdapter(root, { package: "pal-plugin-lang-legacy", version: "1.0.0" }, home);
  const detected = run(root, "init", "--yes", "--json");
  assert.equal(detected.code, 0, detected.stderr);
  assert.deepEqual((detected.json as Json).differences, ["fixture code at project/code is in no [[sources]] table of pal.toml"]);
  assert.deepEqual((detected.json as Json).sources, []);
  assert.equal(existsSync(installed("missing")), false);
  const explicit = run(root, "init", "--source", "custom=project/code:fixture", "--source", "old=legacy:legacy", "--json");
  assert.equal(explicit.code, 0, explicit.stderr);
  assert.deepEqual((explicit.json as Json).sources, [
    { alias: "custom", pal: "pal/custom", path: "project/code", language: "fixture", bootstrap: "project/code/start.fx", tests: ["project/spec/**/*.fx"] },
    { alias: "old", pal: "pal/old", path: "legacy", language: "legacy", bootstrap: null, tests: [] },
  ]);
  const checked = run(root, "verify", "--design", "--details", "@custom", "--json");
  assert.equal(checked.code, 0, checked.stderr || checked.stdout);
});

test("init suggests the frameworks a source seems to use, from each framework plugin's detectUse, and turns none on", (t) => {
  const root = repository(t, { "requirements.txt": "fastapi==0.110\n", "app/main.py": "app = 1\n" });
  const made = run(root, "init", "--source", "api=app:python", "--json");
  assert.equal(made.code, 0, made.stderr);
  assert.deepEqual((made.json as Json).suggested_frameworks, [{ source: "api", frameworks: ["fastapi"] }]);
  assert.doesNotMatch(read(root, "pal.toml"), /frameworks/);
  assert.match(run(root, "init").stdout, /@api: frameworks = \["fastapi"\]   pal-cli plugin show framework fastapi/);
  write(root, { "pal.toml": read(root, "pal.toml").replace('languages = ["python"]', 'languages = ["python"]\nframeworks = ["fastapi"]') });
  assert.equal((run(root, "init", "--json").json as Json).suggested_frameworks, undefined);
});
