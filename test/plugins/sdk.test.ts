import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTRACTS, isPluginPackageName, KINDS, officialPackageName, packageName } from "@pal-lang/sdk";
import { LANG_CONTRACT } from "@pal-lang/sdk/lang";
import { FRAMEWORK_CONTRACT } from "@pal-lang/sdk/framework";
import { ANALYZER_CONTRACT } from "@pal-lang/sdk/analyzer";
import { TEMPLATE_CONTRACT } from "@pal-lang/sdk/tpl-engine";
import { HUB_CONTRACT } from "@pal-lang/sdk/hub";

const PACKAGES = fileURLToPath(new URL("../../../../", import.meta.url));
// This package alone, in its own repository, has no plugins' folders beside it.
const IN_WORKSPACE = existsSync(join(PACKAGES, "plugins"));

function sources(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (["node_modules", "dist", "test", "conformance", "grammar"].includes(name)) continue;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|js|mjs)$/.test(name)) out.push(path);
    }
  };
  walk(dir);
  return out;
}

test("@pal-lang/sdk owns the kinds and every contract version", () => {
  assert.deepEqual([...KINDS], ["lang", "framework", "analyzer", "tpl-engine", "hub"]);
  assert.deepEqual(CONTRACTS, { lang: LANG_CONTRACT, framework: FRAMEWORK_CONTRACT, analyzer: ANALYZER_CONTRACT, "tpl-engine": TEMPLATE_CONTRACT, hub: HUB_CONTRACT });
  assert.equal(TEMPLATE_CONTRACT, 1);
});

test("a plugin's npm name: @pal-lang/<kind>-<id> for PAL's own, pal-plugin-<kind>-<id> for anyone else's, scoped or not", () => {
  assert.equal(officialPackageName("tpl-engine", "jinja"), "@pal-lang/tpl-engine-jinja");
  assert.equal(packageName("lang", "ruby"), "pal-plugin-lang-ruby");
  for (const name of ["@pal-lang/lang-python", "@pal-lang/tpl-engine-jsx", "pal-plugin-lang-ruby", "@acme/pal-plugin-framework-django"]) assert.ok(isPluginPackageName(name), name);
  for (const name of ["@pal-lang/sdk", "@pal-lang/cli", "@acme/lang-ruby", "commander", "pal-sdk"]) assert.ok(!isPluginPackageName(name), name);
  // Every plugin of this workspace is PAL's own, and is named as one.
  for (const kind of IN_WORKSPACE ? readdirSync(join(PACKAGES, "plugins")) : []) {
    for (const id of readdirSync(join(PACKAGES, "plugins", kind))) {
      const { name } = JSON.parse(readFileSync(join(PACKAGES, "plugins", kind, id, "package.json"), "utf8")) as { name: string };
      assert.equal(name, `@pal-lang/${kind}-${id}`, `${kind}/${id}`);
    }
  }
});

test("no plugin package imports pal-cli outside its tests: they depend on @pal-lang/sdk", { skip: !IN_WORKSPACE && "needs the plugins' folders beside this package" }, () => {
  const roots = readdirSync(join(PACKAGES, "plugins")).flatMap((kind) => readdirSync(join(PACKAGES, "plugins", kind)).map((id) => join(PACKAGES, "plugins", kind, id)));
  assert.ok(roots.length >= 4);
  for (const root of roots) {
    for (const file of sources(root)) assert.doesNotMatch(readFileSync(file, "utf8"), /from "@pal-lang\/cli[/"]/, file);
  }
});
