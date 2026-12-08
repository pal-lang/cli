import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { ACME } from "../acme.js";
import { run, runRaw } from "../cli/run.js";
import { commits, repository, toml, WEB, write } from "../repository.js";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { checkpointFixture } from "../checkpoint-fixture.js";
import { decodeTokens, startServer, type LspClient } from "./client.js";

const TYPES = ["function", "method", "class", "enum", "property", "variable", "enumMember", "namespace", "parameter", "type", "anchor"];
const MODIFIERS = ["implemented", "pending", "declared", "unresolved", "mapped"];

interface Hover {
  contents: { kind: string; value: string };
  range?: unknown;
}
interface Location {
  uri: string;
  range: { start: { line: number; character: number } };
}

/** Chapter 12's project, committed, with a server started on it. */
async function acme(t: TestContext, capabilities: Record<string, unknown> = {}): Promise<{ root: string; client: LspClient }> {
  const root = repository(t, {});
  commits(root, [ACME]);
  return { root, client: await startServer(t, root, capabilities) };
}

const tokens = async (client: LspClient, path: string) => decodeTokens((await client.request<{ data: number[] }>("textDocument/semanticTokens/full", { textDocument: { uri: client.uri(path) } })).data, TYPES, MODIFIERS);
const tokenAt = async (client: LspClient, path: string, line: number, character: number) => (await tokens(client, path)).find((token) => token.line === line && token.character === character);
const hoverAt = (client: LspClient, path: string, line: number, character: number) => client.request<Hover | null>("textDocument/hover", { textDocument: { uri: client.uri(path) }, position: { line, character } });
/** Requests wait for pending edits to be mapped; a file without diagnostics has nothing published to wait for. */
const settled = (client: LspClient) => hoverAt(client, "pal.toml", 0, 0);
const definitionAt = async (client: LspClient, path: string, line: number, character: number) =>
  (await client.request<Location[]>("textDocument/definition", { textDocument: { uri: client.uri(path) }, position: { line, character } })).map((location) => `${location.uri.slice(location.uri.indexOf("/pal-repo-")).replace(/^\/pal-repo-[^/]+\//, "")}:${location.range.start.line}:${location.range.start.character}`);

test("Vue definition locations follow the unsaved component buffer", async (t) => {
  const code = "frontend/src/Todos.vue";
  const pal = "pal/web/Todos.vue.pal";
  const text = '<script setup lang="ts">\nfunction save(text: string) { return text.trim(); }\n</script>\n';
  const root = repository(t, { "pal.toml": toml(WEB), [code]: text, [pal]: "routine save(text)\n" });
  const client = await startServer(t, root);
  assert.deepEqual(await definitionAt(client, pal, 0, 9), [`${code}:1:0`]);
  client.open(code, `<template>\n  <div />\n</template>\n${text}`, "vue");
  assert.deepEqual(await definitionAt(client, pal, 0, 9), [`${code}:4:0`]);
});

const PRICING_PAL = "routine total(cart) -> Decimal\n  !! [total_floor:prove{2,4}] a discount never pushes the total below zero\n  return cart|&sum_lines|&apply_discounts|&clamp_total|&round_cents\n";
const PRICING_PY = ACME["backend/app/checkout/pricing.py"]!.replace("    return result\n", "    # pal-anchor: round_cents\n    return result\n");

test("initialize names the protocol the extension checks and the CLI's version and build", async (t) => {
  const { root, client } = await acme(t);
  assert.deepEqual(client.initialized.capabilities.experimental, { pal: { protocol: 7 } });
  const { version, build } = JSON.parse(run(root, "version", "--json").stdout) as { version: string; build: string };
  assert.deepEqual(client.initialized.serverInfo, { name: "pal-cli", version: `${version} ${build.slice("sha256:".length, "sha256:".length + 12)}` });
});

test("pal-cli lsp serve publishes every file's diagnostics at startup, in the basic mode, spanning the reference", async (t) => {
  const { client } = await acme(t);
  const diagnostics = await client.diagnostics("pal/backend/core/errors.pal");
  assert.deepEqual(diagnostics, [
    { range: { start: { line: 0, character: 31 }, end: { line: 0, character: 39 } }, severity: 2, code: "W201", source: "pal", message: "Unresolved reference (a promise, before coding). `Response` resolves to nothing as a plain reference." },
  ]);
  await client.diagnostics("pal/web/api/client.pal", (found) => found.length === 1 && found[0]!.code === "W201");
  assert.equal(client.latest("pal/backend/auth/register.pal"), undefined, "a file without diagnostics gets none");
});

