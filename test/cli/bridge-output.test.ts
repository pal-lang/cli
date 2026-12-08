import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { repository, toml } from "../repository.js";
import { BRIDGE_PROJECT, BRIDGES_TOML, DESK_SOURCE, LEDGER_SOURCE, RUNNER_CLI, RUNNER_SOURCE } from "../bridge-fixture.js";
import { runPublic } from "./run.js";
import { unpaint, WIDTH } from "../../src/cli/render.js";

// A declared bridge in the views and commands: a bridge link is a hop, a next entry, a row under its routine, a row
// of REQUESTED BY, said with its bridge and never called or counted as certain; a link to a side outside the setup
// leaves it; a link that resolves nothing says why. One wording everywhere; a project without the file prints what
// it printed before.

const WITH = { ...BRIDGE_PROJECT, "pal-bridges.toml": BRIDGES_TOML };

/** G27: rows of at most 100 columns. */
const withinWidth = (raw: string, what: string) => assert.deepEqual(raw.split("\n").filter((line) => line.length > WIDTH), [], `${what}: rows of at most 100 columns`);

/** The CLI as the tests run it. */
const MAIN = fileURLToPath(new URL("../../src/cli/main.js", import.meta.url));

/** Colour stripped is the plain text, byte for byte. */
function sameWithoutColour(root: string, args: string[]): void {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "1" };
  delete env["NO_COLOR"];
  delete env["NODE_TEST_CONTEXT"];
  const painted = spawnSync(process.execPath, [MAIN, ...args], { cwd: root, encoding: "utf8", env }).stdout;
  assert.notEqual(painted, unpaint(painted), `${args.join(" ")}: painted`);
  assert.equal(unpaint(painted), runPublic(root, ...args).raw, `${args.join(" ")}: colour stripped is the text`);
}

/** The words of the web the framework kit's check looks for, as whole words (a word inside a place or a path is the place's). */
const WEB = /\b(urls?|routes?|routed|paths?|requests?|requested|pages?|routers?|forms?|redirects?|journeys?|https?)\b/i;
const webLines = (text: string): string[] => text.split("\n").filter((line) => WEB.test(line.replace(/\S*\/\S*/g, "").replace(/\bHTML page\b/g, "")));

