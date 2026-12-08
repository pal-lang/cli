import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { commandSpans } from "../../src/cli/render.js";
import { QUESTIONS } from "../../src/cli/help-text.js";
import { STATES, stateForm, validate, type View } from "../../src/views/model.js";
import { git, repository, write } from "../repository.js";
import { ADDED_CASE, viewsFixture, WITNESS } from "../views-fixture.js";
import { CYCLE_FILES } from "../cycle-fixture.js";
import { checkMermaid } from "../views/mermaid-check.js";
import { run } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");

// Plan 056 (survey views), 003: the view model pal-view/1, `survey --view codebase` and `survey --view intents`.

/** A fixture with its intents agreed and recorded, and the baselines status records. */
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

/** Each `pal-cli …` command printed in a text, whole, once: a command is the last thing on its line. */
function commandsIn(output: string): string[] {
  const found = new Set<string>();
  for (const line of output.split("\n")) {
    const spans = commandSpans(line);
    if (spans.length) found.add(line.slice(spans.at(-1)![0]).trim());
  }
  return [...found];
}

/** A printed command's words, as a shell reads its single quotes. */
function words(command: string): string[] {
  return [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);
}

/** Every command the text prints runs (G27). */
function runsAll(root: string, output: string): void {
  for (const command of commandsIn(output)) {
    const ran = run(root, ...words(command));
    assert.equal(ran.code, 0, `${command}\n${ran.stderr}`);
  }
}

/** Every state a view carries is a phrase of its fixed list. */
function knownStates(view: View): void {
  const known = new Set(STATES[view.name]);
  for (const node of view.nodes) for (const state of node.states) assert.ok(known.has(stateForm(state)) || known.has(state), `${node.id}: "${state}"`);
  for (const edge of view.edges) for (const state of edge.states) assert.ok(known.has(stateForm(state)) || known.has(state), `${edge.from} -> ${edge.to}: "${state}"`);
}