test("E404 is published at the marker, the one code of the complete mode the editor shows", async (t) => {
  const { client } = await acme(t);
  await client.diagnostics("pal/backend/core/errors.pal");
  client.open("pal/backend/auth/register.pal", ACME["pal/backend/auth/register.pal"]!.replace("An existing email gets the same error as an invalid email.", "An existing email gets the same error as any invalid email."));
  const stale = await client.diagnostics("backend/app/auth/register.py", (found) => found.length > 0);
  assert.deepEqual(stale.map((item) => [item.code, item.severity, item.range.start.line]), [["E404", 1, 12]]);
  client.close("pal/backend/auth/register.pal");
  await client.diagnostics("backend/app/auth/register.py", (found) => found.length === 0);
});

test("semantic tokens colour each reference by the kind of what it names and its state, in Python and TypeScript", async (t) => {
  const { client } = await acme(t);
  assert.deepEqual(await tokens(client, "pal/backend/auth/register.pal"), [
    { line: 0, character: 37, length: 7, type: "class", modifiers: ["mapped"] },
    { line: 5, character: 9, length: 5, type: "parameter", modifiers: ["mapped"] },
    { line: 5, character: 15, length: 15, type: "function", modifiers: ["implemented"] },
    { line: 5, character: 31, length: 12, type: "anchor", modifiers: ["implemented"] },
    { line: 5, character: 44, length: 8, type: "parameter", modifiers: ["mapped"] },
    { line: 5, character: 54, length: 18, type: "anchor", modifiers: ["implemented"] },
    { line: 7, character: 34, length: 3, type: "type", modifiers: ["mapped"] },
  ]);
  assert.deepEqual(await tokenAt(client, "pal/web/api/client.pal", 9, 6), { line: 9, character: 6, length: 19, type: "anchor", modifiers: ["implemented"] });
  assert.deepEqual(await tokenAt(client, "pal/web/api/client.pal", 8, 6), { line: 8, character: 6, length: 4, type: "function", modifiers: ["implemented"] });
});

test("unsaved edits are mapped in memory: a PAL edit, then the code that honours it, then closing reverts to the files", async (t) => {
  const { root, client } = await acme(t, { workspace: { semanticTokens: { refreshSupport: true } } });
  await client.diagnostics("pal/backend/core/errors.pal");

  client.open("pal/backend/checkout/pricing.pal", PRICING_PAL);
  const unresolved = await client.diagnostics("pal/backend/checkout/pricing.pal", (found) => found.length > 0);
  assert.deepEqual(unresolved.map((item) => [item.code, item.range.start, item.range.end]), [["W201", { line: 2, character: 55 }, { line: 2, character: 67 }]]);
  assert.deepEqual(await tokenAt(client, "pal/backend/checkout/pricing.pal", 2, 55), { line: 2, character: 55, length: 12, type: "anchor", modifiers: ["unresolved"] });
  assert.match((await hoverAt(client, "pal/backend/checkout/pricing.pal", 2, 58))!.contents.value, /^\*\*`&round_cents`\*\* · anchored stage · unresolved\n\nAdd pal-anchor: round_cents inside total$/);

  client.open("backend/app/checkout/pricing.py", PRICING_PY);
  await client.diagnostics("pal/backend/checkout/pricing.pal", (found) => found.length === 0);
  assert.deepEqual((await tokenAt(client, "pal/backend/checkout/pricing.pal", 2, 55))?.modifiers, ["implemented"]);
  assert.match((await hoverAt(client, "pal/backend/checkout/pricing.pal", 2, 58))!.contents.value, /^\*\*`&round_cents`\*\* · anchored stage · implemented\n\n`@backend\/checkout\/pricing\.py:14` in `total\(\)`/);
  assert.equal(readFileSync(join(root, "pal/backend/checkout/pricing.pal"), "utf8"), ACME["pal/backend/checkout/pricing.pal"], "nothing is written");
  assert.equal(readFileSync(join(root, "backend/app/checkout/pricing.py"), "utf8"), ACME["backend/app/checkout/pricing.py"]);

  client.close("backend/app/checkout/pricing.py");
  await client.diagnostics("pal/backend/checkout/pricing.pal", (found) => found.length === 1);
  client.close("pal/backend/checkout/pricing.pal");
  await client.diagnostics("pal/backend/checkout/pricing.pal", (found) => found.length === 0);
});

