import assert from "node:assert/strict";
import { test } from "node:test";
import { recordOnDisk, commits, repository, toml, write } from "../repository.js";
import { run } from "./run.js";

test("intent review follows independent enforcement methods across relocation and recorded assessment", (t) => {
  const root = repository(t, {});
  const marker = "        # pal-intent: safe @module keep the value positive\n";
  const primary = "    def primary(self, x):\n" + marker + "        x = x + 1\n" + marker + "        return x + 2\n";
  const secondary = "    def secondary(self, x):\n" + marker + "        return x * 2\n";
  const file = "src/service.py";
  const change = (first: string, second: string) => write(root, { [file]: "class Service:\n" + first + "\n" + second });
  commits(root, [{
    "pal.toml": toml({ alias: "app", path: "src", pal: "pal/app", language: "python" }),
    "pal/app/service.pal": "!! [safe] keep the value positive\nclass Service\n  routine primary(x)\n  routine secondary(x)\n...\n",
    [file]: "class Service:\n" + primary + "\n" + secondary,
  }]);
  const review = () => {
    const result = run(root, "review", "!safe", "--json");
    assert.equal(result.code, 0, result.stderr);
    return (result.json as { codeEvidence: { id: string }[] }).codeEvidence;
  };
  const assess = () => {
    const args = review().flatMap(({ id }) => ["--select", id]);
    const result = run(root, "review", "resolve", "!safe", ...args, "--disposition", "preserved", "--rationale", "Inspected both methods.");
    assert.equal(result.code, 0, result.stderr);
  };
  const check = run(root, "verify", "--json");
  assert.equal(check.code, 0, check.stderr + check.stdout);
  assess();
  change(secondary, primary);
  assert.deepEqual(review(), []);
  assert.equal(run(root, "verify", "--json").stdout, check.stdout);
  change(primary.replace("return x + 2", "return x + 3"), secondary);
  assert.ok(review().length);
});

test("a changed routine signature is the PAL routine line's: status asks for it, the record keeps no signature, the docs say what to do", (t) => {
  const root = repository(t, {});
  const pal = "routine stay_fee(minutes)\n  !! [fee_rounds_up] the fee rounds partial hours up\n  return minutes|_hourly\n";
  const code = "def _hourly(minutes):\n    return -(-minutes // 60) * 3\n\ndef stay_fee(minutes):\n" +
    "    # pal-intent: fee_rounds_up the fee rounds partial hours up\n    return _hourly(minutes)\n";
  commits(root, [{
    "pal.toml": toml({ alias: "app", path: "src", pal: "pal/app", language: "python" }),
    "pal/app/fees.pal": pal,
    "src/fees.py": code,
  }]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  assert.match(run(root, "review").stdout, /No review items in this scope/);
  assert.doesNotMatch(recordOnDisk(root), /signature/);

  // The agent adds a parameter in code: status asks for the PAL routine line first.
  write(root, { "src/fees.py": code.replace("def stay_fee(minutes):", "def stay_fee(minutes, electric=False):") });
  assert.match(run(root, "status").stdout, /signature_mismatch/);
  write(root, { "pal/app/fees.pal": pal.replace("routine stay_fee(minutes)", "routine stay_fee(minutes, electric)") });
  assert.doesNotMatch(run(root, "status").stdout, /signature_mismatch/);
  // What is left is the routine's own code, which changed: the agent's, closed as usual; no signature item.
  const review = run(root, "review");
  assert.equal(review.code, 0, review.stderr);
  assert.match(review.stdout, /^ *Open items: none for the human/m);
  assert.doesNotMatch(review.stdout, /Signature/);
  const closed = run(root, "review", "resolve", ".", "--all", "--disposition", "preserved");
  assert.equal(closed.code, 0, closed.stderr + closed.stdout);
  assert.match(run(root, "review").stdout, /No review items in this scope/);

  for (const topic of ["workflow/fix", "workflow/feature"]) {
    const doc = run(root, "docs", topic).stdout;
    assert.match(doc, /update the routine line in PAL to match/, topic);
    assert.doesNotMatch(doc, /Signature\s+changed/, topic);
    assert.match(doc, /name the change in your report/, topic);
  }
});