test("the journey from the desk's page entry crosses to the ledger and the runner by bridge links, walks on, and leaves the setup by side", (t) => {
  const root = repository(t, WITH);
  const journey = runPublic(root, "survey", "--view", "journey", "/board");
  assert.equal(journey.code, 0, journey.stderr);
  withinWidth(journey.raw, "journey");
  const text = journey.stdout;
  // The counts keep the two apart: a bridge link is never a certain one.
  assert.match(text, /From GET \/board: 7 entries reached in 3 steps, by 4 certain links and 4 bridge links, each link within 4 certain calls/);
  assert.match(text, /\nHOPS {2}8 hops by 4 certain links and 4 bridge links, step by step/);
  // A hop by a bridge: the link as written, its place, then the bridge; the walk goes on from the far entry, into
  // another source (the runner, by an entry's name) and from there to the ledger.
  assert.match(text, /\n {2}1 {2}GET \/board -> GET \/v1\/entries\n {7}fetch GET \{\{ ledger_url \}\}\/entries, at desk\/pages\/board\.html:5\n {9}by bridge desk_to_ledger \(pal-bridges\.toml:28\)\n/);
  assert.match(text, /\n {2}2 {2}POST \/desk\/sync -> sync\n {7}http POST f"\{settings\.runner_url\}\/commands\/sync", at desk\/main\.py:30\n {9}by bridge desk_to_runner \(pal-bridges\.toml:40\), entry named sync\n/);
  assert.match(text, /\n {2}3 {2}sync -> GET \/v1\/entries {3}\(listed above: not walked again\)\n {7}f"\{settings\.ledger_url\}\/entries", at runner\/cli\.py:9\n {9}by bridge runner_to_ledger \(pal-bridges\.toml:50\)\n/);
  // LEAVES THE SETUP: the links to sides outside the setup, by side, each with its place and the bridge.
  const leaves = text.slice(text.indexOf("\nLEAVES THE SETUP") + 1, text.indexOf("\n\nLIMITS"));
  assert.equal(leaves, [
    "LEAVES THE SETUP  2 links to 2 sides outside this setup, by side (each declared in a bridge)",
    "  payments  ‘the payment provider’",
    "    POST /desk/pay   http POST settings.payments_url",
    "      at desk/main.py:36: to payments by bridge desk_to_payments (pal-bridges.toml:61): known, not resolved",
    "  mailer  ‘the team's mail service’",
    "    POST /desk/notify   http POST settings.mailer_url",
    "      at desk/main.py:42: to mailer by bridge desk_to_mailer (pal-bridges.toml:70): through the hub, not resolved by this version",
  ].join("\n"));
  assert.match(text, /It leaves the setup by 2 links to 2 sides a bridge declares \(LEAVES THE SETUP\)\./);
  // One LIMITS line, and the step that opens the bridges.
  assert.equal(text.split("A bridge link is declared in pal-bridges.toml, not written at the site.").length - 1, 1);
  assert.match(text, /\n {2}See \(each bridge, its links and the sites they match\): pal-cli survey --section bridges\n/);
  assert.doesNotMatch(text, /certain link[^s]*by bridge|bridge links? (?:is|are) certain/);
  sameWithoutColour(root, ["survey", "--view", "journey", "/board"]);

  // JSON: optional fields only, the schema unchanged.
  const view = (runPublic(root, "survey", "--view", "journey", "/board", "--json").json as { view: Record<string, any> }).view;
  assert.equal(view["schema"], "pal-view/1");
  const hops = view["walk"].hops as { link: string; bridge?: string; to: string }[];
  assert.deepEqual(hops.map((hop) => hop.link), ["certain", "bridge", "certain", "certain", "certain", "bridge", "bridge", "bridge"]);
  assert.equal(hops[1]!.bridge, "by bridge desk_to_ledger (pal-bridges.toml:28)");
  assert.deepEqual(view["walk"].leaves.map((one: any) => [one.side, one.state, one.place]), [["payments", "known, not resolved", "desk/main.py:36"], ["mailer", "through the hub, not resolved by this version", "desk/main.py:42"]]);
  // The edge of a bridge hop carries the bridge as its reason, in the Mermaid and HTML forms too.
  assert.ok((view["edges"] as { reason: string | null }[]).some((edge) => edge.reason === "by bridge desk_to_runner (pal-bridges.toml:40), entry named sync"));
  const mermaid = runPublic(root, "survey", "--view", "journey", "/board", "--format", "mermaid").stdout;
  assert.match(mermaid, /-->\|"leads to · by bridge desk_to_ledger \(pal-bridges\.toml:28\)"\| n_entry_ledger_main_py_6\n/);
  assert.match(mermaid, /\n%% leaves the setup from POST \/desk\/pay at desk\/main\.py:36: to payments by bridge desk_to_payments \(pal-bridges\.toml:61\): known, not resolved\n/);
  const html = runPublic(root, "survey", "--view", "journey", "/board", "--format", "html").stdout;
  assert.match(html, /by bridge desk_to_runner \(pal-bridges\.toml:40\), entry named sync/);
});