test("stage states after unsaved code and PAL edits: pending, declared, and code diagnostics in both languages", async (t) => {
  const { client } = await acme(t);
  await client.diagnostics("pal/backend/core/errors.pal");

  client.open("backend/app/auth/register.py", ACME["backend/app/auth/register.py"]!.replace("    email = normalize_email(email)\n", ""));
  await settled(client);
  assert.deepEqual((await tokenAt(client, "pal/backend/auth/register.pal", 5, 15))?.modifiers, ["pending"]);
  assert.match((await hoverAt(client, "pal/backend/auth/register.pal", 5, 20))!.contents.value, /^\*\*`normalize_email`\*\* · local stage · pending \(missing\)/);

  client.open("pal/backend/auth/register.pal", ACME["pal/backend/auth/register.pal"]!.replace("&send_verification|...", "&send_verification|audit|...") + "\nroutine audit(email)\n");
  await settled(client);
  assert.deepEqual(await tokenAt(client, "pal/backend/auth/register.pal", 5, 73), { line: 5, character: 73, length: 5, type: "function", modifiers: ["declared"] });
  assert.match((await hoverAt(client, "pal/backend/auth/register.pal", 5, 74))!.contents.value, /· local stage · declared[\s\S]*PAL declares it; no code yet\./);

  const marker = "# pal-intent: nonexistent no such intent\n";
  client.open("backend/app/checkout/pricing.py", ACME["backend/app/checkout/pricing.py"]!.replace("    return result\n", `    ${marker}    return result\n`));
  const python = await client.diagnostics("backend/app/checkout/pricing.py", (found) => found.some((item) => item.code === "E402"));
  assert.equal(python.find((item) => item.code === "E402")!.severity, 1);
  client.open("frontend/src/api/client.ts", ACME["frontend/src/api/client.ts"]!.replace("let accessToken", `// pal-intent: nonexistent no such intent\nlet accessToken`));
  const typescript = await client.diagnostics("frontend/src/api/client.ts", (found) => found.some((item) => item.code === "E402"));
  assert.equal(typescript.find((item) => item.code === "E402")!.range.start.line, 1);
});

