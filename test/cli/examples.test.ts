import { test } from "node:test";
import assert from "node:assert/strict";
import { ACME } from "../acme.js";
import { commits, repository, write } from "../repository.js";
import { run } from "./run.js";
import { commandEnd } from "../../src/cli/render.js";
import { readFileSync } from "node:fs";
import { STRUCTURE } from "../structure-fixture.js";
import { join } from "node:path";

// The examples of 16 §3 and 14 Part B §3 on chapter 12's project, with the code of 06.1 §3.1 and 13 §8 at the
// lines the chapters number. Test results (`passing`, `passed`), proof-result review items
// and refs are not built yet; everything else is the text the chapters show.

const REGISTER = `import logging

from supabase import AuthApiError

from app.auth import session
from app.core.errors import RegistrationError
from app.core.mail import issue_token, send_template

logger = logging.getLogger(__name__)
supabase_client = None


def register(email: str, password: str) -> session.Session:
    email = normalize_email(email)
    # pal-anchor: create_user
    try:
        user = supabase_client.auth.sign_up({"email": email, "password": password})
    # pal-intent: same_error An existing email gets the same error as an invalid email.
    except AuthApiError:
        raise RegistrationError("registration failed")
    # /pal-anchor: create_user
    # pal-anchor: send_verification
    send_template(email, "verify", token=issue_token(user.id))
    logger.info("user registered", extra={"user_id": user.id})
    return session.Session(user=user)


def normalize_email(email: str) -> str:
    # pal-intent: email_normalized lower-case and trimmed; plus-addressing is kept
    return email.strip().lower()
`;

const service = (verified: boolean) => `from decimal import Decimal
from app.checkout.models import Cart, Receipt
from app.users.emails import verify_email
from app.users.models import User


class CheckoutService:
    def __init__(self, gateway):
        self.gateway = gateway

    def validate_cart(self, cart: Cart) -> None:
        if not cart.lines:
            raise ValueError("empty cart")

    def charge_card(self, cart: Cart, amount, idempotency_key: str):
        return self.gateway.charge(cart.id, amount, idempotency_key)

    def submit_order(self, user: User, cart: Cart) -> Receipt:
        self.validate_cart(cart)
${verified ? "        verify_email(user.email)\n" : ""}        amount = sum(line.amount for line in cart.lines)
${verified ? "" : "\n"}        # pal-intent: idempotent_charge @CheckoutService the charge idempotency key is derived from the cart id
        charge = self.charge_card(cart, amount, idempotency_key=f"cart-{cart.id}")
        return self.record_receipt(cart, charge)

    def record_receipt(self, cart: Cart, charge) -> Receipt:
        return Receipt(cart.id, charge)
`;

const SERVICE_PAL = (flow: string) => `class CheckoutService
  !! [idempotent_charge] the charge idempotency key is derived from the cart id
  routine submit_order(user, cart) -> Receipt
    return ${flow}
  routine validate_cart(cart)
  routine charge_card(cart, amount, idempotency_key)
  routine record_receipt(cart, charge)
  ...
`;

const EMAILS = `import re

from app.core.mail import send_template

EMAIL = re.compile(r"[^@]+@[^@]+")


class EmailError(Exception): ...


# Verification is the one entry point the auth flows share.
def verify_email(email: str):
    if not EMAIL.fullmatch(email):
        raise EmailError("invalid email")
    local, domain = email.rsplit("@", 1)
    if domain in BLOCKED:
        raise EmailError("blocked domain")
    if len(local) > 64:
        raise EmailError("local part too long")
    if len(domain) > 255:
        raise EmailError("domain too long")
    if domain.endswith("."):
        raise EmailError("domain ends with a dot")
    return email


BLOCKED = {"example.invalid"}
`;

