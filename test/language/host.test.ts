import { test } from "node:test";
import assert from "node:assert/strict";
import { LANG_CONTRACT, FIXTURES } from "@pal-lang/sdk/lang";
import { host } from "../../src/language/index.js";

const BARE = { prove: false, count: null, owner: null, target: null, text: null, cases: [] };

test("readMarker: the three markers and their closers, in either comment syntax", () => {
  assert.deepEqual(host.readMarker("// /pal-anchor: persist", "//"), { ...BARE, kind: "anchor", close: true, name: "persist" });
  assert.deepEqual(host.readMarker("# pal-anchor: create_user", "#"), { ...BARE, kind: "anchor", close: false, name: "create_user" });
  assert.deepEqual(host.readMarker("# /pal-intent: same_error", "#"), { ...BARE, kind: "intent", close: true, name: "same_error" });
  assert.equal(host.readMarker("# a plain comment", "#"), null);
  assert.equal(host.readMarker("x = 1  # pal-intent: x", "#"), null);
  assert.equal(host.readMarker("/* pal-intent: x */", "//"), null);
});

test("readMarker: an intent marker with its count, owner, target and text (20 §6)", () => {
  const intent = (line: string) => host.readMarker(line, "#");
  assert.deepEqual(intent("    # pal-intent: same_error  An existing email gets   the same error."), { ...BARE, kind: "intent", close: false, name: "same_error", text: "An existing email gets the same error." });
  assert.deepEqual(intent("# pal-intent: auth"), { ...BARE, kind: "intent", close: false, name: "auth" });
  assert.deepEqual(intent("# pal-intent: total_floor:prove{2,4} @total a discount never pushes the total below zero"), {
    ...BARE, kind: "intent", close: false, name: "total_floor", prove: true, count: { min: 2, max: 4 }, owner: "total", text: "a discount never pushes the total below zero",
  });
  assert.deepEqual(intent("# pal-intent: gone:prove -> wake_up when the agent is not live, raise a 4xx"), {
    ...BARE, kind: "intent", close: false, name: "gone", prove: true, target: "wake_up", text: "when the agent is not live, raise a 4xx",
  });
  assert.deepEqual(intent("# pal-intent: x @CheckoutService.submit_order -> &create_user"), { ...BARE, kind: "intent", close: false, name: "x", owner: "CheckoutService.submit_order", target: "&create_user" });
  const counts: [string, { min: number; max: number | null }][] = [["{3}", { min: 3, max: 3 }], ["{3,}", { min: 3, max: null }], ["{,5}", { min: 1, max: 5 }], ["{5,8}", { min: 5, max: 8 }]];
  for (const [count, bounds] of counts) assert.deepEqual((intent(`# pal-intent: x:prove${count} text`) as { count: unknown }).count, bounds, count);
  const owners = ["workspace", "source", "module", "package", "package:auth/emails", "Cart"];
  for (const owner of owners) assert.equal((intent(`# pal-intent: x @${owner} text`) as { owner: unknown }).owner, owner, owner);
  const targets = ["&create_user", "::verify_email", "user.created_at", "session::create", "@backend/auth::verify"];
  for (const target of targets) assert.equal((intent(`# pal-intent: x -> ${target} text`) as { target: unknown }).target, target, target);
});

test("readMarker: a proof tag with a written case's text, or a list without text (09 §3)", () => {
  assert.deepEqual(host.readMarker("# pal-proof: a/b, c/d", "#"), { ...BARE, kind: "proof", close: false, name: "", cases: [{ slug: "a", case: "b" }, { slug: "c", case: "d" }] });
  assert.deepEqual(host.readMarker("// pal-proof: no_4xx_retry/refresh_once a 401 calls  refreshSession once", "//"), {
    ...BARE, kind: "proof", close: false, name: "", text: "a 401 calls refreshSession once", cases: [{ slug: "no_4xx_retry", case: "refresh_once" }],
  });
  assert.deepEqual(host.readMarker("# pal-proof: total_floor/exact_zero_allowed", "#"), { ...BARE, kind: "proof", close: false, name: "", cases: [{ slug: "total_floor", case: "exact_zero_allowed" }] });
});