test("survey --view: the list of views, the one error form, and the formats", (t) => {
  const root = repository(t, viewsFixture());
  const list = run(root, "survey", "--view");
  assert.equal(list.code, 0, list.stderr);
  // A workspace with no framework that serves HTTP and no template engine: no journey, and the flow of a call.
  assert.match(list.stdout, /^survey: --view\n\nVIEWS {2}8 {2}\([^\n]*\)\n {2}codebase {4}[^\n]*\n {4}See: pal-cli survey --view codebase\n {2}intents {5}[^\n]*\n {4}See: pal-cli survey --view intents\n {2}storyboard {2}[^\n]*\n {4}See: pal-cli survey --view storyboard\n {2}flow {8}how a call travels from one entry: [^\n]*\n {4}See: pal-cli survey --view flow\n {2}access /);
  assert.match(list.stdout, /\nNext step\n {2}More \(what each shows\): pal-cli docs views\n$/);
  assert.deepEqual((run(root, "survey", "--view", "--json").json as Json).views.map((one: Json) => [one.name, one.command]),
    [["codebase", "pal-cli survey --view codebase"], ["intents", "pal-cli survey --view intents"], ["storyboard", "pal-cli survey --view storyboard"],
      ["flow", "pal-cli survey --view flow"], ["access", "pal-cli survey --view access"],
      ["impact", "pal-cli survey --view impact changed"], ["coverage", "pal-cli survey --view coverage"],
      ["health", "pal-cli survey --view health"]]);
  // What each takes, for a reader that asks for the target (the editor's Open View); flow and impact need one.
  assert.deepEqual((run(root, "survey", "--view", "--json").json as Json).views.map((one: Json) => [one.name, one.needsTarget, one.takes]),
    [["codebase", false, "a source, a folder, a file, path::name, or a route (/x or 'GET /x': its handler)"], ["intents", false, "a path or '!slug'"],
      ["storyboard", false, "'!slug' (one story, feature or decision) or none (every story)"], ["flow", true, "a route (/x or 'GET /x'), an entry's line as path:line, or a routine as path::name"],
      ["access", false, "a folder, a file, or a route path (/x, 'GET /x', or /admin for every path under it)"],
      ["impact", true, "a symbol as path::name or path:line, a route (/x or 'GET /x': its handler), or changed"], ["coverage", false, "a folder, a file, or a route path (the file declaring the entries at or under it)"],
      ["health", false, "a folder, a file or '!slug' (the counts of that scope; the code files mapped are the whole workspace's)"]]);
  const unknown = run(root, "survey", "--view", "nope");
  assert.equal(unknown.code, 2);
  assert.equal(unknown.rawErr, "error: no view named 'nope'. The views: codebase, intents, storyboard, flow, journey, access,\n  impact, coverage, health.\n  More (what each shows): pal-cli docs views\n");
  assert.equal(run(root, "survey", "--format", "mermaid").code, 2, "--format is a view's");
  assert.match(run(root, "survey", "--view", "codebase", "--format", "svg").stderr, /^error: --format: one of text, mermaid, html\.\n/);
  assert.equal(run(root, "survey", "--out", "x.html").code, 2, "--out is a view's");
  assert.equal(run(root, "survey", "--view", "intents", "--part", "core").code, 2);
  assert.equal(run(root, "survey", "--view", "codebase", "--section", "hubs").code, 2);
  assert.equal(run(root, "survey", "--view", "codebase", "app/nowhere").code, 2);
  assert.match(run(root, "docs", "views").stdout, /^# views: /);
  for (const command of ["pal-cli survey --view codebase", "pal-cli survey --view intents"]) assert.ok(QUESTIONS.some(([, one]) => one === command), command);
});

test("bare survey ends with VIEWS, each view with its whole command; a part or a file does not", (t) => {
  const root = repository(t, viewsFixture());
  const map = run(root, "survey").stdout;
  assert.match(map, /\nVIEWS {2}8 {2}\([^\n]*\)\n {2}codebase {4}[^\n]*\n {4}See: pal-cli survey --view codebase\n {2}intents {5}[^\n]*\n {4}See: pal-cli survey --view intents\n(?: {2}\w+ +[^\n]*\n {4}See: pal-cli survey --view [^\n]*\n){6}\nADOPTION {2}/);
  // Every view the block names runs here, a workspace with no framework too.
  for (const line of map.slice(map.indexOf("\nVIEWS ")).split("\n").filter((one) => one.startsWith("    See: "))) {
    const command = line.slice("    See: pal-cli ".length).split(" ");
    assert.equal(run(root, ...command).code, 0, line);
  }
  assert.doesNotMatch(run(root, "survey", "--part", "shared").stdout, /\nVIEWS /);
  assert.doesNotMatch(run(root, "survey", "app/orders/service.py").stdout, /\nVIEWS /);
});

test("codebase: the parts and their counts are survey's; each level opens from the command the level above prints", (t) => {
  const root = recorded(t, viewsFixture());
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  const workspace = viewOf(root, "codebase");
  assert.deepEqual(validate(workspace), []);
  knownStates(workspace);
  for (const part of source.parts) {
    const node = workspace.nodes.find((one) => one.id === `part:app/${part.role}`)!;
    assert.deepEqual([node.facts.files, node.facts.lines, node.facts.entries, node.facts.tests, node.facts.raises, node.facts.palFiles, node.facts.codeFiles],
      [part.files.length, part.lines, part.entries, part.tests, part.raises, part.pal.covered, part.pal.coded], part.role);
  }
  // The uses between parts add up to every file's uses, as survey lists them.
  const uses = source.files.reduce((sum: number, file: Json) => sum + file.uses.length, 0);
  assert.equal(workspace.edges.filter((edge) => edge.kind === "uses").reduce((sum, edge) => sum + edge.count, 0), uses);
  const map = text(root, "codebase");
  assert.match(map, /^survey: the whole workspace --view codebase\n\nVIEW {4}codebase: what this workspace is made of and which part uses which\n/);
  assert.match(map, /\nsource app\/ · python {3}\d+ code files · PAL maps 2 · /);
  assert.match(map, /\n {2}PART +FILES +LINES +ENTRIES +TESTS +REFUSALS +PAL +STATE\n/);
  assert.match(map, new RegExp(`\\nUSES {4}which part uses which \\(${uses} file-to-file uses, counted by part\\)\\n`));
  assert.match(map, /\n {2}periphery +\d+ +\d+ +- +\d+ +\d+ +2\/4 +1 security note · 1 doubt\n/, "a security note is a state; the doubts are counted");
  assert.match(map, /\n {2}List \(the notes in category security\): pal-cli note --category security\n/);
  runsAll(root, map);
  // Down the levels, each by a command the level above printed.
  const open = (output: string, what: RegExp) => words(commandsIn(output).find((command) => what.test(command))!);
  const partArgs = open(map, /--part periphery$/);
  const part = run(root, ...partArgs).stdout;
  assert.match(part, /^survey: app --part periphery --view codebase\n/);
  assert.match(part, /\nPART {4}periphery · 4 files · /);
  const fileArgs = open(part, /--view codebase app\/\w+\/\w+\.py$/);
  const first = fileArgs.at(-1)!;
  const file = run(root, ...fileArgs).stdout;
  assert.match(file, new RegExp(`\\nFILE {4}${first.replace(/[./]/g, "\\$&")} · \\d+ lines · \\d+ definitions? · `));
  const symbol = run(root, ...open(file, /::\w+$/)).stdout;
  assert.match(symbol, /\nSYMBOL {2}\w+ at app\/\w+\/\w+\.py:\d+\n/);
  assert.match(symbol, /\nCALLERS \d+, certain calls into it/);
  const orders = text(root, "codebase", "app/orders/service.py");
  assert.match(orders, /\nFILE {4}app\/orders\/service\.py · \d+ lines · 1 definition · 1 refusal · /);
  assert.match(orders, /\n {2}app\/orders\/service\.py:6 {2}handle\n {4}callers 1 · callees 3 · tests 1 · 1 doubt\n/);
  assert.match(text(root, "codebase", "app/orders/service.py::handle"), /\nSYMBOL {2}handle at app\/orders\/service\.py:6\n[^\n]*\n[^\n]*\n\nCALLERS 1, certain calls into it/);
  for (const output of [part, file, symbol]) runsAll(root, output);
  for (const args of [[...partArgs.slice(2)], ["codebase", "app/orders"], [...fileArgs.slice(2)], ["codebase", "app/orders/service.py::handle"], ["codebase", "app/orders/service.py:8"]]) {
    const view = viewOf(root, ...args);
    assert.deepEqual(validate(view), [], args.join(" "));
    knownStates(view);
  }
  assert.equal(viewOf(root, "codebase", "app/orders/service.py:8").level, "symbol", "a place is the definition around it");
});

test("intents: the forest's counts are decisions'; a case waiting reads 1 case not agreed yet, not proposed", (t) => {
  const root = recorded(t, viewsFixture());
  write(root, ADDED_CASE);
  const view = viewOf(root, "intents");
  assert.deepEqual(validate(view), []);
  knownStates(view);
  const users = view.nodes.find((node) => node.id === "intent:users_need_value")!;
  assert.ok(users.states.includes("1 case not agreed yet") && !users.states.includes("proposed"), users.states.join(", "));
  assert.ok(view.nodes.find((node) => node.id === "intent:orders_are_checked")!.states.includes("served by others, no marker needed"));
  const decisions = run(root, "decisions").stdout;
  const said = /\n {2}3 intents in \d+ files(?: \([^)]*\))?: (\d+ proposed, [^\n]*?)\n/.exec(decisions.replace(/\n {4}/g, " "))![1]!;
  // As printed: the summary sits under the VIEW line, which a test's unwrapping would join it to.
  const forest = run(root, "survey", "--view", "intents").raw;
  assert.ok(forest.replace(/\n {10}/g, " ").includes(`${said}.`), `${said}\n${forest}`);
  assert.match(forest, /\n {8}3 intents: 1 at the top \(others serve them\), 2 serve another \(2 serves links\), 0 on their/);
  assert.match(forest, /\nSERVED {2}1 intent at the top, each with the intents that serve it under it\n {2}pal\/_map\.pal:1 {2}\[orders_are_checked\] {2}agreed, served by 2,/);
  assert.match(forest, /\n {4}pal\/users\/service\.pal:2 {2}\[users_need_value\]\s+1 case not agreed yet, /);
  assert.match(forest, /\n {2}See \(one intent and what changing it reopens, \[orders_need_value\] for example\):\n {4}pal-cli survey --view intents '!orders_need_value'\n/);
  runsAll(root, forest);
  const path = viewOf(root, "intents", "app/orders");
  assert.deepEqual(validate(path), []);
  assert.deepEqual(path.nodes.filter((node) => node.kind === "intent").map((node) => node.id).sort(), ["intent:orders_are_checked", "intent:orders_need_value"]);
  runsAll(root, text(root, "intents", "app/orders"));

  // Reworded at the top: the review asks each intent that serves it again (their agreed words include its words), so
  // each is yellow on its serves link, with that reason, and proposed as decisions says.
  write(root, { "pal/_map.pal": "!! [orders_are_checked] Every order and every user is checked twice before it is kept.\n" });
  const reworded = viewOf(root, "intents");
  assert.deepEqual(validate(reworded), []);
  for (const slug of ["orders_need_value", "users_need_value"]) {
    const node = reworded.nodes.find((one) => one.id === `intent:${slug}`)!;
    assert.ok(node.states.includes("needs review"), `${slug}: ${node.states.join(", ")}`);
    const link = reworded.edges.find((edge) => edge.from === node.id && edge.to === "intent:orders_are_checked")!;
    assert.deepEqual(link.states, ["needs review"]);
    assert.match(link.reason!, /^its agreed words include those of \[orders_are_checked\], which wait for the human: it is asked again$/);
  }
  assert.ok(reworded.nodes.find((one) => one.id === "intent:orders_are_checked")!.states.includes("proposed"));
  const now = /\n {2}3 intents in \d+ files(?: \([^)]*\))?: (\d+ proposed, [^\n]*?)\n/.exec(run(root, "decisions").stdout.replace(/\n {4}/g, " "))![1]!;
  assert.ok(reworded.summary.some((line) => line === `${now}.`), `${now}\n${reworded.summary.join("\n")}`);
});

