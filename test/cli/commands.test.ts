import { test } from "node:test";
import assert from "node:assert/strict";
import { ACME } from "../acme.js";
import { STRUCTURE } from "../structure-fixture.js";
import { commits, git, repository, toml, write } from "../repository.js";
import { run } from "./run.js";

// The working commands of 16 §3 on chapter 12's project: its Python source `backend` and TypeScript source `web`.

type Json = Record<string, any>;

const json = (root: string, ...args: string[]): Json => {
  const result = run(root, ...args, "--json", ...(["verify", "--design", "--details", "status"].includes(args[0]!) ? ["--details"] : []));
  assert.ok(result.json, `${args.join(" ")}: ${result.stderr}${result.stdout}`);
  return result.json as Json;
};

const codes = (items: { code: string }[]) => [...new Set(items.map((item) => item.code))].sort();

const LOG_RESPONSE = "function logResponse(result: ApiResult): ApiResult { return result; }\n";

/** chapter 12's project with `logResponse` committed, then `request` given it as a stage its code does not call yet. */
function pendingStage(t: Parameters<typeof repository>[0], stages = "    | unwrapEnvelope\n    | logResponse\n"): string {
  const root = repository(t, {});
  commits(root, [{ ...ACME, "frontend/src/api/client.ts": `${ACME["frontend/src/api/client.ts"]}${LOG_RESPONSE}` }]);
  write(root, { "pal/web/api/client.pal": ACME["pal/web/api/client.pal"]!.replace("    | unwrapEnvelope\n", stages) });
  return root;
}

test("every command answers in the pal/1 envelope", (t) => {
  const root = repository(t, ACME);
  for (const args of [["verify", "--design"], ["status"], ["context", "request"], ["survey"], ["calls", "request"], ["outline"], ["outline", "--code"]]) {
    const result = run(root, ...args, "--json");
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
    const envelope = result.json as Json;
    assert.equal(envelope.schema, "pal/1");
    assert.equal(envelope.command, args[0]);
    assert.equal("checkpoint" in envelope, false);
    assert.ok(Array.isArray(envelope.errors) && Array.isArray(envelope.warnings), args.join(" "));
    assert.ok("base" in envelope, args.join(" "));
  }
});

test("JSON consumers receive usage and command input failures on stdout", (t) => {
  const root = repository(t, ACME);
  for (const args of [["--json", "unknown-command"], ["verify", "--design", "--details", "--unknown", "--json"], ["adapter", "add", "--json"], ["status", "--limit", "--json"]]) {
    const result = run(root, ...args);
    assert.equal(result.code, 2);
    assert.equal((result.json as Json).schema, "pal/1");
    assert.equal((result.json as Json).failure, "usage");
    assert.equal(typeof (result.json as Json).problems[0], "string");
    assert.match(result.stderr, /error:/);
  }
  const invalid = run(root, "--json", "verify", "--offset", "4");
  assert.equal(invalid.code, 2);
  assert.deepEqual((invalid.json as Json).problems, ["--offset and --limit require --files"]);
  const help = run(root, "--json", "status", "--help");
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage:/);
});

test("public color control is accepted", (t) => {
  const root = repository(t, ACME);
  assert.equal(run(root, "status", "--no-color").code, 0);
});

test("check: basic mode reports a promise as W201 and exits 0; each intent carries state and coverage", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "verify", "--design", "--details");
  assert.equal(result.ok, true);
  assert.equal(result.complete, false);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(codes(result.warnings), ["W201"]);
  assert.equal(result.intents.length, 22);
  const bySlug = new Map(result.intents.map((intent: Json) => [intent.slug, intent]));
  assert.deepEqual(bySlug.get("cross_tenant_403"), { slug: "cross_tenant_403", prove: true, state: "placed", coverage: "2/2" });
  assert.deepEqual(bySlug.get("total_floor"), { slug: "total_floor", prove: true, state: "placed", coverage: "2/2" }, "{2,4} requires the larger of 2 and the written cases (09 §5)");
  assert.deepEqual(bySlug.get("no_4xx_retry"), { slug: "no_4xx_retry", prove: false, state: "placed", coverage: "3/3" }, "written ?? cases make it proven");
  assert.deepEqual(bySlug.get("api_envelope"), { slug: "api_envelope", prove: false, state: "placed", coverage: null });
  assert.match(run(root, "verify", "--design", "--details").stdout, /^verify: workspace --details --design\n\n(?:--details adds[^\n]*\n\n)?Summary\n  Map \(design check\): agrees with the code\n[\s\S]*?\nDiagnostics\n  W201 /);
});