test("readMarker: E603 text, with the grammar, for a comment that starts like a marker", () => {
  const malformed = [
    "# pal-intent:",
    "# pal-intent: Not_Slug",
    "# pal-intent: x:prov text",
    "# pal-intent: x:prove{} text",
    "# pal-intent: x:prove{2 text",
    "# pal-intent: x @Not-An-Owner text",
    "# pal-intent: x -> &a::b text",
    "# pal-intent: x ->",
    "# /pal-intent: x with text",
    "# pal-proof: a",
    "# pal-proof: a/b,",
    "# pal-proof: a/b, c/d with text",
    "# pal-proof: a/b/c",
    "# /pal-proof: a/b",
    "# pal-anchor: two words",
  ];
  for (const line of malformed) {
    const read = host.readMarker(line, "#");
    assert.ok(read !== null && "problem" in read, line);
    assert.match(read.problem, /is not a valid marker: write `pal-|: [^`]*`[^`]+`[^`]*; write `[^`]+`\. The form is `pal-/, line);
  }
});

test("readMarker: E603 names the one slug or case name that is not lower snake_case, with its snake_case form", () => {
  const cases: [string, string][] = [
    ["# pal-proof: callback_max_age/fresh-during-request A max_age=0 sign-in", "the case name `fresh-during-request` is not lower snake_case; write `fresh_during_request`"],
    ["# pal-proof: Callback-Age/fresh A sign-in", "the slug `Callback-Age` is not lower snake_case; write `callback_age`"],
    ["# pal-intent: Not_Slug text", "the slug `Not_Slug` is not lower snake_case; write `not_slug`"],
    ["# /pal-intent: max-age", "the slug `max-age` is not lower snake_case; write `max_age`"],
  ];
  for (const [line, fault] of cases) {
    const read = host.readMarker(line, "#");
    assert.ok(read !== null && "problem" in read, line);
    assert.ok(read.problem.includes(`\`: ${fault}. The form is \``), read.problem);
  }
  for (const line of ["# pal-proof: a/b/c", "# pal-intent: x:prov text", "# pal-proof: a/b, c/d with text"]) {
    const read = host.readMarker(line, "#");
    assert.ok(read !== null && "problem" in read, line);
    assert.match(read.problem, /is not a valid marker: write `pal-.*; slugs and case names are lower snake_case\.$/, line);
  }
});

test("hashLines: trailing whitespace, blank lines and plain comments do not count; markers and logic do", () => {
  const base = host.hashLines(["  charge(amount)"], "#");
  assert.equal(host.hashLines(["  charge(amount)   \r", "", "  # why"], "#"), base);
  assert.notEqual(host.hashLines(["  charge(total)"], "#"), base);
  assert.notEqual(host.hashLines(["  # pal-intent: money", "  charge(amount)"], "#"), base);
  assert.notEqual(host.hashLines(["charge(amount)"], "#"), base);
  assert.match(base, /^[0-9a-f]{64}$/);
});

test("hashLines: a marker counts by its kind and name only; its text, count, owner, target and continuation lines do not (11 §5)", () => {
  const marked = host.hashLines(["  # pal-intent: money", "  charge(amount)"], "#");
  for (const head of ["  # pal-intent: money a charge happens once", "  # pal-intent: money:prove{2} @Cart -> charge reworded text", "  #pal-intent:   money"]) {
    assert.equal(host.hashLines([head, "  #   and continues here", "  charge(amount)"], "#"), marked, head);
  }
  assert.notEqual(host.hashLines(["  # pal-intent: cash", "  charge(amount)"], "#"), marked);
  assert.notEqual(host.hashLines(["  # pal-anchor: money", "  charge(amount)"], "#"), marked);
  assert.notEqual(host.hashLines(["  charge(amount)", "  # pal-intent: money"], "#"), marked);
  const tag = host.hashLines(["# pal-proof: a/b", "def test_x(): ..."], "#");
  assert.equal(host.hashLines(["# pal-proof: a/b the written case's text", "def test_x(): ..."], "#"), tag);
  assert.notEqual(host.hashLines(["# pal-proof: a/c", "def test_x(): ..."], "#"), tag);
});

test("the host is frozen and implements this contract version", () => {
  assert.equal(host.contract, LANG_CONTRACT);
  assert.ok(Object.isFrozen(host));
});

test("conformance fixtures have unique ids and say what they check", () => {
  assert.equal(new Set(FIXTURES.map((fixture) => fixture.id)).size, FIXTURES.length);
  for (const fixture of FIXTURES) assert.ok(fixture.about.length > 0 && Object.keys(fixture.expect).length > 0, fixture.id);
});
