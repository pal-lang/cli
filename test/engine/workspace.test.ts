import { trustAdapter } from "../repository.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { LANG_CONTRACT } from "../../src/language/contract.js";
import { adapterPackage, BACKEND, offline, repository, store, toml, WEB } from "../repository.js";

async function covering(root: string, home?: string) {
  const workspace = await loadWorkspace(root, { install: offline, ...(home ? { home } : {}) });
  return {
    files: workspace.files.map(({ path, role, source, covers }) => ({ path, role, source, covers })),
    codes: workspace.diagnostics.map(({ code, file }) => `${code} ${file}`),
  };
}

test("each role covers what 04 §4 says, in a workspace of two sources", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...BACKEND, bootstrap: "backend/app/main.py" }, WEB),
    "pal/_map.pal": "!! [api_envelope] every response is an envelope\n",
    "pal/backend/_map.pal": "",
    "pal/backend/auth/_map.pal": "",
    "pal/backend/auth/register.pal": "",
    "pal/backend/core.pal": "",
    "pal/backend/jobs/_map.pal": "",
    "pal/web/api/client.pal": "",
    "backend/app/main.py": "",
    "backend/app/auth/__init__.py": "",
    "backend/app/auth/register.py": "",
    "backend/app/core/__init__.py": "",
    "backend/app/jobs/worker.py": "",
    "frontend/src/api/client.ts": "",
  });
  assert.deepEqual(await covering(root), {
    files: [
      { path: "pal/_map.pal", role: "workspace", source: null, covers: null },
      { path: "pal/backend/_map.pal", role: "source", source: "backend", covers: "backend/app/main.py" },
      { path: "pal/backend/auth/_map.pal", role: "package", source: "backend", covers: "backend/app/auth/__init__.py" },
      { path: "pal/backend/auth/register.pal", role: "module", source: "backend", covers: "backend/app/auth/register.py" },
      { path: "pal/backend/core.pal", role: "module", source: "backend", covers: "backend/app/core/__init__.py" },
      { path: "pal/backend/jobs/_map.pal", role: "package", source: "backend", covers: null },
      { path: "pal/web/api/client.pal", role: "module", source: "web", covers: "frontend/src/api/client.ts" },
    ],
    codes: [],
  });
});

test("a map under its older name __init__.pal has its role and passes its intents down; both names in one folder are E007", async (t) => {
  const files = {
    "pal.toml": toml({ ...BACKEND, bootstrap: "backend/app/main.py" }),
    "pal/__init__.pal": "!! [api_envelope] every response is an envelope\n",
    "pal/backend/__init__.pal": "!! [use_fastapi] FastAPI serves the HTTP API\n",
    "pal/backend/auth/_map.pal": "!! [auth_first] authentication runs first\n",
    "pal/backend/auth/register.pal": "",
    "backend/app/main.py": "",
    "backend/app/auth/__init__.py": "",
    "backend/app/auth/register.py": "",
  };
  const workspace = await loadWorkspace(repository(t, files), { install: offline });
  assert.deepEqual(workspace.files.map(({ path, role, covers }) => [path, role, covers]), [
    ["pal/__init__.pal", "workspace", null],
    ["pal/backend/__init__.pal", "source", "backend/app/main.py"],
    ["pal/backend/auth/_map.pal", "package", "backend/app/auth/__init__.py"],
    ["pal/backend/auth/register.pal", "module", "backend/app/auth/register.py"],
  ]);
  assert.deepEqual(workspace.diagnostics, []);
  const register = workspace.files.find(({ path }) => path === "pal/backend/auth/register.pal")!;
  assert.deepEqual(register.inherited.map(({ intent, from, level }) => [intent.slug, from, level]),
    [["api_envelope", "pal/__init__.pal", "workspace"], ["use_fastapi", "pal/backend/__init__.pal", "source"], ["auth_first", "pal/backend/auth/_map.pal", "package"]]);
  const both = await loadWorkspace(repository(t, { ...files, "pal/backend/_map.pal": "" }), { install: offline });
  assert.deepEqual(both.diagnostics.map(({ code, file, message }) => [code, file, message]), [["E007", "pal/backend/__init__.pal",
    "Two maps in one PAL folder: `_map.pal` and one under the map's older name. `pal/backend/_map.pal` and `pal/backend/__init__.pal` are both maps of `pal/backend`: move the older one's lines into _map.pal and delete it."]]);
});