const EXAMPLES: Record<string, string> = {
  ...ACME,
  "backend/app/auth/register.py": REGISTER,
  "backend/app/auth/session.py": `class Session: ...


# pal-intent: use_supabase @source Supabase is the only user store and identity provider
def create(user):
    return Session()
`,
  "backend/app/core/mail.py": "def send_template(email, template, token): ...\n\n\ndef issue_token(user_id): ...\n",
  "backend/app/checkout/service.py": service(false),
  "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|...|charge_card|record_receipt"),
  "backend/app/users/emails.py": EMAILS,
  "pal/backend/users/emails.pal": "routine verify_email(email)\n\n...\n",
};

/** The lines of a section of `text`, from its title to the next blank line. */
function section(text: string, title: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(title);
  assert.ok(start >= 0, `no ${title} in\n${text}`);
  const end = lines.indexOf("", start);
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

/** A line with its runs of spaces made one: for layouts whose column widths depend on what else is listed. */
const loose = (line: string) => line.trim().replace(/ {2,}/g, " ");

test("16 §3 status: after 13 §8's PAL change, the IMPLEMENT item and the PAL change read as 16 shows them", (t) => {
  const root = repository(t, {});
  commits(root, [EXAMPLES]);
  write(root, { "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt") });

  const result = run(root, "audit", "--base", "HEAD", "--details");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout.split("\n")[0]!, /^audit: \. --details against HEAD \([0-9a-f]{7}\)$/, result.stdout);
  assert.match(result.stdout, /\n {2}To implement: 1 · For the human to review: 0 · Errors: 0\n/, result.stdout);
  assert.equal(
    section(result.stdout, "To implement"),
    `To implement
  A flow stage is not in the code yet
    pal/backend/checkout/service.pal:4   CheckoutService.submit_order
    '::verify_email' missing in backend/app/checkout/service.py:18-24
    target backend/app/users/emails.py:12-24   verify_email(email: str)
    Call verify_email inside CheckoutService.submit_order after validate_cart and before charge_card.
    See (its PAL and code): pal-cli context backend/app/checkout/service.py:18`,
  );
  // The change shows its PAL lines, what is there now and what was there before (round 5, D9).
  assert.equal(section(result.stdout, "PAL changes"), "PAL changes\n  pal/backend/checkout/service.pal:4   CheckoutService.submit_order\n    The changed PAL lines (+ now, - before):\n" +
    "      -          return cart|validate_cart|...|charge_card|record_receipt\n      + 4        return cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt");

  const json = run(root, "audit", "--base", "HEAD", "--json", "--details").json as { implement: { pal_diff: string; stage: unknown; code: unknown }[] };
  assert.equal(json.implement[0]!.pal_diff, "@@ -4 +4 @@\n-    return cart|validate_cart|...|charge_card|record_receipt\n+    return cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt", "13 §8's pal_diff");
  assert.deepEqual(json.implement[0]!.code, { file: "@backend/checkout/service.py", symbol: "@backend/checkout/service::CheckoutService.submit_order", range: [18, 24] });
  assert.deepEqual(json.implement[0]!.stage, {
    text: "::verify_email",
    kind: "shared",
    index: 2,
    after: "validate_cart",
    before: "...",
    target: { id: "@backend/users/emails::verify_email", range: [12, 24], signature: "verify_email(email: str)" },
  });
});

test("16 §3 calls: 13 §8's submit_order lists its calls as 16 shows them", (t) => {
  const root = repository(t, { ...EXAMPLES, "backend/app/checkout/service.py": service(true), "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt") });
  const result = run(root, "calls", "CheckoutService.submit_order");
  assert.equal(result.code, 0, result.stderr);
  // A row wider than 100 columns (23's) puts the rest of every row on the line under it (plan 057/007).
  assert.equal(
    result.stdout,
    `calls: CheckoutService.submit_order

backend/app/checkout/service.py::CheckoutService.submit_order   18-24

5 calls: 4 certain, 1 outside the project

19  self.validate_cart(cart)
      local    validate_cart    certain   PAL yes   at backend/app/checkout/service.py:11
20  verify_email(user.email)
      shared   ::verify_email   certain   PAL yes   at backend/app/users/emails.py:12
21  sum(line.amount for line in cart.lines)
      -        -                outside   PAL no
      sum is a name the language itself provides: outside the project
23  self.charge_card(cart, amount, idempotency_key=f"…")
      local    charge_card      certain   PAL yes   at backend/app/checkout/service.py:15
24  self.record_receipt(cart, charge)
      local    record_receipt   certain   PAL yes   at backend/app/checkout/service.py:26

Next step
  See (the first call's target and its users): pal-cli refs backend/app/checkout/service.py::CheckoutService.validate_cart
`,
  );
});

