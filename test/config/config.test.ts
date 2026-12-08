import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../src/config/config.js";
import { BACKEND, repository, toml, WEB } from "../repository.js";

const DIRS = { "backend/app/": "", "pal/backend/": "", "frontend/src/": "", "pal/web/": "" };

function codes(root: string) {
  return loadConfig(root).diagnostics.map(({ code, file, line, col }) => ({ code, file, line, col }));
}

test("the pal.toml of 16 §4 loads with every key, normalised", (t) => {
  const root = repository(t, {
    ...DIRS,
    "backend/app/main.py": "",
    "frontend/src/main.tsx": "",
    "pal.toml": [
      "[project]",
      'name = "acme"',
      "",
      "[base]",
      'ref = "main"',
      "",
      "[proof]",
      'results = ["backend/reports/junit.xml", "./frontend/reports/junit.xml"]',
      "",
      "[[sources]]",
      'alias = "backend"',
      'pal = "pal/backend"',
      'path = "backend/app/"',
      'languages = ["python"]',
      'bootstrap = "backend/app/main.py"',
      'tests = ["backend/tests/**/*.py"]',
      'exclude = ["backend/app/migrations/**"]',
      "",
      "[[sources]]",
      'alias = "web"',
      'pal = "pal/web"',
      'path = "frontend/src"',
      'languages = ["typescript"]',
      'bootstrap = "frontend/src/main.tsx"',
      "",
      "[test_runners.backend]",
      'command = [".venv/bin/python", "-m", "pytest", "--junitxml={report}", "{file}::{test}"]',
      'cwd = "./backend/"',
      'inputs = ["./pyproject.toml"]',
      'timeout_ms = 30000',
    ].join("\n"),
  });
  const { config, diagnostics } = loadConfig(root);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(config, {
    name: "acme",
    results: ["backend/reports/junit.xml", "frontend/reports/junit.xml"],
    plugins: { lang: {}, framework: {}, analyzer: {}, "tpl-engine": {}, hub: {} },
    testRunners: Object.assign(Object.create(null), {
      backend: { command: [".venv/bin/python", "-m", "pytest", "--junitxml={report}", "{file}::{test}"], cwd: "backend", inputs: ["pyproject.toml"], timeoutMs: 30000 },
    }),
    sources: [
      { alias: "backend", pal: "pal/backend", path: "backend/app", language: "python", languages: ["python"], extensions: {}, bootstrap: "backend/app/main.py", tests: ["backend/tests/**/*.py"], exclude: ["backend/app/migrations/**"] },
      { alias: "web", pal: "pal/web", path: "frontend/src", language: "typescript", languages: ["typescript"], extensions: {}, bootstrap: "frontend/src/main.tsx", tests: [], exclude: [] },
    ],
    positions: { plugins: {}, languages: [{ line: 14, col: 1 }, { line: 23, col: 1 }] },
  });
});

test("defaults: no name or results", (t) => {
  const root = repository(t, { ...DIRS, "pal.toml": toml(BACKEND) });
  const { config } = loadConfig(root);
  assert.equal(config?.name, null);
  assert.deepEqual(config?.results, []);
});

test("E001: pal.toml missing", (t) => {
  const root = repository(t, { "pal/": "" });
  assert.deepEqual(codes(root), [{ code: "E001", file: "pal.toml", line: 1, col: 1 }]);
  assert.equal(loadConfig(root).config, null);
});

test("E001: not valid TOML, at the parser's line and column", (t) => {
  const root = repository(t, { "pal.toml": '[project]\nname = "acme\n' });
  const [found] = loadConfig(root).diagnostics;
  assert.equal(found?.code, "E001");
  assert.equal(found?.line, 2);
  assert.match(found!.message, /Not valid TOML/);
});

const INVALID: [string, string, number, RegExp][] = [
  ["an unknown key in a source", `${toml(BACKEND)}exlude = ["x/**"]\n`, 6, /Unknown key `exlude` in \[\[sources\]\] 1/],
  ["an unknown top-level key", `owner = "me"\n${toml(BACKEND)}`, 1, /Unknown key `owner`/],
  ["an unknown key in [base]", `[base]\nbranch = "main"\n${toml(BACKEND)}`, 2, /Unknown key `branch` in \[base\]/],
  ["a missing required key, at the table's header", `\n${toml({ alias: "backend", pal: "pal/backend", path: "backend/app" })}`, 2, /`languages` is required in \[\[sources\]\] 1/],
  ["a wrong type", toml({ ...BACKEND, tests: "backend/tests" }), 6, /`tests` in \[\[sources\]\] 1 must be an array of strings/],
  ["a table that is not a table", `project = "acme"\n${toml(BACKEND)}`, 1, /`project` must be a table/],
  ["an invalid alias", toml({ ...BACKEND, alias: "Backend", pal: "pal/Backend" }), 2, /must be lower snake_case/],
  ["a duplicate alias", toml(BACKEND, { ...WEB, alias: "backend", pal: "pal/backend" }), 8, /already used by \[\[sources\]\] 1/],
  ["a pal root other than pal/<alias>", toml({ ...BACKEND, pal: "pal/server" }), 3, /must be `pal\/backend` or `pal`: found `pal\/server`/],
  ["pal = \"pal\" with two sources", toml({ ...BACKEND, pal: "pal" }, WEB), 3, /must be `pal\/backend`: found `pal`/],
  ["a path outside the repository", toml({ ...BACKEND, path: "../app" }), 4, /inside the repository/],
  ["an absolute path", toml({ ...BACKEND, path: "/srv/app" }), 4, /inside the repository/],
  ["overlapping real-code roots", toml(BACKEND, { ...WEB, path: "backend/app/web" }), 10, /overlaps `backend\/app` of \[\[sources\]\] 1/],
];

