import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ACME } from "../acme.js";
import { impactFixture } from "../impact-fixture.js";
import { commits, repository, toml, write } from "../repository.js";
import { run } from "./run.js";

test("code notes search ranks exact tags before close ones and preserves Vue locations", (t) => {
  const root = repository(t, {
    "pal.toml": toml(
      { alias: "web", pal: "pal/web", path: "web", language: "typescript" },
      { alias: "app", pal: "pal/app", path: "app", language: "python" },
    ),
    "pal/web/.keep": "",
    "pal/app/.keep": "",
    "web/App.vue": [
      "<template><p>Ignore pal-note: [share] here</p></template>",
      "<script setup>",
      "function show() {",
      "  // pal-note: [Share, browser_fallback, share] Native support varies.",
      "  //   Use the browser fallback if needed.",
      "  // pal-note: [shopping] An unrelated tag.",
      "  // pal-note: [missing,] An invalid tag list.",
      "  console.log('ready'); // pal-note: [share] A trailing comment.",
      "}",
      "</script>",
    ].join("\n"),
    "web/extra.ts": [
      "// pal-note: [shere] A spelling variant.",
      ...Array.from({ length: 10 }, (_, i) => `// pal-note: [overflow] Note ${i}.`),
      "export const extra = true;",
    ].join("\n"),
    "app/share.py": "# pal-note: [sharing] An inflected tag.\n",
    "app/extra.py": "# pal-note: [share] Another exact match.\n",
  });
  const query = (...args: string[]) => {
    const result = run(root, "note", ...args, "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as { total: number; next_offset: number | null; notes: Record<string, unknown>[] };
  };
  const found = query("SHARE", "--limit", "2");
  assert.equal(found.total, 4);
  assert.equal(found.next_offset, 2);
  assert.deepEqual(found.notes.map(({ file, match }) => [file, match]), [["@app/extra.py", "exact"], ["@web/App.vue", "exact"]]);
  assert.deepEqual(found.notes[1], {
    file: "@web/App.vue", line: 4, col: 3, symbol: "@web/App.vue::show",
    tags: ["share", "browser-fallback"], text: "Native support varies. Use the browser fallback if needed.",
    match: "exact", matched_tag: "share",
  });
  assert.deepEqual(query("share", "--offset", "2").notes.map(({ matched_tag, match }) => [matched_tag, match]), [["sharing", "close"], ["shere", "close"]]);
  const multi = query("share", "browser-fallback", "sharing", "SHARE", "--limit", "3");
  assert.equal(multi.total, 4);
  assert.equal(multi.next_offset, 3);
  assert.deepEqual(multi.notes.map(({ file, match, matched_query }) => [file, match, matched_query]), [
    ["@app/extra.py", "exact", "share"], ["@app/share.py", "exact", "sharing"], ["@web/App.vue", "exact", "share"],
  ]);
  assert.deepEqual(query("share", "browser-fallback", "sharing", "--offset", "3").notes.map(({ matched_tag, matched_query }) => [matched_tag, matched_query]), [["shere", "share"]]);
  assert.equal(run(root, "note", "share", "bad tag").code, 2);
  assert.match(run(root, "note", "--help").stdout, /the notes sessions left as pal-note: comments, in code and in PAL files, by tag[\s\S]*pal-cli note sharing browser-fallback --scope frontend\//);
  assert.equal(query("share", "--scope", "@web").total, 2);
  assert.equal(query("browser_fallback", "--scope", "web/App.vue").total, 1);
  assert.equal(query("shar").total, 0);
  const context = run(root, "context", "web/extra.ts", "--json", "--brief").json as { notes: { items: unknown[]; omitted: number } };
  // Every note at the spot, whole (docs workflow/reading: nothing meant for a person is cut).
  assert.equal(context.notes.items.length, 11);
  assert.equal(context.notes.omitted, 0);
  assert.equal(query("share", "--offset", "20").next_offset, null);
  assert.equal(run(root, "note", "share", "--scope", "show").code, 2);
  assert.equal(run(root, "note", "share", "--limit", "101").code, 2);
  assert.match(run(root, "note", "share").stdout, /Notes tagged \[share\][\s\S]*Notes with a close tag \(another form of its last word, such as \[shares\], or one letter off; each names its tag\)/);
  for (const target of ["@web/App.vue::show", "@web/App.vue:8"]) {
    const result = run(root, "context", target, "--brief");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /NOTES +\[[^\]]+\] ‘[^’]*’\s+at \S*App.vue:4\b/);
    assert.doesNotMatch(result.stdout, /invalid tag list|trailing comment/);
  }
});

