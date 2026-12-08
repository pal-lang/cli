import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, type Class, type Flow, type Intent, type Item, type Reference, type Routine, type Statement } from "../../src/index.js";

function parsed(source: string) {
  const result = parse(source);
  assert.deepEqual(result.diagnostics, [], `${JSON.stringify(source)} has diagnostics`);
  return result;
}

const only = <T extends Item>(items: Item[] | null, type: T["type"]): T[] => (items ?? []).filter((item): item is T => item.type === type);

test("declarations: routine, async routine, nested routine, class with bases, fields and methods, data, enum, protocol, constant", () => {
  const { file } = parsed(`MAX_RETRIES = 3
DEFAULT_REGION = "eu"
LIMIT = ...

async routine fetch(url, retries: int = MAX_RETRIES) -> Response
  routine backoff(attempt)
  return url|send(retries)|backoff

class CheckoutService(BaseService, Auditable)
  gateway: PaymentGateway
  currency: str = "EUR"
  routine submit(user, cart) -> Receipt
  ...

data Order
  id: str
  total: Money = ...

enum Status
  DRAFT
  PAID
  ...

protocol Gateway
  routine charge(amount: Money) -> Receipt
`);
  const [retries, region, limit] = file.items;
  assert.deepEqual(retries, { type: "constant", name: "MAX_RETRIES", value: { type: "literal", kind: "number", value: "3", pos: { line: 1, col: 15 } }, pos: { line: 1, col: 1 } });
  assert.equal(region?.type === "constant" && region.value.type === "literal" && region.value.value, '"eu"');
  assert.equal(limit?.type === "constant" && limit.value.type, "omission");

  const fetch = only<Routine>(file.items, "routine")[0]!;
  assert.equal(fetch.async, true);
  assert.deepEqual(fetch.params.map((param) => param.type === "param" && [param.name, param.valueType?.type ?? null, param.default?.type ?? null]), [
    ["url", null, null],
    ["retries", "type", "ref"],
  ]);
  assert.equal(fetch.returns?.type === "type" && fetch.returns.alternatives[0]!.text, "Response");
  const nested = only<Routine>(fetch.body, "routine")[0]!;
  assert.equal(nested.qualifiedName, "fetch.backoff");
  assert.equal(nested.body, null);

  const service = only<Class>(file.items, "class")[0]!;
  assert.deepEqual(service.bases.map((base) => base.text), ["BaseService", "Auditable"]);
  assert.deepEqual(service.body!.map((item) => item.type), ["field", "field", "routine", "omission"]);
  assert.equal(only<Routine>(service.body, "routine")[0]!.qualifiedName, "CheckoutService.submit");

  const kinds = file.items.filter((item) => "body" in item).map((item) => [item.type, "name" in item && item.name]);
  assert.deepEqual(kinds, [
    ["routine", "fetch"],
    ["class", "CheckoutService"],
    ["data", "Order"],
    ["enum", "Status"],
    ["protocol", "Gateway"],
  ]);
  const status = file.items.find((item) => item.type === "enum")!;
  assert.deepEqual("body" in status && status.body!.map((item) => ("name" in item ? item.name : item.type)), ["DRAFT", "PAID", "omission"]);
});

test("parameters: defaults, omission, types, alternative types, and the runtime type", () => {
  const { file } = parsed("routine notify(service: UserService or PatientService, channel: ?, retries = 3, ...)\n");
  const routine = file.items[0] as Routine;
  const [service, channel, retries, rest] = routine.params;
  assert.deepEqual(service?.type === "param" && service.valueType?.type === "type" && service.valueType.alternatives.map((path) => path.text), ["UserService", "PatientService"]);
  assert.equal(channel?.type === "param" && channel.valueType?.type, "runtime");
  assert.equal(retries?.type === "param" && retries.default?.type === "literal" && retries.default.value, "3");
  assert.equal(rest?.type, "omission");
});

test("flows: the five stage kinds, aliases, labels, literals and open stages", () => {
  const { file } = parsed(`routine register(email, password)
  return email|normalize_email|&create_user(password)|::send_verification|session::create|user.created_at|@backend/auth/tokens::issue|apply_discount(ten percent off, 0.9, "x", ...)|...
`);
  const flow = ((file.items[0] as Routine).body![0] as Statement).expression as Flow;
  assert.equal(flow.input.type === "ref" && flow.input.kind, "local");
  const stages = flow.stages as Reference[];
  assert.deepEqual(
    stages.slice(0, 7).map((stage) => [stage.text, stage.kind]),
    [
      ["normalize_email", "local"],
      ["&create_user", "anchored"],
      ["::send_verification", "shared"],
      ["session::create", "scoped"],
      ["user.created_at", "member"],
      ["@backend/auth/tokens::issue", "scoped"],
      ["apply_discount", "local"],
    ],
  );
  assert.deepEqual(stages[1]!.args!.map((arg) => arg.type === "ref" && arg.text), ["password"]);
  assert.deepEqual(
    stages[6]!.args!.map((arg) => (arg.type === "label" ? arg.text : arg.type === "literal" ? arg.value : arg.type)),
    ["ten percent off", "0.9", '"x"', "omission"],
  );
  assert.equal(flow.stages[7]!.type, "omission");
});

