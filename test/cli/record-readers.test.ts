import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { factHash } from "../../src/workflows/code-facts.js";
import { run as runCli } from "./run.js";

// A record whose code facts an older pal-cli's readers made (a file without the `version 5` line): its open items are
// the same before and after the upgrade, and the first writing command re-reads them once and says so.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const code = (condition: string, message: string) =>
  `export function check(value) {\n  // pal-intent: title @module a title is 1 to 200 characters\n  const title = value.trim();\n` +
  `  if (${condition}) throw new Error("${message}");\n  return title;\n}\n`;
const files = {
  "pal.toml": toml,
  "pal/web/title.js.pal": "!! [title] a title is 1 to 200 characters\n   ?? [long] 201 characters are refused\n\nroutine check(value)\n",
  "src/title.js": code("!title || title.length > 200", "bad"),
  "src/title.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { check } from "./title.js";\n' +
    '// pal-proof: title/long 201 characters are refused\ntest("201 characters are refused", () => assert.throws(() => check("x".repeat(201))));\n',
};
const agreed = (t: Parameters<typeof repository>[0]) => {
  const root = repository(t, files);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  return root;
};

/** The record's files, by path, as written. */
function record(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name === ".pal-record") out.set(path, readFileSync(join(root, path), "utf8"));
    }
  };
  walk("pal");
  return out;
}

/**
 * The record as an older pal-cli wrote it: no version line, and facts its readers read otherwise (`fields`: the calls,
 * the names conditions read, the assertion tokens), as other readers made them.
 */
function older(root: string, fields: readonly string[] = ["calls", "names", "assertTokens"]): void {
  let n = 0;
  const other = () => (0x10000000 + n++).toString(16);
  for (const [path, text] of record(root)) {
    const lines = text.split("\n").filter((line) => !/^version \d+$/.test(line))
      .map((line) => line.replace(/ (calls|names)=\[[0-9a-f,*]*\]/g, (all, field: string) => fields.includes(field) ? ` ${field}=[${other()}]` : all)
        .replace(/ assertTokens=\d+/g, (all) => fields.includes("assertTokens") ? " assertTokens=99" : all));
    writeFileSync(join(root, path), lines.join("\n"));
  }
}

test("a record an older pal-cli's readers wrote opens no item: review lists what it lists for a fresh record, and the first status re-reads it once", (t) => {
  const fresh = agreed(t);
  const upgraded = agreed(t);
  older(upgraded);
  assert.notDeepEqual(record(upgraded), record(fresh), "the older facts differ");
  // Before any write, the code as recorded: nothing open, as for the fresh record.
  assert.equal(run(upgraded, "review", ".", "--details").stdout, run(fresh, "review", ".", "--details").stdout);
  // The first writing command re-reads the older facts, once, and says so in one line.
  const status = run(upgraded, "status").stdout;
  const said = /^Re-read \d+ recorded facts? with the new readers; no item opened\.$/m.exec(status);
  assert.ok(said, status);
  assert.ok(said[0].length <= 100, said[0]);
  assert.deepEqual(record(upgraded), record(fresh), "re-read in place: the record is the one a fresh agreement writes");
  assert.ok([...record(upgraded).values()].every((text) => /^version 5$/m.test(text)), "the record's version moves");
  assert.doesNotMatch(run(upgraded, "status").stdout, /Re-read/, "said once");
});

test("an edit made before the upgrade stays the same open item after it, before and after status", (t) => {
  const fresh = agreed(t);
  const upgraded = agreed(t);
  // Only what the re-read takes again for changed code: a proof test's assertion tokens.
  older(upgraded, ["assertTokens"]);
  // A message fix: the agent's own item, under either record.
  for (const root of [fresh, upgraded]) write(root, { "src/title.js": code("!title || title.length > 200", "a title is 1 to 200 characters") });
  const items = (root: string) => run(root, "review", ".", "--details").stdout.split("\n").filter((line) => /^\s+- |Open items/.test(line));
  const expected = items(fresh);
  assert.match(expected.join("\n"), /Open items: none for the human; 1 for you/);
  assert.deepEqual(items(upgraded), expected);
  run(upgraded, "status");
  assert.deepEqual(items(upgraded), expected);
});

test("a condition keeps its fingerprint across the readers: its operators as written, as the older readers keyed it", (t) => {
  const root = agreed(t);
  // `if (!title || title.length > 200)`, in the routine around the marker: the older readers keyed its shape `! || >`.
  const conds = /^code routine:title .* conds=\[([0-9a-f,*]+)\]/m.exec([...record(root).values()].join("\n"))?.[1];
  assert.equal(conds, factHash("! || >"));
});

test("a record of a newer version is refused with the record version message", (t) => {
  const root = agreed(t);
  const [path, text] = [...record(root)][0]!;
  writeFileSync(join(root, path), text.replace(/^version 5$/m, "version 6"));
  const review = run(root, "review", ".");
  assert.match(review.stdout + review.stderr, /Unsupported project record version\./);
});
