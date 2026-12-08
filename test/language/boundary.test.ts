import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * How a language is written lives in its lang plugin's facts, with the contract's defaults in `@pal-lang/sdk` (`lang-defaults.ts`).
 * These are the kinds of syntax core held before the facts existed; none may come back elsewhere in core.
 */
const KINDS: Readonly<Record<string, RegExp>> = {
  "identifier with $": /\[(?=[^\]\s`]*\$)(?=[^\]\s`]*(?:\\p\{L\}|A-Za-z|\\w))[^\]\s`]*\]/,
  "parameter-mark strip": /replace\(\/\^\[[*.$&\\]+\]\+\//,
  "comment node type": /[tT]ype\s*[!=]==\s*"comment"/,
  "condition field": /childForFieldName\("condition"\)/,
  "scoped package": /startsWith\("@"\)\s*\?[^\n]*split\("\/"\)/,
  "member access": /replaceAll\("[?!]\."/,
  "call cut": /replace\(\/\\\(\.\*\$\/s/,
  "type-argument cut": /\[<\[\(?\]/,
  "module separators": /startsWith\(`\$\{\w+\}\.`\)[^\n]*startsWith\(`\$\{\w+\}\/`\)/,
  "comment fallback": /lineComment \?\? "/,
  "comment by extension": /\(py\|rb\|sh/,
  // The review's and the context bundle's raw-text readers of code, which read a plugin's facts now.
  "statement keyword": /\(\?:(?:\\b)?(?:if|elif|unless|const|let|var|return|raise|throw|def|func|fn|final|static)\||\^\\s\*(?:\(\?:[^)]*\)\?)*(?:if|elif|unless|return|raise|throw|def|const|let|var)\\[sbS(]/,
  "number pattern": /\\d\+\(\?:\\\.\\d\+\)\?/,
  "quote class": /\[\(?(?:"'|'")/,
  "quoted literal": /"\(?\[\^"\][^\n]*'\(?\[\^'\]/,
  "comparison table": /\[<>\]=\?|\[!=\]==\?|"<=",\s*">"/,
  "SQL words": /\b(?:WHERE|HAVING)\\b|\(\?:WHERE\||\bWHERE\|HAVING/,
  // A module's names, which the plugin's import facts state now (`importedModule`, `importLocal`).
  "submodule join": /\bpath === "\." \? name : `\$\{path\}\/\$\{name\}`|\bsubmodulePath\(/,
  "import local as written": /\(local\?\.text \?\? module\.text\)/,
};

/**
 * The places still allowed, by file and kind, with how many: readers of PAL's own syntax only (a target written
 * `file:name` and its shell quotes, a flow line's `return` or assignment, an intent's words). A new place fails this test.
 */
const ALLOWED: readonly { file: string; kind: string; count: number; why: string }[] = [
  { file: "engine/context.ts", kind: "identifier with $", count: 1, why: "PAL's own flow line: a `return` or an assignment PAL writes" },
  { file: "engine/targets.ts", kind: "identifier with $", count: 1, why: "PAL's own target syntax, `file:name`" },
  { file: "engine/targets.ts", kind: "quote class", count: 1, why: "a target the shell passed with its quotes still on" },
  { file: "workflows/wording-values.ts", kind: "number pattern", count: 3, why: "the numbers of an intent's words: PAL's own text, not code" },
  { file: "workflows/wording-values.ts", kind: "quote class", count: 1, why: "the quotes around a word of an intent's words" },
];

const SRC = fileURLToPath(new URL("../../../src/", import.meta.url));

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* sources(path);
    else if (entry.endsWith(".ts")) yield path;
  }
}

test("core holds no language syntax of the kinds its lang facts replaced, and no file of defaults", () => {
  const found = new Map<string, { count: number; lines: string[] }>();
  for (const path of sources(SRC)) {
    const file = relative(SRC, path).split("\\").join("/");
    if (file.startsWith("parser/") || file.startsWith("plugins/")) continue;
    readFileSync(path, "utf8").split("\n").forEach((line, at) => {
      for (const [kind, pattern] of Object.entries(KINDS)) {
        if (!pattern.test(line)) continue;
        const key = `${file} | ${kind}`;
        const one = found.get(key) ?? { count: 0, lines: [] };
        one.count++;
        one.lines.push(`${file}:${at + 1}`);
        found.set(key, one);
      }
    });
  }
  const allowed = new Map(ALLOWED.map(({ file, kind, count }) => [`${file} | ${kind}`, count]));
  const leaks = [...found].filter(([key, { count }]) => count > (allowed.get(key) ?? 0)).map(([key, { lines }]) => `${key}: ${lines.join(", ")}`);
  assert.deepEqual(leaks, [], "language syntax in core: read it through the lang plugin's facts (language/names.ts), its default in @pal-lang/sdk's lang-defaults.ts");
  assert.ok(!existsSync(join(SRC, "language", "defaults.ts")), "the contract's defaults live in @pal-lang/sdk (lang-defaults.ts), not in core");
  const stale = [...allowed].filter(([key, count]) => (found.get(key)?.count ?? 0) < count).map(([key]) => key);
  assert.deepEqual(stale, [], "an allowed place is gone: shrink ALLOWED");
});

test("the guard's patterns find each kind they name", () => {
  const samples: Readonly<Record<string, string>> = {
    "identifier with $": "const NAME = /^[\\p{L}_$][\\p{L}\\p{N}_$]*$/u;",
    "parameter-mark strip": "param.name.replace(/^[*.$&]+/, \"\")",
    "comment node type": "if (child.type === \"comment\") continue;",
    "condition field": "parent.childForFieldName(\"condition\")",
    "scoped package": "module.startsWith(\"@\") ? module.split(\"/\").slice(0, 2).join(\"/\") : module",
    "member access": "text.replaceAll(\"?.\", \".\")",
    "call cut": "one.type.replace(/\\(.*$/s, \"\")",
    "type-argument cut": "written.replace(/[<[(].*$/s, \"\")",
    "module separators": "module.startsWith(`${pattern}.`) || module.startsWith(`${pattern}/`)",
    "comment fallback": "adapter?.lineComment ?? \"#\"",
    "comment by extension": "/\\.(py|rb|sh|toml|ya?ml)$/.test(file) ? \"#\" : \"//\"",
    "statement keyword": "if (!/^\\s*(?:\\}\\s*)?(?:else\\s+)?(?:if|elif|unless)\\b/.test(text)) return text;",
    "number pattern": "code.matchAll(/(?<![\\w.])\\d+(?:\\.\\d+)?(?![\\w.])/g)",
    "quote class": "text.replace(/([\"'`])(?:\\\\.|(?!\\1).)*\\1/g, \"\")",
    "quoted literal": "line.matchAll(/\"([^\"]{3,})\"|'([^']{3,})'/g)",
    "comparison table": "const COMPARISON = /([<>]=?|[!=]==?)/;",
    "SQL words": "/\\b(?:WHERE|HAVING|ON)\\b(.*)$/.exec(clause)",
    "submodule join": "return path === \".\" ? name : `${path}/${name}`;",
    "import local as written": "local: (local?.text ?? module.text), module: module.text",
  };
  for (const [kind, pattern] of Object.entries(KINDS)) assert.match(samples[kind]!, pattern, kind);
  assert.doesNotMatch("[...`${item.label}`.matchAll(/\\[([\\w-]+)\\]/g)]", KINDS["identifier with $"]!);
});