test("check --complete: an unresolved reference is E202 and fails the check with exit 1", (t) => {
  const root = repository(t, ACME);
  const result = run(root, "verify", "--details", "--json", "--details");
  assert.equal(result.code, 1);
  const envelope = result.json as Json;
  assert.equal(envelope.ok, false);
  assert.equal(envelope.complete, true);
  assert.deepEqual(codes(envelope.errors), ["E202"]);
  assert.match(run(root, "verify", "--details").stdout, /^verify: workspace --details\n\n(?:--details adds[^\n]*\n\n)?Summary\n  Map: has problems \(below\)\n[\s\S]*?\nDiagnostics\n  E202 /);
});

test("check: an intent no marker places is E401 in complete mode only", (t) => {
  const root = repository(t, { ...ACME, "frontend/src/main.ts": "export const root = createRoot(document.body);\n" });
  const basic = json(root, "verify", "--design", "--details");
  assert.equal(basic.ok, true);
  assert.equal(basic.intents.find((intent: Json) => intent.slug === "use_react").state, "stated");
  const complete = json(root, "verify", "--details");
  assert.ok(complete.errors.some((item: Json) => item.code === "E401" && item.message.includes("use_react")), JSON.stringify(complete.errors));
});

test("check: a marker error fails the basic check with exit 1, a configuration error exits 2", (t) => {
  const marked = repository(t, { ...ACME, "frontend/src/app/routes.ts": `// pal-intent: no_such_intent @source nothing states this\n${ACME["frontend/src/app/routes.ts"]}` });
  const failed = run(marked, "verify", "--design", "--details", "--json");
  assert.equal(failed.code, 1);
  assert.ok((failed.json as Json).errors.length > 0);
  const { "pal.toml": _config, ...unconfigured } = ACME;
  const stopped = run(repository(t, unconfigured), "verify", "--design", "--details", "--json");
  assert.equal(stopped.code, 2);
  assert.deepEqual(codes((stopped.json as Json).errors), ["E001"]);
});

test("status on a fresh workspace exposes proposals with no Git comparison", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "status");
  assert.equal(result.base, null);
  assert.equal(result.counts.implement, 0);
  assert.ok(result.counts.proposed > 0);
  assert.deepEqual(result.implement, []);
  assert.ok(result.warnings.every((warning: Json) => warning.code !== "W001"));
});

test("status describes pending work with its target and action", (t) => {
  const root = pendingStage(t);
  const result = json(root, "status");
  assert.equal(result.counts.implement, 1);
  const [item] = result.implement;
  assert.equal(item.kind, "stage_pending");
  assert.equal(item.stage.text, "logResponse");
  assert.equal(item.code.file, "@web/api/client.ts");
  assert.match(run(root, "status", "--details").stdout, /stage_pending/);
});

test("status [target]: every kind of target narrows the items to the ones it touches", (t) => {
  const root = pendingStage(t);
  const implement = (target: string) => {
    const result = run(root, "status", target, "--details", "--json");
    assert.equal(result.code, 0, `${target}: ${result.stderr}`);
    return (result.json as Json).implement.length;
  };
  for (const target of ["frontend/src/api/client.ts", "frontend/src/api/client.ts:5", "frontend", "@web/api/client::request", "request", "pal/web/api/client.pal", "pal/web", "!no_4xx_retry"]) {
    assert.equal(implement(target), 1, target);
  }
  for (const target of ["frontend/src/api/client.ts:20", "backend/app", "pal/backend", "@backend/auth/register::register", "!same_error"]) {
    assert.equal(implement(target), 0, target);
  }
});

test("status: a target that names nothing, or two symbols, exits 2", (t) => {
  const root = repository(t, { ...ACME, "backend/app/other.py": "def login(email, password): ...\n" });
  const missing = run(root, "status", "no_such_symbol");
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /no_such_symbol/);
  const ambiguous = run(root, "status", "login");
  assert.equal(ambiguous.code, 2);
  assert.match(ambiguous.stderr, /backend\/app\/auth\/login\.py::login/);
  assert.match(ambiguous.stderr, /backend\/app\/other\.py::login/);
});