test("the flow: a bridged site says its bridge instead of built at run time; NEXT ENTRIES by bridge; outside sides under their own heading", (t) => {
  const root = repository(t, WITH);
  const flow = runPublic(root, "survey", "--view", "flow", "desk/main.py:16");
  withinWidth(flow.raw, "flow");
  assert.match(flow.stdout, /\n {10}sends HTTP GET to f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {12}at desk\/main\.py:18, by bridge desk_to_ledger \(pal-bridges\.toml:20\): reaches GET \/v1\/entries\/\{entry_id\} at ledger\/main\.py:11\n/);
  assert.doesNotMatch(flow.stdout, /built at run time/);
  assert.match(flow.stdout, /\nNEXT ENTRIES {2}1 {2}\(.*, or a bridge link the project declares; each with what runs first\)\n {2}GET \/v1\/entries\/\{entry_id\} {3}ledger\/main\.py:11 {2}read_entry\n {4}no guard runs first · no intent marked\n {4}from desk\/main\.py:18 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {6}by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
  assert.match(flow.stdout, /\n {2}See \(how the first next entry travels, GET \/v1\/entries\/\{entry_id\}\): pal-cli survey --view flow 'GET \/v1\/entries\/\{entry_id\}'\n/);
  // A next entry that is a command: its flow opens at its place.
  assert.match(runPublic(root, "survey", "--view", "flow", "/desk/sync").stdout, /\n {2}sync {3}runner\/cli\.py:21 {2}cmd_sync\n[^]*See \(how the first next entry travels, sync\): pal-cli survey --view flow runner\/cli\.py:21\n/);
  const pay = runPublic(root, "survey", "--view", "flow", "/desk/pay");
  withinWidth(pay.raw, "flow /desk/pay");
  assert.match(pay.stdout, /\nLEAVES THE SETUP {2}1 link to 1 side outside this setup, by side \(each declared in a bridge\)\n {2}payments {2}‘the payment provider’\n {4}desk\/main\.py:36 {2}http POST settings\.payments_url\n {6}to payments by bridge desk_to_payments \(pal-bridges\.toml:61\): known, not resolved\n/);
  assert.doesNotMatch(pay.stdout, /built at run time/);
  const json = (runPublic(root, "survey", "--view", "flow", "desk/main.py:16", "--json").json as { view: Record<string, any> }).view;
  assert.equal(json["journey"].byBridge, true);
  assert.equal(json["journey"].next[0].from[0].bridge, "by bridge desk_to_ledger (pal-bridges.toml:20)");
  sameWithoutColour(root, ["survey", "--view", "flow", "/desk/pay"]);
});

test("the flow's NEXT ENTRIES: a bridged site written through a name bound once prints where the name is bound whole", (t) => {
  const bound = (base: string, tail: string) => BRIDGE_PROJECT["desk/main.py"]!.replace(`    reply = httpx.get(f"{settings.ledger_url}/entries/{entry_id}")`,
    `    entry_address = f"{settings.${base}}/entries/{entry_id}${tail}"\n    reply = httpx.get(entry_address)`);
  // A row that holds the place and the address: the place on the row under it.
  const root = repository(t, { ...WITH, "desk/main.py": bound("ledger_url", "") });
  const flow = runPublic(root, "survey", "--view", "flow", "desk/main.py:16");
  withinWidth(flow.raw, "flow");
  assert.match(flow.stdout, /\n {4}from desk\/main\.py:19 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {6}through entry_address, bound at desk\/main\.py:18\n {6}by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
  assert.doesNotMatch(flow.stdout, /…/);
  // An address too long for the row after the place: the place alone, the address whole under it, then where the name is bound.
  const long = repository(t, { ...BRIDGE_PROJECT, "desk/main.py": bound("ledger_service_internal_base_url", "/history"),
    "pal-bridges.toml": BRIDGES_TOML.replace("from = \"{settings.ledger_url}/entries/{entry_id}\"", "from = \"{settings.ledger_service_internal_base_url}/entries/{entry_id}/history\"") });
  const longFlow = runPublic(long, "survey", "--view", "flow", "desk/main.py:16");
  withinWidth(longFlow.raw, "flow");
  assert.match(longFlow.stdout, /\n {4}from desk\/main\.py:19\n {6}http GET f"\{settings\.ledger_service_internal_base_url\}\/entries\/\{entry_id\}\/history"\n {6}through entry_address, bound at desk\/main\.py:18\n {6}by bridge desk_to_ledger/);
  assert.doesNotMatch(longFlow.stdout, /…/);
  // The JSON keeps the row's words whole, as before, and names what follows the address apart.
  const from = (runPublic(root, "survey", "--view", "flow", "desk/main.py:16", "--json").json as { view: Record<string, any> }).view["journey"].next[0].from[0];
  assert.equal(from.asked, "http GET f\"{settings.ledger_url}/entries/{entry_id}\" through entry_address, bound at desk/main.py:18");
  assert.equal(from.through, " through entry_address, bound at desk/main.py:18");
});

test("every bridged row of a site written through a name bound once keeps the address whole and prints where the name is bound", (t) => {
  // The desk reads the ledger, the runner the ledger and the desk pays through names bound once to their addresses.
  const desk = BRIDGE_PROJECT["desk/main.py"]!
    .replace(`    reply = httpx.get(f"{settings.ledger_url}/entries/{entry_id}")`, `    entry_address = f"{settings.ledger_url}/entries/{entry_id}"\n    reply = httpx.get(entry_address)`)
    .replace(`    reply = httpx.post(settings.payments_url, json={"amount": amount})`, `    payment_charge_address = f"{settings.payments_url}/charge"\n    reply = httpx.post(payment_charge_address, json={"amount": amount})`);
  const runner = RUNNER_CLI.replace(`    reply = httpx.get(f"{settings.ledger_url}/entries")`, `    entries_address = f"{settings.ledger_url}/entries"\n    reply = httpx.get(entries_address)`);
  const file = BRIDGES_TOML.replace(`from = "{settings.payments_url}"`, `from = "{settings.payments_url}/charge"`);
  const project = { ...BRIDGE_PROJECT, "desk/main.py": desk, "runner/cli.py": runner, "pal-bridges.toml": file };
  const whole = (raw: string, what: string) => {
    withinWidth(raw, what);
    assert.doesNotMatch(raw, /…/, `${what}: nothing cut`);
  };
  const root = repository(t, project);
  // The journey: HOPS (no empty row before the address), LEAVES THE SETUP.
  const journey = runPublic(root, "survey", "--view", "journey", "/board");
  whole(journey.raw, "journey");
  assert.match(journey.stdout, /\n {2}2 {2}GET \/desk\/entries\/\{entry_id\} -> GET \/v1\/entries\/\{entry_id\}\n {7}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {9}through entry_address, bound at desk\/main\.py:18, at desk\/main\.py:19\n {9}by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
  assert.match(journey.stdout, /\n {7}f"\{settings\.ledger_url\}\/entries"\n {9}through entries_address, bound at runner\/cli\.py:9, at runner\/cli\.py:10\n {9}by bridge runner_to_ledger/);
  assert.match(journey.stdout, /\n {4}POST \/desk\/pay {3}http POST f"\{settings\.payments_url\}\/charge"\n {6}through payment_charge_address, bound at desk\/main\.py:37\n {6}at desk\/main\.py:38: to payments by bridge desk_to_payments/);
  const walk = (runPublic(root, "survey", "--view", "journey", "/board", "--json").json as { view: Record<string, any> }).view["walk"];
  assert.equal(walk.hops.find((hop: Record<string, any>) => hop.place === "desk/main.py:19").through, " through entry_address, bound at desk/main.py:18");
  assert.equal(walk.leaves[0].through, " through payment_charge_address, bound at desk/main.py:37");
  assert.match(walk.leaves[0].asked, /through payment_charge_address, bound at desk\/main\.py:37$/, "asked keeps its words whole");
  // The flow: LEAVES THE SETUP.
  const pay = runPublic(root, "survey", "--view", "flow", "/desk/pay");
  whole(pay.raw, "flow /desk/pay");
  assert.match(pay.stdout, /\n {4}desk\/main\.py:38 {2}http POST f"\{settings\.payments_url\}\/charge"\n {6}through payment_charge_address, bound at desk\/main\.py:37\n {6}to payments by bridge desk_to_payments \(pal-bridges\.toml:61\): known, not resolved\n/);
  // A link that resolves nothing: the flow's "not followed" and the journey's STOPS.
  const unresolved = repository(t, { ...project, "pal-bridges.toml": file.replace("to = \"/v1/entries/{entry_id}\"", "to = \"/v2/entries/{entry_id}\"") });
  const flow = runPublic(unresolved, "survey", "--view", "flow", "desk/main.py:16");
  whole(flow.raw, "flow");
  assert.match(flow.stdout, /\n {4}desk\/main\.py:19 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {6}through entry_address, bound at desk\/main\.py:18\n {6}by bridge desk_to_ledger \(pal-bridges\.toml:20\): no entry of ledger matches \/v2\/entries\/\{entry_id\}\n/);
  const stops = runPublic(unresolved, "survey", "--view", "journey", "/board");
  whole(stops.raw, "journey, unresolved");
  assert.match(stops.stdout, /\nSTOPS {2}1 link PAL cannot follow, by the entry it is written for\n {2}GET \/desk\/entries\/\{entry_id\} {3}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {7}through entry_address, bound at desk\/main\.py:18\n {7}at desk\/main\.py:19: by bridge desk_to_ledger/);
  const open = (runPublic(unresolved, "survey", "--view", "flow", "desk/main.py:16", "--json").json as { view: Record<string, any> }).view["journey"].open[0];
  assert.equal(open.through, " through entry_address, bound at desk/main.py:18");
});

test("a declared link that resolves nothing, and a site two links match: said with the bridge, the lens one step away", (t) => {
  const planted = BRIDGES_TOML.replace("to = \"/v1/entries/{entry_id}\"", "to = \"/v2/entries/{entry_id}\"").concat("\n[[bridges.links]]\nfrom = \"{settings.payments_url}\"\n");
  const root = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": planted });
  const flow = runPublic(root, "survey", "--view", "flow", "desk/main.py:16").stdout;
  assert.match(flow, /\n {2}not followed: 1 \(a path or name built at run time, or no single entry matches, or a bridge link resolves no single entry\)\n {4}desk\/main\.py:18 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {6}by bridge desk_to_ledger \(pal-bridges\.toml:20\): no entry of ledger matches \/v2\/entries\/\{entry_id\}\n/);
  assert.match(flow, /See \(each bridge, its links and the sites they match\): pal-cli survey --section bridges/);
  const context = runPublic(root, "context", "desk/main.py::pay").stdout;
  assert.match(context, /\n {10}desk\/main\.py:36 {2}http POST settings\.payments_url\n {12}matched by the bridge links at pal-bridges\.toml:61 and pal-bridges\.toml:73: resolved by neither\n {10}See \(each bridge, its links and the sites they match\): pal-cli survey --section bridges\n/);
});

test("context: a bridged routine's row, a page's bridged request beside the others, the far handler's bridge links with the calling source", (t) => {
  const root = repository(t, WITH);
  const desk = runPublic(root, "context", "desk/main.py::show_entry");
  withinWidth(desk.raw, "context desk");
  assert.match(desk.stdout, /\nREDIRECT 1 redirect, in its own body or within 4 certain calls\n {10}desk\/main\.py:18 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {12}-> GET \/v1\/entries\/\{entry_id\} by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n {15}handler read_entry {3}ledger\/main\.py:11\n {10}See \(each bridge, its links and the sites they match\): pal-cli survey --section bridges\n/);
  const page = runPublic(root, "context", "desk/pages/board.html").stdout;
  assert.match(page, /\nREQUESTS {2}5 requests, as written; 4 reach one entry each \(.*\); 1 more reaches one by a bridge link\n/);
  assert.match(page, /\n {10}desk\/pages\/board\.html:5 {2}fetch GET \{\{ ledger_url \}\}\/entries\n {12}-> GET \/v1\/entries by bridge desk_to_ledger \(pal-bridges\.toml:28\)\n/);
  const ledger = runPublic(root, "context", "ledger/main.py::read_entry");
  withinWidth(ledger.raw, "context ledger");
  assert.match(ledger.stdout, /\nBRIDGED requested by 1 bridge link: sites of other code a declared bridge matches to its entry alone \(never a certain link\)\n {10}GET \/v1\/entries\/\{entry_id\} {3}ledger\/main\.py:11\n {12}desk\/main\.py:18 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {14}\(from desk, in show_entry\)\n {14}by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
  sameWithoutColour(root, ["context", "ledger/main.py::read_entry"]);
});

test("refs --up: REQUESTED BY holds the bridge links apart from the certain ones and from the code that calls it", (t) => {
  const root = repository(t, WITH);
  const refs = runPublic(root, "refs", "ledger/main.py::list_entries", "--up");
  withinWidth(refs.raw, "refs");
  assert.match(refs.stdout, /\nREQUESTED BY \(2 of 2: 0 certain links and 2 bridge links; what names its entry's path as written or a declared bridge matches to it, apart from the code that calls it\)\n {2}GET \/v1\/entries {3}ledger\/main\.py:6\n {4}desk\/pages\/board\.html:5 {2}fetch GET \{\{ ledger_url \}\}\/entries {3}\(from desk\)\n {6}by bridge desk_to_ledger \(pal-bridges\.toml:28\)\n {4}runner\/cli\.py:9 {2}f"\{settings\.ledger_url\}\/entries" {3}\(from runner, in cmd_sync\)\n {6}by bridge runner_to_ledger \(pal-bridges\.toml:50\)\n {2}See \(each bridge, its links and the sites they match\): pal-cli survey --section bridges\n/);
  const json = (runPublic(root, "refs", "ledger/main.py::list_entries", "--up", "--json").json as Record<string, any>)["requested_by"];
  assert.deepEqual(json.map((one: any) => [one.file, one.source, one.bridge]), [["desk/pages/board.html", "desk", { name: "desk_to_ledger", line: 13, link: 28 }], ["runner/cli.py", "runner", { name: "runner_to_ledger", line: 44, link: 50 }]]);
});

test("calls lists no row of what a routine sends today: a bridge adds none", (t) => {
  const root = repository(t, BRIDGE_PROJECT);
  const before = ["desk/main.py::show_entry", "runner/cli.py::cmd_sync"].map((target) => runPublic(root, "calls", target).raw);
  writeFileSync(join(root, "pal-bridges.toml"), BRIDGES_TOML);
  assert.deepEqual(["desk/main.py::show_entry", "runner/cli.py::cmd_sync"].map((target) => runPublic(root, "calls", target).raw), before);
});

test("access and impact: the bridge links into a group's entries and into a changed handler's entry, with the bridge", (t) => {
  const root = repository(t, WITH);
  const access = runPublic(root, "survey", "--view", "access");
  withinWidth(access.raw, "access");
  assert.match(access.stdout, /\n {4}requested by 4 bridge links from desk, runner, the first two:\n {6}desk\/pages\/board\.html:5 {2}fetch GET \{\{ ledger_url \}\}\/entries {3}\(from desk\)\n {8}by bridge desk_to_ledger \(pal-bridges\.toml:28\)\n/);
  assert.match(access.stdout, /\n {4}reached by 1 bridge link from desk:\n {6}desk\/main\.py:30 {2}f"\{settings\.runner_url\}\/commands\/sync" {3}\(from desk, in start_sync\)\n {8}by bridge desk_to_runner \(pal-bridges\.toml:40\), entry named sync\n/);
  // The limit of a template's requests is not said for bridge links alone.
  assert.match(access.stdout, /A bridge link is declared in pal-bridges\.toml, not written at the site\./);
  const impact = runPublic(root, "survey", "--view", "impact", "ledger/main.py::read_entry");
  withinWidth(impact.raw, "impact");
  assert.match(impact.stdout, /\n {2}entry GET \/v1\/entries\/\{entry_id\} at ledger\/main\.py:11\n {4}requested by 1 bridge link, first desk\/main\.py:18 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {6}\(from desk, in show_entry\)\n {6}by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
});

test("the entry-points and templates lenses: a route reached only by a bridge is not 'not requested', said with the bridge", (t) => {
  // The ledger with pages of its own, so its routes' requests are counted.
  const root = repository(t, { ...WITH, "pal.toml": toml(DESK_SOURCE, { ...LEDGER_SOURCE, templates: ["jinja"] }, RUNNER_SOURCE), "ledger/pages/list.html": "<a href=\"/v1/entries\">All</a>\n" });
  const entries = runPublic(root, "survey", "--section", "entry-points").stdout;
  assert.match(entries, /\n {6}11 {2}GET \/v1\/entries\/\{entry_id\} {2}read_entry\n {8}requested only by 1 bridge link at desk\/main\.py:18, by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
  const templates = runPublic(root, "survey", "--section", "templates");
  withinWidth(templates.raw, "templates");
  assert.match(templates.stdout, /\n {2}BY A BRIDGE ONLY {2}2 routes no link of this source requests by a literal path that a declared bridge reaches \(a bridge link, never a certain one\)\n {4}ledger\/main\.py:11 {3}GET \/v1\/entries\/\{entry_id\}\n {6}by 1 bridge link at desk\/main\.py:18, by bridge desk_to_ledger \(pal-bridges\.toml:20\)\n/);
  assert.doesNotMatch(templates.stdout.slice(templates.stdout.indexOf("source ledger")), /NOT REQUESTED/);
  const json = (runPublic(root, "survey", "--section", "entry-points", "--json").json as { sources: { entry_points?: { line: number; file: string; requested?: unknown }[] }[] }).sources;
  const read = json.flatMap((source) => source.entry_points ?? []).find((one) => one.line === 11 && one.file.includes("ledger"));
  assert.deepEqual(read?.requested, { certain: 0, candidate: 0, bridge: { links: 1, file: "@desk/main.py", line: 18, name: "desk_to_ledger", declared: "pal-bridges.toml:20" } });
});

test("counts agree: the lens's resolved total is the bridge links the views and commands print", (t) => {
  const root = repository(t, WITH);
  const totals = ((runPublic(root, "survey", "--section", "bridges", "--json").json as { bridges: Record<string, any> }).bridges)["totals"];
  assert.deepEqual(totals, { resolved: 5, outside: 2, problems: 0 });
  // REQUESTED BY of every far handler.
  const handlers = ["ledger/main.py::list_entries", "ledger/main.py::read_entry", "ledger/main.py::create_entry", "runner/cli.py::cmd_sync", "runner/cli.py::cmd_report"];
  const requested = handlers.flatMap((one) => ((runPublic(root, "refs", one, "--up", "--json").json as Record<string, any>)["requested_by"] ?? []).filter((link: any) => link.bridge));
  assert.equal(requested.length, totals.resolved);
  // The next entries by bridge of every calling entry's flow, and the hops of every journey from them.
  const starts = ["desk/main.py:11", "desk/main.py:16", "desk/main.py:22", "desk/main.py:28", "desk/main.py:34", "desk/main.py:40"];
  let next = 0;
  for (const start of starts) {
    const view = (runPublic(root, "survey", "--view", "flow", start, "--json").json as { view: Record<string, any> }).view;
    next += (view["journey"]?.next ?? []).flatMap((row: any) => row.from).filter((one: any) => one.bridge).length;
  }
  // The runner's site is one row under its routine: no NEXT ENTRIES there.
  const runner = runPublic(root, "survey", "--view", "flow", "runner/cli.py:21").stdout;
  assert.equal(next + (runner.match(/by bridge runner_to_ledger/g) ?? []).length, totals.resolved);
  // The journey that walks every calling entry prints each bridge link once and each link to a side once.
  const view = (runPublic(root, "survey", "--view", "journey", "/board", "--json").json as { view: Record<string, any> }).view;
  assert.equal(view["walk"].hops.filter((hop: any) => hop.link === "bridge").length + 1, totals.resolved, "every bridge link but add_entry's: no link of the page reaches POST /desk/entries");
  assert.equal(view["walk"].leaves.length, totals.outside);
});

test("a file that declares no link changes no view or command", (t) => {
  const root = repository(t, BRIDGE_PROJECT);
  const commands = [["survey", "--view", "journey", "/board"], ["survey", "--view", "flow", "desk/main.py:16", "--json"], ["survey", "--view", "flow", "runner/cli.py:21"], ["survey", "--view", "access"],
    ["survey", "--view", "impact", "ledger/main.py::read_entry"], ["survey", "--section", "entry-points"], ["survey", "--section", "templates", "--json"], ["context", "desk/main.py::show_entry"],
    ["context", "desk/pages/board.html"], ["context", "runner/cli.py::cmd_sync"], ["refs", "ledger/main.py::list_entries", "--up", "--json"], ["calls", "runner/cli.py::cmd_sync"]];
  const before = commands.map((args) => runPublic(root, ...args).raw);
  writeFileSync(join(root, "pal-bridges.toml"), "schema = 1\n\n[[sides]]\nname = \"payments\"\nabout = \"the payment provider\"\nreach = \"none\"\n");
  commands.forEach((args, index) => assert.equal(runPublic(root, ...args).raw, before[index], args.join(" ")));
  rmSync(join(root, "pal-bridges.toml"));
});

test("no web word: the runner's rows in the fixture, and every view and command of a workspace holding only the runner", (t) => {
  const root = repository(t, WITH);
  for (const args of [["survey", "--view", "flow", "runner/cli.py:21"], ["context", "runner/cli.py::cmd_sync"], ["refs", "runner/cli.py::cmd_sync", "--up"], ["calls", "runner/cli.py::cmd_sync"]]) {
    const out = runPublic(root, ...args);
    // The refs key's `path:line:col` names how a place is written (every refs output).
    assert.deepEqual(webLines(out.raw).filter((line) => !line.includes("path:line:col")), [], args.join(" "));
  }
  // The runner's site in the fixture's flow: one row under its routine, in a bridge's words.
  assert.match(runPublic(root, "survey", "--view", "flow", "runner/cli.py:21").stdout, /\n {10}calls out to f"\{settings\.ledger_url\}\/entries"\n {12}at runner\/cli\.py:9, by bridge runner_to_ledger \(pal-bridges\.toml:50\): reaches GET \/v1\/entries at ledger\/main\.py:6\n/);
  // Only the runner: its bridge to its own command by name, and a side.
  const quiet = repository(t, {
    "pal.toml": toml(RUNNER_SOURCE), "pal/runner/": "", "runner/__init__.py": "", "runner/cli.py": RUNNER_CLI,
    "runner/settings.py": "class Settings:\n    ledger_url = \"x\"\n    tally_url = \"y\"\n\n\nsettings = Settings()\n",
    "runner/tally.py": "import httpx\n\nfrom runner.settings import settings\n\n\ndef count():\n    return httpx.post(settings.tally_url)\n",
    "pal-bridges.toml": ["schema = 1", "", "[[sides]]", "name = \"tally\"", "about = \"the counting service\"", "reach = \"none\"", "",
      "[[bridges]]", "name = \"runner_to_runner\"", "protocol = \"queue\"", "from = \"runner\"", "to = \"runner\"", "",
      "[[bridges.links]]", "from = \"{settings.ledger_url}/entries\"", "to_name = \"report\"", "",
      "[[bridges]]", "name = \"runner_to_tally\"", "protocol = \"queue\"", "from = \"runner\"", "to = \"tally\"", "",
      "[[bridges.links]]", "from = \"{settings.tally_url}\"", ""].join("\n"),
  });
  const runs = [["survey"], ["survey", "--view"], ["survey", "--section", "entry-points"], ["survey", "--view", "access"], ["survey", "--view", "flow", "runner/cli.py:21"],
    ["survey", "--view", "flow", "runner/cli.py:23"], ["survey", "--view", "flow", "runner/tally.py::count"], ["survey", "--view", "impact", "runner/cli.py::cmd_report"],
    ["context", "runner/cli.py::cmd_sync"], ["context", "runner/cli.py::cmd_report"], ["context", "runner/tally.py::count"], ["refs", "runner/cli.py::cmd_report", "--up"],
    ["calls", "runner/cli.py::cmd_sync"], ["survey", "--section", "bridges"]];
  for (const args of runs) {
    const out = runPublic(quiet, ...args);
    assert.equal(out.code, 0, `${args.join(" ")}: ${out.stderr}`);
    withinWidth(out.raw, args.join(" "));
    assert.deepEqual(webLines(out.raw).filter((line) => !line.includes("path:line:col")), [], args.join(" "));
  }
  const context = runPublic(quiet, "context", "runner/cli.py::cmd_report").stdout;
  assert.match(context, /\nBRIDGED reached by 1 bridge link: sites of other code a declared bridge matches to its entry alone \(never a certain link\)\n {10}report {3}runner\/cli\.py:23\n {12}runner\/cli\.py:9 {2}f"\{settings\.ledger_url\}\/entries" {3}\(from runner, in cmd_sync\)\n {14}by bridge runner_to_runner \(pal-bridges\.toml:14\), entry named report\n/);
  assert.match(runPublic(quiet, "context", "runner/tally.py::count").stdout, /\nBRIDGE {2}1 site calls out to another side, matched by a declared bridge, in its own body or within 4 certain calls\n {10}runner\/tally\.py:7 {2}calls out to settings\.tally_url\n {12}to tally by bridge runner_to_tally \(pal-bridges\.toml:24\): known, not resolved\n {12}‘the counting service’\n/);
  assert.match(runPublic(quiet, "refs", "runner/cli.py::cmd_report", "--up").stdout, /\nBRIDGE LINKS \(1 of 1: the sites a declared bridge matches to its entry alone, apart from the code that calls it\)\n/);
});
