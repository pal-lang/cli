import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { repository, toml } from "../repository.js";
import { BRIDGE_PROJECT, BRIDGES_TOML, RUNNER_CLI, RUNNER_SOURCE } from "../bridge-fixture.js";
import { runPublic } from "./run.js";
import { WIDTH } from "../../src/cli/render.js";

// The bridges lens: what pal-bridges.toml declares, as written, on a workspace of three sources and two sides outside it.

/** A command as typed, with an environment of its own for PAL_BRIDGES; the test runner's own context left out. */
function run(root: string, args: string[], env: Record<string, string | undefined> = {}) {
  const saved = Object.fromEntries(["NODE_TEST_CONTEXT", ...Object.keys(env)].map((key) => [key, process.env[key]]));
  delete process.env["NODE_TEST_CONTEXT"];
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  try { return runPublic(root, ...args); }
  finally { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}

/** The words of the web the lens never says of its own (section 2's list), as whole words. */
const WEB = /\b(urls?|routes?|routed|paths?|requests?|pages?|routers?|forms?|redirects?|journeys?|https?)\b/i;

const LENS = ["survey", "--section", "bridges"];

const EXPECTED = `survey: the whole workspace --section bridges

BRIDGES  5 declared in pal-bridges.toml: 3 to sources of this setup, 2 to sides outside it
  a bridge is the project's own declaration of a link from one of its sources to another side;
  PAL reads it and guesses none. Each link: where it is declared, the address as the calling
  side writes it, its far end, then each site that writes it and what the site reaches.
  Sites matched: 7; 5 resolved to one entry, 2 to sides outside this setup. Problems: none.

  desk_to_ledger  pal-bridges.toml:13
    sides     desk to ledger (in this setup)
    protocol  http
    about     \u2018the desk reads and posts entries\u2019
    links     3
      pal-bridges.toml:20  {settings.ledger_url}/entries/{entry_id}
                           to the address /v1/entries/{entry_id}
                           matches 1 site:
                           desk/main.py:18  http GET f"{settings.ledger_url}/entries/{entry_id}"
                             reaches GET /v1/entries/{entry_id} at ledger/main.py:11
      pal-bridges.toml:24  {settings.ledger_url}/entries
                           to the entry named create_entry
                           matches 1 site:
                           desk/main.py:24  http POST f"{settings.ledger_url}/entries"
                             reaches POST /v1/entries at ledger/main.py:16
      pal-bridges.toml:28  {ledger_url}/entries
                           to the address /v1/entries
                           only for the sites in desk/pages
                           matches 1 site:
                           desk/pages/board.html:5  fetch GET {{ ledger_url }}/entries
                             reaches GET /v1/entries at ledger/main.py:6

  desk_to_runner  pal-bridges.toml:33
    sides     desk to runner (in this setup)
    protocol  http
    about     \u2018the desk starts the runner's sync\u2019
    links     1
      pal-bridges.toml:40  {settings.runner_url}/commands/sync
                           to the entry named sync
                           matches 1 site:
                           desk/main.py:30  http POST f"{settings.runner_url}/commands/sync"
                             reaches the command sync at runner/cli.py:21

  runner_to_ledger  pal-bridges.toml:44
    sides     runner to ledger (in this setup)
    protocol  http
    links     1
      pal-bridges.toml:50  {settings.ledger_url}/entries
                           to the address /v1/entries
                           matches 1 site:
                           runner/cli.py:9  f"{settings.ledger_url}/entries"
                             reaches GET /v1/entries at ledger/main.py:6

  desk_to_payments  pal-bridges.toml:54
    sides     desk to payments (known, not resolved)
    protocol  http
    about     \u2018charges a card\u2019
    links     1
      pal-bridges.toml:61  {settings.payments_url}
                           to payments as a whole: no far address or entry declared
                           matches 1 site:
                           desk/main.py:36  http POST settings.payments_url
                             to payments (known, not resolved)

  desk_to_mailer  pal-bridges.toml:64
    sides     desk to mailer (through the hub, not resolved by this version)
    protocol  http
    links     1
      pal-bridges.toml:70  {settings.mailer_url}
                           to mailer as a whole: no far address or entry declared
                           matches 1 site:
                           desk/main.py:42  http POST settings.mailer_url
                             to mailer (through the hub, not resolved by this version)

SIDES  2 declared outside this setup
  payments  pal-bridges.toml:3  known, not resolved: \u2018the payment provider\u2019
  mailer    pal-bridges.toml:8  through the hub, not resolved by this version: \u2018the team's mail
                                service\u2019

UNDECLARED  none: every site built at run time is matched by a link

NEXT  How (what a bridge is and how to write one): pal-cli docs bridges
      Open (back to the overview): pal-cli survey
`;

/** Every line of the output within the width, as printed. */
function withinWidth(raw: string): void {
  const long = raw.split("\n").filter((line) => line.length > WIDTH);
  assert.deepEqual(long, [], "G27: rows of at most 100 columns");
}

test("the lens on the fixture: every bridge, its sides and the far side's state, every link as declared, every side, each at its line", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": BRIDGES_TOML });
  const lens = run(root, LENS);
  assert.equal(lens.code, 0, lens.stderr);
  assert.equal(lens.raw, EXPECTED);
  withinWidth(lens.raw);
  // Each place is the line of what it names: a bridge's or a side's table (its name under it), a link's table (its from).
  const file = readFileSync(join(root, "pal-bridges.toml"), "utf8").split("\n");
  const places = [...lens.raw.matchAll(/pal-bridges\.toml:(\d+) {2}(\S+)/g)].map(([, line, what]) => [Number(line), what!] as const);
  for (const [line, what] of places) {
    const header = file[line - 1]!;
    if (header === "[[bridges.links]]") assert.equal(file[line], `from = "${what}"`, `link at ${line}`);
    else if (header === "[[sides]]") assert.equal(file[line], `name = "${/^\s*(\S+)\s+pal-bridges/.exec(lens.raw.split("\n").find((one) => one.includes(`pal-bridges.toml:${line} `))!)![1]}"`);
    else assert.fail(`pal-bridges.toml:${line} is ${header}`);
  }
  for (const [name, line] of [...lens.raw.matchAll(/^ {2}(\w+) {2}pal-bridges\.toml:(\d+)$/gm)].map(([, one, at]) => [one!, Number(at)] as const)) {
    assert.equal(file[line - 1], "[[bridges]]", name);
    assert.equal(file[line], `name = "${name}"`);
  }
  assert.equal(places.length + [...lens.raw.matchAll(/^ {2}\w+ {2}pal-bridges\.toml:\d+$/gm)].length, 7 + 2 + 5);
});