test("13 §8: once verify_email is called, the stage is implemented and the open stage's fill is line 21", (t) => {
  const root = repository(t, { ...EXAMPLES, "backend/app/checkout/service.py": service(true), "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt") });
  const result = run(root, "context", "CheckoutService.submit_order", "--json");
  assert.equal(result.code, 0, result.stderr);
  const { flows } = result.json as { flows: { stages: { text: string; state: string; range?: number[]; fill?: number[] | null }[] }[] };
  assert.deepEqual(
    flows[0]!.stages.map((stage) => [stage.text, stage.state, stage.range ?? stage.fill]),
    [
      ["validate_cart", "implemented", [19, 19]],
      ["::verify_email", "implemented", [20, 20]],
      ["...", "fill", [21, 21]],
      ["charge_card", "implemented", [23, 23]],
      ["record_receipt", "implemented", [24, 24]],
    ],
    "the marker line 22 is no statement of the fill",
  );
});

test("16 §3 outline: chapter 12's PAL tree with the counts and rule states 16 shows; rungs with --details", (t) => {
  const root = repository(t, { ...EXAMPLES, "backend/app/checkout/service.py": service(true), "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt") });
  const result = run(root, "outline", "--details");
  assert.equal(result.code, 0, result.stderr);
  // A declaration whose row runs past the width prints what PAL holds for it on the next line: read as one row.
  // A PAL file's heading joined to its first declaration by the reading of wrapped lines: two rows again.
  // Each row's place (`at path:line`) is checked apart, below; the rows are compared without it.
  const lines = result.stdout.split("\n").map(loose).filter((line) => !/^at \S+:\d+$/.test(line)).map((line) => line.replace(/ at \S+:\d+/g, "")).reduce<string[]>((all, line) => {
    // A routine's rules and flow sit on the lines under it: read as one row with it.
    if (all.length && /^(rung-\d|flow: |\[)/.test(line) && /^(routine|class) /.test(all.at(-1)!.split(" [")[0]!)) all[all.length - 1] += ` ${line}`;
    else all.push(line);
    return all;
  }, []);
  const expected = [
    "source backend/app/ · python",
    "pal/backend/_map.pal covers backend/app/main.py",
    "module intent [use_fastapi] marked, no proof case, proposed", "module intent [use_supabase] marked, no proof case, proposed", "module intent [tx_per_request] marked, no proof case, proposed", "module intent [no_secret_logs] marked, no proof case, proposed",
    "routine create_app(settings) -> FastAPI flow: 4/4 stages implemented · rung-3",
    "routine handle_request(request, call_next) -> Response [request_lifecycle] marked, no proof case, proposed [auth_before_tenant] marked, no proof case, proposed · flow: 6/6 stages implemented · rung-2",
    "pal/backend/core/errors.pal covers backend/app/core/errors.py",
    "routine handle_error(error) -> Response [generic_5xx] marked, no proof case, proposed · flow: 2/2 stages implemented · rung-1",
    "pal/backend/auth/register.pal covers backend/app/auth/register.py",
    "routine register(email, password) -> Session [same_error] marked, 2/2 cases tested, proposed · flow: 3/3 stages implemented · rung-2",
    "routine normalize_email(email) -> str [email_normalized] marked, no proof case, proposed · rung-5",
    "pal/backend/checkout/service.pal covers backend/app/checkout/service.py",
    "class CheckoutService [idempotent_charge] marked, no proof case, proposed · rung-5",
    "routine submit_order(user, cart) -> Receipt flow: 4/4 stages implemented · rung-4",
    "source frontend/src/ · typescript",
    "pal/web/api/client.pal covers frontend/src/api/client.ts",
    "routine request(input, init) -> ApiResult [no_4xx_retry] marked, 3/3 cases tested, proposed · flow: 4/4 stages implemented · rung-1",
  ];
  for (const line of expected) assert.ok(lines.includes(line), `outline has \`${line}\`:\n${result.stdout}`);
  const at = (line: string) => lines.indexOf(line);
  assert.ok(at("class CheckoutService [idempotent_charge] marked, no proof case, proposed · rung-5") < at("routine submit_order(user, cart) -> Receipt flow: 4/4 stages implemented · rung-4"));
  assert.match(result.raw, /\n {4}class CheckoutService  at \S+\n {6}\[idempotent_charge\] marked, no proof case, proposed · rung-5(?:  at \S+|\n {8}at \S+)\n/);
  assert.match(result.raw, /\n {6}routine submit_order\(user, cart\) -> Receipt  at \S+\n {8}flow: 4\/4 stages implemented · rung-4/, "a method is indented under its class");
  // The key first, as short lines.
  assert.match(result.raw, /^outline --details: the whole workspace\n\nKey: \[slug\] an intent; marked: its marker is in the code\n/);
  const plain = run(root, "outline");
  assert.equal(plain.code, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /rung-\d/, "no rung by default");
  assert.match(plain.raw, /\n {4}routine handle_error\(error\) -> Response  at \S+\n {6}\[generic_5xx\] marked, no proof case, proposed · flow: 2\/2 stages implemented(?:  at \S+|\n {8}at \S+)\n/, plain.raw);
  assert.match(plain.stdout, /\n {4}routine register\(email, password\) -> Session  at pal\/backend\/auth\/register\.pal:\d+\n {6}\[same_error\] marked, 2\/2 cases tested, proposed · flow: 3\/3 stages implemented(?:  at |\n {8}at )backend\/app\/auth\/register\.py:\d+\n/, plain.stdout);
  assert.match(plain.stdout, /\nNext step\n  Open \(one file, its intents and code\): pal-cli context \S+\n  See \(one intent in full\): pal-cli decisions '!\w+'\n  List \(each intent in one line, with its place in the code\): pal-cli decisions\n  List \(each intent in full\): pal-cli decisions \. --all\n$/, plain.stdout);
});

