/**
 * A project that pins a TypeScript plugin of an older version, which still holds the Vue format and the React and
 * Angular readers that now come from their own framework plugins, and has the new framework plugins too: each site is
 * reported once, and each guide follows the language's topic once. The older plugin is made here from the preinstalled
 * one, the format and readers put back as its own (`components`, `nativeComponents`), the way it held them; the
 * preinstalled framework plugins contribute theirs as pal-cli adds them, and the language's own format wins.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import type { AdapterSpec } from "@pal-lang/sdk/lang";
import type { FrameworkSpec } from "@pal-lang/sdk/framework";
import { adapterFromSpec, withContributions } from "../../src/language/queries.js";
import { host } from "../../src/language/host.js";
import { frameworkFromSpec, orderedContributors, type LoadedFramework } from "../../src/plugins/framework.js";
import { entry, preinstalledPlugins } from "../../src/plugins/registry.js";
import { givenNeeds } from "../../src/plugins/regions.js";
import type { LanguageAdapter } from "../../src/language/contract.js";

const exported = async (name: string, kind: string) => {
  const manifest = preinstalledPlugins().find((one) => one.name === name && one.kind === kind)!;
  return { manifest, spec: (await import(pathToFileURL(entry(manifest)).href)).default as unknown };
};

const language = (await exported("@pal-lang/lang-typescript", "lang")).spec as AdapterSpec[];
const frameworks: LoadedFramework[] = [];
for (const name of ["@pal-lang/framework-vue", "@pal-lang/framework-react", "@pal-lang/framework-angular"]) {
  const { manifest, spec } = await exported(name, "framework");
  const made = frameworkFromSpec(manifest.ids[0]!, manifest, spec, `${manifest.name}@${manifest.version}`);
  assert.ok(!("code" in made));
  // The plugins its manifest needs, preinstalled, given to its readers as pal-cli gives them.
  const needs: Record<string, unknown> = {};
  for (const need of manifest.needs ?? []) {
    const [kind, id] = need.split("/") as [string, string];
    const found = preinstalledPlugins().find((one) => one.kind === kind && one.ids.includes(id))!;
    needs[need] = (await import(pathToFileURL(entry(found)).href)).default as unknown;
  }
  frameworks.push(Object.keys(needs).length ? { ...made, needed: givenNeeds(needs) } : made);
}
const contributors = orderedContributors(frameworks);

const FILES: Record<string, string> = {
  "src/App.tsx": [
    'import Button from "./Button";',
    'import { save as submit } from "./actions";',
    "export function App() {",
    "  function handleReset() {}",
    "  return <main><Button onClick={handleReset} /><form onSubmit={submit} /></main>;",
    "}",
    "",
  ].join("\n"),
  "src/hero.component.ts": [
    'import { Component } from "@angular/core";',
    '@Component({ selector: "app-hero", template: `<button (click)="select()">{{ title }}</button>` })',
    "export class HeroComponent {",
    '  title = "Hero";',
    "  select() { return true; }",
    "}",
    "",
  ].join("\n"),
  "src/card.component.ts": [
    'import { Component } from "@angular/core";',
    '@Component({ selector: "app-card", templateUrl: "./card.component.html" })',
    "export class CardComponent {",
    "  open() { return true; }",
    "}",
    "",
  ].join("\n"),
  "src/card.component.html": '<button (click)="open()">Open</button>\n',
  "src/Counter.vue": [
    '<script setup lang="ts">',
    'import Button from "./Button";',
    "function increment() {}",
    "</script>",
    "",
    "<template>",
    '  <Button @click="increment">{{ increment }}</Button>',
    "</template>",
    "",
  ].join("\n"),
};

async function adapters(): Promise<{ now: LanguageAdapter; older: LanguageAdapter }> {
  const spec = language.find((one) => one.languageId === "typescript")!;
  assert.deepEqual([spec.components ?? [], spec.nativeComponents ?? []], [[], []], "the TypeScript plugin holds no format or reader of its own now");
  // The older plugin read its templates itself: its copy of a format or a reader reads them as the framework's does with
  // the engine the framework needs.
  const formats = frameworks.flatMap((one) => ((one.spec as FrameworkSpec).components ?? []).map((format) => one.needed === undefined ? format
    : { ...format, blocks: (text: string, path: string) => format.blocks(text, path, one.needed) }));
  const readers = frameworks.flatMap((one) => ((one.spec as FrameworkSpec).nativeComponents ?? []).map((reader) => one.needed === undefined ? reader
    : { ...reader, references: (...[path, text, scan, read]: Parameters<typeof reader.references>) => reader.references(path, text, scan, read, one.needed) }));
  const olderSpec: AdapterSpec = { ...spec, components: formats, nativeComponents: readers };
  const now = withContributions(await adapterFromSpec(spec, host), contributors);
  const older = withContributions(await adapterFromSpec(olderSpec, host), contributors);
  assert.ok(now && older);
  return { now, older };
}

function sites(adapter: LanguageAdapter) {
  const read = (path: string) => FILES[path] ?? null;
  return Object.entries(FILES).filter(([path]) => !path.endsWith(".html")).flatMap(([path, text]) => {
    const scan = adapter.scan(path, new TextEncoder().encode(text), false);
    return [...scan.componentReferences ?? [], ...adapter.componentReferences?.(path, scan, read) ?? []].map(({ file, binding, target }) =>
      [file ?? path, binding.name, binding.kind, binding.label, binding.position.line, binding.position.col, "symbol" in target ? target.symbol : target.imported.name]);
  });
}

test("an older TypeScript plugin that still holds the Vue format and the React and Angular readers, with the new framework plugins: each site once", async () => {
  const { now, older } = await adapters();
  const found = sites(now);
  assert.deepEqual(found, [
    ["src/App.tsx", "Button", "binding", "<Button>", 5, 17, "default"],
    ["src/App.tsx", "handleReset", "event", "onClick", 5, 33, "App.handleReset"],
    ["src/App.tsx", "submit", "event", "onSubmit", 5, 64, "save"],
    ["src/hero.component.ts", "select", "event", "(click)", 2, 64, "HeroComponent.select"],
    ["src/hero.component.ts", "title", "binding", "Angular template", 2, 77, "HeroComponent.title"],
    ["src/card.component.html", "open", "event", "(click)", 1, 18, "CardComponent.open"],
    ["src/Counter.vue", "Button", "binding", "<Button>", 7, 4, "default"],
    ["src/Counter.vue", "increment", "event", "@click", 7, 19, "increment"],
    ["src/Counter.vue", "increment", "binding", "interpolation", 7, 33, "increment"],
  ]);
  for (const adapter of [now, older]) assert.equal(adapter.fileExtensions.filter((ext) => ext === ".vue").length, 1, ".vue once");
  assert.deepEqual(sites(older), found);
});

test("an older TypeScript plugin that still holds the Vue format and the React and Angular readers, with the new framework plugins: each guide once, in today's order", async () => {
  const { now, older } = await adapters();
  const topic = now.languageTopic();
  assert.equal(older.languageTopic(), topic);
  const at = (text: string) => topic.indexOf(text);
  assert.ok(at("Vue `.vue` files") > 0 && at("React JSX/TSX:") > at("Vue `.vue` files") && at("Angular: `refs`") > at("React JSX/TSX:"), "vue, react, angular");
  assert.equal(topic.split("React JSX/TSX:").length, 2);
  assert.equal(topic.split("Angular: `refs`").length, 2);
  assert.equal(topic.split("Vue `.vue` files").length, 2);
});