test("context: a TypeScript routine gets its PAL, its rules by level, its flow and its code", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "context", "@web/api/client::request");
  assert.deepEqual(result.target, { id: "@web/api/client::request", file: "@web/api/client.ts", line: 4 });
  assert.deepEqual({ ...result.pal, text: undefined }, { file: "pal/web/api/client.pal", line: 1, rung: "rung-1", text: undefined, decl: "@web/api/client.pal::request" });
  assert.match(result.pal.text, /^routine request\(input, init\) -> ApiResult\n/);
  assert.deepEqual(
    result.intents.map((intent: Json) => [intent.slug, intent.level]),
    [["api_envelope", "workspace"], ["token_storage", "workspace"], ["cross_tenant_403", "workspace"], ["use_react", "source"], ["protected_routes", "source"], ["no_4xx_retry", "local"]],
  );
  const local = result.intents.at(-1);
  assert.deepEqual({ ...local, text: undefined, enforcement_points: undefined, proof_cases: undefined }, { slug: "no_4xx_retry", level: "local", prove: false, state: "placed", coverage: "3/3", text: undefined, owner: "request", enforcement_points: undefined, proof_cases: undefined });
  assert.deepEqual(local.proof_cases[0], { id: "refresh_once", text: "a 401 calls refreshSession once and replays the request once", written: true, tests: [{ id: "@web/api/client.test::refreshes once and replays once on 401", file: "frontend/src/api/client.test.ts", result: null }] });
  const [flow] = result.flows;
  assert.equal(flow.text, "input|attachAuth(init)|send|&handleUnauthorized|unwrapEnvelope");
  assert.deepEqual(
    flow.stages.map((stage: Json) => [stage.text, stage.kind, stage.state, stage.range]),
    [["attachAuth", "local", "implemented", [5, 5]], ["send", "local", "implemented", [5, 5]], ["&handleUnauthorized", "anchored", "implemented", [9, 12]], ["unwrapEnvelope", "local", "implemented", [13, 13]]],
  );
  assert.deepEqual(flow.stages[2].snippet.split("\n").map((line: string) => line.split(" ")[0]), ["9", "10", "11", "12"]);
  assert.ok(result.refs.up && result.refs.down);
  assert.deepEqual(result.used_by, []);
  assert.deepEqual(result.code.range, [4, 14]);
  const text = run(root, "context", "@web/api/client::request").stdout;
  for (const label of ["TARGET", "PAL", "INTENTS", "FLOW", "IN FLOW", "CALLS", "CALLERS", "TESTS", "CODE", "WORK"]) assert.match(text, new RegExp(`^${label} `, "m"), label);
});

test("context: a Python PAL file gives a trailing ... its fill, to the end of the function", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "context", "pal/backend/checkout/pricing.pal");
  assert.deepEqual(result.target, { id: "@backend/checkout/pricing.pal", file: "pal/backend/checkout/pricing.pal", line: null });
  assert.equal(result.code.file, "@backend/checkout/pricing.py");
  assert.deepEqual(result.flows.map((flow: Json) => flow.decl), ["@backend/checkout/pricing.pal::total"]);
  const levels = new Map(result.intents.map((intent: Json) => [intent.slug, intent.level]));
  assert.equal(levels.get("money_decimal"), "package");
  assert.equal(levels.get("total_floor"), "local");
  assert.deepEqual(
    result.flows[0].stages.map((stage: Json) => [stage.text, stage.state, stage.range ?? stage.fill]),
    [["&sum_lines", "implemented", [6, 6]], ["&apply_discounts", "implemented", [8, 8]], ["&clamp_total", "implemented", [11, 11]], ["...", "fill", [13, 13]]],
  );
});

test("context: a pending stage carries its reason; the omission next to it has no fill; the work lists the item", (t) => {
  const root = pendingStage(t, "    | ...\n    | logResponse\n");
  const result = json(root, "context", "request");
  const stages = result.flows[0].stages;
  assert.deepEqual(stages.at(-2), { text: "...", state: "fill", fill: null });
  assert.equal(stages.at(-1).state, "pending");
  assert.equal(stages.at(-1).text, "logResponse");
  assert.equal(typeof stages.at(-1).reason, "string");
  assert.deepEqual(result.work.map((item: Json) => item.kind), ["stage_pending"]);
});

test("context !slug: an intent target gets that intent only, and the declaration it governs", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "context", "!same_error");
  assert.deepEqual(result.intents.map((intent: Json) => intent.slug), ["same_error"]);
  assert.equal(result.pal.file, "pal/backend/auth/register.pal");
});

test("context: a declaration another flow calls lists it under used_by", (t) => {
  const root = repository(t, { ...ACME, "pal/web/payments/gateway.pal": "routine chargeGateway(cart, token) -> Receipt\n" });
  const result = json(root, "context", "chargeGateway");
  assert.deepEqual(result.used_by, [{ file: "pal/web/checkout/submitCheckout.pal", line: 4, decl: "submitCheckout", stage_index: 2 }]);
  assert.match(run(root, "context", "chargeGateway").stdout, /^IN FLOW pal\/web\/checkout\/submitCheckout\.pal:4/m);
});

test("context file:line: a line inside an anchor targets the anchor; its marker line is the function", (t) => {
  const root = repository(t, ACME);
  assert.equal(json(root, "context", "backend/app/auth/register.py:12").target.id, "@backend/auth/register::register#create_user");
  assert.equal(json(root, "context", "backend/app/auth/register.py:9").target.id, "@backend/auth/register::register");
});

test("context: a file without PAL still gets its inherited rules", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "context", "backend/app/auth/session.py");
  assert.equal(result.pal, null);
  assert.ok(result.intents.some((intent: Json) => intent.slug === "use_fastapi" && intent.level === "source"));
  assert.match(run(root, "context", "backend/app/auth/session.py").stdout, /^PAL {5}none/m);
});