test("hovers: stages with their code and governing intents, omissions with their fill, intents, and markers in code and tests", async (t) => {
  const { client } = await acme(t);
  const stage = (await hoverAt(client, "pal/backend/auth/register.pal", 5, 35))!;
  assert.deepEqual(stage.range, { start: { line: 5, character: 31 }, end: { line: 5, character: 43 } });
  assert.equal(
    stage.contents.value,
    [
      "**`&create_user`** · anchored stage · implemented",
      "",
      "`@backend/auth/register.py:10-15` in `register()`",
      "",
      "```python",
      ...ACME["backend/app/auth/register.py"]!.split("\n").slice(9, 15),
      "```",
      "",
      "governed by: same_error (local) + 7 inherited",
    ].join("\n"),
  );
  assert.equal((await hoverAt(client, "pal/backend/auth/register.pal", 5, 74))!.contents.value, "**omission fill** · `@backend/auth/register.py:19`\n\n```python\n    return session.Session(user=user)\n```");
  assert.match((await hoverAt(client, "pal/web/api/client.pal", 9, 8))!.contents.value, /^\*\*`&handleUnauthorized`\*\* · anchored stage · implemented\n\n`@web\/api\/client\.ts:9-12` in `request\(\)`\n\n```typescript\n {2}if \(response\.status === 401\) \{/);
  assert.equal(
    (await hoverAt(client, "pal/backend/auth/register.pal", 1, 4))!.contents.value,
    "**`[same_error]`** · placed\n\nAn existing email gets the same error as an invalid email.\n\nenforcement points: `@backend/auth/register.py:13`\n\ngoverns: `@backend/auth/register.py:7-19` (derived), `@backend/auth/register.py:14-15`\n\n- `existing_email`: 1 test\n- `invalid_email`: 1 test",
  );
  assert.equal((await hoverAt(client, "backend/app/auth/register.py", 12, 8))!.contents.value, "**`[same_error]`** · placed · `pal/backend/auth/register.pal:2`\n\nAn existing email gets the same error as an invalid email.");
  assert.equal((await hoverAt(client, "backend/app/auth/register.py", 8, 4))!.contents.value, "**`pal-anchor: create_user`**\n\n- stage of `register` (`pal/backend/auth/register.pal:6`) · implemented");
  assert.equal((await hoverAt(client, "backend/tests/auth/test_register.py", 0, 4))!.contents.value, '**`same_error/existing_email`** · `pal/backend/auth/register.pal:4`\n\nregistering a taken email fails with RegistrationError "registration failed"');
  assert.equal(await hoverAt(client, "pal/backend/auth/register.pal", 5, 30), null, "a pipe is nothing");
  assert.equal(await hoverAt(client, "backend/app/auth/register.py", 17, 4), null, "a line of code without a marker is nothing");
});

test("definition: PAL to code, and code to PAL", async (t) => {
  const { client } = await acme(t);
  const pal = "pal/backend/auth/register.pal";
  assert.deepEqual(await definitionAt(client, pal, 5, 35), ["backend/app/auth/register.py:8:0"], "an anchored stage: its anchor");
  assert.deepEqual(await definitionAt(client, pal, 5, 20), ["backend/app/auth/register.py:21:0"], "a local stage: the function");
  assert.deepEqual(await definitionAt(client, pal, 0, 9), ["backend/app/auth/register.py:6:0"], "a declaration: its symbol");
  assert.deepEqual(await definitionAt(client, pal, 1, 4), ["backend/app/auth/register.py:12:0"], "an intent: its enforcement points");
  assert.deepEqual(await definitionAt(client, pal, 3, 8), ["backend/tests/auth/test_register.py:0:0"], "a proof case: its proof tests");
  assert.deepEqual(await definitionAt(client, "pal/web/api/client.pal", 8, 8), ["frontend/src/api/client.ts:16:0"]);
  assert.deepEqual(await definitionAt(client, "pal/backend/checkout/service.pal", 3, 16), ["backend/app/checkout/service.py:8:4"], "a method");

  const code = "backend/app/auth/register.py";
  assert.deepEqual(await definitionAt(client, code, 6, 4), [`${pal}:0:0`], "a mapped symbol: its declaration");
  assert.deepEqual(await definitionAt(client, code, 8, 4), [`${pal}:5:31`], "an anchor: the stages that name it");
  assert.deepEqual(await definitionAt(client, code, 12, 4), [`${pal}:1:2`], "an intent marker: its intent");
  assert.deepEqual(await definitionAt(client, code, 7, 12), [`${pal}:5:15`], "an implemented call: its stage");
  assert.deepEqual(await definitionAt(client, "backend/tests/auth/test_register.py", 0, 4), [`${pal}:3:5`], "a proof tag: its case");
  assert.deepEqual(await definitionAt(client, "frontend/src/api/client.ts", 5, 4), ["pal/web/api/client.pal:9:6"]);
});

test("pal/status uses saved inputs even with an open buffer", async (t) => {
  const { root, client } = await acme(t);
  assert.equal(run(root, "status").code, 0);
  assert.deepEqual(await client.request("pal/status", {}), JSON.parse(run(root, "status", "--json").stdout));
  client.open("pal/backend/checkout/pricing.pal", PRICING_PAL);
  const edited = await client.request<{ implement: { kind: string; stage: { text: string } }[]; pal_changes: unknown[] }>("pal/status", {});
  assert.deepEqual(edited.implement, []);
  assert.deepEqual(JSON.parse(run(root, "status", "--json").stdout).implement, [], "the command reads the files, which did not change");
  const filtered = await client.request<{ implement: unknown[] }>("pal/status", { target: "backend/app/auth/register.py" });
  assert.deepEqual(filtered.implement, []);
});

test("pal/decisions returns decisions --json for the project of the given file, from saved files", async (t) => {
  const { root, client } = await acme(t);
  const expected = JSON.parse(run(root, "decisions", "--json").stdout) as { rules: { slug: string }[] };
  assert.ok(expected.rules.length > 0);
  assert.deepEqual(await client.request("pal/decisions", { uri: client.uri("pal.toml") }), expected);
  client.open("pal/backend/auth/register.pal", "routine register(email, password) -> Session\n  !! [same_error] Something else.\n");
  assert.deepEqual(await client.request("pal/decisions", { uri: client.uri("pal.toml") }), expected, "an open buffer does not change it");
});

test("pal/context returns context <file>:<line> --json from saved files; a PAL line is its rule, its routine or its file", async (t) => {
  const { root, client } = await acme(t);
  const json = (target: string) => JSON.parse(run(root, "context", target, "--json").stdout) as { target: { id: string } };
  for (const [path, line] of [["backend/app/auth/register.py", 13], ["backend/app/auth/login.py", 7], ["frontend/src/main.ts", 2]] as const) {
    assert.deepEqual(await client.request("pal/context", { uri: client.uri(path), line }), json(`${path}:${line}`), `${path}:${line}`);
  }
  // In PAL: a line of a rule's block is that rule; a routine's other lines its code; a line outside every declaration the file.
  const ids = async (line: number) => (await client.request<{ target: { id: string } }>("pal/context", { uri: client.uri("pal/backend/auth/register.pal"), line })).target.id;
  assert.deepEqual([await ids(2), await ids(4), await ids(6), await ids(7), await ids(9)],
    ["!same_error", "!same_error", "@backend/auth/register::register", "@backend/auth/register.pal", "!email_normalized"]);
  assert.deepEqual(json("pal/backend/auth/register.pal:4"), json("!same_error"), "the command reads a PAL line the same way");
  // A marker's own comment line names its rule, though the rule's span starts below it and its PAL is another routine's.
  const slugs = (target: string) => (JSON.parse(run(root, "context", target, "--json").stdout) as { intents: { slug: string; level: string }[] }).intents.map(({ slug, level }) => `${slug}:${level}`);
  assert.ok(slugs("backend/app/auth/login.py:13").includes("lockout:span"), "on the marker's line");
  // On the routine's first line it is not the line's intent; it is the routine's (marked in it: same routine, round 5 D6).
  assert.ok(!slugs("backend/app/auth/login.py:12").includes("lockout:span"), "not on the routine's first line");
  assert.match(runRaw(root, "context", "pal/backend/auth/register.pal:99").stderr, /the file has 11 lines/);
  const unmapped = await client.request<{ problems: string[] }>("pal/context", { uri: client.uri("pal.toml"), line: 1 });
  assert.match(unmapped.problems[0]!, /a file PAL does not map/);
  client.open("backend/app/auth/register.py", ACME["backend/app/auth/register.py"]!.replace("same_error", "same_error_typed"));
  assert.deepEqual(await client.request("pal/context", { uri: client.uri("backend/app/auth/register.py"), line: 13 }), json("backend/app/auth/register.py:13"), "an open buffer does not change it");
});

test("pal/notes returns every note the three categories of note --json list, all pages merged; a doubt names its rule", async (t) => {
  const register = ACME["backend/app/auth/register.py"]!;
  const notes = {
    ...ACME,
    "backend/app/auth/register.py": register
      .replace("    # pal-intent: same_error", "    # pal-note: [doubt, errors] Is a timeout the same error too?\n    # pal-intent: same_error")
      .replace("    return email.strip().lower()", "    # pal-note: [errors] {categories: security} Emails are compared after trimming.\n    return email.strip().lower()"),
    "backend/app/notes.py": [
      ...Array.from({ length: 120 }, (_, i) => `# pal-note: [bulk] Plain note ${i}.`),
      "# pal-note: [bulk, timing] {categories: vulnerability} A verified issue.",
      "# pal-note: [doubt] A doubt beside no rule.",
      "VALUE = 1",
    ].join("\n") + "\n",
  };
  const root = repository(t, {});
  commits(root, [notes]);
  const client = await startServer(t, root);
  const listed = (category: string) => {
    const found: { file: string; line: number }[] = [];
    for (let offset: number | null = 0; offset !== null;) {
      const page = JSON.parse(run(root, "note", "--category", category, "--limit", "100", "--offset", String(offset), "--json").stdout) as { notes: { file: string; line: number }[]; next_offset: number | null };
      found.push(...page.notes);
      offset = page.next_offset;
    }
    return found;
  };
  const union = ["note", "security", "vulnerability"].flatMap(listed);
  assert.ok(listed("note").length > 100, "more than one page");
  const answer = await client.request<{ notes: { file: string; line: number; col: number; category?: string; rule?: unknown }[]; total: number }>("pal/notes", { uri: client.uri("pal.toml") });
  const key = ({ file, line }: { file: string; line: number }) => `${file}:${line}`;
  assert.equal(answer.total, union.length);
  assert.deepEqual(new Set(answer.notes.map(key)), new Set(union.map(key)));
  assert.deepEqual(answer.notes.map(key).sort(), union.map(key).sort(), "each once, in the command's item shape");
  assert.deepEqual(answer.notes.find(({ line, file }) => file === "@backend/auth/register.py" && line === 13), union.find(({ line, file }) => file === "@backend/auth/register.py" && line === 13));
  // A doubt names the rule it sits beside, by its slug and words; one beside no rule says so; other notes name none.
  const doubt = answer.notes.find(({ file, line }) => file === "@backend/auth/register.py" && line === 13)!;
  assert.deepEqual(doubt.rule, { slug: "same_error", text: "An existing email gets the same error as an invalid email." });
  assert.equal(answer.notes.find(({ file, line }) => file === "@backend/notes.py" && line === 122)!.rule, null);
  assert.equal("rule" in answer.notes.find(({ category }) => category === "security")!, false);
  // A note's slots join its item; `category` stays, so a reader that knows only it still finds the alarm.
  const security = answer.notes.find(({ category }) => category === "security")! as { category?: string; categories?: string[] };
  assert.deepEqual([security.category, security.categories], ["security", ["security"]]);
  assert.equal("categories" in answer.notes.find(({ file, line }) => file === "@backend/notes.py" && line === 1)!, false, "a note without slots has no categories");
  assert.deepEqual(answer.notes.filter(({ category }) => category === "vulnerability").length, 1);
  // Unmapped: the same answer shape as the other requests.
  assert.equal(await client.request("pal/notes", { uri: "file:///nowhere/pal.toml" }), null);
});

