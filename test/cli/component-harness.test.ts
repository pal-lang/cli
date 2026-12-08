/**
 * The components harness: one TypeScript project with Vue single-file components (script setup and the Options API), a
 * TSX component with an event handler and a tag binding, and two Angular components (an inline template and a
 * `templateUrl` with its HTML), with no `frameworks` key. Each command's output is compared with the snapshot written
 * from the tree before framework plugins could contribute component readers: moving a reader out of the TypeScript
 * plugin must leave every line as it was. `PAL_UPDATE_SNAPSHOTS=1` writes the snapshots instead of comparing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repository } from "../repository.js";
import { runPublic } from "./run.js";

const SNAPSHOTS = fileURLToPath(new URL("../../../test/snapshots/components/", import.meta.url));
const WORKSPACE = realpathSync(fileURLToPath(new URL("../../../../../", import.meta.url))).replace(/\/$/, "");
const UPDATE = process.env["PAL_UPDATE_SNAPSHOTS"] === "1";

export const COMPONENTS: Record<string, string> = {
  "pal.toml": ["[[sources]]", 'alias = "web"', 'pal = "pal/web"', 'path = "frontend/src"', 'languages = ["typescript"]', ""].join("\n"),
  "pal/web/_map.pal": "...\n",
  "frontend/src/format.ts": [
    "export function formatCount(count: number): string {",
    "  return `${count} clicks`;",
    "}",
    "",
    "export function describeTodo(text: string): string {",
    "  return text.trim();",
    "}",
    "",
    "export function unusedFormat(): string {",
    '  return "";',
    "}",
    "",
  ].join("\n"),
  "frontend/src/Counter.vue": [
    '<script setup lang="ts">',
    'import { ref } from "vue";',
    'import { formatCount } from "./format";',
    "",
    "const count = ref(0);",
    "",
    "function increment() {",
    "  // pal-intent: count_step @increment the count grows by one per click",
    "  count.value += 1;",
    "}",
    "",
    "function reset() {",
    "  count.value = 0;",
    "}",
    "</script>",
    "",
    "<template>",
    '  <button @click="increment">{{ formatCount(count) }}</button>',
    '  <button @click="reset()">Reset</button>',
    '  <button @click="resetOld()">Old</button>',
    "</template>",
    "",
  ].join("\n"),
  "frontend/src/TodoList.vue": [
    "<template>",
    "  <ul>",
    '    <li v-for="todo in todos" :key="todo.id" @click="toggle(todo)">{{ label(todo) }}</li>',
    "  </ul>",
    '  <button @click="clearDone">Clear</button>',
    "</template>",
    "",
    '<script lang="ts">',
    'import { defineComponent } from "vue";',
    'import { describeTodo } from "./format";',
    "",
    "export default defineComponent({",
    "  data() {",
    "    return { todos: [] as { id: number; done: boolean; text: string }[] };",
    "  },",
    "  methods: {",
    "    toggle(todo: { done: boolean }) {",
    "      todo.done = !todo.done;",
    "    },",
    "    label(todo: { text: string }) {",
    "      return describeTodo(todo.text);",
    "    },",
    "    clearDone() {",
    "      this.todos = this.todos.filter((todo) => !todo.done);",
    "    },",
    "  },",
    "});",
    "</script>",
    "",
  ].join("\n"),
  "frontend/src/actions.ts": [
    "export function save(text: string): string {",
    "  return text.trim();",
    "}",
    "",
    "export function archive(id: number): number {",
    "  return id;",
    "}",
    "",
  ].join("\n"),
  "frontend/src/Button.tsx": [
    "export default function Button(props: { label: string; onClick: () => void }) {",
    "  return <button onClick={props.onClick}>{props.label}</button>;",
    "}",
    "",
  ].join("\n"),
  "frontend/src/App.tsx": [
    'import Button from "./Button";',
    'import { save as submit } from "./actions";',
    "",
    "export function App() {",
    "  function handleReset() {",
    '    submit("");',
    "  }",
    "  return (",
    "    <main>",
    '      <Button label="Save" onClick={() => submit("todo")} />',
    '      <Button label="Reset" onClick={handleReset} />',
    "      <form onSubmit={submit} />",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n"),
  "frontend/src/hero.component.ts": [
    'import { Component } from "@angular/core";',
    'import { archive } from "./actions";',
    "",
    "@Component({",
    '  selector: "app-hero",',
    '  template: `<button (click)="select(hero)">{{ title }}</button><span (mouseenter)="highlight()"></span>`,',
    "})",
    "export class HeroComponent {",
    '  title = "Hero";',
    "  hero = { id: 1 };",
    "",
    "  select(hero: { id: number }) {",
    "    return archive(hero.id);",
    "  }",
    "",
    "  highlight() {",
    "    return true;",
    "  }",
    "",
    "  unusedMember() {",
    "    return false;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "frontend/src/card.component.ts": [
    'import { Component } from "@angular/core";',
    "",
    "@Component({",
    '  selector: "app-card",',
    '  templateUrl: "./card.component.html",',
    "})",
    "export class CardComponent {",
    "  open() {",
    '    return "open";',
    "  }",
    "",
    "  close() {",
    '    return "close";',
    "  }",
    "}",
    "",
  ].join("\n"),
  "frontend/src/card.component.html": [
    "<section>",
    '  <button (click)="open()">Open</button>',
    '  <button (click)="close()">Close</button>',
    "</section>",
    "",
  ].join("\n"),
};

/** Each snapshot: its file name and the command, in the order they run. Read-only ones first, then the capture's apply. */
const READ: readonly (readonly [string, readonly string[]])[] = [
  ["refs-counter-increment", ["refs", "frontend/src/Counter.vue::increment"]],
  ["refs-counter-increment-up", ["refs", "frontend/src/Counter.vue::increment", "--up"]],
  ["refs-counter-reset-json", ["refs", "frontend/src/Counter.vue::reset", "--json"]],
  ["refs-format-formatCount-up", ["refs", "frontend/src/format.ts::formatCount", "--up"]],
  ["refs-format-describeTodo-up", ["refs", "frontend/src/format.ts::describeTodo", "--up"]],
  ["refs-todolist-toggle-up", ["refs", "frontend/src/TodoList.vue::toggle", "--up"]],
  ["refs-todolist-clearDone-json", ["refs", "frontend/src/TodoList.vue::clearDone", "--json"]],
  ["refs-actions-save", ["refs", "frontend/src/actions.ts::save"]],
  ["refs-actions-save-up-json", ["refs", "frontend/src/actions.ts::save", "--up", "--json"]],
  ["refs-button-up", ["refs", "frontend/src/Button.tsx::Button", "--up"]],
  ["refs-app-handleReset-up", ["refs", "frontend/src/App.tsx::App.handleReset", "--up"]],
  ["refs-hero-select-up", ["refs", "frontend/src/hero.component.ts::HeroComponent.select", "--up"]],
  ["refs-hero-highlight-json", ["refs", "frontend/src/hero.component.ts::HeroComponent.highlight", "--json"]],
  ["refs-card-open-up", ["refs", "frontend/src/card.component.ts::CardComponent.open", "--up"]],
  ["refs-card-close-json", ["refs", "frontend/src/card.component.ts::CardComponent.close", "--json"]],
  ["refs-h-save-up", ["refs", "h", "frontend/src/actions.ts::save", "--up"]],
  ["survey", ["survey"]],
  ["survey-unreferenced", ["survey", "--section", "unreferenced"]],
  ["survey-json", ["survey", "--json"]],
  ["status", ["status"]],
  ["verify", ["verify", "."]],
  ["context-counter-vue", ["context", "frontend/src/Counter.vue"]],
  ["context-counter-vue-json", ["context", "frontend/src/Counter.vue", "--json"]],
  ["context-counter-vue-line", ["context", "frontend/src/Counter.vue:18"]],
  ["context-counter-increment", ["context", "frontend/src/Counter.vue::increment"]],
  ["context-todolist-vue", ["context", "frontend/src/TodoList.vue"]],
  ["context-app-tsx", ["context", "frontend/src/App.tsx"]],
  ["context-app-tsx-json", ["context", "frontend/src/App.tsx", "--json"]],
  ["context-hero-component", ["context", "frontend/src/hero.component.ts"]],
  ["context-hero-component-json", ["context", "frontend/src/hero.component.ts", "--json"]],
  ["context-hero-select", ["context", "frontend/src/hero.component.ts::HeroComponent.select"]],
  ["context-card-component", ["context", "frontend/src/card.component.ts"]],
  ["context-card-component-json", ["context", "frontend/src/card.component.ts", "--json"]],
  ["capture-counter-vue", ["capture", "frontend/src/Counter.vue"]],
  ["capture-counter-vue-json", ["capture", "frontend/src/Counter.vue", "--json"]],
  ["docs-lang-typescript", ["docs", "lang/typescript"]],
  ["plugin-list", ["plugin", "list"]],
  ["plugin-list-json", ["plugin", "list", "--json"]],
];