test("a source root map without a bootstrap covers nothing and raises nothing", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", "backend/app/": "" });
  assert.deepEqual(await covering(root), { files: [{ path: "pal/backend/_map.pal", role: "source", source: "backend", covers: null }], codes: [] });
});

const CANDIDATES: [string, string[]][] = [
  ["python", ["a/b.py", "a/b/__init__.py"]],
  ["typescript", ["a/b.ts", "a/b.tsx", "a/b/index.ts", "a/b/index.tsx", "a/b.js", "a/b.jsx", "a/b/index.js", "a/b/index.jsx", "a/b.mjs", "a/b/index.mjs", "a/b.cjs", "a/b/index.cjs"]],
  ["javascript", ["a/b.ts", "a/b.tsx", "a/b/index.ts", "a/b/index.tsx", "a/b.js", "a/b.jsx", "a/b/index.js", "a/b/index.jsx", "a/b.mjs", "a/b/index.mjs", "a/b.cjs", "a/b/index.cjs"]],
];

for (const [language, candidates] of CANDIDATES) {
  test(`${language}: each candidate can cover a module alone`, async (t) => {
    for (const candidate of candidates) {
      const root = repository(t, { "pal.toml": toml({ alias: "app", pal: "pal/app", path: "src", language }), "pal/app/a/b.pal": "", [`src/${candidate}`]: "" });
      assert.equal((await loadWorkspace(root)).files[0]?.covers, `src/${candidate}`, candidate);
    }
  });
}

test("scaffold hints prefer the source language and same-stem mirrors require an extension", async (t) => {
  const source = { alias: "app", pal: "pal/app", path: "src", language: "javascript" };
  const config = { "pal.toml": toml(source), "src/": "" };
  const generic = { "pal/app/limits.pal": "" };
  const code = { "src/limits.mjs": "", "src/limits.ts": "" };
  const scaffold = await loadWorkspace(repository(t, { ...config, ...generic }));
  assert.equal(scaffold.files[0]?.expected, "src/limits.js");
  const ts = await loadWorkspace(repository(t, { ...config, ...generic, "pal.toml": toml({ ...source, language: "typescript" }) }));
  assert.equal(ts.files[0]?.expected, "src/limits.ts");
  const conflict = await loadWorkspace(repository(t, { ...config, ...generic, ...code }));
  assert.equal(conflict.files[0]?.covers, null);
  assert.equal(conflict.diagnostics[0]?.code, "E208");
  assert.match(conflict.diagnostics[0]!.message, /limits\.mjs\.pal/);
  const exact = await loadWorkspace(repository(t, { ...config, ...code, "pal/app/limits.mjs.pal": "", "pal/app/limits.ts.pal": "" }));
  assert.deepEqual(exact.files.map(({ covers }) => covers), ["src/limits.mjs", "src/limits.ts"]);
  assert.deepEqual(exact.diagnostics, []);
  const ignored = await loadWorkspace(repository(t, { ...config, ...generic, ...code, ".gitignore": "src/limits.ts\n" }));
  assert.equal(ignored.files[0]?.covers, "src/limits.mjs");
});

test("a package map covers only the directory's own file, never the module of the same name", async (t) => {
  const root = repository(t, { "pal.toml": toml(WEB), "pal/web/api/_map.pal": "", "frontend/src/api.ts": "", "frontend/src/api/index.tsx": "" });
  assert.equal((await loadWorkspace(root)).files[0]?.covers, "frontend/src/api/index.tsx");
});

test("E203: a module PAL file whose file differs only in case covers nothing", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/auth/register.pal": "", "backend/app/auth/Register.py": "" });
  const workspace = await loadWorkspace(root);
  assert.equal(workspace.files[0]?.covers, null);
  assert.deepEqual(workspace.diagnostics.map(({ code, file, line }) => [code, file, line]), [["E203", "pal/backend/auth/register.pal", 1]]);
  assert.match(workspace.diagnostics[0]!.message, /None of `backend\/app\/auth\/register.py`, `backend\/app\/auth\/register\/__init__.py` exists/);
});