interface PalSymbol { name: string; detail?: string; kind: number; range: { start: { line: number }; end: { line: number } }; selectionRange: { start: { line: number; character: number }; end: { line: number; character: number } }; children: PalSymbol[] }

test("a PAL file's Outline: its class and routines, each rule by its words with its cases, flows with their stages; code files get none", async (t) => {
  const { client } = await acme(t);
  const pal = [
    "class CheckoutService",
    "  !! [idempotent_charge] the charge idempotency key is derived from the cart id",
    "     ?? [same_cart] two submits of one cart charge once",
    "  routine submit_order(user, cart) -> Receipt",
    "    !! [paid_once] an order is charged at most once",
    "       ?? [retry] a retried submit charges nothing more",
    "       ?? [timeout] a timed-out charge is not charged again",
    "    return cart|validate_cart|...|charge_card|record_receipt",
    "  ...",
    "",
  ].join("\n");
  client.open("pal/backend/checkout/service.pal", pal);
  const symbols = await client.request<PalSymbol[]>("textDocument/documentSymbol", { textDocument: { uri: client.uri("pal/backend/checkout/service.pal") } });
  const shape = (list: PalSymbol[]): unknown => list.map(({ name, detail, kind, range, children }) => [name, detail ?? null, kind, range.start.line, range.end.line, ...(children.length ? [shape(children)] : [])]);
  assert.deepEqual(shape(symbols), [["CheckoutService", "class", 5, 0, 8, [
    ["the charge idempotency key is derived from the cart id", "[idempotent_charge]", 20, 1, 2, [["two submits of one cart charge once", "[same_cart]", 17, 2, 2]]],
    ["submit_order", "routine", 6, 3, 7, [
      ["an order is charged at most once", "[paid_once]", 20, 4, 6, [["a retried submit charges nothing more", "[retry]", 17, 5, 5], ["a timed-out charge is not charged again", "[timeout]", 17, 6, 6]]],
      ["cart|validate_cart|...|charge_card|record_receipt", null, 18, 7, 7, [["validate_cart", null, 12, 7, 7], ["charge_card", null, 12, 7, 7], ["record_receipt", null, 12, 7, 7]]],
    ]],
  ]]]);
  // Selection ranges are on the names.
  const [checkout] = symbols;
  const select = ({ selectionRange: { start, end } }: PalSymbol) => pal.split("\n")[start.line]!.slice(start.character, end.character);
  assert.deepEqual([select(checkout!), select(checkout!.children[0]!), select(checkout!.children[1]!), select(checkout!.children[1]!.children[0]!.children[1]!)],
    ["CheckoutService", "[idempotent_charge", "submit_order", "[timeout]"]);
  assert.equal(await client.request("textDocument/documentSymbol", { textDocument: { uri: client.uri("backend/app/checkout/service.py") } }), null, "a code file keeps its own language's Outline");
});