test("a view is the same for the same input: text, Mermaid and JSON byte for byte; the diagram parses", (t) => {
  const root = recorded(t, viewsFixture());
  const forms = [["codebase"], ["codebase", "app", "--part", "periphery"], ["codebase", "app/orders"], ["codebase", "app/orders/service.py"],
    ["codebase", "app/orders/service.py::handle"], ["intents"], ["intents", "app/orders"], ["intents", "!orders_need_value"], ["intents", "!orders_are_checked"]];
  for (const args of forms) {
    for (const format of [[], ["--format", "mermaid"], ["--json"]]) {
      const [first, second] = [run(root, "survey", "--view", ...args, ...format), run(root, "survey", "--view", ...args, ...format)];
      assert.equal(first.code, 0, first.stderr);
      assert.equal(first.raw, second.raw, `${args.join(" ")} ${format.join(" ")}`);
    }
    const mermaid = run(root, "survey", "--view", ...args, "--format", "mermaid").raw;
    const { problems, facts } = checkMermaid(mermaid);
    assert.deepEqual(problems, [], `${args.join(" ")}\n${mermaid}`);
    assert.match(mermaid, /^%% pal-view\/1 (codebase|intents): /);
    // The state is in the label as well as in the class (D4).
    const view = viewOf(root, ...args);
    const idOf = (id: string) => `n_${id.replace(/[^A-Za-z0-9]+/g, "_").replace(/_+$/, "")}`;
    for (const line of mermaid.split("\n").filter((one) => /^ *n_\w+\["/.test(one))) {
      const [, id, quoted] = /^ *(n_\w+)\["(.*)"\]$/.exec(line)!;
      const label = quoted!.replace(/#quot;/g, "\"").replace(/<br\/>/g, " ");
      const node = view.nodes.find((one) => idOf(one.id) === id);
      assert.ok(node, line);
      for (const state of node.states) assert.ok(label.includes(state.replace(/</g, "#lt;").replace(/>/g, "#gt;")), `${state} in ${line}`);
    }
    assert.ok(facts.nodes.length <= 60 && facts.edges.length <= 150);
  }
});

test("the size rule: a diagram shows 60 nodes by uses and says what it left out and what to run; the text lists all", (t) => {
  const features = Array.from({ length: 64 }, (_, index) => `feature${String(index).padStart(2, "0")}`);
  const root = repository(t, viewsFixture(["orders", "users", ...features]));
  const workspace = viewOf(root, "codebase");
  const largest = workspace.nodes.filter((node) => node.kind === "part").sort((a, b) => b.facts.files! - a.facts.files!)[0]!;
  assert.ok(largest.facts.files! > 60, `${largest.label} has ${largest.facts.files} files`);
  const args = ["codebase", "app", "--part", largest.label];
  const view = viewOf(root, ...args);
  assert.equal(view.omitted.length >= 1, true);
  const [cut] = view.omitted;
  assert.equal(cut!.shown, 60);
  const mermaid = run(root, "survey", "--view", ...args, "--format", "mermaid").raw;
  assert.deepEqual(checkMermaid(mermaid).problems, []);
  assert.equal(checkMermaid(mermaid).facts.nodes.length, 60);
  assert.ok(mermaid.includes(`\n%% 60 of ${cut!.of} files shown, by uses; narrower: ${cut!.command}\n`), mermaid.split("\n").filter((line) => line.startsWith("%%")).join("\n"));
  assert.equal(run(root, ...words(cut!.command)).code, 0, cut!.command);
  const whole = text(root, ...args);
  for (const node of view.nodes.filter((one) => one.kind === "file")) assert.ok(whole.includes(`\n    ${node.label}\n`), `${node.label} is in the text`);
});

test("one intent: what changing its words would reopen equals what review reports after really rewording it", (t) => {
  const root = recorded(t, WITNESS);
  const view = viewOf(root, "intents", "!blood_relative_witness");
  assert.deepEqual(validate(view), []);
  knownStates(view);
  const centre = "intent:blood_relative_witness";
  assert.ok(view.nodes.find((node) => node.id === centre)!.states.includes("if changed"));
  const yellow = view.edges.filter((edge) => edge.states.includes("needs review"));
  const servers = yellow.filter((edge) => edge.kind === "serves" && edge.to === centre).map((edge) => edge.from.slice("intent:".length));
  const node = (id: string) => view.nodes.find((one) => one.id === id)!;
  // "For you", by kind: its marked code (by file: review opens the routine around it), a marker that repeats its
  // words, and the recorded code and tests read again (by place).
  const yours = yellow.filter((edge) => (edge.from === centre && (edge.kind === "marked" || edge.kind === "reaches")) || edge.kind === "proves").map((edge) => {
    const at = node(edge.kind === "proves" ? edge.from : edge.to);
    const place = at.place!.replace(/-\d+$/, "");
    return at.id.startsWith("marker:") ? `marker ${place}` : edge.kind === "marked" ? `code ${place.slice(0, place.lastIndexOf(":"))}` : place;
  }).sort();
  const callers = yellow.filter((edge) => edge.kind === "calls" && edge.to === centre).map((edge) => node(edge.from).place);
  const shown = text(root, "intents", "!blood_relative_witness");
  assert.match(shown, /\nIF ITS WORDS CHANGE {3}\(what the review would then ask; nothing is changed by this view\)\n/);
  assert.match(shown, /\n {2}to look at {6}the code that calls its marked code: 1 caller\n {4}app\/services\/user\/statement\.py:8 {2}in file_statement, 1 call up\n {6}marked with \[statement_needs_witness\]\n/);
  assert.deepEqual(callers, ["app/services/user/statement.py:8"]);
  runsAll(root, shown);

  // Now reword it, as a human editing PAL, and read what review opens that was not open before.
  const items = () => ((run(root, "review", "--json").json as Json).report.items as Json[]).filter((item) => item.active)
    .map((item) => ({ key: `${item.kind}|${item.label}|${item.current.code?.path}:${item.current.code?.line}`, item }));
  const before = new Set(items().map(({ key }) => key));
  write(root, { "pal/app/services/user/witness.pal": WITNESS["pal/app/services/user/witness.pal"]!.replace("a blood relative.", "a blood relative or an in-law.") });
  const opened = items().filter(({ key }) => !before.has(key)).map(({ item }) => item);
  const human = opened.filter((item) => item.closableBy === "human").map((item) => /^\[([\w-]+)\]/.exec(item.label)![1]).sort();
  assert.deepEqual(human, ["blood_relative_witness", ...servers].sort(), "the intent and each intent that serves it are asked again");
  const agent = opened.filter((item) => item.closableBy !== "human");
  const reported = agent.map((item) => {
    const place = `${item.current.code.path}:${item.current.code.line}`;
    return item.kind === "marker_stale" ? `marker ${place}` : item.category === "Governed code" ? `code ${item.current.code.path}` : place;
  }).sort();
  assert.deepEqual(yours, reported, JSON.stringify(agent.map((item) => [item.kind, item.category, item.label, item.current.code]), null, 1));
});

test("a view writes nothing in the project, and keeps PAL's cache as context does: an edit costs one survey, once", (t) => {
  const root = recorded(t, viewsFixture());
  run(root, "survey");
  // Every file but PAL's cache and the command log under .pal/, by its bytes: the PAL files, the record, the code.
  const files = () => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        // The command log (.pal/log) records every run: it is not what a view writes.
        if (name === ".git" || [join(".pal", "cache"), join(".pal", "log")].includes(relative(root, path))) continue;
        if (statSync(path).isDirectory()) walk(path);
        else out.push(`${relative(root, path)} ${readFileSync(path, "base64")}`);
      }
    };
    walk(root);
    return out.sort().join("\n");
  };
  const records = () => files().split("\n").filter((line) => line.includes(".pal-record"));
  assert.ok(records().length > 0, "the fixture has a record");
  write(root, { "app/orders/service.py": `${viewsFixture()["app/orders/service.py"]}\n\ndef extra():\n    return 1\n` });
  const before = files();
  const summaries = () => readdirSync(join(root, ".pal", "cache", "derived")).filter((name) => name.startsWith("survey-summary")).sort();
  const known = summaries();
  // The first view after the edit surveys the source once and keeps the summary; the next one reads it.
  const timed = () => spawnSync(process.execPath, [MAIN, "survey", "--view", "codebase"], { cwd: root, encoding: "utf8", env: { ...process.env, PAL_TIMING: "1" } });
  const first = timed();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /[1-9]\d* derived facts computed/);
  assert.equal(summaries().filter((name) => !known.includes(name)).length, 1, "the summary of the edited source is stored");
  const second = timed();
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stderr, / 0 derived facts computed/);
  assert.equal(second.stdout, first.stdout);
  for (const args of [["codebase", "app/orders/service.py"], ["intents"], ["intents", "!orders_need_value"], ["intents", "app/orders", "--format", "mermaid"]]) {
    assert.equal(run(root, "survey", "--view", ...args).code, 0);
  }
  assert.equal(files(), before, "no PAL file, no record and no code file changed");
  assert.deepEqual(records(), before.split("\n").filter((line) => line.includes(".pal-record")));
});

