import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { impactFixture } from "../impact-fixture.js";
import { recordOnDisk, commits, repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// Launch the project runner as an independent Node test session.
function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const runner = `
[test_runners.web]
command = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]
inputs = ["runner-input.txt"]
`;
const tests = `
import assert from "node:assert/strict";
import test from "node:test";
import { shareTask } from "./share.js";
// pal-proof: share_todo/native a title is shared
test("sends title (exact)?", () => assert.equal(shareTask({ title: "A " }), "A"));
test("unselected", () => assert.fail("only the requested test should execute"));
`;

test("verify selects one native test from indirect review, records evidence, and preserves approval state", (t) => {
  const root = repository(t, {});
  const fixture = impactFixture();
  commits(root, [{ ...fixture, "pal.toml": fixture["pal.toml"] + runner, "src/share.test.js": tests, "runner-input.txt": "a\n", ".gitignore": "runner-input.txt\n" }]);
  write(root, { "src/payload.js": "export function payload(todo) { return todo.title.trim(); }\n" });
  const scope = ["src/payload.js", "!share_todo/native"];
  const preview = run(root, "verify", ...scope, "--json");
  assert.equal(preview.code, 0, preview.stderr);
  assert.deepEqual((preview.json as { tests: { outcome: string; test: string }[] }).tests.map(({ outcome, test }) => [outcome, test]), [["planned", "sends title (exact)?"]]);
  assert.match(run(root, "verify", ...scope).stdout, /--run executes \(in \.\):\s+node .*share\.test\.js/);
  assert.equal(existsSync(join(root, ".pal/verification")), false);

  const status = () => run(root, "review", "src/payload.js", "--json").json;
  status();
  const before = status();
  const verified = run(root, "verify", ...scope, "--run", "--json");
  assert.equal(verified.code, 0, verified.stderr || verified.stdout);
  assert.deepEqual(status(), before);
  const receipt = () => (run(root, "verify", ...scope, "--json").json as { tests: { receipt: { outcome: string } }[] }).tests[0]?.receipt;
  assert.equal(receipt()?.outcome, "passed");
  // PAL never runs: a layout change to it (fmt, a blank line) keeps the evidence.
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!.replace("routine shareAgain", "\nroutine shareAgain") });
  assert.equal(receipt()?.outcome, "passed");

  write(root, { "runner-input.txt": "b\n" });
  assert.equal(receipt()?.outcome, "stale");
  write(root, { "src/payload.js": "export function payload(todo) { return todo.title.trim().toLowerCase(); }\n" });
  const failed = run(root, "verify", ...scope, "--run");
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /failed:[\s\S]*share_todo\/native/);
  assert.match(failed.stdout, /Expected values to be strictly equal/);
  assert.equal(receipt()?.outcome, "failed");
});