test("the lens's JSON: the same facts, each link's patterns parsed; the far side's state in the same words", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": BRIDGES_TOML });
  const json = run(root, [...LENS, "--json"]);
  assert.equal(json.code, 0, json.stderr);
  const bridges = (json.json as { bridges: Record<string, any> }).bridges;
  assert.equal(bridges["file"], "pal-bridges.toml");
  assert.equal(bridges["found"], true);
  assert.deepEqual(bridges["faults"], []);
  assert.deepEqual(bridges["bridges"].map((one: any) => [one.name, one.line, one.from, one.to, one.reach, one.state, one.links.length]), [
    ["desk_to_ledger", 13, "desk", "ledger", "setup", "in this setup", 3],
    ["desk_to_runner", 33, "desk", "runner", "setup", "in this setup", 1],
    ["runner_to_ledger", 44, "runner", "ledger", "setup", "in this setup", 1],
    ["desk_to_payments", 54, "desk", "payments", "none", "known, not resolved", 1],
    ["desk_to_mailer", 64, "desk", "mailer", "hub", "through the hub, not resolved by this version", 1],
  ]);
  assert.deepEqual(bridges["bridges"][0].links[0], {
    line: 20, from: "{settings.ledger_url}/entries/{entry_id}", to: "/v1/entries/{entry_id}", to_name: null, within: [],
    from_pattern: { base: "settings.ledger_url", segments: [{ kind: "text", text: "entries" }, { kind: "one", name: "entry_id" }] },
    to_pattern: { base: null, segments: [{ kind: "text", text: "v1" }, { kind: "text", text: "entries" }, { kind: "one", name: "entry_id" }] },
    // What it matched: the site as written, and the entry it reaches on the far source.
    sites: [{ site: { source: "desk", file: "desk/main.py", line: 18, kind: "http", method: "GET", path: "f\"{settings.ledger_url}/entries/{entry_id}\"", in: "show_entry" },
      state: "resolved", address: "/v1/entries/{entry_id}", entries: [{ source: "ledger", kind: "route", label: "GET /v1/entries/{entry_id}", file: "ledger/main.py", line: 11 }] }],
  });
  assert.deepEqual(bridges["totals"], { resolved: 5, outside: 2, problems: 0 });
  assert.deepEqual([bridges["twice"], bridges["undeclared"]], [[], []]);
  assert.deepEqual(bridges["sides"].map((one: any) => [one.name, one.line, one.reach, one.state]), [
    ["payments", 3, "none", "known, not resolved"], ["mailer", 8, "hub", "through the hub, not resolved by this version"],
  ]);
});