/** After the capture is applied: the PAL file it wrote, and what verify and status then say. */
const AFTER: readonly (readonly [string, readonly string[]])[] = [
  ["after-verify", ["verify", "."]],
  ["after-status", ["status"]],
  ["after-context-counter-vue", ["context", "frontend/src/Counter.vue"]],
];

/**
 * The output with this machine's paths named (the project root and the workspace the plugins live in) and capture's
 * snapshot token, which differs by run, named.
 */
function normalised(text: string, root: string): string {
  const real = realpathSync(root);
  let out = text.split(real).join("<root>").split(root).join("<root>").split(WORKSPACE).join("<workspace>");
  for (const [, token] of out.matchAll(/(?:--snapshot |"snapshot": ")([0-9a-f]{64})/g)) out = out.split(token!).join("<snapshot>");
  return out;
}

function compare(name: string, actual: string): void {
  const file = join(SNAPSHOTS, `${name}.txt`);
  if (UPDATE) {
    mkdirSync(SNAPSHOTS, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  assert.ok(existsSync(file), `no snapshot ${name}.txt: run with PAL_UPDATE_SNAPSHOTS=1 on the tree it is taken from`);
  assert.equal(actual, readFileSync(file, "utf8"), `${name}: the output differs from its snapshot`);
}

function command(root: string, args: readonly string[]): string {
  const result = runPublic(root, ...args);
  return normalised(`$ pal-cli ${args.join(" ")}\nexit ${result.code}\n--- stdout\n${result.raw}--- stderr\n${result.rawErr}`, root);
}

test("components harness: refs, survey, status, verify, context, the captured PAL, docs and plugin list as they were", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  });
  const root = repository(t, COMPONENTS);
  // plugin list prints where each plugin is installed: the snapshots are of this workspace's folders.
  const alone = !existsSync(join(WORKSPACE, "packages", "plugins"));
  for (const [name, args] of READ) await t.test(name, { skip: alone && name.startsWith("plugin-list") && "needs the plugins' folders beside this package" }, () => compare(name, command(root, args)));
  const preview = runPublic(root, "capture", "frontend/src/Counter.vue", "--json");
  assert.equal(preview.code, 0, preview.rawErr);
  const { snapshot } = preview.json as { snapshot: string };
  await t.test("capture-apply", () => compare("capture-apply", command(root, ["capture", "frontend/src/Counter.vue", "--apply", "--snapshot", snapshot])));
  await t.test("captured-pal", () => compare("captured-pal", readFileSync(join(root, "pal/web/Counter.vue.pal"), "utf8")));
  for (const [name, args] of AFTER) await t.test(name, () => compare(name, command(root, args)));
});