test("E203: an excluded file is not covered, and the message says so", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...BACKEND, exclude: ["backend/app/migrations/**"] }),
    "pal/backend/migrations/m1.pal": "",
    "backend/app/migrations/m1.py": "",
  });
  const workspace = await loadWorkspace(root);
  assert.equal(workspace.files[0]?.covers, null);
  assert.match(workspace.diagnostics[0]!.message, /`backend\/app\/migrations\/m1.py` exists but is excluded/);
});

test("E203: a PAL file outside every source's PAL root", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "backend/app/": "", "pal/backend/": "", "pal/old/x.pal": "", "pal/old/_map.pal": "" });
  const result = await covering(root);
  assert.deepEqual(result.files.map(({ role, source }) => [role, source]), [["package", null], ["module", null]]);
  assert.deepEqual(result.codes, ["E203 pal/old/_map.pal", "E203 pal/old/x.pal"]);
  assert.match((await loadWorkspace(root)).diagnostics[0]!.message, /No source in `pal.toml` has the PAL root `pal\/old`/);
});

test("pal = \"pal\": the workspace map is the source root map and covers the bootstrap", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "src", language: "python", bootstrap: "src/main.py" }),
    "pal/_map.pal": "",
    "pal/auth/login.pal": "",
    "src/main.py": "",
    "src/auth/login.py": "",
  });
  assert.deepEqual((await covering(root)).files, [
    { path: "pal/_map.pal", role: "workspace", source: "app", covers: "src/main.py" },
    { path: "pal/auth/login.pal", role: "module", source: "app", covers: "src/auth/login.py" },
  ]);
});

test("a source path of . covers files at the repository root", async (t) => {
  const root = repository(t, { "pal.toml": toml({ alias: "app", pal: "pal/app", path: ".", language: "python" }), "pal/app/tool.pal": "", "tool.py": "" });
  assert.equal((await loadWorkspace(root)).files[0]?.covers, "tool.py");
});

test("syntax diagnostics carry their PAL file", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "backend/app/x.py": "", "pal/backend/x.pal": "routine f(x):\n" });
  assert.deepEqual((await loadWorkspace(root)).diagnostics.map(({ code, file, line }) => [code, file, line]), [["E117", "pal/backend/x.pal", 1]]);
});

test("an invalid pal.toml gives no files", async (t) => {
  const root = repository(t, { "pal.toml": "[[sources]]\n", "pal/backend/x.pal": "" });
  const workspace = await loadWorkspace(root);
  assert.equal(workspace.config, null);
  assert.deepEqual(workspace.files, []);
  assert.ok(workspace.diagnostics.every(({ code }) => code === "E001"));
});

const RUST = { name: "pal-plugin-lang-rust", version: "1.4.2", languages: ["rust"], extension: ".rs" };
const RUST_PIN = { package: RUST.name, version: RUST.version };
const RUST_TOML = `[plugins.lang]\nrust = "pal-plugin-lang-rust@1.4.2"\n\n${toml({ alias: "core", pal: "pal/core", path: "core/src", language: "rust" })}`;

test("a pinned adapter loads from the adapter store and covers its files", async (t) => {
  const home = store(t, [RUST]);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "", "core/src/net.rs": "" });
  trustAdapter(root, RUST_PIN, home);
  assert.deepEqual(await covering(root, home), { files: [{ path: "pal/core/net.pal", role: "module", source: "core", covers: "core/src/net.rs" }], codes: [] });
});

test("an adapter package whose default export is a spec loads, covers and scans like a factory's", async (t) => {
  const home = store(t, [{ ...RUST, form: "spec" }]);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "routine connect()\n", "core/src/net.rs": "def connect(): ...\n" });
  trustAdapter(root, RUST_PIN, home);
  assert.deepEqual(await covering(root, home), { files: [{ path: "pal/core/net.pal", role: "module", source: "core", covers: "core/src/net.rs" }], codes: [] });
  const mapping = buildMapping(await loadWorkspace(root, { home, install: offline }));
  assert.deepEqual(mapping.diagnostics, []);
  assert.deepEqual(mapping.declarations.map((item) => [item.qualifiedName, item.symbol?.id]), [["connect", "connect"]]);
});

test("a language whose queries capture no async and no visibility has neither checked", async (t) => {
  const home = store(t, [{ ...RUST, form: "spec" }]);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "async routine connect()\n", "core/src/net.rs": "def connect(): ...\ndef extra(): ...\n" });
  trustAdapter(root, RUST_PIN, home);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.adapters.get("core")?.features, []);
  assert.deepEqual(buildMapping(workspace).diagnostics, []);
});