test("without the file: one line that says so and the command that explains bridges, which runs; no BRIDGES line in the overview", (t) => {
  const root = repository(t, BRIDGE_PROJECT);
  const lens = run(root, LENS);
  assert.equal(lens.code, 0, lens.stderr);
  assert.equal(lens.raw, [
    "survey: the whole workspace --section bridges", "",
    "BRIDGES  none: no pal-bridges.toml at the project root",
    "  a bridge is the project's own declaration of a link from one of its sources to another side;",
    "  PAL reads it and guesses none", "",
    // What a first bridge could name: the sites built at run time, by the value each starts with.
    "UNDECLARED  6 sites built at run time (none is declared), by the value each starts with as written",
    "  desk: 6 sites",
    "    2 sites start with settings.ledger_url: first at desk/main.py:18",
    "    1 site starts with ledger_url: at desk/pages/board.html:5",
    "    1 site starts with settings.mailer_url: at desk/main.py:42",
    "    1 site starts with settings.payments_url: at desk/main.py:36",
    "    1 site starts with settings.runner_url: at desk/main.py:30", "",
    "NEXT  How (what a bridge is and how to write one): pal-cli docs bridges",
    "      Open (back to the overview): pal-cli survey", "",
  ].join("\n"));
  const json = (run(root, [...LENS, "--json"]).json as { bridges: Record<string, unknown> }).bridges;
  assert.deepEqual({ ...json, undeclared: (json["undeclared"] as unknown[]).length }, { file: "pal-bridges.toml", found: false, faults: [], bridges: [], sides: [], undeclared: 5 });
  const docs = run(root, ["docs", "bridges"]);
  assert.equal(docs.code, 0, docs.stderr);
  assert.match(docs.stdout, /^# bridges: /);
  const overview = run(root, ["survey"]);
  assert.doesNotMatch(overview.raw, /BRIDGES|--section bridges/);
  assert.equal((overview.json as unknown), undefined);
  assert.equal("bridges" in (run(root, ["survey", "--json"]).json as Record<string, unknown>), false);
  // A path is no scope for this lens: the whole workspace has one file.
  const scoped = run(root, [...LENS, "desk"]);
  assert.equal(scoped.code, 2);
  assert.match(scoped.stderr, /--section bridges: the bridges lens reads the whole workspace's bridges file; give it no path/);
});

test("with the file, the overview says one BRIDGES line and the lens's command, after the sources; its JSON the counts", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": BRIDGES_TOML });
  const overview = run(root, ["survey"]);
  assert.equal(overview.code, 0, overview.stderr);
  assert.match(overview.raw, /\n\nBRIDGES {2}5 declared: 5 sites resolved, 2 sites to sides outside this setup, no problems\n {2}See \(each bridge, its links and the sites they match\): pal-cli survey --section bridges\n\nNEXT /);
  assert.deepEqual((run(root, ["survey", "--json"]).json as Record<string, unknown>)["bridges"],
    { file: "pal-bridges.toml", declared: 5, to_sides: 2, faults: 0, sites_resolved: 5, sites_outside: 2, problems: 0 });
  // A part, a file or a lens of a source prints no BRIDGES line.
  for (const args of [["survey", "desk/main.py"], ["survey", "--section", "entry-points"]]) assert.doesNotMatch(run(root, args).raw, /^BRIDGES/m, args.join(" "));
});

test("PAL_BRIDGES names another file, read instead and said in the title; one that does not exist is said so", (t) => {
  const root = repository(t, BRIDGE_PROJECT);
  const outside = mkdtempSync(join(tmpdir(), "pal-bridges-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const file = join(outside, "trial.toml");
  writeFileSync(file, BRIDGES_TOML.replace("name = \"desk_to_mailer\"", "name = \"desk_to_mail\""));
  const lens = run(root, LENS, { PAL_BRIDGES: file });
  assert.equal(lens.code, 0, lens.stderr);
  assert.equal(lens.raw.split("\n")[0], "survey: the whole workspace --section bridges (the file PAL_BRIDGES names)");
  assert.equal(lens.stdout.split("\n")[2], `BRIDGES  5 declared in ${file}: 3 to sources of this setup, 2 to sides outside it`);
  // Named whole once, in the heading; each row places a declaration by the file's base name.
  assert.match(lens.raw, /\n {2}desk_to_mail {2}trial\.toml:64\n/);
  assert.match(run(root, ["survey"], { PAL_BRIDGES: file }).stdout, new RegExp(`BRIDGES {2}5 declared: 5 sites resolved, 2 sites to sides outside this setup, no problems; read from ${file.replaceAll(/[./\\-]/g, "\\$&")} \\(PAL_BRIDGES\\)`));
  // Inside the repository, the file is named by its repository path; relative to the current folder.
  writeFileSync(join(root, "trial-bridges.toml"), BRIDGES_TOML);
  assert.match(run(root, LENS, { PAL_BRIDGES: "trial-bridges.toml" }).raw, /^survey: the whole workspace --section bridges \(the file PAL_BRIDGES names\)\n\nBRIDGES {2}5 declared in trial-bridges\.toml:/);
  const missing = run(root, LENS, { PAL_BRIDGES: join(outside, "none.toml") });
  assert.equal(missing.code, 0);
  assert.match(missing.stdout, new RegExp(`BRIDGES {2}none: PAL_BRIDGES names ${join(outside, "none.toml").replaceAll(/[./\\-]/g, "\\$&")}, and there is no such file\n`));
});

test("a faulty file: FAULTS first, each with its line; the other bridges read; no exit code and no other command's output changes", (t) => {
  const faulty = BRIDGES_TOML
    .replace("from = \"runner\"\nto = \"ledger\"", "from = \"runner\"\nto = \"archive\"")
    .replace("to = \"/v1/entries/{entry_id}\"", "to = \"/v1/entries/{id}\"");
  const root = repository(t, BRIDGE_PROJECT);
  const before = Object.fromEntries([["survey", "--section", "entry-points"], ["survey", "--section", "templates"], ["context", "desk/main.py::show_entry"], ["status"]]
    .map((args) => [args.join(" "), run(root, args)] as const));
  writeFileSync(join(root, "pal-bridges.toml"), faulty);
  const lens = run(root, LENS);
  assert.equal(lens.code, 0, lens.stderr);
  withinWidth(lens.raw);
  assert.match(lens.raw, /^survey: the whole workspace --section bridges\n\nFAULTS {2}2 in pal-bridges\.toml; a bridge with a fault is listed as written, its links not resolved\n/);
  assert.match(lens.stdout, /\n {2}pal-bridges\.toml:22 {2}`to` of link 1 of bridge `desk_to_ledger`: `to = "\/v1\/entries\/\{id\}"` uses `\{id\}`, which `from` does not carry\.\n/);
  assert.match(lens.stdout, /\n {2}pal-bridges\.toml:48 {2}`to = "archive"` of bridge `runner_to_ledger` names neither a source \(`desk`, `ledger`, `runner`\) nor a side \(`payments`, `mailer`\)\.\n/);
  assert.match(lens.raw, /\n {2}desk_to_ledger {2}pal-bridges\.toml:13 {2}has a fault \(see FAULTS\): listed as written\n/);
  assert.match(lens.raw, /\n {4}sides {5}runner to archive \(neither a source nor a side: see FAULTS\)\n/);
  assert.match(lens.raw, /\n {2}desk_to_runner {2}pal-bridges\.toml:33\n {4}sides {5}desk to runner \(in this setup\)\n/);
  assert.equal(run(root, [...LENS, "--json"]).code, 0);
  const overview = run(root, ["survey"]);
  assert.equal(overview.code, 0);
  assert.match(overview.stdout, /\nBRIDGES {2}5 declared: 1 site resolved, 2 sites to sides outside this setup, no problems; 2 faults in pal-bridges\.toml\n/);
  for (const [args, earlier] of Object.entries(before)) {
    const now = run(root, args.split(" "));
    assert.equal(now.code, earlier.code, args);
    assert.equal(now.raw, earlier.raw, args);
  }
  // Not even valid TOML: one fault, the command still runs.
  writeFileSync(join(root, "pal-bridges.toml"), "schema = 1\n[[bridges]\n");
  const broken = run(root, LENS);
  assert.equal(broken.code, 0);
  assert.match(broken.stdout, /\nFAULTS {2}1 in pal-bridges\.toml; .*\n {2}pal-bridges\.toml:2 {2}Not valid TOML: .*; nothing in the file is read\.\n\nBRIDGES {2}none declared in pal-bridges\.toml\n/);
  assert.equal(run(root, ["status"]).code, before["status"]!.code);
});

test("no web word: a bridge between a source that serves nothing and a made-up side, protocol queue, is said in the lens's words alone", (t) => {
  const root = repository(t, {
    "pal.toml": toml(RUNNER_SOURCE), "pal/runner/": "", "runner/__init__.py": "", "runner/cli.py": RUNNER_CLI,
    "runner/settings.py": "class Settings:\n    ledger_url = \"x\"\n\n\nsettings = Settings()\n",
    "pal-bridges.toml": [
      "schema = 1", "", "[[sides]]", "name = \"tally\"", "about = \"the counting service\"", "reach = \"none\"", "",
      "[[bridges]]", "name = \"runner_to_tally\"", "protocol = \"queue\"", "from = \"runner\"", "to = \"tally\"", "about = \"each sync is counted\"", "",
      "[[bridges.links]]", "from = \"{settings.tally_base}/jobs/{job_id}\"", "to = \"/jobs/{job_id}\"", "within = [\"runner/cli.py\"]", "",
      "[[bridges.links]]", "from = \"{settings.tally_whole}\"", "",
    ].join("\n"),
  });
  const lens = run(root, LENS);
  assert.equal(lens.code, 0, lens.stderr);
  assert.match(lens.raw, /protocol {2}queue\n/);
  const said = lens.raw.split("\n").filter((line) => WEB.test(line));
  assert.deepEqual(said, []);
  // The same with no file, and the overview's line with one.
  assert.deepEqual(run(root, ["survey"]).raw.split("\n").filter((line) => line.startsWith("BRIDGES") && WEB.test(line)), []);
});

test("protocol is printed, never interpreted: another word gives the same output but for that word", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": BRIDGES_TOML });
  const http = run(root, LENS);
  writeFileSync(join(root, "pal-bridges.toml"), BRIDGES_TOML.replaceAll("protocol = \"http\"", "protocol = \"anything\""));
  const anything = run(root, LENS);
  assert.equal(anything.raw, http.raw.replaceAll("protocol  http", "protocol  anything"));
  assert.notEqual(anything.raw, http.raw);
});

test("--help and the lens list name the bridges lens", (t) => {
  const root = repository(t, BRIDGE_PROJECT);
  assert.match(run(root, ["survey", "--help"]).stdout, /adoption;\s+or\s+bridges,\s+what\s+the\s+workspace's\s+pal-bridges\.toml\s+declares/);
  assert.match(run(root, ["survey", "--section", "bridge"]).stderr, /modules, adoption, bridges\. Did you mean bridges\?/);
});

test("the bridge's own modules read no entry's http part (matching is core's, called, never copied)", () => {
  const src = fileURLToPath(new URL("../../../src/", import.meta.url));
  for (const file of ["engine/bridges.ts", "engine/bridge-pattern.ts", "cli/bridges.ts"]) {
    assert.doesNotMatch(readFileSync(join(src, file), "utf8"), /\.http\??\./, file);
  }
  assert.ok(readdirSync(join(src, "engine")).includes("bridge-pattern.ts"));
});
