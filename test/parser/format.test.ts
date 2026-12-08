import { test } from "node:test";
import assert from "node:assert/strict";
import { format, meaning, parse } from "../../src/index.js";
import { WIDTH } from "../../src/parser/format.js";

const MESSY = `!![api_envelope]every response body is {data, error, trace_id}   #  envelope
!!   [cross_tenant_403:prove{ 2 , }]
      A request for another workspace's data fails closed.
      ??[foreign_read]   reading returns 403
          and no data
      ?? [ foreign_write ]updating returns 403

routine  register( email ,password : str = "x" , ... )->  User
    !!  [same_error]  an existing email gets the same error
    #note
    return email | normalize_email|&create_user( password )|::send_verification
          |   session::create |user.created_at
          !! [auth_first]
               authentication first
          | ...


class   C( Base ,Other )
    name :str
    routine m( x :  A or B , y: ? )
`;

const FORMATTED = `!! [api_envelope] every response body is {data, error, trace_id}  # envelope

!! [cross_tenant_403:prove{2,}]
   A request for another workspace's data fails closed.
   ?? [foreign_read] reading returns 403 and no data
   ?? [foreign_write] updating returns 403

routine register(email, password: str = "x", ...) -> User
  !! [same_error] an existing email gets the same error
  # note
  return email|normalize_email|&create_user(password)|::send_verification
    | session::create | user.created_at
    !! [auth_first]
       authentication first
    | ...


class C(Base, Other)
  name: str
  routine m(x: A or B, y: ?)
`;

test("fmt writes the standard layout and keeps the meaning", () => {
  const result = format(MESSY);
  assert.ok(result.ok);
  assert.equal(result.text, FORMATTED);
  assert.equal(result.changed, true);
  assert.equal(meaning(parse(result.text)), meaning(parse(MESSY)));
});

test("fmt is idempotent", () => {
  const result = format(FORMATTED);
  assert.deepEqual(result, { ok: true, text: FORMATTED, changed: false });
});

test("fmt normalises line endings and trailing blank lines", () => {
  const result = format("routine f(x)\r\n  return x|a\r\n\r\n\r\n");
  assert.ok(result.ok);
  assert.equal(result.text, "routine f(x)\n  return x|a\n");
});

test("fmt preserves a comment-only PAL map", () => {
  const text = "# Add one line per cross-stack decision.\n# !! [example] agreed policy goes here\n";
  assert.deepEqual(format(text), { ok: true, text, changed: false });
  assert.deepEqual(parse(text).comments.map(({ text }) => text), ["Add one line per cross-stack decision.", "!! [example] agreed policy goes here"]);
});

test("fmt refuses a file with syntax errors", () => {
  const result = format("routine f(x):\n  return x|a\n");
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "diagnostics");
});

test("fmt refuses to write when the trees would differ", () => {
  const result = format("routine f(x)\n  return x|a(see docs . x)\n");
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "meaning");
});

const LONG = `routine login(request, app_id, device_id, organization, connection, prompt, screen_hint, max_age)
  return request|...|&detect_simulator(app_id, device_id)|::resolve_device(device_id)|::parse_device_details|...|log_context::bind_flow|&reject_invalid_login(organization, connection, prompt, screen_hint, login_hint_required, max_age, response_mode)|&collect_identifier|&jit_gate  # the login page
`;

test("fmt splits a flow wider than 100 columns: the input first, stages filling stage lines, a wide call's arguments wrapped", () => {
  const result = format(LONG);
  assert.ok(result.ok);
  assert.equal(
    result.text,
    `routine login(request, app_id, device_id, organization, connection, prompt, screen_hint, max_age)
  return request  # the login page
    | ... | &detect_simulator(app_id, device_id) | ::resolve_device(device_id)
    | ::parse_device_details | ... | log_context::bind_flow
    | &reject_invalid_login(organization, connection, prompt, screen_hint, login_hint_required,
        max_age, response_mode)
    | &collect_identifier | &jit_gate
`,
  );
  assert.ok(result.text.split("\n").every((line) => line.length <= WIDTH));
  assert.equal(meaning(parse(result.text)), meaning(parse(LONG)));
  assert.deepEqual(format(result.text), { ok: true, text: result.text, changed: false });
});

test("fmt never joins lines, and never splits a stage line an intent governs", () => {
  const wide = "| &collect_identifier | &jit_gate | &redirect_to_identity_provider | &render_login_error_page_for_user";
  const source = `routine login(request)
  return request
    | ...
    !! [one_redirect] the user is redirected once
    ${wide}
    ${wide}
`;
  const result = format(source);
  assert.ok(result.ok);
  assert.equal(
    result.text,
    `routine login(request)
  return request
    | ...
    !! [one_redirect] the user is redirected once
    ${wide}
    | &collect_identifier | &jit_gate | &redirect_to_identity_provider
    | &render_login_error_page_for_user
`,
    "the governed line keeps its stages; the other one is split",
  );
  assert.equal(meaning(parse(result.text)), meaning(parse(source)));
});