test("open items are counted in the groups review and status name, and the commands that list them close the block", (t) => {
  const root = recorded(t, viewsFixture());
  write(root, ADDED_CASE);
  const status = run(root, "status").stdout;
  const review = run(root, "review", ".").stdout;
  // status: "1 implementation step for you; 1 item for the human to agree"; review: "Open items: 1 for the human … none for you".
  const steps = Number(/(\d+) implementation steps? for you/.exec(status)![1]);
  const human = Number(/(\d+) items? for the human to agree/.exec(status)![1]);
  assert.match(review, new RegExp(`Open items: ${human} for the human[^;\\n]*; none for you`));
  const map = run(root, "survey", "--view", "codebase").raw.replace(/\n {10,}/g, " ");
  assert.match(map, new RegExp(`\\n {8}Open items: ${human} for the human; none for you, as review counts them; ${steps} implementation steps? for you, as status counts (?:it|them) \\(${human + steps} in all\\)\\. \\d+ of them (?:is|are) in these files(?:, \\d+ elsewhere \\(tests, PAL files\\))?\\.\\n {8}List \\(the human's and yours to review\\): pal-cli review \\.\\n {8}List \\(the steps? to fix\\): pal-cli status\\n`));
  const forest = run(root, "survey", "--view", "intents").raw.replace(/\n {10,}/g, " ");
  assert.match(forest, new RegExp(`\\n {8}Open items: ${human} for the human; none for you, as review counts them; ${steps} implementation steps? for you, as status counts (?:it|them) \\(${human + steps} in all\\)\\. Of them, \\d+ names? an intent: ${human} for the human and \\d+ for you \\(open: on the intent, red\\), 0 dependency impact \\(needs review, yellow\\)\\.\\n`));
  runsAll(root, run(root, "survey", "--view", "codebase").stdout);
});