test("verify rejects a zero-exit unmatched result, duplicate rows, and changing inputs", (t) => {
  const fixture = impactFixture();
  const root = repository(t, {
    ...fixture,
    "pal.toml": fixture["pal.toml"] + runner.replace("--test-name-pattern={test_pattern}", "--test-name-pattern=missing{test_pattern}"),
    "src/share.test.js": tests,
    "runner-input.txt": "a\n",
  });
  const args = ["verify", "!share_todo/native", "--run"];
  const missed = run(root, ...args);
  assert.equal(missed.code, 1);
  // The runner reported another case, not the selected test: say which, not just a count.
  assert.match(missed.stdout, /unverified:[\s\S]*(?:JUnit must report exactly|instead of this test)/);

  const wrapper = 'import { writeFileSync } from "node:fs";\nconst [file, test] = process.argv.slice(2);\n' +
    'const row = `<testcase file="${file}" name="${test}"/>`;\n';
  const config = fixture["pal.toml"] + runner.replace(/command = .*/, 'command = ["node", "runner.mjs", "{file}", "{test}"]');
  write(root, { "pal.toml": config, "runner.mjs": wrapper + 'console.log(`<testsuite>${row}${row}</testsuite>`);\n' });
  assert.match(run(root, ...args).stdout, /unverified:[\s\S]*JUnit must report exactly/);
  write(root, { "runner.mjs": wrapper + 'console.log(`<testsuite>${row.replace("/>", "><skipped/></testcase>")}</testsuite>`);\n' });
  const skipped = run(root, ...args);
  assert.equal(skipped.code, 1);
  assert.match(skipped.stdout, /skipped:[\s\S]*share_todo\/native/);
  write(root, { "runner.mjs": wrapper + 'writeFileSync("runner-input.txt", "changed");\nconsole.log(`<testsuite>${row}</testsuite>`);\n' });
  const changed = run(root, ...args);
  assert.equal(changed.code, 2);
  assert.match(changed.stderr, /Workspace inputs changed during verification/);
  write(root, { "pal.toml": config + "timeout_ms = 100\n", "runner.mjs": "setInterval(() => {}, 1000);\n" });
  const timedOut = run(root, ...args);
  assert.equal(timedOut.code, 1);
  assert.match(timedOut.stdout, /Runner timed out/);
  // A runner command that does not exist is named, with the folder it was looked for from.
  write(root, { "pal.toml": fixture["pal.toml"] + runner.replace(/command = \[[^,]*,/, 'command = [".venv/bin/missing-runner",') });
  const missing = run(root, ...args);
  assert.equal(missing.code, 1);
  // No test ran: said once in the Summary (what was not found, from which folder), not once per test, and not counted
  // as not passed; the Next step names what to set up. Exit 1.
  assert.match(missing.stdout, /· the 1 proof test of \[test_runners\.web\] did not run: its command could not start, \.venv\/bin\/missing-runner was not found \(from the folder \.\)\n/);
  assert.equal(missing.stdout.split("missing-runner was not found").length - 1, 1, missing.stdout);
  assert.doesNotMatch(missing.stdout, /not passed|Proof test results|Running \d/);
  assert.match(missing.stdout, /For you: set up \.venv\/bin\/missing-runner, which \[test_runners\.web\] in pal\.toml runs, or correct that\s+command\./);
  const missingJson = JSON.parse(run(root, ...args, "--json").stdout);
  assert.deepEqual(missingJson.not_started, [{ source: "web", problem: ".venv/bin/missing-runner was not found (from the folder .)", tests: 1 }]);
  assert.equal(missingJson.tests[0].notStarted, true);
});

test("verification setup is discoverable and rejects commands without exact selectors", (t) => {
  const fixture = impactFixture();
  const root = repository(t, { ...fixture, "pal.toml": fixture["pal.toml"] + runner.replace("{test_pattern}", "fixed") });
  assert.match(run(root, "docs", "test-runner").stdout, /CONFIGURE THE RUNNER[\s\S]*test_runners/);
  assert.match(run(root, "docs", "plugins/lang").stdout, /pal-plugin-lang-/);
  assert.match(run(root, "verify", "!share_todo/native").stderr, /containing \{file\} and \{test\}/);
});

test("Node .mjs proofs are mapped, resolve exact ESM imports and verify through JUnit", (t) => {
  const fixture = impactFixture();
  delete fixture["src/share.test.js"];
  const root = repository(t, {
    ...fixture,
    "pal.toml": fixture["pal.toml"]!.replace('"src/*.test.js"', '"tests/**/*.mjs"') + runner,
    "src/share.mjs": 'export function shareTask(todo) { return todo.title.trim(); }\n',
    "tests/share.test.mjs": tests.replace("./share.js", "../src/share.mjs"),
    "runner-input.txt": "a\n",
  });
  const check = run(root, "verify", "--details");
  assert.equal(check.code, 0, check.stderr || check.stdout);
  const refs = run(root, "refs", "@web/share.mjs::shareTask", "--down", "0");
  assert.equal(refs.code, 0, refs.stderr || refs.stdout);
  assert.match(refs.stdout, /tests\/share\.test\.mjs/);
  const verified = run(root, "verify", "!share_todo/native", "--run");
  assert.equal(verified.code, 0, verified.stderr || verified.stdout);
  assert.match(verified.stdout, /1 passed/);
});

for (const disposition of ["needs-human-review"] as const) {
  test(`a proof-tagged rename reaches clean review with wording disposition ${disposition}`, (t) => {
    const fixture = impactFixture();
    const pal = "pal/web/App.vue.pal";
    const code = "src/App.vue";
    const proof = "src/share.test.js";
    const root = repository(t, {
      ...fixture, "pal.toml": fixture["pal.toml"] + runner, [proof]: tests,
      "src/payload.js": "export function payload(todo) { return todo.title.trim(); }\n",
      "runner-input.txt": "a\n",
    });
    assert.equal(run(root, "status").code, 0);
    const rename = (text: string) => text.replaceAll("share_todo", "share_item");
    write(root, { [pal]: rename(fixture[pal]!) });
    assert.match(run(root, "status").stdout, /Intent slug mismatch/);
    write(root, { [code]: rename(fixture[code]!), [proof]: rename(tests) });

    const type = "!share_item";
    // Without a record, the completed rename is fresh state: its code evidence is a first assessment.
    const instructions = run(root, "review", type, "--details", "--json").json as {
      codeEvidence: { id: string }[];
      wordingAssessments: { id: string }[];
    };
    assert.ok(instructions.codeEvidence.length);
    const settle = (scope: string) => run(root, "review", "resolve", scope, ...instructions.codeEvidence.flatMap(({ id }) => ["--select", id]),
      "--disposition", "preserved", "--rationale", "The renamed decision, marker, and test still describe the same behavior.");
    const unverified = settle(type);
    assert.equal(unverified.code, 2);
    assert.match(unverified.stderr || unverified.stdout, /Current passing evidence/);
    const verified = run(root, "verify", "!share_item/native", "--run", "--json");
    assert.equal(verified.code, 0, verified.stderr || verified.stdout);
    const settled = settle(type);
    assert.equal(settled.code, 0, settled.stderr || settled.stdout);
    const wording = run(root, "review", type, "--details", "--json").json as typeof instructions;
    assert.equal(wording.wordingAssessments.length, 1);
    assert.equal(run(root, "review", "resolve", type, "--select", wording.wordingAssessments[0]!.id,
      "--disposition", disposition, "--rationale", "The proposal preserves the same expectation.").code, 0);
    if (disposition === "needs-human-review") {
      const escalated = run(root, "review", type, "--details");
      assert.match(escalated.stdout, /Needs human decision/);
      assert.equal(run(root, "approve", "preview", type, "--name", "proof-rename").code, 0);
      assert.equal(run(root, "approve", "record", "proof-rename").code, 0);
    }
    for (let pass = 0; pass < 2; pass++) {
      const status = run(root, "status", type, "--json").json as { counts: unknown; changeGroups: unknown[]; next: string };
      assert.deepEqual(status.counts, { implement: 0, review: 0, proposed: 0 });
      assert.deepEqual(status.changeGroups, []);
      assert.match(status.next, /Review complete/);
    }
  });
}

test("documented TypeScript capture and initial assessment commands reach clean status", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["typescript"]\ntests = ["src/*.test.ts"]\n' +
      runner.replace("test_runners.web", "test_runners.app").replace('inputs = ["runner-input.txt"]\n', ""),
    "pal/app/": "",
    "src/limits.ts": "export function clamp(quantity: number) {\n  // pal-intent: minimum quantities below one become one\n  return Math.max(1, quantity);\n}\n",
    "src/limits.test.ts": 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { clamp } from "./limits.ts";\n// pal-proof: minimum/zero zero returns one\ntest("zero returns one", () => assert.equal(clamp(0), 1));\n',
  });
  const success = (...args: string[]) => {
    const result = run(root, ...args);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    return result;
  };
  const source = "src/limits.ts";
  const target = "!minimum";
  const preview = success("capture", source, "--json").json as { snapshot: string };
  assert.ok(preview.snapshot);
  success("capture", source, "--apply", "--snapshot", preview.snapshot);
  const pal = "pal/app/limits.pal";
  const authored = readFileSync(join(root, pal), "utf8");
  write(root, { [pal]: authored.replace(
    /^( +)!! (\[minimum\][^\n]*)$/m, "$1!! $2\n$1  ?? [zero] zero returns one",
  ) });
  success("status", target);
  const shown = success("review", target, "--details", "--json").json as {
    codeEvidence: { select: string }[]; wordingAssessments: { select: string }[];
  };
  success("verify", "!minimum/zero");
  success("verify", "!minimum/zero", "--run");
  assert.ok(shown.codeEvidence.length && shown.wordingAssessments.length);
  success("review", "resolve", target, ...shown.codeEvidence.flatMap(({ select }) => ["--select", select]),
    "--disposition", "preserved", "--rationale", "The implementation and proof preserve the stated minimum.");
  // The wording is the human's: after their yes, the approval records it.
  success("approve", "preview", target, "--name", "minimum-wording");
  success("approve", "record", "minimum-wording");
  assert.match(success("status", target).stdout, /Map and code agree; no open items in this scope/);
});