const WORDY = `routine login(request)
  !! [simulator_mode_source] Simulator mode comes only from the simulator cookie or a signed simulator retry token bound to the same app_id.  # cookie first
     ?? [retry_token_bound] a retry token for another client_code_challenge does not enable simulator mode
     ?? [short] fits on its line
  !! [hint_precedence]
     The login hint is the client's hint when supplied; otherwise, when a hint is required, the device-history hint.
  return request|&detect_simulator
`;

test("fmt moves intent and case text wider than 100 columns below the slug or name, refilled under its [", () => {
  const result = format(WORDY);
  assert.ok(result.ok);
  assert.equal(
    result.text,
    `routine login(request)
  !! [simulator_mode_source]
     Simulator mode comes only from the simulator cookie or a signed simulator retry token bound to
     the same app_id.  # cookie first
     ?? [retry_token_bound]
        a retry token for another client_code_challenge does not enable simulator mode
     ?? [short] fits on its line

  !! [hint_precedence]
     The login hint is the client's hint when supplied; otherwise, when a hint is required, the
     device-history hint.
  return request|&detect_simulator
`,
  );
  assert.ok(result.text.split("\n").every((line) => line.replace(/  #.*/, "").length <= WIDTH));
  assert.equal(meaning(parse(result.text)), meaning(parse(WORDY)));
  assert.deepEqual(format(result.text), { ok: true, text: result.text, changed: false });
});

test("fmt joins text that starts on the slug's line onto it when it fits there, and otherwise moves it below, even when every line fits", () => {
  const source = `routine login(request)
  !! [simulator_mode_source] Simulator mode comes only from the simulator cookie or a signed
     simulator retry token bound to the same app_id, app_redirect and client_code_challenge.
     ?? [retry_token_bound] a retry token for another client_code_challenge does not enable
                            simulator mode
  !! [short] fits on its
     line once joined
     ?? [resumed] goes on

                  after a blank line
  return request
`;
  const result = format(source);
  assert.ok(result.ok);
  assert.equal(
    result.text,
    `routine login(request)
  !! [simulator_mode_source]
     Simulator mode comes only from the simulator cookie or a signed simulator retry token bound to
     the same app_id, app_redirect and client_code_challenge.
     ?? [retry_token_bound]
        a retry token for another client_code_challenge does not enable simulator mode

  !! [short] fits on its line once joined
     ?? [resumed]
        goes on

        after a blank line
  return request
`,
  );
  assert.equal(meaning(parse(result.text)), meaning(parse(source)));
  assert.deepEqual(format(result.text), { ok: true, text: result.text, changed: false });
});

test("fmt keeps text lines below the slug that fit, and text it could not refill without changing it", () => {
  const long = "a rule that is long enough to need a second line once it is indented and written in full here";
  const source = `!! [hand_wrapped]
   a rule
   the writer broke short
!! [comment_inside] ${long}  # why
   and more
!! [spaced] ${long}  with two spaces
!! [no_new_case] ${"word ".repeat(17)}?? stays text
`;
  const result = format(source);
  assert.ok(result.ok);
  const lines = result.text.split("\n").filter((line) => line !== "");
  assert.deepEqual(lines.slice(0, 6), source.split("\n").slice(0, 6), "lines that fit, a comment before the last line, and a run of spaces are kept");
  assert.ok(!lines.some((line) => line.trimStart().startsWith("??")), "a word never starts a new `??` line");
  assert.equal(meaning(parse(result.text)), meaning(parse(source)));
});

test("fmt keeps a quoted phrase on one line when it refills text", () => {
  const words = `${"word ".repeat(15)}word`;
  const result = format(`!! [quoted] ${words} "registration failed" ends\n`);
  assert.ok(result.ok);
  assert.equal(result.text, `!! [quoted]\n   ${words}\n   "registration failed" ends\n`);
});

test("fmt puts one blank line between consecutive intents when either spans several lines; one-line intents stay stacked", () => {
  const source = `routine f(order)
  !! [one] a one-line intent
  !! [two] another
  !! [three]
     over two lines
  !! [four] after it


  !! [five] with a case
     ?? [case_below]
         its text below its name, under its [
  # a comment keeps what the writer put
  !! [six] last
  return order
    | a
    !! [seven] a stage line's intent
    !! [eight]
       over two lines
    | b
`;
  const result = format(source);
  assert.ok(result.ok);
  assert.equal(
    result.text,
    `routine f(order)
  !! [one] a one-line intent
  !! [two] another

  !! [three]
     over two lines

  !! [four] after it

  !! [five] with a case
     ?? [case_below]
        its text below its name, under its [
  # a comment keeps what the writer put
  !! [six] last
  return order
    | a
    !! [seven] a stage line's intent

    !! [eight]
       over two lines
    | b
`,
  );
  assert.equal(meaning(parse(result.text)), meaning(parse(source)));
  assert.deepEqual(format(result.text), { ok: true, text: result.text, changed: false });
});

test("a directed intent's text is aligned under its slug", () => {
  const result = format("routine f(user)\n  !!user.name [named]\n        a name is never empty\n  return user.name|save\n");
  assert.ok(result.ok);
  assert.equal(result.text, "routine f(user)\n  !! user.name [named]\n               a name is never empty\n  return user.name|save\n");
});
