import { test } from "node:test";
import assert from "node:assert/strict";
import { surveyView } from "../../src/cli/view.js";
import { diagramCut, forestGroups, MAX_NODES, stateForm, validate, VIEW_SCHEMA, type View, type ViewEdge, type ViewNode } from "../../src/views/model.js";
import { viewMermaid } from "../../src/views/mermaid.js";
import { viewText } from "../../src/views/text.js";
import { repository } from "../repository.js";
import { viewsFixture } from "../views-fixture.js";
import { checkMermaid } from "./mermaid-check.js";

// Plan 056 (survey views), 003: the model pal-view/1 alone, with views made by hand and one built twice in a process.

const node = (id: string, extra: Partial<ViewNode> = {}): ViewNode => ({ id, kind: "file", label: id.slice(id.indexOf(":") + 1), words: null, place: null, group: null,
  states: [], notes: [], facts: { lines: 1 }, open: `pal-cli survey --view codebase ${id.slice(id.indexOf(":") + 1)}`, ...extra });
const edge = (from: string, to: string, extra: Partial<ViewEdge> = {}): ViewEdge => ({ from, to, kind: "uses", states: [], reason: null, count: 1, place: null, ...extra });
const view = (nodes: ViewNode[], edges: ViewEdge[], extra: Partial<View> = {}): View => ({
  schema: VIEW_SCHEMA, name: "codebase", title: "codebase: app/x", target: "app/x", level: "folder", question: "codebase: one folder", command: "pal-cli survey --view codebase app/x",
  summary: [], legend: [], groups: [], nodes, edges, limits: [], omitted: [], next: [], picture: { centre: null, columns: [] },
  around: { left: { heading: "in", end: "to" }, right: { heading: "out", end: "from" } }, ...extra } as View);

test("validate: an unknown state, an undeclared end, a duplicate node, an unsorted edge list, a step with no command", () => {
  assert.deepEqual(validate(view([node("file:a"), node("file:b")], [edge("file:a", "file:b")])), []);
  const problems = validate(view([node("file:a", { states: ["in a cycle of 3 files", "looks risky"] }), node("file:a"), node("file:c")],
    [edge("file:c", "file:a"), edge("file:a", "file:nowhere")], { next: [{ label: "See", what: "it", command: "read the code" }] }));
  assert.ok(problems.includes('node file:a: unknown state "looks risky"'), problems.join("\n"));
  assert.ok(problems.includes("duplicate node file:a"));
  assert.ok(problems.includes("edge 1: undeclared to file:nowhere"));
  assert.ok(problems.includes("edge 1: out of order"));
  assert.ok(problems.some((one) => one.startsWith('next step "it"')));
  assert.equal(stateForm("in a cycle of 42 files"), "in a cycle of N files");
  assert.equal(stateForm("3 of 4 cases tested"), "N of N cases tested");
});

test("the size rule: 60 nodes by uses, ties by id; the forest keeps whole groups, the loud ones first", () => {
  const nodes = Array.from({ length: 90 }, (_, index) => node(`file:f${String(index).padStart(2, "0")}`));
  const edges = nodes.slice(1).map((one, index) => edge(nodes[0]!.id, one.id, { count: index + 1 })).sort((a, b) => (a.to < b.to ? -1 : 1));
  const cut = diagramCut(view(nodes, edges));
  assert.equal(cut.nodes.length, MAX_NODES);
  assert.equal(cut.cutNodes, 30);
  assert.ok(cut.nodes.some((one) => one.id === "file:f00"), "the node every edge touches stays");
  assert.ok(cut.nodes.some((one) => one.id === "file:f89") && !cut.nodes.some((one) => one.id === "file:f01"), "the heaviest edges' ends stay");
  assert.deepEqual(diagramCut(view(nodes, edges)), cut, "the same cut every time");
  // The forest: two groups of 40; the one with a red member first, the other left out whole.
  const intent = (slug: string, states: string[] = []) => node(`intent:${slug}`, { kind: "intent", label: `[${slug}]`, states: ["agreed", ...states] });
  const tops = [intent("quiet"), intent("loud")];
  const servers = Array.from({ length: 78 }, (_, index) => intent(`s${String(index).padStart(2, "0")}`, index === 70 ? ["code changed"] : []));
  const serves = servers.map((one, index) => edge(one.id, index < 39 ? "intent:quiet" : "intent:loud", { kind: "serves" }));
  const groups = forestGroups({ nodes: [...tops, ...servers], edges: serves });
  assert.deepEqual(groups.shown, ["intent:loud"]);
  assert.deepEqual(groups.left, ["intent:quiet"]);
});

test("the renderers read only a view: Mermaid parses, carries each state in its label, and says what it left out", () => {
  const nodes = [node("file:app/x/a.py", { states: ["no PAL file", "1 open item"], group: "g:app/x/" }), node("file:app/x/b.py", { group: "g:app/x/" })];
  const made = view(nodes, [edge("file:app/x/a.py", "file:app/x/b.py")], {
    groups: [{ id: "g:app/x/", kind: "folder", label: "app/x/", parent: null }],
    omitted: [{ format: "mermaid", shown: 2, of: 3, what: "files", by: "uses", command: "pal-cli survey --view codebase app/x/a.py --format mermaid" }],
  });
  const mermaid = viewMermaid(made);
  const { problems, facts } = checkMermaid(mermaid);
  assert.deepEqual(problems, [], mermaid);
  assert.deepEqual(facts.edges, [["n_file_app_x_a_py", "n_file_app_x_b_py"]]);
  assert.match(mermaid, /n_file_app_x_a_py\["a\.py<br\/>1 line · no PAL file · 1 open item"\]/);
  assert.match(mermaid, /\n {2}class n_file_app_x_a_py open\n/);
  assert.match(mermaid, /\n%% 2 of 3 files shown, by uses; narrower: pal-cli survey --view codebase app\/x\/a\.py --format mermaid\n$/);
  assert.deepEqual(checkMermaid("flowchart LR\n  subgraph g_a[\"a\"]\n  n_a[\"a\"]\n  n_a --> n_b\n  class n_a gone\n").problems.sort(),
    ["class gone is used and not defined", "edge n_a -> n_b: n_b is not declared", "unbalanced subgraphs: 1 left open"].sort(), "the checker finds what a renderer would refuse");
  assert.match(viewText(made), /^survey: app\/x --view codebase\n\nVIEW {4}codebase: one folder\n/);
});

test("a view built twice in one process is the same model", async (t) => {
  const root = repository(t, viewsFixture());
  for (const [name, target] of [["codebase", undefined], ["codebase", "app/orders/service.py"], ["intents", undefined], ["intents", "!orders_need_value"]] as const) {
    const once = await surveyView(target ? [target] : undefined, { root, cwd: root, view: name });
    const twice = await surveyView(target ? [target] : undefined, { root, cwd: root, view: name });
    assert.equal(once.exitCode, 0, once.stderr.join("\n"));
    assert.equal(JSON.stringify(once.fields), JSON.stringify(twice.fields), `${name} ${target ?? ""}`);
    assert.equal(once.text, twice.text);
    assert.deepEqual(validate((once.fields as { view: View }).view), []);
  }
});