test("context --brief and --depth: snippets come with depth 1, which --brief drops to 0", (t) => {
  const root = repository(t, ACME);
  const snippets = (...args: string[]) => json(root, "context", "request", ...args).flows[0].stages.filter((stage: Json) => stage.snippet).length;
  assert.equal(snippets(), 4);
  assert.equal(snippets("--brief"), 0);
  assert.equal(snippets("--depth", "0"), 0);
  assert.equal(snippets("--brief", "--depth", "1"), 4);
  const brief = run(root, "context", "request", "--brief").stdout;
  assert.doesNotMatch(brief, /^CODE /m);
  assert.doesNotMatch(brief, /^ +foreign_read /m, "brief shows cases of local and span rules only");
  assert.match(brief, /^ +refresh_once /m);
  assert.equal(run(root, "context", "request", "--depth", "-1").code, 2);
});

test("context of a file with two routines names each routine, and which routine each intent and flow belongs to", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", path: "src", pal: "pal/app", language: "python" }),
    "pal/app/calc.pal": "!! [mod_rule] module wide rule\n\nroutine a(x)\n  !! [a_rule] a keeps x positive\n  return x|inc\n\nroutine b(y)\n  !! [b_rule] b halves y\n  return y|half\n",
    "src/calc.py": "def inc(x):\n    return x + 1\n\ndef half(y):\n    return y / 2\n\ndef a(x):\n    # pal-intent: a_rule a keeps x positive\n    return inc(x)\n\ndef b(y):\n    # pal-intent: b_rule b halves y\n    return half(y)\n",
  });
  for (const target of ["src/calc.py", "pal/app/calc.pal"]) {
    const brief = run(root, "context", target, "--brief").stdout;
    assert.match(brief, /^PAL {5}pal\/app\/calc\.pal:1 {3}routine a\(x\) · routine b\(y\)$/m, brief);
    // Nearest first: each routine's rules, then the module's.
    assert.match(brief, /^ {8}module {6}\[mod_rule\] not marked; not agreed yet$/m, brief);
    assert.match(brief, /^INTENTS in a {8}\[a_rule\] marked/m, brief);
    assert.match(brief, /^ {8}in b {8}\[b_rule\] marked/m, brief);
    assert.match(brief, /^FLOW {4}x\|inc {3}in a$/m, brief);
    assert.match(brief, /^FLOW {4}y\|half {3}in b$/m, brief);
  }
  const bundle = json(root, "context", "src/calc.py");
  assert.equal(bundle.pal.decl, null);
  assert.deepEqual(bundle.pal.declarations.map(({ text }: Json) => text), ["routine a(x)", "routine b(y)"]);
  assert.deepEqual(bundle.intents.map(({ slug, owner }: Json) => [slug, owner]), [["mod_rule", null], ["a_rule", "a"], ["b_rule", "b"]]);
  assert.deepEqual(bundle.flows.map(({ text, owner }: Json) => [text, owner]), [["x|inc", "a"], ["y|half", "b"]]);
  // One routine's bundle keeps its format: no owner is named.
  const one = run(root, "context", "src/calc.py:9", "--brief").stdout;
  assert.match(one, /^PAL {5}pal\/app\/calc\.pal:3 {3}routine a\(x\)/m, one);
  assert.match(one, /^FLOW {4}x\|inc$/m, one);
  assert.match(one, /^INTENTS at this line  \[a_rule\]/m, one);
});

test("context: a directory is no context target and exits 2", (t) => {
  const result = run(repository(t, ACME), "context", "backend/app/auth");
  assert.equal(result.code, 2);
  assert.match(result.stderr, /backend\/app\/auth/);
});

test("survey: per source and module, without tests, with the hubs and the code no reference reaches", (t) => {
  const root = repository(t, ACME);
  const all = json(root, "survey");
  assert.deepEqual(all.sources.map((source: Json) => [source.alias, source.language, source.path]), [["backend", "python", "backend/app"], ["web", "typescript", "frontend/src"]]);
  const web = json(root, "survey", "@web").sources;
  assert.equal(web.length, 1);
  assert.deepEqual(web[0].totals, { files: 5, symbols: 10, refs: { certain: 5, name_only: 0 }, pal_files: 2, covered_files: 2 }, "client.test.ts is no source file");
  assert.deepEqual(web[0].modules.map((module: Json) => module.path), ["./", "api/", "app/", "checkout/", "payments/"]);
  assert.deepEqual(web[0].hubs[0], { symbol: "@web/api/client::attachAuth", file: "@web/api/client.ts", range: [16, 16], certain: 1, name_only: 0, files: 1, sites: { certain: 2, name_only: 0 }, raises: 0, intents: 1 },
    "what it decides is counted; no framework, so no entries reach it");
  assert.deepEqual(Object.keys(web[0].unreferenced[0]).sort(), ["file", "kind", "range", "symbol"]);
  assert.ok(web[0].unreferenced.some((symbol: Json) => symbol.symbol === "@web/checkout/submitCheckout::submitCheckout"));
  assert.ok(!web[0].unreferenced.some((symbol: Json) => symbol.symbol === "@web/api/client::attachAuth"), "a called function is referenced");
  const auth = json(root, "survey", "backend/app/auth").sources;
  assert.deepEqual(auth.map((source: Json) => source.alias), ["backend"]);
  assert.deepEqual(auth[0].modules.map((module: Json) => module.path), ["auth/"]);
  assert.equal(run(root, "survey", "no/such/dir").code, 2);
});