test("a pin replaces the preinstalled adapter for its id", async (t) => {
  const home = store(t, [{ name: "pal-plugin-lang-python", version: "9.0.0", languages: ["python"], extension: ".pyi" }]);
  const root = repository(t, { "pal.toml": `[plugins.lang]\npython = "pal-plugin-lang-python@9.0.0"\n\n${toml(BACKEND)}`, "pal/backend/x.pal": "", "backend/app/x.py": "", "backend/app/x.pyi": "" });
  trustAdapter(root, { package: "pal-plugin-lang-python", version: "9.0.0" }, home);
  assert.equal((await covering(root, home)).files[0]?.covers, "backend/app/x.pyi");
});

test("E003: a pinned adapter of another contract version, at its pin", async (t) => {
  const home = store(t, [{ ...RUST, contract: LANG_CONTRACT - 1 }]);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "", "core/src/net.rs": "" });
  trustAdapter(root, RUST_PIN, home);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics.map(({ code, file, line }) => [code, file, line]), [["E003", "pal.toml", 2]]);
  assert.match(workspace.diagnostics[0]!.message, new RegExp(`implements lang contract ${LANG_CONTRACT - 1}; this \`pal-cli\` implements contract ${LANG_CONTRACT}`));
  assert.equal(workspace.files[0]?.covers, null);
});

test("E003: a pinned adapter that is not in the store and cannot be installed; its files raise no E203", async (t) => {
  const home = store(t, []);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "", "core/src/": "" });
  trustAdapter(root, RUST_PIN, home);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics.map(({ code, line }) => [code, line]), [["E003", 2]]);
  assert.match(workspace.diagnostics[0]!.message, /`pal-plugin-lang-rust@1.4.2` pinned for `rust` is not installed and cannot be installed: offline in tests/);
});

test("a pinned version missing from the store is installed on first use", async (t) => {
  const home = store(t, []);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "", "core/src/net.rs": "" });
  trustAdapter(root, RUST_PIN, home, RUST);
  const installed: string[] = [];
  const workspace = await loadWorkspace(root, {
    home,
    install: (spec, into) => {
      installed.push(spec);
      adapterPackage(join(into, "plugins", "lang", "pal-plugin-lang-rust@1.4.2", "node_modules", "pal-plugin-lang-rust"), RUST);
      return { package: "pal-plugin-lang-rust", version: "1.4.2" };
    },
  });
  assert.deepEqual(installed, ["pal-plugin-lang-rust@1.4.2"]);
  assert.equal(workspace.files[0]?.covers, "core/src/net.rs");
});

test("E006: a pinned package whose installed files changed since it was trusted, or another package npm gives for its pin", async (t) => {
  const home = store(t, [RUST]);
  const root = repository(t, { "pal.toml": RUST_TOML, "pal/core/net.pal": "", "core/src/net.rs": "" });
  trustAdapter(root, RUST_PIN, home);
  const entry = join(home, "plugins", "lang", "pal-plugin-lang-rust@1.4.2", "node_modules", "pal-plugin-lang-rust", "index.js");
  writeFileSync(entry, `${readFileSync(entry, "utf8")}\n// edited in the store\n`);
  const edited = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(edited.diagnostics.map(({ code, line }) => [code, line]), [["E006", 2]]);
  assert.match(edited.diagnostics[0]!.message, /pinned plugin `lang\/rust` \(`pal-plugin-lang-rust@1.4.2`\) changed since it was trusted/);

  const fresh = store(t, []);
  trustAdapter(root, RUST_PIN, fresh, RUST);
  const other = await loadWorkspace(root, {
    home: fresh,
    install: (_spec, into) => {
      adapterPackage(join(into, "plugins", "lang", "pal-plugin-lang-rust@1.4.2", "node_modules", "pal-plugin-lang-rust"), { ...RUST, extension: ".other" });
      return RUST_PIN;
    },
  });
  assert.deepEqual(other.diagnostics.map(({ code }) => code), ["E006"]);
});

test("no E203 for the modules of a source whose path is missing (E002)", async (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/x.pal": "" });
  assert.deepEqual((await covering(root)).codes.filter((code) => code.startsWith("E203")), []);
});