interface CodeLens { range: { start: { line: number } }; command: { title: string; command: string; arguments: unknown[] } }

test("code lenses above a marker, a proof tag, a rule in PAL and a PAL file's first line; a buffer edit shows at once; warm under 50 ms on 500 lines", async (t) => {
  const { root, client } = await acme(t);
  const lenses = (path: string) => client.request<CodeLens[]>("textDocument/codeLens", { textDocument: { uri: client.uri(path) } });
  const brief = (found: CodeLens[]) => found.map(({ range, command }) => [range.start.line, command.title, command.command]);
  assert.deepEqual(brief(await lenses("backend/app/auth/register.py")), [
    // Each marker's comment carries its rule's words, so the lens adds only the tests and the state.
    [10, "proposed · no test", "pal.showInDecisions"],
    [12, "2/2 tests · proposed", "pal.showInDecisions"],
    [22, "proposed · no test", "pal.showInDecisions"],
  ]);
  assert.deepEqual((await lenses("backend/app/auth/register.py"))[1]!.command.arguments, [{ slug: "same_error", root }]);
  const proofs = await lenses("backend/tests/auth/test_register.py");
  assert.deepEqual(brief(proofs), [
    [0, "proves An existing email gets the same error as an invalid email. / registering a taken email fails with RegistrationError \"r...", "pal.open"],
    [5, "proves An existing email gets the same error as an invalid email. / registering a malformed email fails with the same Registr...", "pal.open"],
  ]);
  assert.deepEqual(proofs[0]!.command.arguments, [{ label: "same_error/existing_email", pal: { path: join(root, "pal/backend/auth/register.pal"), line: 4, endLine: 4 },
    code: { path: join(root, "backend/tests/auth/test_register.py"), line: 1, endLine: 1 }, expect: { proof: "same_error/existing_email" } }]);
  const pal = await lenses("pal/backend/auth/register.pal");
  assert.deepEqual(brief(pal), [
    [0, "covers backend/app/auth/register.py · 2 intents", "pal.open"],
    [1, "marked at 1 place · 2/2 tests · proposed", "pal.open"],
    [8, "marked at 1 place · proposed · no test", "pal.open"],
  ]);
  assert.deepEqual(pal[1]!.command.arguments, [{ label: "[same_error]", pal: { path: join(root, "pal/backend/auth/register.pal"), line: 2, endLine: 5 },
    code: { path: join(root, "backend/app/auth/register.py"), line: 13, endLine: 15 }, expect: { marker: "same_error" } }]);
  // Agreed in the record, a rule's lens drops "proposed" once the server is told the record changed.
  assert.equal(run(root, "approve", "preview", "!same_error", "--name", "lens").code, 0);
  assert.equal(run(root, "approve", "record", "lens").code, 0);
  await client.connection.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: client.uri("pal/backend/auth/.pal-record"), type: 2 }] });
  assert.equal((await lenses("backend/app/auth/register.py"))[1]!.command.title, "2/2 tests");
  // A buffer's edit shows in its lenses before a save: reworded, the rule's words differ from the marker's and are shown.
  client.open("pal/backend/auth/register.pal", ACME["pal/backend/auth/register.pal"]!.replace("An existing email gets the same error as an invalid email.", "A taken email gets the same error as an invalid one."));
  assert.equal((await lenses("backend/app/auth/register.py"))[1]!.command.title, "A taken email gets the same error as an invalid one. · 2/2 tests");
  // A 500-line marked file: the lens answer, warm.
  const routines = Array.from({ length: 100 }, (_, index) => `def step_${index}(value):\n    # pal-intent: same_error An existing email gets the same error as an invalid email.\n    if value is None:\n        raise ValueError()\n    return value\n`).join("");
  client.open("backend/app/auth/steps.py", routines);
  assert.equal((await lenses("backend/app/auth/steps.py")).length, 100);
  const times: number[] = [];
  for (let round = 0; round < 6; round++) {
    const started = performance.now();
    await lenses("backend/app/auth/steps.py");
    times.push(performance.now() - started);
  }
  const median = times.sort((a, b) => a - b)[3]!;
  // After a keystroke the answer waits for the buffer to be mapped again, as a hover does.
  const typed: number[] = [];
  for (let round = 0; round < 6; round++) {
    client.change("backend/app/auth/steps.py", routines.replace("step_0(", `step_0${round}(`));
    const started = performance.now();
    await lenses("backend/app/auth/steps.py");
    typed.push(performance.now() - started);
  }
  const afterEdit = typed.sort((a, b) => a - b)[3]!;
  t.diagnostic(`code lenses of a 500-line file, warm: median ${median.toFixed(1)} ms, slowest ${times.at(-1)!.toFixed(1)} ms; after an edit: median ${afterEdit.toFixed(0)} ms (the remapping a hover waits for too)`);
  assert.ok(median < 50, `${median} ms`);
});

