import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preinstalledPlugins } from "../../src/plugins/registry.js";
import { pluginTrust } from "../../src/cli/plugins.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { adapterPackage, offline, repository, toml } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("the preinstalled languages are lang plugins with the plugin manifest", () => {
  assert.deepEqual(preinstalledPlugins().filter(({ kind }) => kind === "lang").map(({ name, kind, ids }) => [name, kind, ids]), [
    ["@pal-lang/lang-python", "lang", ["python"]],
    ["@pal-lang/lang-typescript", "lang", ["typescript", "javascript"]],
  ]);
});

test("plugin list shows the three preinstalled languages, and PAL itself", async (t) => {
  const root = repository(t, {});
  const listed = run(root, "plugin", "list", "--kind", "lang", "--json");
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual((listed.json as Json).plugins.map(({ kind, id, origin, package: name, trust }: Json) => [kind, id, origin, name, trust]), [
    ["lang", "javascript", "preinstalled", "@pal-lang/lang-typescript", "preinstalled"],
    ["lang", "pal", "builtin", null, null],
    ["lang", "python", "preinstalled", "@pal-lang/lang-python", "preinstalled"],
    ["lang", "typescript", "preinstalled", "@pal-lang/lang-typescript", "preinstalled"],
  ]);
});

test("a local lang capability in .pal/plugins/lang loads through the registry once trusted, and again needs trust after a change", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = repository(t, {
    "pal.toml": toml({ alias: "core", pal: "pal/core", path: "core/src", language: "kotlin" }),
    "pal/core/net.pal": "routine connect()\n",
    "core/src/net.kt": "def connect(): ...\n",
  });
  const folder = join(root, ".pal/plugins/lang/kotlin");
  adapterPackage(folder, { name: "kotlin-local", version: "0.1.0", languages: ["kotlin"], extension: ".kt", form: "spec" });

  const untrusted = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(untrusted.diagnostics.map(({ code, message }) => [code, message]),
    [["E006", "A plugin is not trusted for this project on this machine, or changed since it was trusted. The local plugin `lang/kotlin` is not trusted for this project on this machine. Review its files in .pal/plugins/lang/kotlin/ (what it imports, whether it runs programs or reaches the network: a language plugin needs neither), then run `pal-cli plugin trust lang kotlin`; each person trusts it once on their machine. Until then no command reads this project: pal-cli docs workflow/without-cli says how to follow PAL from its files by hand."]]);

  assert.equal((await pluginTrust(root, "lang", "kotlin", { home })).exitCode, 0);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics, []);
  assert.equal(workspace.files[0]?.covers, "core/src/net.kt");
  assert.deepEqual(buildMapping(workspace).declarations.map((item) => [item.qualifiedName, item.symbol?.id]), [["connect", "connect"]]);

  writeFileSync(join(folder, "index.js"), `${"// edited\n"}${"export default [];\n"}`);
  const changed = await loadWorkspace(root, { home, install: offline });
  assert.match(changed.diagnostics[0]!.message, /`lang\/kotlin` changed since it was trusted/);
});