test("16 §3 decisions: with no target, every rule in one line by the file where it is marked, refusing rules first", (t) => {
  const root = repository(t, { ...EXAMPLES, "backend/app/checkout/service.py": service(true), "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt") });
  const result = run(root, "decisions");
  assert.equal(result.code, 0, result.stderr);
  const lines = result.stdout.split("\n");
  assert.match(result.stdout, /^ *decisions: the whole workspace\n *\n *Intents\n *\d+ intents in \d+ files: \d+ proposed, \d+ with no proof case(?: \(optional: proofs are representative\))?, \d+ with a doubt beside them(?: \(\d+ doubt notes? in all\))?\n */);
  assert.doesNotMatch(result.stdout, /\(the first 10 of/, "the glance lists every rule");
  // One row a rule under its file (the file once, as the group heading), each with the line of a pal-intent marker.
  let file = "";
  const rules = lines.flatMap((line) => {
    const heading = /^ {2}(\S+) {2}\d+ (?:source-wide )?rules?/.exec(line);
    if (heading) file = heading[1]!;
    const row = /^ {4}(\S+):(\d+) /.exec(line);
    return row ? [`${row[1]}:${row[2]}`] : / {4}not marked /.test(line) ? [`${file} (not marked)`] : [];
  });
  const json = run(root, "decisions", "--json").json as { rules: { slug: string; file: string; line: number | null; refuses: boolean }[] };
  assert.equal(rules.length, json.rules.length);
  for (const rule of json.rules.filter(({ line }) => line !== null)) {
    const code = readFileSync(join(root, rule.file), "utf8").split("\n");
    assert.ok(code.slice(Math.max(0, rule.line! - 3), rule.line!).some((line) => line.includes(`pal-intent: ${rule.slug}`)), `${rule.slug} at ${rule.file}:${rule.line}`);
    assert.ok(rules.includes(`${rule.file}:${rule.line}`), `${rule.slug}'s line names ${rule.file}:${rule.line}`);
  }
  // Inside a file, a rule whose marked code raises comes before one whose code does not.
  const byFile = new Map<string, boolean[]>();
  for (const rule of json.rules) byFile.set(rule.file, [...(byFile.get(rule.file) ?? []), rule.refuses]);
  for (const flags of byFile.values()) assert.ok(json.rules.length && flags.every((flag, index) => !flag || flags.slice(0, index).every(Boolean)));
  const ordered = json.rules.map(({ file }) => file);
  assert.deepEqual([...new Set(ordered)], [...new Set(ordered)].sort((a, b) => a.localeCompare(b)), "files in path order");
  // --match narrows the same view; a target or --details shows the full form.
  const matched = run(root, "decisions", "--match", "retry");
  assert.match(matched.stdout, /^Intents$/m);
  assert.ok(matched.stdout.split("\n").filter((line) => /^ {4}\S+:\d+ /.test(line)).length < rules.length, matched.stdout);
  // The match reads the rule's own words, not the field names of its stored form.
  for (const field of ["owner", "attachment", "prove"]) {
    const found = (run(root, "decisions", "--match", field, "--json").json as { rules: { slug: string; text: string }[] }).rules;
    assert.ok(found.every((rule) => `${rule.slug} ${rule.text}`.toLowerCase().includes(field.slice(0, 4))) || found.length < json.rules.length / 2, `${field}: ${found.length}`);
  }
  assert.match(run(root, "decisions", "--details").stdout, /^Intents$/m);
  assert.match(run(root, "decisions", "frontend/src/api/client.ts").stdout, /^Intents$/m);
});