test("Python scoped verification and short assessments reach clean status", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\ntests = ["src/test_*.py"]\n' +
      '[test_runners.app]\ncommand = ["python3", "proof_runner.py", "{file}", "{test}"]\n',
    "src/limits.py": "def clamp(quantity):\n    # pal-intent: minimum quantities below one become one\n    return max(1, quantity)\n",
    "src/test_limits.py": "from limits import clamp\n\n# pal-proof: minimum/zero zero returns one\ndef test_zero():\n    assert clamp(0) == 1\n",
    "pal/app/limits.pal": "routine clamp(quantity)\n  !! [minimum] quantities below one become one\n    ?? [zero] zero returns one\n",
    "proof_runner.py": [
      "import runpy, sys, xml.etree.ElementTree as xml",
      "from pathlib import Path",
      "path, name = sys.argv[1:]",
      "sys.path.insert(0, str(Path(path).parent))",
      "runpy.run_path(path)[name]()",
      "suite = xml.Element('testsuite')",
      "xml.SubElement(suite, 'testcase', {'file': path, 'name': name})",
      "print(xml.tostring(suite, encoding='unicode'))",
    ].join("\n"),
  });
  const call = (...args: string[]) => {
    const result = run(root, ...args);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    return result;
  };
  const target = "!minimum";
  call("status", target);
  call("verify", "!minimum/zero");
  call("verify", "!minimum/zero", "--run");
  const report = call("review", target, "--details", "--json").json as {
    codeEvidence: { select: string }[]; wordingAssessments: { select: string }[];
  };
  assert.ok(report.codeEvidence.length && report.wordingAssessments.length);
  call("review", "resolve", target, ...report.codeEvidence.flatMap(({ select }) => ["--select", select]),
    "--disposition", "preserved", "--rationale", "The tagged Python regression passed.");
  call("approve", "preview", target, "--name", "minimum-wording");
  call("approve", "record", "minimum-wording");
  assert.match(call("status", target).stdout, /Map and code agree; no open items in this scope/);
});

