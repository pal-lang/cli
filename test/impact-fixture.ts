export const sharePath = "src/share.js";
export const shareText = 'import { payload } from "./payload.js";\nexport function shareTask(todo) { return payload(todo); }\n';

export function impactFixture(withStage = false): Record<string, string> {
  return {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n',
    "pal/web/App.vue.pal": [
      "routine shareTodo(todo)",
      "  !! [share_todo] sharing opens a native sheet",
      "    ?? [native] a title is shared",
      ...(withStage ? ["  ...|::shareTask(todo)|..."] : []),
      "routine shareAgain(todo)",
      "  !! [retry_share] sharing can be retried",
      "...",
      "",
    ].join("\n"),
    "src/App.vue": [
      "<script setup>",
      'import { shareTask } from "./share.js";',
      "function shareTodo(todo) {",
      "  // pal-intent: share_todo sharing opens a native sheet",
      "  shareTask(todo);",
      "  shareTask(todo);",
      "}",
      "function shareAgain(todo) {",
      "  // pal-intent: retry_share sharing can be retried",
      "  shareTask(todo);",
      "}",
      "</script>",
    ].join("\n"),
    [sharePath]: shareText,
    "src/payload.js": "export function payload(todo) { return todo.title; }\n",
    "src/unrelated.js": "export function unrelated() { return 1; }\n",
    "src/share.test.js": 'import { shareTask } from "./share.js";\n// pal-proof: share_todo/native a title is shared\ntest("sends title", () => shareTask({ title: "A" }));\n',
  };
}