test("16 §3 survey: a small source is its own map (files, then lenses); STRUCTURE, HUBS, UNREFERENCED and MODULES are lenses; NEXT reads as 16 shows it", (t) => {
  const root = repository(t, EXAMPLES);
  const result = run(root, "survey", "@backend");
  assert.equal(result.code, 0, result.stderr);
  const lines = result.stdout.split("\n");
  assert.match(lines[0]!, /^survey: backend\/app$/);
  assert.match(lines[2]!, /^LEFT TO YOU {2}survey reads the code and runs nothing; these are yours:$/);
  assert.match(lines[6]!, /^source backend\/app\/ · python$/);
  assert.match(lines[7]!, /^ {2}code +11 files .* · \d+ symbols$/);
  assert.match(run(root, "survey", "@backend", "--section", "adoption").stdout, /\n {2}PAL +maps 8 of 11 code files; of the 9 that define a function or class(?: \(the bootstrap aside\))?, 7 have a PAL file; 1 file with no function or class has one \(backend\/app\/checkout\/__init__\.py\)[;.]/);
  assert.match(run(root, "survey", "@backend", "--section", "structure").stdout, /\nSTRUCTURE \(\d+ files · \d+ edges?; [^\n]+; propagation cost \d+%[^\n]*\)\n/);
  assert.doesNotMatch(result.stdout, /\nSTRUCTURE/, "structure only on request");
  // A source of at most 12 files with code is its own map: its files, then the lenses with their counts.
  assert.match(result.stdout, /\nFILES {2}10 {2}\(the code files that are not empty; most used first;[^\n]*\)\n/);
  assert.match(result.stdout, /\nLENSES {2}\d+ [^\n]*\n {2}entry-points +unknown [^\n]*\n(?: {2}[^\n]*\n)*? {2}hubs +3 {2}symbols with two or more certain callers/);
  const hubs = run(root, "survey", "@backend", "--section", "hubs").stdout;
  assert.match(hubs, /\nHUBS {2}\d+ {2}\(code with two or more certain callers, the most caller files first; tests not counted\)\n {2}key {2}[^\n]*\n {7}[^\n]*\n {4}LINE +SYMBOL +CALLERS +FROM FILES\n/);
  assert.match(hubs, /\n {2}backend\/app\/core\/errors\.py\n +\d+ +backend\/app\/core\/errors\.py::to_envelope +3 +\d+\n/);
  const unreferenced = run(root, "survey", "@backend", "--section", "unreferenced", "--limit", "20").stdout;
  for (const [file, name] of [["auth/routes.py", "post_register"]]) assert.match(unreferenced, new RegExp(`\\n {2}backend/app/${file!.replace(/\./g, "\\.")}\\n(?: .*\\n)*? +\\d+ +backend/app/${file!.replace(/\./g, "\\.")}::${name}\\n`), name);
  assert.match(unreferenced, /\nUNREFERENCED {2}\d+ {2}\(no caller found, not even by name; [^)]*\)\n/);
  assert.doesNotMatch(result.stdout, /\nMODULES\n/, "modules only on request");
  assert.match(result.stdout, /\nNEXT {2}The walk has 2 levels: this overview, then one file\. For a task, search the code for its words, then open the files they hit \(survey takes no search terms\)\.\n {6}Open \(a file, (\S+) for example\): pal-cli survey \1\n {6}Open \(a lens, the hubs for example\): pal-cli survey backend\/app --section hubs\n {6}See \(callers line by line, \w+ for example\): pal-cli refs \S+::\w+\n/);
  const modules = run(root, "survey", "@backend", "--section", "modules").stdout;
  for (const line of section(modules, "MODULES").split("\n").slice(1)) assert.match(line, /^ {2}(\S+\/ +\d+ files? +\d+ symbols? +PAL \d+\/\d+|no PAL file .*)$/);
  assert.match(section(modules, "MODULES"), /\n {2}\S*users\/ +1 file +\d+ symbols? +PAL 1\/1/);
});