test("diagrams read as trees: intents right to left, one intent's code in its own subgraph, no label line past 60", (t) => {
  const root = recorded(t, WITNESS);
  const one = run(root, "survey", "--view", "intents", "!blood_relative_witness", "--format", "mermaid").raw;
  assert.match(one, /^%% pal-view\/1 intents: !blood_relative_witness\nflowchart RL\n/);
  // Each group says what it holds: the intent's own code, cases and tests and the code around it; apart, the code
  // the intents that serve it are marked in (plan 004: that code had been inside the first group, under its title).
  assert.match(one, /\n {2}subgraph g_blood_relative_witness\["\[blood_relative_witness\]: its code, cases and tests, the<br\/>code it reaches, and the code that calls it"\]\n/);
  assert.match(one, /\n {2}subgraph g_blood_relative_witness_served\["\[blood_relative_witness\]: the marked code of the intents<br\/>that serve it"\]\n {4}n_place_app_services_user_statement_py_5\[/);
  // The intents stand outside them; its code, cases and tests inside the first.
  const inside = one.slice(one.indexOf("subgraph g_blood"), one.indexOf("\n  end\n"));
  assert.doesNotMatch(inside, /n_intent_/);
  assert.match(inside, /n_case_blood_relative_witness_first_cousin/);
  assert.doesNotMatch(inside, /n_place_app_services_user_statement_py_5\[/, "the code of the intent that serves it is not in its own group");
  assert.match(one, /\n {2}n_intent_statement_needs_witness -\.->\|"words include"\| n_intent_blood_relative_witness\n/, "the intent that serves it points to it");
  assert.match(run(root, "survey", "--view", "intents", "--format", "mermaid").raw, /\nflowchart RL\n/);
  for (const args of [["intents", "!blood_relative_witness"], ["intents"], ["codebase", "app/services/user"], ["codebase", "app/services/user/witness.py::add_witness"]]) {
    const mermaid = run(root, "survey", "--view", ...args, "--format", "mermaid").raw;
    assert.deepEqual(checkMermaid(mermaid).problems, []);
    for (const label of [...mermaid.matchAll(/\["([^"]*)"\]/g)].map((match) => match[1]!)) {
      for (const line of label.replace(/#quot;/g, "\"").split("<br/>")) assert.ok([...line].length <= 60, `${[...line].length}: ${line}`);
    }
  }
});

test("codebase: a part takes survey's rank, its direct measures and its cycle sentence, with the same numbers", (t) => {
  const root = repository(t, CYCLE_FILES);
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  const core = source.parts.find((part: Json) => part.role === "core");
  const view = viewOf(root, "codebase", "app", "--part", "core");
  assert.deepEqual(validate(view), []);
  knownStates(view);
  // The files in survey's rank (one folder here), each with survey's called from and calls into.
  const files = view.nodes.filter((node) => node.kind === "file" && core.files.includes(node.label));
  assert.deepEqual(files.map((node) => node.label), core.files);
  for (const node of files) {
    const row = source.files.find((file: Json) => file.file === node.label);
    assert.deepEqual([node.facts.calledFrom, node.facts.callsInto], [row.called_from, row.calls_into], node.label);
  }
  // The cycle said once, as the part screen says it: the same reach, the same loop.
  const { vfo, vfi } = source.structure.roles["@app/services/a.py"];
  const shown = text(root, "codebase", "app", "--part", "core");
  assert.match(shown, new RegExp(`\\n {8}The 4 files of this part are one cycle: each reaches every other, so they share one reach \\(${vfo - 1} other files\\) and one reached by \\(${vfi - 1}\\)\\. Reach cannot rank them; they go by how many files they are called from\\.\\n {8}Its shortest loop, 2 files \\(of equally short loops, the first by path at each step\\):\\n {12}app/services/a\\.py:2 imports app/services/d\\.py\\n {12}app/services/d\\.py:1 imports app/services/a\\.py\\n`));
  assert.match(shown, /\nFILES {3}4 files by folder, then survey's rank \(uses: file-to-file, as survey counts them\)\n {2}app\/services\/\n {4}app\/services\/a\.py\n {6}called from 4 files · calls into 3 · 7 lines · /);
  // The Mermaid labels carry the same direct measures: a file's lines, then called from and calls into.
  assert.match(run(root, "survey", "--view", "codebase", "app", "--part", "core", "--format", "mermaid").raw, /\["a\.py<br\/>7 lines · called from 4 · calls into 3 · no PAL file · in a<br\/>cycle of 4 files"\]/);
  // No word of the parts reads as importance, here or on the workspace level.
  for (const output of [shown, text(root, "codebase")]) {
    assert.doesNotMatch(output, /starts work|the centre|used across/);
    assert.match(output, /A part is where a file sits in the links between files, not how much it matters to the business\./);
  }
  runsAll(root, shown);
});