test("a passing verify --run closes the agent's items and says what is left; resolve has nothing left to close", (t) => {
  const root = repository(t, {});
  const fixture = impactFixture();
  commits(root, [{ ...fixture, "pal.toml": fixture["pal.toml"] + runner, "src/share.test.js": tests, "runner-input.txt": "a\n", ".gitignore": "runner-input.txt\n" }]);
  write(root, { "src/payload.js": "export function payload(todo) { return todo.title.trim(); }\n" });
  const before = run(root, "review", "src/payload.js").stdout;
  assert.match(before, /Run \(yours close once the map agrees and their proof tests pass\): pal-cli verify src\/payload\.js --run/);
  const verified = run(root, "verify", "src/payload.js", "--run");
  assert.equal(verified.code, 0, verified.stderr || verified.stdout);
  assert.match(verified.stdout, /Closed \d+ open items? of yours: the map agrees with the code and the proof tests passed\.\n *Open items in src\/payload\.js: none\n *Report to the human/);
  assert.doesNotMatch(verified.stdout, /review resolve|--disposition/);
  // What closed is in the record (each entry and its fingerprints), not why: verify stores no rationale.
  assert.doesNotMatch(recordOnDisk(root), /rationale|disposition/);
  const closed = run(root, "review", "resolve", "src/payload.js", "--all", "--disposition", "preserved", "--rationale", "the title is still trimmed");
  assert.equal(closed.code, 0, closed.stderr || closed.stdout);
  assert.match(closed.stdout, /^No items the agent can close in this scope\./);
});