test("14 Part B §3 context --brief: line 17 of register.py gives the bundle 14 shows, the structure blocks aside", (t) => {
  const root = repository(t, {});
  commits(root, [EXAMPLES]);
  const result = run(root, "context", "backend/app/auth/register.py:17", "--brief");
  assert.equal(result.code, 0, result.stderr);
  // --brief keeps each structure block's counts line and its List steps, no rows.
  assert.match(result.raw, /\nCALLS {3}7 calls: [^\n]*\n(?: {8}[^\n]*\n)*? {8}List \(every call, with its PAL stages\): pal-cli calls backend\/app\/auth\/register\.py::register\nCALLERS 1 user: 1 in code \(1 file\), 0 in tests\n/);
  assert.match(result.raw, /\nTESTS {3}none reach it within 3 certain calls \(survey counts a file as untested on the same measure\)\n/);
  assert.equal(
    result.raw.replace(/^CALLS [\s\S]*?(?=^RELIES ON )/m, ""),
    `context: backend/app/auth/register.py:17 --brief

TARGET  backend/app/auth/register.py:17   in register, anchor create_user
PAL     pal/backend/auth/register.pal:1   routine register(email, password) -> Session
INTENTS same routine         [same_error] marked, 2/2 cases tested; not agreed yet
                               “An existing email gets the same error as an invalid email.”
                               marked at backend/app/auth/register.py:19-20
                               existing_email  backend/tests/auth/test_register.py:3
                                 test_taken_email_gets_generic_error
                               invalid_email   backend/tests/auth/test_register.py:7
                                 test_malformed_email_gets_same_error
        source backend/app/  source-wide intent [use_fastapi] (pal/backend/_map.pal:1; applies in
                             every file under backend/app/; marked in 1 file); not agreed yet
                             source-wide intent [use_supabase] (pal/backend/_map.pal:2; applies in
                               every file under backend/app/; marked in 1 file); not agreed yet
                             source-wide intent [tx_per_request] (pal/backend/_map.pal:3; applies in
                               every file under backend/app/; marked in 1 file); not agreed yet
                             source-wide intent [no_secret_logs] (pal/backend/_map.pal:4; applies in
                               every file under backend/app/; marked in 1 file); not agreed yet
        workspace            workspace-wide intent [api_envelope] (pal/_map.pal:1; applies in every
                             file; marked in 1 file); not agreed yet
                             workspace-wide intent [token_storage] (pal/_map.pal:2; applies in every
                               file; marked in 1 file); not agreed yet
                             workspace-wide intent [cross_tenant_403] (pal/_map.pal:3; applies in
                               every file; marked in 1 file); not agreed yet
SERVES  [same_error] serves no other intent
FLOW    email|normalize_email|&create_user(password)|&send_verification|...
        Key: implemented: found in the code at that place; ... and fill: a part PAL leaves to the
             code, at the lines given; (local): defined in this file; (anchored): a marked region of
             the code
          normalize_email      implemented   backend/app/auth/register.py:14     (local)
              code: backend/app/auth/register.py::normalize_email (defined at
                backend/app/auth/register.py:28)
        > &create_user         implemented   backend/app/auth/register.py:16-20  (anchored)
          &send_verification   implemented   backend/app/auth/register.py:23     (anchored)
          ...                  fill          backend/app/auth/register.py:24-25
IN FLOW pal/backend/auth/routes.pal:3   post_register   stage 1
RELIES ON [email_normalized] “lower-case and trimmed; plus-addressing is kept”
            via backend/app/auth/register.py::normalize_email
            defined backend/app/auth/register.py:28 · marked backend/app/auth/register.py:30
            called at backend/app/auth/register.py:14  email = normalize_email(email)
NOTES   none in this file
INDIRECTLY AFFECTED INTENTS
  [register_route] reaches 1 helper through these calls:
    backend/app/auth/routes.py::post_register (backend/app/auth/routes.py:8) ->
      backend/app/auth/register.py::register
    No proof test: [register_route] has no proof case (optional: proofs are representative).
WORK    for the human: [same_error] proposed (its words not agreed yet)
          See: pal-cli review '!same_error'
NEXT    See (an intent here in full): pal-cli decisions '!same_error'
        Open (a proof test of [same_error]): pal-cli context backend/tests/auth/test_register.py:3
        See (what a change to it reaches, up to the entries):
          pal-cli survey --view impact backend/app/auth/register.py::register
`,

  );
});