test("calls: a TypeScript routine's call sites with their targets, stages and PAL", (t) => {
  const root = repository(t, ACME);
  const result = json(root, "calls", "frontend/src/api/client.ts::request");
  assert.deepEqual(result.symbol, { id: "@web/api/client::request", file: "@web/api/client.ts", range: [4, 14] });
  assert.deepEqual(
    result.sites.map((site: Json) => [site.line, site.text, site.target?.id, site.match, site.stage?.kind ?? null]),
    [
      [5, "send(input, attachAuth(init, accessToken))", "@web/api/client::send", "certain", "local"],
      [5, "attachAuth(init, accessToken)", "@web/api/client::attachAuth", "certain", "local"],
      [10, "refreshSession()", "@web/api/client::refreshSession", "certain", "local"],
      [11, "send(input, attachAuth(init, accessToken))", "@web/api/client::send", "certain", "local"],
      [11, "attachAuth(init, accessToken)", "@web/api/client::attachAuth", "certain", "local"],
      [13, "unwrapEnvelope(response)", "@web/api/client::unwrapEnvelope", "certain", "local"],
    ],
  );
  assert.deepEqual([result.sites[0].col, result.sites[0].stage], [24, { text: "send", kind: "local" }]);
  assert.deepEqual(result.sites[0].pal, { covered: true, declaration: null });
  assert.match(run(root, "calls", "request").stdout, /^frontend\/src\/api\/client\.ts::request {3}4-14$/m);
  const gateway = json(root, "calls", "submitCheckout").sites.find((site: Json) => site.target?.id === "@web/payments/gateway::chargeGateway");
  assert.deepEqual([gateway.text, gateway.stage, gateway.pal], ["chargeGateway(cart, token)", { text: "::chargeGateway", kind: "shared" }, { covered: false, declaration: null }]);
});

test("calls: a Python method's sites, and an ambiguous or unknown symbol exits 2", (t) => {
  const root = repository(t, { ...ACME, "backend/app/other.py": "def login(email, password): ...\n" });
  const result = json(root, "calls", "CheckoutService.submit_order");
  assert.deepEqual(result.sites.map((site: Json) => site.text), ["self.validate_cart(cart)", "cart.total()", 'self.charge_card(cart, amount, idempotency_key=f"charge-{cart.id}")', "self.record_receipt(user, cart, charge)"]);
  assert.deepEqual(result.sites[0].pal, { covered: true, declaration: null });
  const ambiguous = run(root, "calls", "login");
  assert.equal(ambiguous.code, 2);
  assert.match(ambiguous.stderr, /backend\/app\/other\.py::login/);
  assert.equal(run(root, "calls", "no_such_symbol").code, 2);
});

test("outline: the PAL tree by source, with rungs, implemented stages and intents", (t) => {
  const root = repository(t, ACME);
  const all = json(root, "outline");
  assert.deepEqual(all.sources.map((source: Json) => source.alias), [null, "backend", "web"]);
  assert.deepEqual(all.sources[0].files.map((file: Json) => file.pal), ["pal/_map.pal"]);
  const web = json(root, "outline", "@web").sources;
  assert.deepEqual(web.map((source: Json) => source.alias), ["web"]);
  const client = web[0].files.find((file: Json) => file.pal === "pal/web/api/client.pal");
  assert.equal(client.covers, "@web/api/client.ts");
  assert.deepEqual(client.decls, [{ kind: "routine", name: "request", signature: "request(input, init) -> ApiResult", rung: "rung-1", implemented: 4, total: 4, intents: [{ slug: "no_4xx_retry", state: "placed", coverage: "3/3" }] }]);
  const service = json(root, "outline", "pal/backend/checkout/service.pal").sources[0].files;
  assert.deepEqual(service.map((file: Json) => file.pal), ["pal/backend/checkout/service.pal"]);
  assert.deepEqual(service[0].decls.map((decl: Json) => decl.name), ["CheckoutService", "CheckoutService.submit_order"]);
  assert.deepEqual(json(root, "outline", "backend/app/auth/register.py").sources[0].files.map((file: Json) => file.pal), ["pal/backend/auth/register.pal"]);
  assert.match(run(root, "outline", "@web").stdout, /request\(input, init\)/);
  assert.equal(run(root, "outline", "no/such/dir").code, 2);
});