test("a parametrized test counts when the language plugin names its parameter cases: passed when every case passes, failed when one fails", (t) => {
  const report = (second: string) => [
    "const [file, name] = process.argv.slice(2);",
    `const second = ${JSON.stringify(second)};`,
    "console.log(`<testsuite><testcase file=\"${file}\" name=\"${name}[0]\"/><testcase file=\"${file}\" name=\"${name}[1]\">${second}</testcase></testsuite>`);",
  ].join("\n");
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\ntests = ["src/test_*.py"]\n' +
      '[test_runners.app]\ncommand = ["node", "runner.mjs", "{file}", "{test}"]\n',
    "src/limits.py": "def clamp(quantity):\n    # pal-intent: minimum quantities below one become one\n    return max(1, quantity)\n",
    "src/test_limits.py": "import pytest\nfrom limits import clamp\n\n# pal-proof: minimum/zero zero returns one\n@pytest.mark.parametrize(\"value\", [0, -1])\ndef test_zero(value):\n    assert clamp(value) == 1\n",
    "pal/app/limits.pal": "routine clamp(quantity)\n  !! [minimum] quantities below one become one\n    ?? [zero] zero returns one\n",
    "runner.mjs": report(""),
  });
  const passed = run(root, "verify", "!minimum/zero", "--run");
  assert.match(passed.stdout, /Proof: [^\n]*\(1 proof test\) · 1 passed\n/, passed.stdout + passed.stderr);
  write(root, { "runner.mjs": report("<failure message=\"assert -1 == 1\"/>") });
  const failed = run(root, "verify", "!minimum/zero", "--run");
  assert.match(failed.stdout, /failed/, failed.stdout);
  assert.match(failed.stdout, /test_zero\[1\]: assert -1 == 1 \(1 of 2 parameter cases\)/);
});

// A scoped verify speaks for its scope: its verdict, exit code and what it closes. Map problems elsewhere in the
// workspace are one counted line with the command that lists them; one that leaves the scope unreadable (its own PAL
// file, or a map above it, does not parse) still stops it.
const SCOPED = {
  "pal.toml": '[[sources]]\nalias = "shop"\npal = "pal/shop"\npath = "shop"\nlanguages = ["python"]\n',
  "pal/shop/_map.pal": "",
  "shop/__init__.py": "",
  "shop/billing.py": "def charge(amount):\n    return amount\n",
  "shop/checkout.py": "from shop.billing import charge\n\n\ndef checkout(amount):\n    # pal-intent: pay_first the customer pays first\n    return charge(amount)\n",
  "pal/shop/checkout.pal": "routine checkout(amount)\n  !! [pay_first] the customer pays first\n  return amount|::charge\n",
  "shop/refunds.py": "from shop.billing import charge\n\n\ndef refund(amount):\n    # pal-intent: refund_once a refund is paid once\n    return charge(-amount)\n",
  "pal/shop/refunds.pal": "routine refund(amount)\n  !! [refund_once] a refund is paid once\n  return amount|::charge\n",
};
const ELSEWHERE = /Elsewhere in the workspace: 1 map problem \((E\d+)\), not part of this scope\.\n +See \(them\): pal-cli verify\n/;

test("scoped verify: a PAL file elsewhere that does not parse is counted, not a stop; in the scope's own file it stops", (t) => {
  const root = repository(t, { ...SCOPED, "pal/shop/refunds.pal": "routine refund(amount)\n  !! [refund_once] a refund is paid once\n  return amount|::charge\n  foo bar\n" });
  for (const scope of ["shop/checkout.py", "!pay_first", "pal/shop/checkout.pal"]) {
    const scoped = run(root, "verify", scope);
    assert.equal(scoped.code, 0, `${scope}: ${scoped.stderr}${scoped.stdout}`);
    assert.match(scoped.stdout, /Map: agrees with the code\n/);
    assert.equal(ELSEWHERE.exec(scoped.stdout)?.[1], "E102", scope);
    assert.match(run(root, "status", scope).stdout, /Elsewhere in the workspace: 1 map problem \(E102\), not part of this scope\.\n +See \(them\): pal-cli status\n/);
    assert.equal(run(root, "review", scope).code, 0, scope);
  }
  const own = run(root, "verify", "shop/refunds.py");
  assert.equal(own.code, 2);
  assert.match(own.stderr, /E102/);
  // A blocking parse error points to its place and the errors topic, not to the command's --help.
  const whole = run(root, "verify");
  assert.equal(whole.code, 2);
  assert.match(whole.rawErr, /^error: pal\/shop\/refunds\.pal:4(?::\d+)?: E102 [^\n]*\n {2}Fix it at pal\/shop\/refunds\.pal:4, then run the command again\.\n {2}More \(what each code means and its repair\): pal-cli docs workflow\/errors\n$/, whole.rawErr);
  assert.doesNotMatch(whole.rawErr, /--help/);
});