test("statements: assignments, returns, file-level flows and a flow over stage lines with intents between them", () => {
  const { file } = parsed(`get_args|validate|run_worker

routine handle_request(request)
  !! [request_lifecycle] every request passes through here
  checked = request|attach_trace_id
  return checked
    | rate_limit
    !! [auth_before_tenant]
       authentication runs before the workspace check;
       both run before any route handler
    | authenticate | authorize_workspace
    # the handler itself
    | call_next
    | ...
`);
  const top = file.items[0] as Statement;
  assert.equal(top.form, "flow");
  const routine = file.items[1] as Routine;
  const [owner, assign, ret] = routine.body!;
  assert.deepEqual((owner as Intent).attachment, { kind: "owner" });
  assert.deepEqual([(assign as Statement).form, (assign as Statement).name], ["assign", "checked"]);
  const flow = (ret as Statement).expression as Flow;
  assert.deepEqual(flow.stages.map((stage) => (stage.type === "ref" ? stage.text : "...")), ["rate_limit", "authenticate", "authorize_workspace", "call_next", "..."]);
  assert.equal(flow.intents.length, 1);
  assert.deepEqual(flow.intents[0]!.attachment, { kind: "stage_line", first: 1, last: 2 });
  assert.equal(flow.intents[0]!.text, "authentication runs before the workspace check; both run before any route handler");
});

test("intents: positional and directed attachment, multi-line text, proof cases and counts", () => {
  const { file, comments } = parsed(`!! [api_envelope] every response body is {data, error, trace_id}
!! [cross_tenant_403:prove{2,}]
   A request for another workspace's data fails closed with HTTP 403.
   ?? [foreign_read]  reading another workspace's order returns 403
                      and no data
   ?? [foreign_write] updating it returns 403 and changes nothing

routine signup(user, ...)
  !! wake_up [workspace_gone_4xx] when the workspace agent is not live, raise a 4xx error
  !! user.created_at [created_at_is_timestamp] a value that is not a timestamp is rejected
  connection = user.created_at|workspace|wake_up|::connect
  !! [no_pii_logs] nothing logged here contains email addresses   # governs the next item
  ...
`);
  const [envelope, tenant] = file.items as Intent[];
  assert.deepEqual(envelope!.attachment, { kind: "owner" });
  assert.equal(envelope!.text, "every response body is {data, error, trace_id}");
  assert.deepEqual([tenant!.slug, tenant!.prove, tenant!.count], ["cross_tenant_403", true, { min: 2, max: null }]);
  assert.equal(tenant!.text, "A request for another workspace's data fails closed with HTTP 403.");
  assert.deepEqual(tenant!.cases.map((item) => [item.name, item.text]), [
    ["foreign_read", "reading another workspace's order returns 403 and no data"],
    ["foreign_write", "updating it returns 403 and changes nothing"],
  ]);
  const [wake, created, , pii] = (file.items[2] as Routine).body as Intent[];
  assert.deepEqual(wake!.attachment, { kind: "target", target: "wake_up" });
  assert.equal(wake!.target!.kind, "local");
  assert.deepEqual(created!.attachment, { kind: "target", target: "user.created_at" });
  assert.deepEqual(pii!.attachment, { kind: "item", index: 4 });
  assert.deepEqual(comments.map((comment) => comment.text), ["governs the next item"]);
});

test("counts: {n}, {m,n}, {m,} and {,n}", () => {
  const counts = ["{2}", "{1,3}", "{2,}", "{,3}"].map((count) => {
    const intent = parsed(`!! [rule:prove${count}] text\nroutine f()\n`).file.items[0] as Intent;
    return intent.count;
  });
  assert.deepEqual(counts, [
    { min: 2, max: 2 },
    { min: 1, max: 3 },
    { min: 2, max: null },
    { min: 1, max: 3 },
  ]);
});

test("spacing around intents, brackets, pipes and commas is free", () => {
  const tight = parsed("!![same_error]text\nroutine f(a,b:T=3)->R\n  return a|b|c(a,b)\n").file;
  const loose = parsed("!!  [ same_error ]  text\nroutine f( a , b : T = 3 ) -> R\n  return a | b | c( a , b )\n").file;
  const strip = (value: unknown) => JSON.stringify(value, (key, inner: unknown) => (key === "pos" ? undefined : inner));
  assert.equal(strip(tight), strip(loose));
});

test("wrapping intent and case text over lines does not change the tree", () => {
  const strip = (value: unknown) => JSON.stringify(value, (key, inner: unknown) => (key === "pos" ? undefined : inner));
  const one = parsed("!! [rule] one two three\n   ?? [case] four five\nroutine f()\n").file;
  const wrapped = parsed("!! [rule]\n   one\n   two three\n\n   ?? [case] four\n             five\nroutine f()\n").file;
  assert.equal(strip(one), strip(wrapped));
});

test("comments: full-line and trailing, anywhere, never part of the tree", () => {
  const { file, comments } = parsed(`# module notes
routine f(x)  # trailing
  # inside the block
  return x  # after the input
    # between stage lines
    | a  # after a stage line
`);
  assert.deepEqual(comments.map((comment) => comment.text), ["module notes", "trailing", "inside the block", "after the input", "between stage lines", "after a stage line"]);
  assert.equal(JSON.stringify(file).includes("trailing"), false);
});

test("a header continues over lines while a parenthesis is open", () => {
  const routine = parsed("routine create(\n    name,\n    email: str\n) -> User\n  return name|save\n").file.items[0] as Routine;
  assert.deepEqual(routine.params.map((param) => param.type === "param" && param.name), ["name", "email"]);
});

test("a construct the target language lacks parses and reports nothing", () => {
  parsed("async routine poll()\nprotocol Reader\n  routine read() -> str\n");
});
