import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PROJECT_RECORD_FILE } from "../../src/config/config.js";
import { resultJson } from "../../src/cli/output.js";
import { verifyWorkflow } from "../../src/workflows/verify.js";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { recordPaths, commits, repository, write } from "../repository.js";

const config = `
[test_runners.web]
command = ["node", "runner.mjs", "{file}", "{test}"]
inputs = ["inputs.txt"]
`;
const runner = 'const [file, test] = process.argv.slice(2);\n' +
  'console.log(`<testsuite><testcase file="${file}" name="${test}"/></testsuite>`);\n';

test("workflow verification plans and runs pertinent proof without a project record", async (t) => {
  const root = repository(t, {});
  const fixture = impactFixture();
  const file = "pal/web/App.vue.pal";
  commits(root, [{
    ...fixture,
    [file]: fixture[file]!.replace("?? [native] a title is shared", "?? [native] a title is shared\n    ?? [another] an additional case"),
    "pal.toml": fixture["pal.toml"] + config,
    "runner.mjs": runner,
    "inputs.txt": "v1",
  }]);
  write(root, { [sharePath]: shareText.replace("payload(todo)", "payload(todo).trim()") });
  assert.equal(existsSync(join(root, PROJECT_RECORD_FILE)), false);
  assert.deepEqual(recordPaths(root), []);
  const options = { root, cwd: root };
  const preview = await verifyWorkflow(["src/share.js"], options);
  const planned = JSON.parse(resultJson(preview));
  assert.equal(planned.tests.length, 1);
  assert.equal(planned.tests[0].outcome, "planned");
  assert.deepEqual(planned.tests[0].reasons, [{ case: "share_todo/native", reason: "affected by change" }]);
  assert.ok(planned.missing.includes("share_todo/another"));
  assert.equal(existsSync(join(root, ".pal/verification")), false);
  const said: string[] = [];
  const explicit = await verifyWorkflow(["!share_todo/native"], { ...options, run: true, progress: (line) => said.push(line) });
  assert.deepEqual(said, ["Running 1 proof test…"], "a run says it started before the tests finish");
  const finished = JSON.parse(resultJson(explicit));
  assert.equal(finished.proofComplete, true);
  assert.equal(finished.tests[0].receipt.outcome, "passed");
  assert.deepEqual(finished.missing, []);
  const workspace = await verifyWorkflow([], { ...options, run: true });
  assert.notEqual(workspace.exitCode, 2, "no target runs the workspace, as verify . --run");
  assert.match(workspace.text, /^ *verify: \. --run/);
  write(root, { "inputs.txt": "v2" });
  const stale = JSON.parse(resultJson(await verifyWorkflow(["!share_todo/native"], options)));
  assert.equal(stale.tests[0].receipt.outcome, "stale");
});

test("workflow verification distinguishes design mode, missing runners and changed inputs", async (t) => {
  const fixture = impactFixture();
  const root = repository(t, { ...fixture, "pal/web/design.pal": "routine pending()\n...\n" });
  const options = { root, cwd: root };
  const scope = ["pal/web/design.pal"];
  const design = JSON.parse(resultJson(await verifyWorkflow(scope, { ...options, design: true })));
  const complete = JSON.parse(resultJson(await verifyWorkflow(scope, options)));
  assert.equal(design.conformance.mode, "design");
  assert.equal(complete.conformance.mode, "complete");
  assert.equal(design.conformance.ok, true);
  assert.equal(complete.conformance.ok, false);
  const both = await verifyWorkflow(scope, { ...options, design: true, run: true });
  assert.equal(both.exitCode, 2, "--run with --design would report the lighter verdict for built code");
  assert.match(both.stderr.join("\n"), /--design checks draft PAL before code exists/);
  const filtered = await verifyWorkflow(scope, { ...options, code: "E401" });
  const filteredJson = JSON.parse(resultJson(filtered));
  assert.equal(filtered.exitCode, 1);
  assert.deepEqual(filteredJson.errors, complete.errors);
  assert.deepEqual(filteredJson.diagnosticFilter, { code: "E401", matching: [] });
  assert.doesNotMatch(filtered.text, /E203/);
  assert.match(filtered.text, /verdict covers the full scope/);
  const preview = JSON.parse(resultJson(await verifyWorkflow(["!share_todo/native"], options)));
  assert.equal(preview.tests[0].outcome, "unverified");
  assert.match(preview.tests[0].reason, /test_runners/);
  write(root, {
    "pal.toml": fixture["pal.toml"] + config,
    "runner.mjs": 'import { writeFileSync } from "node:fs";\nwriteFileSync("inputs.txt", "changed");\n' + runner,
    "inputs.txt": "initial",
  });
  const changed = await verifyWorkflow(["!share_todo/native"], { ...options, run: true });
  assert.equal(changed.exitCode, 2);
  assert.match(changed.stderr.join("\n"), /inputs changed during verification/);
  assert.equal(existsSync(join(root, ".pal/verification")), false);
});

test("portable verification keeps explicit test scope after agreement", async (t) => {
  const root = repository(t, impactFixture());
  const { prepareAgreement, recordAgreement } = await import("../../src/workflows/agreement.js");
  const { scopedAgreementChanges } = await import("../../src/workflows/evidence.js");
  const options = { root, cwd: root };
  const read = (agreed: Parameters<typeof scopedAgreementChanges>[2]) =>
    scopedAgreementChanges(["."], options, agreed);
  await recordAgreement(root, await prepareAgreement(root, read), read);
  const verified = await verifyWorkflow(["!share_todo/native"], options);
  const result = JSON.parse(resultJson(verified));
  assert.equal(result.base, null);
  assert.equal(result.coverage.portable, true);
  assert.equal(result.tests.length, 1);
  assert.equal(result.tests[0].test, "sends title");
});

test("verify require-code keeps the failure verdict with filtered diagnostics", async (t) => {
  const root = repository(t, { "pal.toml": "" });
  const report = await verifyWorkflow([], { root, cwd: root, requireCode: true, code: "E401" });
  assert.equal(report.exitCode, 1);
  assert.equal(report.fields.conformance && (report.fields.conformance as { ok: boolean }).ok, false);
  assert.match(report.text, /--require-code/);
});