test("scoped verify: a map above the scope that does not parse still stops it", (t) => {
  const root = repository(t, { ...SCOPED, "pal/shop/_map.pal": "!! [bad slug\n" });
  const scoped = run(root, "verify", "shop/checkout.py");
  assert.equal(scoped.code, 2);
  assert.match(scoped.stderr, /pal\/shop\/_map\.pal.*E102/);
});

test("scoped verify: a slug used twice elsewhere is counted; used twice with the scope's own intent, it stops", (t) => {
  const twice = "def a(x):\n    # pal-intent: dup_rule rule a\n    return x\n";
  const root = repository(t, { ...SCOPED, "shop/a.py": twice, "pal/shop/a.pal": "routine a(x)\n  !! [dup_rule] rule a\n  return x\n",
    "shop/b.py": twice.replace(/\ba\b/g, "b"), "pal/shop/b.pal": "routine b(x)\n  !! [dup_rule] rule b\n  return x\n" });
  const scoped = run(root, "verify", "shop/checkout.py", "--json");
  assert.equal(scoped.code, 0, scoped.stderr);
  assert.ok((scoped.json as { elsewhere: { codes: string[] } }).elsewhere.codes.includes("E201"));
  const own = run(root, "verify", "shop/a.py");
  assert.equal(own.code, 2);
  assert.match(own.stderr, /E201/);
});

test("scoped verify by intent: an unresolved stage in another PAL file is counted, and the scope's items close", (t) => {
  const root = repository(t, SCOPED);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, {
    "pal/shop/refunds.pal": "routine refund(amount)\n  !! [refund_once] a refund is paid once\n  return amount|::charge|::nowhere\n",
    "shop/checkout.py": SCOPED["shop/checkout.py"].replace("return charge(amount)", "total = amount + 0\n    return charge(total)"),
  });
  const scoped = run(root, "verify", "!pay_first");
  assert.equal(scoped.code, 0, scoped.stdout);
  assert.equal(ELSEWHERE.exec(scoped.stdout)?.[1], "E202");
  assert.match(scoped.stdout, /Closed 1 open item of yours/);
  // The whole workspace's verify is unchanged: it lists the problem and fails.
  const whole = run(root, "verify");
  assert.equal(whole.code, 1);
  assert.match(whole.stdout, /E202 +Unresolved reference\.\n +at pal\/shop\/refunds\.pal:3/);
});

test("scoped verify: a workspace map intent with no marker, or a glossary entity that resolves to nothing, is counted, not the scope's", (t) => {
  for (const [file, text, code] of [["pal/_map.pal", "!! [api_envelope] every response is wrapped\n", "E401"],
    ["pal/_entities.pal", "[Invoice] = @shop/nothing::Invoice\n   A bill.\n", "E213"]] as const) {
    const root = repository(t, { ...SCOPED, [file]: text });
    for (const scope of ["shop/checkout.py", "!pay_first", "shop"]) {
      const scoped = run(root, "verify", scope);
      assert.equal(scoped.code, 0, `${file} ${scope}: ${scoped.stdout}`);
      assert.equal(ELSEWHERE.exec(scoped.stdout)?.[1], code, `${file} ${scope}`);
    }
    assert.doesNotMatch(run(root, "status", "!pay_first").stdout, new RegExp(`${code} +`));
    assert.equal(run(root, "verify").code, 1);
  }
});

test("scoped verify of a directory: a problem of a PAL file covering code in it is the scope's own, not elsewhere", (t) => {
  const root = repository(t, { ...SCOPED, "pal/shop/refunds.pal": "routine refund(amount)\n  !! [refund_once] a refund is paid once\n  return amount|::charge|::nowhere\n" });
  const scoped = run(root, "verify", "shop");
  assert.equal(scoped.code, 1);
  assert.match(scoped.stdout, /Map: has problems \(below\)\n/);
  assert.doesNotMatch(scoped.stdout, /Elsewhere in the workspace/);
  assert.match(scoped.stdout, /at pal\/shop\/refunds\.pal:3/);
});