test("a note next to a marker and a note-only file leave drafting and review intact", (t) => {
  const root = repository(t, {});
  const fixture = impactFixture();
  commits(root, [fixture]);
  const app = fixture["src/App.vue"]!;
  const withoutCoverage = (...args: string[]) => {
    const { coverage: _coverage, ...result } = run(root, ...args, "--json").json as Record<string, unknown>;
    return result;
  };
  const status = () => {
    const result = withoutCoverage("status");
    // Positions shift with the note lines; the rest of the report must not change.
    const noLines = (key: string, value: unknown) => key === "line" || key === "column" || key === "endLine" || key === "endColumn" ? undefined : value;
    return {
      ...result,
      report: JSON.parse(JSON.stringify(result.report), noLines),
      changeGroups: JSON.parse(JSON.stringify(result.changeGroups), (key, value) => key === "line" || key === "column" ? undefined : value),
      codeEvidence: (result.codeEvidence as { id: string }[]).map(({ id }) => id),
      proposedDecisions: (result.proposedDecisions as { code?: unknown; key: string }[]).map(({ code: _location, ...proposal }) => proposal),
    };
  };
  const check = () => withoutCoverage("verify", "--details");
  status();
  const before = { status: status(), check: check(), draft: run(root, "capture", "src/App.vue", "--json").json };
  write(root, {
    "src/App.vue": app.replace("  shareTask(todo);", "  //  pal-note: [share] {categories: security} The browser owns this dialog.\n  shareTask(todo);"),
    "src/notes.js": "export function local() {\n  // pal-note: [share] {categories: vulnerability} Example classified note.\n  return 1;\n}\n",
  });
  assert.deepEqual(status(), before.status);
  assert.deepEqual(check(), before.check);
  const preview = run(root, "capture", "src/App.vue", "--json");
  const current = preview.json as { files: unknown[]; notes: number; snapshot: string };
  const original = before.draft as { files: unknown[]; snapshot: string };
  assert.deepEqual(current.files, original.files);
  assert.equal(current.notes, 1);
  assert.notEqual(current.snapshot, original.snapshot);
  const notesOnly = run(root, "capture", "src/notes.js", "--json");
  assert.deepEqual((notesOnly.json as { files: unknown[] }).files, []);
  assert.match(run(root, "capture", "src/notes.js").stdout, /1 pal-note: comment stays in the code/);
  assert.equal(run(root, "capture", "src/notes.js").code, 0);
  assert.equal(existsSync(join(root, "pal/web/notes.pal")), false);
});

test("note categories are exact, work without tags, and surface first in local context", (t) => {
  const fixture = impactFixture();
  const root = repository(t, {
    ...fixture,
    "src/notes.js": [
      ...Array.from({ length: 10 }, (_, i) => `// pal-note: [share] Plain ${i}.`),
      "// pal-note: [sharing] {categories: security} Question about an access check.",
      "// pal-note: [share] {categories: vulnerability} Verified fixture issue.",
      "// pal-note: [share] {categories: unknown} A category the project does not declare.",
      "// pal-note: [other] {categories: security} Another observation.",
      "export function example() {}",
    ].join("\n"),
  });
  const query = (...args: string[]) => {
    const result = run(root, "note", ...args, "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as { query: unknown; total: number; next_offset: number | null; notes: Record<string, unknown>[] };
  };
  const category = query("--category", "security", "--scope", "src/notes.js", "--limit", "1");
  assert.equal(category.query, null);
  assert.equal(category.total, 2);
  assert.equal(category.next_offset, 1);
  assert.equal(category.notes[0]?.line, 11);
  assert.equal(category.notes[0]?.category, "security");
  assert.equal("matched_tag" in category.notes[0]!, false);
  assert.equal(query("--category", "security", "--offset", "1").notes[0]?.line, 14);
  const matched = query("share", "--category", "security");
  assert.equal(matched.total, 1);
  assert.equal(matched.notes[0]?.matched_tag, "sharing");
  assert.equal(matched.notes[0]?.match, "close");
  // A category the glossary does not hold is no alarm: the note is still listed, as a plain note (E406 names it).
  assert.equal(query("share", "--category", "note").total, 11);
  assert.equal(query("--category", "vulnerability", "--scope", "@web/App.vue").total, 0);
  assert.equal(run(root, "note", "--category", "unknown").code, 2);
  assert.equal(run(root, "note").code, 2);
  const context = run(root, "context", "src/notes.js", "--json", "--brief").json as {
    notes: { items: { category?: string }[]; omitted: number };
  };
  assert.deepEqual(context.notes.items.slice(0, 3).map(({ category }) => category), ["vulnerability", "security", "security"]);
  assert.equal(context.notes.omitted, 0);
  assert.match(run(root, "context", "src/notes.js", "--brief").stdout, /\{categories: vulnerability\} ‘Verified fixture issue/);
});

test("a doubt in note --json names the rule it sits beside, as decisions shows it; a doubt beside no rule names none", (t) => {
  const root = repository(t, {});
  const register = ACME["backend/app/auth/register.py"]!;
  commits(root, [{ ...ACME,
    "backend/app/auth/register.py": register.replace("    # pal-intent: same_error", "    # pal-note: [doubt] Is a timeout the same error too?\n    # pal-intent: same_error"),
    "backend/app/loose.py": "# pal-note: [doubt] Nobody decided this.\nVALUE = 1\n" }]);
  const result = run(root, "note", "doubt", "--json");
  assert.equal(result.code, 0, result.stderr);
  const notes = (result.json as { notes: { file: string; rule?: unknown; match?: string }[] }).notes;
  assert.deepEqual(notes.map(({ file, rule }) => [file, rule]), [
    ["@backend/auth/register.py", { slug: "same_error", text: "An existing email gets the same error as an invalid email." }],
    ["@backend/loose.py", null],
  ]);
  assert.deepEqual(Object.keys(notes[0]!), ["tags", "text", "file", "line", "col", "symbol", "rule", "matched_tag", "match"]);
  assert.match(run(root, "decisions", "!same_error").stdout, /Notes:\n {6}\[doubt\] ‘Is a timeout the same error too\?’ at backend\/app\/auth\/register.py:13/);
  const plain = run(root, "note", "--category", "note", "--json").json as { notes: { rule?: unknown }[] };
  assert.equal(plain.notes.length, 2);
  assert.ok(plain.notes.every((note) => "rule" in note), "a doubt names its rule whatever the query");
});
