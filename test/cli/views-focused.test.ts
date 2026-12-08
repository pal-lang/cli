import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { commandSpans } from "../../src/cli/render.js";
import { QUESTIONS } from "../../src/cli/help-text.js";
import { unpack } from "../../src/views/html.js";
import { STATES, stateForm, validate, type View } from "../../src/views/model.js";
import { git, repository, write } from "../repository.js";
import { FOCUSED, ORDERS_LINE } from "../focused-fixture.js";
import { checkMermaid } from "../views/mermaid-check.js";
import { run } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// Plan 056 (survey views), 005: the focused views flow, access, impact and coverage, each a builder over the view
// model, read by the text, Mermaid and HTML renderers; and the steps context, decisions and status changed print to them.

function recorded(t: TestContext, files: Record<string, string>): string {
  const root = repository(t, files);
  git(root, "init", "-q");
  assert.equal(run(root, "approve", ".").code, 0);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  return root;
}

function viewOf(root: string, ...args: string[]): View {
  const result = run(root, "survey", "--view", ...args, "--json");
  assert.equal(result.code, 0, `${args.join(" ")}\n${result.stderr}`);
  return (result.json as { view: View }).view;
}

function text(root: string, ...args: string[]): string {
  const result = run(root, "survey", "--view", ...args);
  assert.equal(result.code, 0, `${args.join(" ")}\n${result.stderr}`);
  return result.stdout;
}

function commandsIn(output: string): string[] {
  const found = new Set<string>();
  for (const line of output.split("\n")) {
    const spans = commandSpans(line);
    if (spans.length) found.add(line.slice(spans.at(-1)![0]).trim());
  }
  return [...found];
}

const words = (command: string): string[] => [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);

/** Every command the output prints runs (G27). */
function runsAll(root: string, output: string): void {
  for (const command of commandsIn(output)) {
    const ran = run(root, ...words(command));
    assert.equal(ran.code, 0, `${command}\n${ran.stderr}`);
  }
}

function knownStates(view: View): void {
  const known = new Set(STATES[view.name]);
  for (const node of view.nodes) for (const state of node.states) assert.ok(known.has(stateForm(state)) || known.has(state), `${node.id}: "${state}"`);
  for (const edge of view.edges) for (const state of edge.states) assert.ok(known.has(stateForm(state)) || known.has(state), `${edge.from} -> ${edge.to}: "${state}"`);
}

/** No line of a rendered text past 100 columns. */
function narrow(output: string): void {
  for (const line of output.split("\n")) assert.ok([...line].length <= 100, `${[...line].length}: ${line}`);
}

const ORDERS = `app/routes.py:${ORDERS_LINE}`;