/**
 * The width rule (docs workflow/reading): a printed line is at most 100 characters, except (a) a whole command alone
 * on its line (a pal-cli command, or a test runner's command under `--run executes`), (b) a line of the project's
 * code (context's CODE window, numbered), (c) a single unbreakable token alone on its line, at its own place in the
 * hierarchy: deeper than the line it belongs to (a test's name two in from its path:line), never pulled back to fit.
 */
function overWidth(text: string): string[] {
  const lines = text.split("\n");
  return lines.filter((line, index) => {
    if (line.length <= 100) return false;
    const body = line.trim();
    if (/^pal-cli /.test(body) && commandEnd(body, 0) === body.length) return false;
    if (/--run executes \(in [^)]*\):$/.test(lines[index - 1] ?? "")) return false;
    if (/^ +>? *\d+ {2}/.test(line)) return false;
    const above = lines.slice(0, index).reverse().find((one) => one.trim()) ?? "";
    return /\s/.test(body) || line.length - body.length <= above.length - above.trimStart().length;
  });
}

test("context's structure blocks keep every line within 100 columns on long paths and names: a row too wide breaks after its place (plan 056/002)", (t) => {
  // The fixture's files moved under long folders, its names made long: rows that cannot fit on one line.
  const deep = "app/integrations/identity_provider_connections/administration";
  const long = (text: string) => text.replaceAll("app.store", `${deep.replaceAll("/", ".")}.storage_backend_module`).replaceAll("app.service", `${deep.replaceAll("/", ".")}.service_layer_module`)
    .replaceAll("open_store", "open_the_shared_storage_backend_for_this_request").replaceAll("def keep", "def keep_the_item_in_the_shared_storage").replaceAll("keep(", "keep_the_item_in_the_shared_storage(")
    .replaceAll("import keep", "import keep_the_item_in_the_shared_storage");
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(STRUCTURE)) {
    const moved = path === "app/store.py" ? `${deep}/storage_backend_module.py` : path === "app/service.py" ? `${deep}/service_layer_module.py` : path;
    files[moved] = long(text);
  }
  for (const folder of ["app/integrations", "app/integrations/identity_provider_connections", deep]) files[`${folder}/__init__.py`] = "";
  delete files["pal/service.pal"];
  files["pal/"] = "";
  const root = repository(t, files);
  for (const args of [["context", `${deep}/service_layer_module.py::keep_the_item_in_the_shared_storage`], ["context", `${deep}/storage_backend_module.py::Store`],
    ["context", `${deep}/storage_backend_module.py::Store`, "--details"]]) {
    const result = run(root, ...args);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.raw, /\nCALLS /, args.join(" "));
    assert.deepEqual(overWidth(result.raw), [], `pal-cli ${args.join(" ")}:\n${result.raw}`);
  }
});