test("outline --code: the code's symbols with signatures, in both languages", (t) => {
  const root = repository(t, ACME);
  const [client] = json(root, "outline", "frontend/src/api/client.ts", "--code").files;
  assert.equal(client.file, "@web/api/client.ts");
  assert.deepEqual(
    client.symbols.map((symbol: Json) => [symbol.kind, symbol.name, symbol.range, symbol.public]),
    [["variable", "accessToken", [2, 2], false], ["function", "request", [4, 14], true], ["function", "attachAuth", [16, 16], false], ["function", "send", [17, 17], false], ["function", "unwrapEnvelope", [18, 18], false], ["function", "refreshSession", [19, 19], false]],
  );
  assert.equal(client.symbols[1].signature, "async request(input: string, init: RequestInit) -> Promise<ApiResult>");
  const [service] = json(root, "outline", "backend/app/checkout/service.py", "--code").files;
  assert.ok(service.symbols.some((symbol: Json) => symbol.kind === "method" && symbol.name === "CheckoutService.submit_order"));
  assert.match(run(root, "outline", "frontend/src/api/client.ts", "--code").stdout, /^ {2}function async request\(input: string, init: RequestInit\) -> Promise<ApiResult> +4-14$/m);
});

test("context prints the structure around any symbol, mapped or not: CALLS, CALLERS, ENTRIES, TESTS and TYPED USES (plan 056/002)", (t) => {
  const root = repository(t, STRUCTURE);
  const keep = run(root, "context", "app/service.py::keep");
  assert.equal(keep.code, 0, keep.stderr);
  const text = keep.raw;
  // The written calls, each at its definition; a call on a call's result is two calls, both certain.
  assert.match(text, /\nFLOW {4}none: no PAL flow here; the written calls are under CALLS\nIN FLOW none \(code callers: CALLERS\)\n/);
  assert.match(text, /\nCALLS {3}2 calls: 2 certain; the certain and name-only ones in written order \(certain: the code says\n {8}which symbol; name-only: only the name matches\)\n {10}app\/service\.py:5 {2}open_store {7}app\/store\.py:16 {2}certain\n {10}app\/service\.py:5 {2}open_store\.save {2}app\/store\.py:5 {3}certain\n {8}List \(every call, with its PAL stages\): pal-cli calls app\/service\.py::keep\n/);
  // Users counted in code and in tests apart; code listed, tests named by the command that lists them.
  assert.match(text, /\nCALLERS 3 users: 1 in code \(1 file\), 2 in tests \(1 file\)\n[^\n]*\n {10}app\/service\.py:15 {2}handle {2}certain\n {8}List \(every user in tests\): pal-cli refs app\/service\.py::keep --up all --tests\n/);
  // The route three calls up, by its handler.
  assert.match(text, /\nENTRIES reached from 1 entry, at most 5 calls away\n {10}POST {2}\/items {2}app\/routes\.py:8 {2}3 calls {2}create\n/);
  // The tests that call it, tagged first with their case, untagged too.
  assert.match(text, /\nTESTS {3}2 test functions call it directly\n {8}tagged as proof: 1 \(of \[kept_items\]\)\n {10}tests\/test_service\.py:6 {2}test_keep_returns_item {3}proof of \[kept_items\] case \[kept\]\n {10}tests\/test_service\.py:10 {2}test_keep_twice\n/);
  assert.doesNotMatch(text, /\nREFS |\nUSED BY \d/);
  const bundle = run(root, "context", "app/service.py::keep", "--json").json as Json;
  assert.deepEqual(bundle.calls.rows.map(({ text: written, match, target }: Json) => [written, match, target?.line]), [["open_store", "certain", 16], ["open_store.save", "certain", 5]]);
  assert.deepEqual([bundle.calls.total, bundle.calls.project, bundle.calls.outside, bundle.calls.unresolved], [2, 2, { total: 0, names: [] }, { total: 0, names: [] }]);
  assert.deepEqual([bundle.callers.code.total, bundle.callers.tests.total], [1, 2]);
  assert.deepEqual(bundle.entries.rows.map(({ label, hops, guard, handler }: Json) => [label, hops, guard, handler]), [["POST /items", 3, false, "create"]]);
  assert.deepEqual(bundle.tests.direct.rows.map(({ unit, proof }: Json) => [unit, proof.map(({ slug, case: name }: Json) => `${slug}/${name}`)]), [["test_keep_returns_item", ["kept_items/kept"]], ["test_keep_twice", []]]);
  assert.ok(bundle.refs && bundle.code_users, "the existing keys stay");
  // A class in a file no PAL file covers: through its methods, its users and theirs, its typed uses.
  const store = run(root, "context", "app/store.py::Store").raw;
  assert.match(store, /\nPAL {5}none: no PAL file covers this code\n/);
  assert.match(store, /\nCALLS {3}through its methods: 1 dependency \(what its 3 methods call or name\)\n {8}List \(what its methods use\): pal-cli refs app\/store\.py::Store --down all\n/);
  assert.match(store, /\nCALLERS 3 users of the class and its methods: 2 in code \(2 files\), 1 in tests \(1 file\); 2 typed uses\n {8}\(TYPED USES below\)\n/);
  assert.match(store, /\n {10}app\/service\.py:5 {2}keep {8}certain \[kept_items\]\n {10}app\/store\.py:17 {3}open_store {2}certain\n/);
  assert.match(store, /\nENTRIES reached from 1 entry, at most 5 calls away\n {10}POST {2}\/items {2}app\/routes\.py:8 {2}4 calls {2}create\n/);
  assert.match(store, /\nTESTS {3}1 test function calls it directly\n {10}tests\/test_service\.py:14 {2}test_store_load\n/);
  assert.match(store, /\nTYPED USES 2 places name it as a type \(an annotation or a caught exception\), in 2 files\n {10}app\/service\.py: 1 · app\/store\.py: 1\n {8}List \(every one\): pal-cli refs app\/store\.py::Store --typed\n/);
  // A routine nothing calls: each block says what it looked for.
  const audit = run(root, "context", "app/service.py::describe").raw;
  assert.match(audit, /\nCALLERS none found: no call, passed name or entry names it \(search before treating it as unused\)\n/);
  assert.match(audit, /\nENTRIES none within 5 calls up: nothing a framework calls reaches it by certain calls\n/);
  assert.match(audit, /\nTESTS {3}none reach it within 3 certain calls \(survey counts a file as untested on the same measure\)\n/);
  // --brief keeps each counts line and its List step, no rows; --details lifts the caps.
  const brief = run(root, "context", "app/service.py::keep", "--brief").raw;
  assert.match(brief, /\nCALLERS 3 users: 1 in code \(1 file\), 2 in tests \(1 file\)\n[^\n]*\n {8}List \(every user in code\): pal-cli refs app\/service\.py::keep --up all --code\n {8}List \(every user in tests\)/);
  assert.doesNotMatch(brief, /app\/service\.py:15 {2}handle|test_keep_twice/);
  // Every step the blocks print runs as printed.
  for (const output of [text, store, brief]) {
    for (const step of new Set(output.split("\n").flatMap((line) => /^\s+List \([^)]*\): (pal-cli .+)$/.exec(line)?.[1] ?? []))) {
      assert.equal(run(root, ...step.split(" ").slice(1)).code, 0, step);
    }
  }
});

