import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ACME } from "../acme.js";
import { repository } from "../repository.js";
import { run as runCli } from "./run.js";

// What one answer closes. A function several rules call is one record line, so the human's answer on its item under
// one rule closes its item under every rule that calls it; a rule marked inside that function was the human's only
// for the condition the answer now records, and passes to the agent. The report names both before the answer
// (closesWith, toAgent), and resolve names what it closed after it: nothing closes unnamed.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

type Item = { id: string; kind: string; active: boolean; closableBy: string | null; selectionId: string | null; select: string | null; closesWith?: string[]; toAgent?: string[] };
const report = (root: string) => (run(root, "review", ".", "--details", "--json").json as { report: { items: Item[] } }).report.items;
/** Every open item by its full id, with who closes it. */
const open = (root: string) => new Map(report(root).filter(({ active, selectionId }) => active && selectionId).map(({ selectionId, closableBy }) => [selectionId!, closableBy]));

/** The fixture with every rule agreed, then a condition added to two helpers: normalize_email and to_envelope. */
function changed(t: Parameters<typeof repository>[0]): string {
  const root = repository(t, ACME);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const edit = (path: string, from: string, to: string) => {
    const text = readFileSync(join(root, path), "utf8");
    assert.ok(text.includes(from), from);
    writeFileSync(join(root, path), text.replace(from, to));
  };
  edit("backend/app/core/errors.py", '    return {"data": value', '    if error is None:\n        error = ""\n    return {"data": value');
  edit("backend/app/auth/register.py", "    return email.strip().lower()\n", '    if not email:\n        return ""\n    return email.strip().lower()\n');
  return root;
}

test("for every human item, resolving it closes exactly itself and what the report named, and passes to the agent exactly what it named", (t) => {
  const template = changed(t);
  const items = report(template).filter((item) => item.active && item.closableBy === "human" && item.kind !== "wording" && item.select);
  assert.ok(items.length >= 8, `${items.length} human items`);
  const before = open(template);
  const seen = { alone: 0, together: 0, toAgent: 0, refused: 0 };
  for (const item of items) {
    const root = mkdtempSync(join(tmpdir(), "pal-closes-"));
    try {
      cpSync(template, root, { recursive: true });
      const resolved = run(root, "review", "resolve", ".", "--select", item.select!, "--disposition", "preserved", "--json");
      const after = open(root);
      if (resolved.code !== 0) {
        // Refused (its rule's tests have no current pass here): nothing closed.
        assert.match(resolved.stderr + resolved.stdout, /Current passing evidence is required/, item.select!);
        assert.deepEqual([...after], [...before], item.select!);
        seen.refused++;
        continue;
      }
      const left = [...before.keys()].filter((id) => !after.has(id)).sort();
      assert.deepEqual(left, [item.selectionId!, ...item.closesWith ?? []].sort(), `${item.select}: what left the open list`);
      const passed = [...before].filter(([id, owner]) => owner === "human" && after.get(id) === "agent").map(([id]) => id).sort();
      assert.deepEqual(passed, [...item.toAgent ?? []].sort(), `${item.select}: what passed to the agent`);
      // --json prints the command's fields at the top: what was recorded, what closed, what passed to the agent.
      const fields = resolved.json as { recorded: string[]; closed: { id: string; selected: boolean }[]; toAgent?: { id: string }[] };
      assert.deepEqual(fields.recorded, [item.selectionId!.slice(2)]);
      assert.deepEqual(fields.closed.map(({ id }) => id).sort(), left, `${item.select}: fields.closed`);
      assert.deepEqual(fields.closed.filter(({ selected }) => selected).map(({ id }) => id), [item.selectionId!]);
      assert.deepEqual((fields.toAgent ?? []).map(({ id }) => id).sort(), passed);
      if (item.closesWith?.length) seen.together++; else seen.alone++;
      if (item.toAgent?.length) seen.toAgent++;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // The fixture holds each case: a helper three and four rules call, a rule marked inside each, an item alone, a refusal.
  assert.ok(seen.together >= 6 && seen.toAgent >= 6 && seen.alone >= 2 && seen.refused >= 1, JSON.stringify(seen));
});

test("resolve names every item it closed, the selected first; review --details says it under the item; alone, the one line it always printed", (t) => {
  const root = changed(t);
  const items = report(root);
  const helper = items.find((item) => item.closableBy === "human" && item.closesWith?.length === 3 && item.toAgent?.length)!;
  const own = items.find((item) => item.closableBy === "human" && item.kind === "evidence" && !item.closesWith && !item.toAgent)!;
  const details = run(root, "review", ".", "--details").stdout;
  assert.match(details, new RegExp(`Select: ${helper.select}\\n {6}One answer also closes: \\[[\\w_]+\\], \\[[\\w_]+\\], \\[[\\w_]+\\] \\(3 intents\\); it leaves \\[email_normalized\\] to the agent\\n`), details);
  const resolved = run(root, "review", "resolve", ".", "--select", helper.select!, "--disposition", "preserved");
  assert.equal(resolved.code, 0, resolved.stderr);
  const lines = resolved.stdout.split("\n");
  assert.equal(lines[0], "Closed 4 item(s):");
  assert.match(lines[1]!, /^ {2}Supabase is the only user store and identity provider \[use_supabase\] · Dependency impact · backend\/app\/auth\/register\.py:22$/);
  assert.equal(lines[2], "Also closed, as the same record holds them:");
  for (const line of lines.slice(3, 6)) assert.match(line, /^ {2}.+ \[(login_route|register_route|same_error)\] · Dependency impact · backend\/app\/auth\/register\.py:22$/);
  assert.equal(lines[6], "Now the agent's, as the same record holds the condition that made them the human's:");
  assert.match(lines[7]!, /^ {2}lower-case and trimmed; plus-addressing is kept \[email_normalized\] · Governed code · backend\/app\/auth\/register\.py:22$/);
  assert.match(lines[8]!, /^Open items: /);
  // An item that closes alone: the line resolve printed before.
  const alone = run(root, "review", "resolve", ".", "--select", own.select!, "--disposition", "preserved");
  assert.equal(alone.code, 0, alone.stderr);
  assert.match(alone.stdout, /^Closed 1 code evidence item\(s\)\.\nOpen items: /);
});