for (const [what, text, line, message] of INVALID) {
  test(`E001: ${what}`, (t) => {
    const root = repository(t, { ...DIRS, "pal.toml": text });
    const { config, diagnostics } = loadConfig(root);
    assert.equal(config, null);
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.equal(diagnostics[0]!.code, "E001");
    assert.equal(diagnostics[0]!.line, line, diagnostics[0]!.message);
    assert.match(diagnostics[0]!.message, message);
  });
}

test("pal = \"pal\" is accepted for a single source", (t) => {
  const root = repository(t, { "src/": "", "pal/": "", "pal.toml": toml({ alias: "app", pal: "pal", path: "src", language: "python" }) });
  assert.deepEqual(loadConfig(root).diagnostics, []);
});

test("E002: a missing real-code root and a missing PAL root, each at its key", (t) => {
  const root = repository(t, { "pal/backend/": "", "frontend/src/": "", "pal.toml": toml(BACKEND, WEB) });
  assert.deepEqual(codes(root), [
    { code: "E002", file: "pal.toml", line: 4, col: 1 },
    { code: "E002", file: "pal.toml", line: 9, col: 1 },
  ]);
  assert.notEqual(loadConfig(root).config, null);
});

test("E003: a language with no preinstalled adapter and no pin", (t) => {
  const root = repository(t, { ...DIRS, "pal.toml": toml({ ...BACKEND, language: "rust" }) });
  const [found] = loadConfig(root).diagnostics;
  assert.equal(found?.code, "E003");
  assert.equal(found?.line, 5);
  assert.match(found!.message, /pal-cli plugin add lang /);
});

test("a language pinned under [plugins.lang] needs no preinstalled adapter; a package in node_modules does not count", (t) => {
  const pinned = repository(t, { ...DIRS, "pal.toml": `[plugins.lang]\nrust = "pal-plugin-lang-rust@1.4.2"\n\n${toml({ ...BACKEND, language: "rust" })}` });
  assert.deepEqual(codes(pinned), []);
  assert.deepEqual(loadConfig(pinned).config?.plugins.lang, { rust: { package: "pal-plugin-lang-rust", version: "1.4.2" } });
  const unpinned = repository(t, { ...DIRS, "node_modules/pal-plugin-lang-rust/package.json": "{}", "pal.toml": toml({ ...BACKEND, language: "rust" }) });
  assert.deepEqual(codes(unpinned).map(({ code }) => code), ["E003"]);
});

test("E001: a pin without an exact version, and an invalid language id, at their lines", (t) => {
  for (const [entry, message] of [
    ['rust = "pal-plugin-lang-rust"', /must pin an exact version/],
    ['rust = "pal-plugin-lang-rust@^1.4"', /must pin an exact version/],
    ['Rust = "pal-plugin-lang-rust@1.4.2"', /must be lower case/],
  ] as const) {
    const root = repository(t, { ...DIRS, "pal.toml": `[plugins.lang]\n${entry}\n\n${toml(BACKEND)}` });
    const [found] = loadConfig(root).diagnostics;
    assert.deepEqual([found?.code, found?.line], ["E001", 2], entry);
    assert.match(found!.message, message);
  }
});

test("a scoped package can be pinned", (t) => {
  const root = repository(t, { ...DIRS, "pal.toml": `[plugins.lang]\ngo = "@acme/pal-plugin-lang-go@0.3.0-beta.1"\n\n${toml(BACKEND)}` });
  assert.deepEqual(loadConfig(root).config?.plugins.lang, { go: { package: "@acme/pal-plugin-lang-go", version: "0.3.0-beta.1" } });
});

test("E004: a missing bootstrap, and one whose name differs only in case", (t) => {
  for (const [bootstrap, files] of [
    ["backend/app/main.py", {}],
    ["backend/app/Main.py", { "backend/app/main.py": "" }],
  ] as const) {
    const root = repository(t, { ...DIRS, ...files, "pal.toml": toml({ ...BACKEND, bootstrap }) });
    assert.deepEqual(codes(root), [{ code: "E004", file: "pal.toml", line: 6, col: 1 }], bootstrap);
  }
});

test("test runners run files at once by default; parallel = false runs them in turn", (t) => {
  const runner = (extra: string) => `${toml(BACKEND)}\n[test_runners.backend]\ncommand = ["node", "--test", "{file}", "{test}"]\n${extra}`;
  assert.equal(loadConfig(repository(t, { ...DIRS, "pal.toml": runner("") })).config?.testRunners["backend"]?.parallel, undefined);
  assert.equal(loadConfig(repository(t, { ...DIRS, "pal.toml": runner("parallel = false\n") })).config?.testRunners["backend"]?.parallel, false);
  const bad = loadConfig(repository(t, { ...DIRS, "pal.toml": runner('parallel = "no"\n') }));
  assert.equal(bad.config, null);
  assert.match(bad.diagnostics[0]!.message, /`parallel` in \[test_runners.backend\] must be true or false/);
});