test("review names how many tests call a changed routine, and the command that lists them (plan 056/002)", (t) => {
  const root = repository(t, STRUCTURE);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, { "app/service.py": STRUCTURE["app/service.py"]!.replace("    return item\n", "    item = item.strip()\n    return item\n") });
  for (const args of [["review", "."], ["review", ".", "--details"]]) {
    const shown = run(root, ...args).stdout;
    assert.match(shown, /\n {4}Tests that call keep directly: 2 \(context lists them, and the tests that reach it further away\)\.\n {4}List: pal-cli context app\/service\.py::keep\n/, shown);
  }
  assert.equal(run(root, "context", "app/service.py::keep").code, 0);
});

test("context's CALLS lists the calls into the project and counts those that leave it by name; a class lists 5 users, entries and tests (plan 056/002)", (t) => {
  const callers = Array.from({ length: 7 }, (_, at) => `def use_${at}():\n    return Store().load(${at})\n`).join("\n\n");
  const root = repository(t, {
    ...STRUCTURE,
    "app/mixed.py": "import json\n\nfrom app.store import audit\n\n\ndef mixed(item):\n    if not item:\n        raise ValueError(\"empty\")\n" +
      "    text = json.dumps(item)\n    audit(text)\n    return str(len(text)) + str(item)\n\n\ndef outside(item):\n    return json.dumps(str(item))\n",
    "app/users.py": `from app.store import Store\n\n\n${callers}`,
  });
  const mixed = run(root, "context", "app/mixed.py::mixed").raw;
  assert.match(mixed, /\nCALLS {3}6 calls: 1 certain, 5 outside the project; the certain and name-only ones in written order\n[^\n]*only the name matches\)\n {10}app\/mixed\.py:10 {2}audit {2}app\/store\.py:12 {2}certain\n {8}outside the project: 5 calls \(4 of the language's own names, not listed; json\.dumps 1\)\n {8}List \(every call, with its PAL stages\): pal-cli calls app\/mixed\.py::mixed\n/, mixed);
  const counted = run(root, "context", "app/mixed.py::mixed", "--json").json as Json;
  // The language's own names are marked and counted apart (plan 057/008 N2); the text does not name them.
  assert.deepEqual(counted.calls.outside, { total: 5, names: [{ name: "str", count: 2, own: true }, { name: "ValueError", count: 1, own: true }, { name: "json.dumps", count: 1 }, { name: "len", count: 1, own: true }], own: 4 });
  // Every call leaves the project: the counts, no rows; calls itself still lists every one.
  const outside = run(root, "context", "app/mixed.py::outside").raw;
  assert.match(outside, /\nCALLS {3}2 calls: 0 certain, 2 outside the project\n {8}outside the project: 2 calls \(1 of the language's own names, not listed; json\.dumps 1\)\n {8}List \(every call, with its PAL stages\): pal-cli calls app\/mixed\.py::outside\n/, outside);
  // Each call PAL places on no symbol says what PAL knows of it on the line under it (plan 056/006).
  // One call of a name the language provides stays listed: three or more fold (plan 057/006).
  assert.match(run(root, "calls", "app/mixed.py::outside").raw, /json\.dumps\(str\(item\)\)[^\n]*\n {6}outside the project: json is imported from a module the project does not hold\n[^\n]*str\(item\)[^\n]*\n {6}str is a name the language itself provides: outside the project\n/);
  // A class: five users listed, the rest behind the List step; --details lifts the cap.
  const store = run(root, "context", "app/store.py::Store").raw;
  // The rows CALLERS lists: its lines ten in, up to its first List step.
  const rows = (text: string) => (/\nCALLERS [\s\S]*?(?=\n {8}List )/.exec(text)?.[0] ?? "").split("\n").filter((row) => /^ {10}\S/.test(row)).length;
  assert.match(store, /\nCALLERS 10 users of the class and its methods: 9 in code \(3 files\), 1 in tests \(1 file\)/, store);
  assert.equal(rows(store), 5, store);
  assert.match(store, /\n {8}List \(every user in code\): pal-cli refs app\/store\.py::Store --up all --code\n/);
  assert.equal(rows(run(root, "context", "app/store.py::Store", "--details").raw), 9);
  // A routine keeps 8.
  assert.ok(rows(run(root, "context", "app/store.py::Store.load").raw) >= 7);
});

test("context names one command once: ENTRIES points to CALLERS' List step when it would print the same (plan 056/002)", (t) => {
  const users = Array.from({ length: 9 }, (_, at) => `@router.get("/p${at}")\ndef page_${at}():\n    return leaf(${at})\n`).join("\n\n");
  const root = repository(t, {
    ...STRUCTURE,
    "app/pages.py": `from fastapi import APIRouter\n\nrouter = APIRouter()\n\n\ndef leaf(n):\n    return n\n\n\n${users}`,
  });
  const text = run(root, "context", "app/pages.py::leaf").raw;
  assert.match(text, /\n {8}List \(every user in code\): pal-cli refs app\/pages\.py::leaf --up all --code\n/, text);
  assert.match(text, /\nENTRIES reached from 9 entries, at most 5 calls away\n[\s\S]*?\n {8}\(the users one level up at a time: the List step for every user in code, under CALLERS\)\n/, text);
  assert.equal(text.match(/pal-cli refs app\/pages\.py::leaf --up all --code/g)?.length, 1, text);
});

test("context and refs --up end with the impact view of what a change reaches when code calls it; impact rolls the callers up by file (plan 056/006)", (t) => {
  const root = repository(t, STRUCTURE);
  const keep = run(root, "context", "app/service.py::keep").raw;
  assert.match(keep, /\n {8}See \(what a change to it reaches, up to the entries\):\n {10}pal-cli survey --view impact app\/service\.py::keep\nYOURS /, keep);
  // Nothing in code calls describe: no such step.
  assert.doesNotMatch(run(root, "context", "app/service.py::describe").raw, /--view impact/);
  const refs = run(root, "refs", "app/service.py::keep", "--up").raw;
  assert.equal(refs.match(/pal-cli survey --view impact app\/service\.py::keep/g)?.length, 1, refs);
  assert.doesNotMatch(run(root, "refs", "app/service.py::describe", "--up").raw, /--view impact/);
  assert.equal(run(root, "survey", "--view", "impact", "app/service.py::keep").code, 0);
  const impact = run(root, "survey", "--view", "impact", "app/store.py::Store").raw;
  assert.match(impact, /\nBY FILE 3 files hold the 4 callers above, most callers first: [^\n]*\n[^\n]*\n {2}FILE {13}CALLERS {3}ENTRIES {3}TESTS\n {2}app\/service\.py {9}2 {9}1 {7}2\n {2}app\/routes\.py {10}1 {9}1 {7}0\n {2}app\/store\.py {11}1 {9}1 {7}0\n/, impact);
  const view = run(root, "survey", "--view", "impact", "app/store.py::Store", "--json").json as Json;
  assert.deepEqual(view.view.groups.find((group: Json) => group.label === "app/service.py").facts, { callers: 2, entries: 1, testsDirect: 2 });
});

