import { readProjectRecord } from "../../src/workflows/project-record.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { recordOnDisk, BACKEND, commits, repository, toml, write } from "../repository.js";
import { runRaw as cli } from "./run.js";

const core = ["check", "checkpoint", "draft", "cap", "language", "adapter", "how-to-skill"];
// refs and calls are top-level commands (plan 056 reverses 025's move of them under internal, which stays).
const workflow = ["plugin", "audit", "version", "lsp", "status", "context", "decisions", "review", "verify", "approve", "capture", "note", "fmt", "sdp", "survey", "outline",
  "refs", "calls"];

test("workflow discovery is the default and explicit internal use keeps core behavior", (t) => {
  const root = repository(t, impactFixture());
  const bare = cli(root);
  const help = bare.stdout;
  assert.equal(bare.code, 0, bare.stderr);
  assert.equal(bare.stderr, "");
  // --help is the usage and the commands alone, with one line naming bare pal-cli for the guide (plan 057/008 N10).
  assert.match(cli(root, "--help").stdout, /^Usage: pal-cli[\s\S]*\nThe guide \(by question, what PAL gives, the cycle, targets\): pal-cli\n$/);
  // The routine comes first: an agent reading --help sees how to work before the command list.
  assert.match(help, /^PAL keeps this project's agreed intents[\s\S]*What PAL gives you:[\s\S]*What you give back[\s\S]*\nUsage: pal-cli/);
  assert.ok(help.indexOf("The cycle") < help.indexOf("Options:"));
  // The agreement rule of 039: a rule the request states is recorded; the older "wording they wrote" rule is gone.
  assert.match(help, /An intent their request states is already theirs \(new, or a change to an agreed one\):\n\s+pal-cli approve \. --record once the code follows/);
  assert.doesNotMatch(help, /wording the human wrote or edited/);
  assert.doesNotMatch(cli(root, "status", "--help").stdout, /^Workflow$/m);
  for (const command of workflow) assert.match(help, new RegExp(`^  ${command} `, "m"));
  for (const command of core) assert.doesNotMatch(help, new RegExp(`^  ${command} `, "m"));
  assert.match(help, /^  internal /m);
  assert.match(help, /Ask PAL:\n  context [\s\S]*\n  note [\s\S]*\n  refs [\s\S]*\n  calls [\s\S]*\n  internal [\s\S]*Tell PAL:\n  capture [\s\S]*Check and close:\n  status [\s\S]*Setup and guidance:[\s\S]*Integrations:/);
  assert.doesNotMatch(help, /transcript/);
  assert.equal(cli(root, "transcript", "old-session").code, 2);
  assert.match(cli(root, "docs", "writing/note").stdout, /pal-note:/);
  const top = cli(root, "refs", "shareTask", "--json");
  assert.equal(top.code, 0, top.stderr);
  assert.equal((top.json as { command: string }).command, "refs");
  const calls = cli(root, "calls", "shareTask", "--json");
  assert.equal(calls.code, 0, calls.stderr);
  assert.equal((calls.json as { command: string }).command, "calls");
  // A command one letter off: the one meant, whole, with what was typed after it.
  const typo = cli(root, "statsu", "src");
  assert.equal(typo.code, 2);
  assert.match(typo.stderr, /Did you mean 'status'\?\nRun: pal-cli status src\n/, typo.stderr);
  const optedIn = cli(root, "internal", "refs", "shareTask", "--json");
  assert.equal(optedIn.code, 0, optedIn.stderr);
  assert.equal((optedIn.json as { command: string }).command, "refs");
  assert.match(cli(root, "docs", "writing", "--help").stdout, /pal-cli docs writing\/decision-or-code/);
  assert.match(cli(root, "docs", "writing").stdout, /pal-cli docs <topic>/);
  assert.match(cli(root, "verify", "--help").stdout, /Examples:\n  \$ pal-cli verify \. --run[\s\S]*--design[\s\S]*Once the map agrees \(and the proof tests pass where they ran\) it closes your items/);
  // The topic teaches the top-level name, and says in one sentence that the older form still runs.
  const topic = cli(root, "docs", "refs").stdout;
  assert.match(topic, /pal-cli refs <symbol> --up/);
  assert.equal(topic.match(/pal-cli internal (?:refs|calls)/g)?.length, 2, "one sentence names both older forms");
  // internal --help says first that refs and calls are top-level commands.
  assert.match(cli(root, "internal", "--help").stdout, /^refs and calls are also top-level commands; these forms are kept for older sessions\.\n/);

});

test("retired workflow routes and flags are rejected", (t) => {
  const root = repository(t, impactFixture());
  for (const args of [
    ["internal", "context"], ["internal", "checkpoint"], ["internal", "status"], ["internal", "check"], ["internal", "verify"],
    ["internal", "draft"], ["internal", "docs"], ["internal", "survey"], ["internal", "outline"],
    ["internal", "fmt"], ["internal", "note"], ["mcp"], ["serve"], ["langs"], ["add", "language"], ["add-skill"],
    ["status", "--portable"], ["status", "--no-checkpoint"], ["review", "--agreed-base", "HEAD"],
    ["approve", ".", "--prepare", "old"], ["review", "resolve", ".", "--from-receipt", "old"],
  ]) {
    assert.equal(cli(root, ...args).code, 2, args.join(" "));
  }
  // internal context stays rejected; its error names the top-level command, not itself.
  const context = cli(root, "internal", "context", "src/share.js");
  assert.equal(context.code, 2);
  assert.equal(context.rawErr, "error: unknown command 'context' under internal: context is a top-level command.\nRun: pal-cli context src/share.js\n");
  assert.equal(cli(root, ...context.rawErr.split("\n")[1]!.replace(/^Run: pal-cli /, "").split(" ")).code, 0);
  // A name no command has under internal points to internal's help; a near one to the top-level command.
  assert.equal(cli(root, "internal", "nothing").rawErr, "error: unknown command 'nothing' under internal.\nMore (its arguments and an example): pal-cli internal --help\n");
  assert.match(cli(root, "internal", "refx", "shareTask").rawErr, /^error: unknown command 'refx' under internal\.\nDid you mean 'refs'\?\nRun: pal-cli refs shareTask\n$/);
  assert.match(cli(root, "plugin", "lst").rawErr, /^error: unknown command 'lst' under plugin\.\nDid you mean 'list'\?\nRun: pal-cli plugin list\n$/);
});

test("agreement closes the current code of mapped, proven intents as the agreed baseline", (t) => {
  const root = repository(t, {});
  commits(root, [impactFixture()]);
  write(root, { [sharePath]: shareText.replace("payload(todo)", "payload(todo).trim()") });
  const read = () => {
    const result = cli(root, "review", ".", "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as { codeEvidence: unknown[]; proposedDecisions: unknown[] };
  };
  const before = read();
  assert.ok(before.proposedDecisions.length);
  assert.ok(before.codeEvidence.length);
  assert.equal(cli(root, "approve", "preview", ".", "--name", "wording").code, 0);
  assert.equal(cli(root, "approve", "record", "wording").code, 0);
  const after = read();
  assert.deepEqual(after.proposedDecisions, []);
  assert.deepEqual(after.codeEvidence, []);
  const { record } = readProjectRecord(root);
  assert.ok(record.evidence.length);
  // An entry's presence is the whole statement: no disposition, no rationale, and each helper once.
  const raw = recordOnDisk(root);
  assert.doesNotMatch(raw, /rationale|disposition|assessment|"path"/);
  // Plain lines, no pal-record.json: the record is small files beside the PAL files.
  assert.ok(!existsSync(join(root, "pal-record.json")));
  assert.match(raw, /^fn \S+ shareTask [0-9a-f]{16} conds=\[[0-9a-f,*.]*\]$/m);
  assert.match(cli(root, "verify", sharePath).stdout, /^verify: src\/share\.js\n\nSummary\n  Map: agrees with the code/);
});

test("agreement leaves code evidence open for an intent whose proof case has no proof test", (t) => {
  const fixture = impactFixture();
  const root = repository(t, { ...fixture, "src/share.test.js": 'test("sends title", () => 1);\n' });
  assert.equal(cli(root, "approve", "preview", ".", "--name", "wording").code, 0);
  assert.equal(cli(root, "approve", "record", "wording").code, 0);
  const keys = (cli(root, "review", ".", "--json").json as { codeEvidence: { key: string }[] }).codeEvidence.map(({ key }) => key);
  assert.ok(keys.includes("intent:share_todo"));
  assert.ok(!keys.includes("intent:retry_share"));
});

test("the workflow CLI captures a marked slice and keeps project instructions during refresh", (t) => {
  const file = "backend/app/floor.py";
  const pal = "pal/backend/floor.pal";
  const root = repository(t, {
    "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "",
    "AGENTS.md": "# Project\n\nKeep local conventions.\n\n<!-- pal:begin -->\nold guidance\n<!-- pal:end -->\n",
    [file]: "def floor(x):\n    # pal-intent: nonzero return at least one\n    return max(1, x)\n",
  });
  assert.equal(cli(root, "init", "--yes").code, 0);
  const managed = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.match(managed, /Keep local conventions/);
  assert.match(managed, /pal-cli status/);
  assert.doesNotMatch(managed, /old guidance/);
  const preview = cli(root, "capture", file, "--json");
  assert.equal(preview.code, 0, preview.stderr);
  const snapshot = (preview.json as { snapshot: string }).snapshot;
  assert.equal(existsSync(join(root, pal)), false);
  assert.equal(cli(root, "capture", file, "--apply", "--snapshot", snapshot).code, 0);
  assert.match(readFileSync(join(root, pal), "utf8"), /nonzero/);
  assert.match(cli(root, "verify", pal, "--design").stdout, /Map \(design check\): agrees with the code/);
});

test("status stays in implementation when the first edit opens review", (t) => {
  const root = repository(t, {});
  const file = "src/m.py";
  const pal = "pal/app/m.pal";
  const source = "def calc(x):\n    # pal-anchor: adjust\n    return x + 1\n";
  const decisions = "routine calc(x)\n  return x|&adjust\n\nroutine first()\nroutine pending()\n...\n";
  commits(root, [{
    "pal.toml": toml({ ...BACKEND, path: "src", pal: "pal/app", alias: "app" }),
    [file]: source,
    [pal]: decisions,
  }]);
  type Status = { counts: { implement: number; review: number }; codeEvidence?: unknown[]; errors: unknown[] };
  const read = (...flags: string[]) => {
    const result = cli(root, "status", file, "--json", ...flags);
    assert.ok(result.json, result.stderr);
    return result.json as Status;
  };
  assert.equal(read().counts.implement, 2);

  const first = source.replace("x + 1", "(x + 1)") + "\ndef first():\n    return 1\n";
  write(root, { [file]: first });
  const full = read();
  const focused = cli(root, "status", file);
  assert.equal(full.counts.implement, 1);
  assert.ok(full.counts.review);
  assert.ok(full.codeEvidence?.length);
  assert.match(focused.stdout, /Implementation required/);
  assert.match(focused.stdout, /(?:See: pal-cli review src\/m\.py|Then: pal-cli verify src\/m\.py)/);
  assert.doesNotMatch(focused.stdout, /^Review$/m);
  assert.equal(cli(root, "status", file, "--phase", "implement").code, 2);

  write(root, { [pal]: decisions + "\n???\n" });
  assert.ok(read().errors.length);
});