test("context, audit --details, verify --details and root help keep every line within 100 columns but for the three exceptions", (t) => {
  const root = repository(t, {});
  commits(root, [EXAMPLES]);
  write(root, {
    "pal.toml": `${EXAMPLES["pal.toml"]}\n[test_runners.backend]\ncommand = ["python", "-m", "pytest", "--junitxml={report}", "{file}::{test}"]\n`,
    "pal/backend/checkout/service.pal": SERVICE_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt"),
  });
  const forms = [
    ["context", "backend/app/auth/register.py:17"], ["context", "backend/app/auth/register.py:17", "--brief"],
    ["context", "backend/app/checkout/service.py:20"], ["context", "!same_error"], ["context", "pal/backend/_map.pal"],
    ["audit", "--base", "HEAD", "--details"], ["verify", ".", "--details"], ["verify", "!same_error"], ["--help"],
  ];
  for (const args of forms) {
    const result = run(root, ...args);
    assert.ok(result.raw.trim(), args.join(" "));
    assert.deepEqual(overWidth(result.raw), [], `pal-cli ${args.join(" ")}:\n${result.raw}`);
  }
  // audit names what happened in plain words; the item's code is JSON's (default view and --details alike).
  for (const args of [["audit", "--base", "HEAD"], ["audit", "--base", "HEAD", "--details"], ["audit", "--base", "HEAD", "--files"]]) {
    const shown = run(root, ...args).raw;
    assert.match(shown, /flow stage is not in the code yet/i, shown);
    assert.doesNotMatch(shown, /stage_pending|\(changed\)/, shown);
  }
  // The runner command is printed as it can be run: no report placeholder in it, and what --run adds said once.
  const plan = run(root, "verify", "!same_error").raw;
  assert.doesNotMatch(plan, /<new temporary file>|<fresh report>|\{report\}/, plan);
  assert.match(plan, /--run executes \(in \.\):\n {8}python -m pytest backend\/tests\/auth\/test_register\.py::\S+\n {6}\(--run adds --junitxml with a new temporary file each time\)/, plan);
});