test("flow: the entry, its two guards in the plugin's order, the handler, and the calls in written order with their places", (t) => {
  const root = recorded(t, FOCUSED);
  const view = viewOf(root, "flow", ORDERS);
  assert.deepEqual(validate(view), []);
  knownStates(view);
  const out = run(root, "survey", "--view", "flow", ORDERS).raw;
  narrow(out);
  assert.match(out, /^survey: app\/routes\.py:9 --view flow\n\nVIEW {4}flow: how POST \/orders travels: /);
  assert.match(out, /\nENTRY {3}POST \/orders {3}app\/routes\.py:9\n/);
  assert.match(out, /\nRUNS FIRST 2 guards, in the order the framework plugin lists them\n {2}audit_request {3}app\/gates\.py:10-11\n {4}no intent marked\n {2}require_owner {3}app\/gates\.py:23\n {4}\[admins_only\] /);
  assert.match(out, /\nHANDLER create_order {3}app\/routes\.py:9-11\n/);
  // The handler hands the request to place_order alone: the levels count from there.
  assert.match(out, /\n {2}1 {2}app\/routes\.py:11 -> place_order {3}app\/service\.py:5-12\n {7}\[orders_need_amount\] /);
  assert.match(out, /\n {4}1\.1 {2}app\/service\.py:6 -> check_amount {3}app\/money\.py:1-4\n {11}refuses here, no intent marked: raise ValueError\("an amount is needed"\) at app\/money\.py:3\n/);
  assert.match(out, /\n {4}1\.2 {2}app\/service\.py:10 -> save {3}app\/store\.py:5-6\n {11}1 call below, not followed\n/);
  assert.match(out, /\n {8}create_order hands the request to place_order alone: the levels count from it\.\n/);
  // Calls that leave the project are counted on their routine, not drawn.
  assert.match(out, /also 1 call outside the project \(1 of the language's own names, not listed\)/);
  assert.ok(view.edges.every((edge) => edge.kind !== "calls" || /:\d+$/.test(edge.place ?? "")), "each call has its own path:line");
  assert.ok(view.nodes.find((node) => node.label === "check_amount")!.states.includes("1 refusal, no intent marked"));
  runsAll(root, out);
  // One level deeper: write, under save.
  const deeper = text(root, "flow", ORDERS, "--depth", "2");
  assert.match(deeper, /\n {6}1\.2\.1 {2}app\/store\.py:6 -> write {3}app\/store\.py:1-2\n/);
  assert.equal(run(root, "survey", "--view", "flow", ORDERS, "--depth", "7").code, 2);
  // A routine no entry hands to: it starts the flow, with the entries that reach it.
  const save = text(root, "flow", "app/store.py::save");
  assert.match(save, /\nROUTINE save {3}app\/store\.py:5-6\n/);
  assert.match(save, /\nREACHED from 1 entry, nearest first[^\n]*\n {2}POST \/orders {3}app\/routes\.py:9 {3}3 calls up\n/);
  runsAll(root, save);
  // With no target: what it takes, and a command that runs one here.
  const guide = run(root, "survey", "--view", "flow");
  assert.equal(guide.code, 0, guide.stderr);
  assert.match(guide.stdout, /See \(how POST \/orders travels, 2 intents in reach\): pal-cli survey --view flow \/orders\n/);
  runsAll(root, guide.stdout);
  for (const bad of ["app/routes.py", "app/nowhere.py:3", "app/store.py::nosuch"]) {
    const result = run(root, "survey", "--view", "flow", bad);
    assert.equal(result.code, 2, bad);
    assert.equal((result.rawErr.match(/^\s*(?:List|See|More)(?: \([^)]*\))?: pal-cli /gm) ?? []).length, 1, `one labelled command: ${result.rawErr}`);
  }
});

test("access: families by file and guards, each guard as written with its intents; totals equal survey's entries", (t) => {
  const root = recorded(t, FOCUSED);
  const view = viewOf(root, "access");
  assert.deepEqual(validate(view), []);
  knownStates(view);
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  const out = run(root, "survey", "--view", "access").raw;
  narrow(out);
  const total = Number(/\n {8}(\d+) entries: /.exec(out)![1]);
  assert.equal(total, source.entry_points.length, "the entries are survey's");
  // The guard bound to a call is shown as the call is written; the intent marked over it says whom it lets in.
  assert.match(out, /\n {2}require_owner = require_role\("admin"\) {3}app\/gates\.py:23 · runs first for 1 entry in 1 group\n {4}\[admins_only\] /);
  assert.match(out, /\n {2}audit_request {3}app\/gates\.py:10 · runs first for 2 entries in 2 groups · no intent marked\n/);
  assert.match(out, /\n {2}app\/routes\.py \/orders {3}1 entry {3}runs first: audit_request, require_owner\n {4}first POST \/orders at app\/routes\.py:9\n/);
  assert.match(out, /\n {4}first GET \/orders\/audit at app\/routes\.py:14 · no intent marked in its guards\n/);
  assert.match(out, /\n {2}app\/routes\.py \/health {3}1 entry {3}no guard runs first(?: under an area-wide intent)?\n {4}first GET \/health at app\/routes\.py:19\n/);
  assert.match(out, /\nLIMITS {2}A guard's arguments are as written, a name bound once to a literal with its value\.\n/);
  runsAll(root, out);
  const one = text(root, "access", "app/routes.py");
  assert.match(one, /^survey: app\/routes\.py --view access\n/);
  assert.equal(run(root, "survey", "--view", "access", "app/store.py").code, 2, "no entry there");
});

test("impact: callers up to the entries, the intents marked and reached, the tests; changed starts from the review's open code items", (t) => {
  const root = recorded(t, FOCUSED);
  const place = viewOf(root, "impact", "app/service.py::place_order");
  assert.deepEqual(validate(place), []);
  knownStates(place);
  const out = run(root, "survey", "--view", "impact", "app/service.py::place_order").raw;
  narrow(out);
  assert.match(out, /\nTARGET {2}place_order\n {10}at app\/service\.py:5-12\n {10}\[orders_need_amount\] /);
  assert.match(out, /\n {2}app\/routes\.py:11 {2}create_order\n {4}entry POST \/orders at app\/routes\.py:9 · runs first: audit_request, require_owner\n/);
  assert.match(out, /\nTESTS {3}1 test function calls it directly \(1 tagged as proof\)/);
  runsAll(root, out);
  // A helper two calls below the marked routine reaches its intent, each link on the way yellow with its reason.
  const writeView = viewOf(root, "impact", "app/store.py::write");
  const reached = writeView.edges.find((edge) => edge.kind === "reaches" && edge.to === "intent:orders_need_amount")!;
  assert.deepEqual(reached.states, ["needs review"]);
  assert.match(reached.reason!, /^calls its code: a change here reaches its marked code in 2 calls: save at app\/store\.py:6, then place_order at app\/service\.py:10$/);
  for (const [from, to] of [["symbol:app/store.py::save", "symbol:app/store.py::write"], ["symbol:app/service.py::place_order", "symbol:app/store.py::save"]]) {
    assert.deepEqual(writeView.edges.find((edge) => edge.from === from && edge.to === to && edge.kind === "calls")!.states, ["needs review"], `${from} -> ${to}`);
  }
  assert.match(text(root, "impact", "app/store.py::write"), /\nLIMITS {2}Callers are certain calls in code, 4 calls up; an entry is at most 5 calls away\.\n/);
  // Nothing differs from the record yet; after an edit of write, the review's item is the seed.
  assert.match(text(root, "impact", "changed"), /\nCHANGED none: nothing in the code differs from the PAL record now\n/);
  write(root, { "app/store.py": FOCUSED["app/store.py"]!.replace("    return row\n", "    return dict(row)\n") });
  const changed = viewOf(root, "impact", "changed");
  assert.deepEqual(validate(changed), []);
  knownStates(changed);
  assert.ok(changed.nodes.find((node) => node.id === "symbol:app/store.py::write")!.states.includes("code changed"));
  const changedText = run(root, "survey", "--view", "impact", "changed").raw;
  assert.match(changedText, /\nCHANGED 1 definition the review's open items are about\n {2}write {3}app\/store\.py:1-2 · 1 open item\n/);
  assert.match(changedText, /\n {2}\[orders_need_amount\] [^\n]*needs review\n {4}“An order needs a positive amount; only then is it saved\.”\n {4}Code evidence changed \(the review's item on \[orders_need_amount\]\)\n/);
  runsAll(root, changedText);
  // status changed names the view where it has something to show, and the step runs.
  const status = run(root, "status", "changed").stdout;
  assert.match(status, /\n {2}See \(what the change reaches\): pal-cli survey --view impact changed\n/);
});

test("coverage: by part and folder, totals equal bare survey's; no diagram, said in the one error form", (t) => {
  const root = recorded(t, FOCUSED);
  const view = viewOf(root, "coverage");
  assert.deepEqual(validate(view), []);
  knownStates(view);
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  const files = source.files as Json[];
  const out = run(root, "survey", "--view", "coverage").raw;
  narrow(out);
  const pal = files.filter((file) => file.pal && !file.bootstrap).length;
  assert.match(out, new RegExp(`\\n {8}PAL maps ${pal} of ${files.length} code files`));
  const parts = view.nodes.filter((node) => node.kind === "part");
  const folders = view.nodes.filter((node) => node.kind === "folder");
  for (const key of ["files", "palFiles", "raises", "governed", "entries"]) {
    const sum = (nodes: typeof parts) => nodes.reduce((total, node) => total + (node.facts[key] ?? 0), 0);
    assert.equal(sum(parts), sum(folders), `${key}: the parts and the folders add up to the same`);
  }
  assert.equal(parts.reduce((total, node) => total + node.facts.files!, 0), files.length);
  assert.equal(parts.reduce((total, node) => total + node.facts.entries!, 0), source.entry_points.length);
  assert.doesNotMatch(out, /--format mermaid/, "no step to a diagram it does not have");
  runsAll(root, out);
  const mermaid = run(root, "survey", "--view", "coverage", "--format", "mermaid");
  assert.equal(mermaid.code, 2);
  assert.equal(mermaid.rawErr, "error: the coverage view has no diagram: its facts are counts by part and by folder, which its text\n  tables show.\n  See (as text): pal-cli survey --view coverage\n");
});

test("the focused views are the same for the same input in every format; Mermaid parses; the HTML page holds the model", (t) => {
  const root = recorded(t, FOCUSED);
  const forms = [["flow", ORDERS], ["flow", "app/store.py::save"], ["access"], ["impact", "app/service.py::place_order"], ["impact", "app/store.py::write", "--tests"], ["impact", "changed"], ["coverage"]];
  for (const args of forms) {
    for (const format of [[], ["--format", "mermaid"], ["--format", "html"], ["--json"]]) {
      if (args[0] === "coverage" && format[1] === "mermaid") continue;
      const [first, second] = [run(root, "survey", "--view", ...args, ...format), run(root, "survey", "--view", ...args, ...format)];
      assert.equal(first.code, 0, `${args.join(" ")} ${format.join(" ")}\n${first.stderr}`);
      assert.equal(first.raw, second.raw, `${args.join(" ")} ${format.join(" ")}`);
    }
    if (args[0] !== "coverage") {
      const mermaid = run(root, "survey", "--view", ...args, "--format", "mermaid").raw;
      assert.deepEqual(checkMermaid(mermaid).problems, [], `${args.join(" ")}\n${mermaid}`);
      assert.match(mermaid, new RegExp(`^%% pal-view/1 ${args[0]}: `));
      for (const label of [...mermaid.matchAll(/\["([^"]*)"\]/g)].map((match) => match[1]!)) {
        for (const line of label.replace(/#quot;/g, "\"").split("<br/>")) assert.ok([...line].length <= 60, `${[...line].length}: ${line}`);
      }
    }
    const html = run(root, "survey", "--view", ...args, "--format", "html").raw;
    const open = '<script id="pal-view-data" type="application/json">';
    const json = JSON.parse(html.slice(html.indexOf(open) + open.length, html.indexOf("</script>", html.indexOf(open))));
    const [level] = unpack(json.table, json.levels) as View[];
    assert.deepEqual(validate(level!), [], args.join(" "));
    assert.deepEqual(level, JSON.parse(JSON.stringify(viewOf(root, ...args))), `${args.join(" ")}: the page holds the model`);
  }
  // A flow's diagram reads as the request does: what runs first, the handler, then each call with its place.
  const flow = run(root, "survey", "--view", "flow", ORDERS, "--format", "mermaid").raw;
  assert.match(flow, /\n {2}n_entry_app_routes_py_9_1 -->\|"runs first"\| n_symbol_app_gates_py_audit_request\n/);
  assert.match(flow, /-->\|"app\/routes\.py:11"\| n_symbol_app_service_py_place_order\n/);
});

test("context, decisions and status changed point at a view only where it has something to show, and each step runs", (t) => {
  const root = recorded(t, FOCUSED);
  const context = run(root, "context", "app/store.py::save").stdout;
  assert.match(context, /\n {8}See \(how the request travels\): pal-cli survey --view flow app\/routes\.py:9\n/);
  assert.doesNotMatch(run(root, "context", "app/store.py::write").stdout.replace(/See \(how the request travels\)[^\n]*app\/routes\.py:9/, ""), /See \(how the request travels\): pal-cli survey --view flow app\/(?!routes)/);
  const decisions = run(root, "decisions", "!orders_need_amount").stdout;
  assert.match(decisions, /\n {2}See \(what changing it would reopen\): pal-cli survey --view intents '!orders_need_amount'\n/);
  // Each view step as printed (decisions' other steps run the project's tests, which this fixture has no runner for).
  for (const output of [context, decisions]) runsAll(root, commandsIn(output).filter((command) => command.includes("--view")).join("\n"));
  // Nothing differs from the record: status changed names no impact step.
  assert.doesNotMatch(run(root, "status", "changed").stdout, /--view impact changed/);
});

test("the views are listed, in bare survey and in the question table; docs views names each", (t) => {
  const root = repository(t, FOCUSED);
  const list = run(root, "survey", "--view");
  assert.equal(list.code, 0);
  assert.deepEqual((run(root, "survey", "--view", "--json").json as Json).views.map((one: Json) => one.name), ["codebase", "intents", "storyboard", "flow", "journey", "access", "impact", "coverage", "health"]);
  runsAll(root, list.stdout);
  assert.match(run(root, "survey", "--view", "nope").stderr, /^error: no view named 'nope'\. The views: codebase, intents, storyboard, flow, journey, access, impact, coverage, health\.\s/);
  assert.ok(QUESTIONS.some(([question, command]) => question === "How does one request travel?" && command === "pal-cli survey --view flow <route path>"));
  const docs = run(root, "docs", "views").stdout;
  for (const name of ["flow", "access", "impact", "coverage", "health"]) assert.match(docs, new RegExp(`pal-cli survey --view ${name}`));
  // A view writes nothing in the project: every file but PAL's cache is the same after each.
  const files = () => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        // The command log (.pal/log) records every run: it is not what a view writes.
        if (name === ".git" || [join(".pal", "cache"), join(".pal", "log")].includes(relative(root, path))) continue;
        if (statSync(path).isDirectory()) walk(path); else out.push(`${relative(root, path)} ${readFileSync(path, "base64")}`);
      }
    };
    walk(root);
    return out.sort().join("\n");
  };
  const before = files();
  for (const args of [["flow", ORDERS], ["access"], ["impact", "changed"], ["coverage"]]) assert.equal(run(root, "survey", "--view", ...args).code, 0);
  assert.equal(files(), before);
});

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

test("health: its counts are what verify, status and decisions print; one next step; no diagram or page", (t) => {
  // Not approved: the intents are proposed, so the human has items and the counts are not all zero.
  const root = repository(t, FOCUSED);
  git(root, "init", "-q");
  const out = text(root, "health");
  narrow(run(root, "survey", "--view", "health").raw);
  const order = ["\nMAPPED ", "\nINTENTS ", "\nPROOFS ", "\nOPEN ", "\nPROBLEMS ", "\nNext step\n"].map((heading) => out.indexOf(heading));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1]!)), `${order}\n${out}`);
  assert.equal(out.match(/^ {2}Next \(/gm)?.length, 1, "exactly one next step");
  assert.match(out, /\n {2}How \(the order the next step is chosen by\): pal-cli docs views\n/);
  assert.match(out, /unmapped code is normal/);
  const view = viewOf(root, "health");
  assert.deepEqual(validate(view), []);
  const facts = view.health!;
  // verify's Proof line and its mapped line, decisions' counts line, and status's open items: the same numbers.
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, new RegExp(`Proof: ${count(facts.proofs.intents, "intent")} in scope: ${facts.proofs.withCase} with a proof case \\(${count(facts.proofs.tests, "proof test")}\\), ${facts.proofs.without.length} with no proof case`), verify);
  assert.match(verify, new RegExp(`PAL maps ${facts.mapped.mapped} of ${count(facts.mapped.code, "code file")}`));
  const decisions = run(root, "decisions").stdout;
  assert.match(decisions, new RegExp(`\\n {2}${count(facts.intents.total, "intent")} in ${count(facts.intents.files, "file")}(?: \\([^)]*\\))?: ${facts.intents.proposed} proposed, ${facts.proofs.without.length} with no proof case`), decisions);
  assert.ok(facts.open.human > 0, "the fixture's intents wait for the human");
  const status = run(root, "status").stdout;
  assert.match(status, new RegExp(`\\n {2}For the human: ${count(facts.open.human, "item")} on intent`), status);
  if (facts.open.yours) assert.match(status, new RegExp(`${count(facts.open.yours, "open item")} of yours`));
  else assert.match(status, /\n {2}For you: nothing\n/);
  assert.match(out, new RegExp(`\\nOPEN {6}${facts.open.human} for the human; ${facts.open.yours} for you`));
  // The next step is the first of the order that applies: no map problem, so your items or the human's.
  assert.equal(facts.problems.map.length, 0);
  assert.match(out, facts.open.yours || facts.open.steps ? /Next \(items for you: / : /Next \(items for the human: [^\n]*\): pal-cli review \.\n/);
  runsAll(root, out);
  // A scope: verify's Proof line for that file.
  const scoped = viewOf(root, "health", "app/service.py").health!;
  const scopedVerify = run(root, "verify", "app/service.py").stdout;
  assert.match(scopedVerify, new RegExp(`Proof: ${count(scoped.proofs.intents, "intent")} in scope: ${scoped.proofs.withCase} with a proof case \\(${count(scoped.proofs.tests, "proof test")}\\), ${scoped.proofs.without.length} with no proof case, ${scoped.proofs.served} served by others`), scopedVerify);
  assert.match(scopedVerify, new RegExp(`Open items in app/service\\.py: ${scoped.open.human} for the human`));
  assert.ok(scoped.intents.total < facts.intents.total, "a scope counts its own intents");
  for (const format of ["mermaid", "html"]) {
    const refused = run(root, "survey", "--view", "health", "--format", format);
    assert.equal(refused.code, 2);
    assert.match(refused.rawErr, new RegExp(`^error: the health view has no ${format === "mermaid" ? "diagram" : "page"}: its facts are counts, which its text shows \\(--json: its\\s+model\\)\\.\\n {2}See \\(as text\\): pal-cli survey --view health\\n$`));
  }
});

test("health: the next step follows NEXT_ORDER, the first that applies", async () => {
  const { healthNext, NEXT_ORDER } = await import("../../src/views/health.js");
  const facts = {
    mapped: { mapped: 1, code: 2, sources: [] }, intents: { total: 1, files: 1, agreed: 1, proposed: 0, casesOnly: 0, changed: 0, unmarked: 0 },
    proofs: { intents: 1, withCase: 0, untagged: 0, served: 0, without: ["a"], tests: 0 },
    open: { human: 1, yours: 1, steps: 0 },
    problems: { map: [{ code: "E204", count: 1 }], elsewhere: [], glossary: { errors: 0, warnings: 0 }, bridges: { file: true, problems: 1, faults: 0, undeclared: 0 } },
    refusals: { unmapped: 2, all: 3 },
  };
  const seen: string[] = [];
  const step = () => healthNext(facts, null);
  seen.push(step().what); facts.problems.map = [];
  seen.push(step().what); facts.open.yours = 0;
  seen.push(step().what); facts.open.human = 0;
  seen.push(step().what); facts.problems.bridges.problems = 0;
  seen.push(step().what); facts.refusals.unmapped = 0;
  seen.push(step().what);
  assert.deepEqual(seen.map((what) => NEXT_ORDER.find((name) => what.startsWith(name))), [...NEXT_ORDER]);
  assert.equal(healthNext(facts, "app/x.py").command, "pal-cli status app/x.py");
});