test("the time to answer after an edit on chapter 12's project", async (t) => {
  const { client } = await acme(t);
  await client.diagnostics("pal/backend/core/errors.pal");
  const timed = async (path: string, texts: [string, string]) => {
    const times: number[] = [];
    client.open(path, texts[0]);
    await settled(client);
    for (let round = 0; round < 6; round++) {
      const started = performance.now();
      client.change(path, texts[(round + 1) % 2]!);
      assert.ok(await hoverAt(client, "pal/backend/checkout/pricing.pal", 2, 45));
      times.push(performance.now() - started);
    }
    return times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!;
  };
  const pal = await timed("pal/backend/checkout/pricing.pal", [ACME["pal/backend/checkout/pricing.pal"]!, PRICING_PAL]);
  const code = await timed("backend/app/checkout/pricing.py", [ACME["backend/app/checkout/pricing.py"]!, PRICING_PY]);
  t.diagnostic(`median edit to hover: PAL edit ${pal.toFixed(0)} ms, code edit ${code.toFixed(0)} ms`);
  assert.ok(pal < 5000 && code < 5000, "recorded, not a target; this only catches a hang");
});

test("portable Worklist matches saved CLI status and reloads external agreement", async (t) => {
  const root = repository(t, impactFixture());
  const file = "pal/web/App.vue.pal";
  const client = await startServer(t, root);
  const args = ["status", "--json"];
  assert.equal(run(root, "approve", "preview", ".", "--name", "initial").code, 0);
  assert.equal(run(root, "approve", "record", "initial").code, 0);
  assert.equal(runRaw(root, ...args).code, 0);
  const saved = JSON.parse(runRaw(root, ...args).stdout);
  assert.equal(saved.counts.proposed, 0);
  assert.deepEqual(await client.request("pal/status", {}), saved);
  const changed = impactFixture()[file]!.replace("sharing opens a native sheet", "sharing shows a preview");
  client.open(file, changed);
  assert.deepEqual(await client.request("pal/status", {}), saved, "portable assessment is based on saved files");
  write(root, { [file]: changed });
  const pending = JSON.parse(runRaw(root, ...args).stdout);
  assert.equal(pending.counts.proposed, 1);
  assert.deepEqual(await client.request("pal/status", {}), pending);
  assert.equal(run(root, "approve", "preview", ".", "--name", "updated").code, 0);
  assert.equal(run(root, "approve", "record", "updated").code, 0);
  const accepted = JSON.parse(runRaw(root, ...args).stdout);
  assert.equal(accepted.counts.proposed, 0);
  assert.deepEqual(await client.request("pal/status", {}), accepted);
});

test("a project below the workspace folder is served once one of its files is used", async (t) => {
  const root = repository(t, Object.fromEntries(Object.entries(ACME).map(([path, text]) => [`apps/acme/${path}`, text])));
  const client = await startServer(t, root);
  const stage = await hoverAt(client, "apps/acme/pal/backend/auth/register.pal", 5, 35);
  assert.match(stage?.contents.value ?? "", /&create_user/);
  const status = await client.request<{ report?: unknown } | null>("pal/status", { uri: client.uri("apps/acme/pal.toml") });
  assert.ok(status?.report);
});

test("hovering a declaration shows its rung, covered symbol, stages and governing intents", async (t) => {
  const { client } = await acme(t);
  const hover = await hoverAt(client, "pal/backend/auth/register.pal", 0, 9);
  const text = hover?.contents.value ?? "";
  assert.match(text, /^\*\*routine `register`\*\* · rung-\d/);
  assert.match(text, /register\.py:\d+(-\d+)?` `register\(/);
  assert.match(text, /stages: \d+\/\d+ implemented/);
  assert.match(text, /governed by: /);
});
