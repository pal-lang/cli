/**
 * A view as a Mermaid flowchart: one level, at most 60 nodes and 150 links, the state in each label as well as in its
 * class (colour only repeats it). It reads only the `View`; what the size rule leaves out is the view's own `omitted`,
 * said in comment lines with the command that shows it. Printed verbatim: never wrapped.
 */
import { diagramCut, forestGroups, nodeSlots, strongest, type View, type ViewEdge, type ViewNode } from "./model.js";

const CLASSES = {
  codebase: ["classDef open stroke:#c62828,stroke-width:3px", "classDef note stroke:#d4a017,stroke-width:3px", "classDef unmapped stroke-dasharray:5 5"],
  intents: ["classDef changed stroke:#c62828,stroke-width:3px", "classDef review stroke:#d4a017,stroke-width:3px", "classDef noproof stroke-dasharray:5 5"],
} as const;
/** The focused views' classes: red, yellow and dim (dashed), as their states say. */
const FOCUSED = ["classDef red stroke:#c62828,stroke-width:3px", "classDef yellow stroke:#d4a017,stroke-width:3px", "classDef dim stroke-dasharray:5 5"] as const;
const classesOf = (view: View): readonly string[] => (view.name === "codebase" || view.name === "intents" ? CLASSES[view.name] : FOCUSED);
/** Which way a diagram reads: intents and access right to left (what serves, or what runs first, on the left of what it is for). */
const DIRECTION: Record<View["name"], string> = { codebase: "LR", intents: "RL", flow: "LR", journey: "LR", access: "RL", impact: "RL", coverage: "LR", storyboard: "RL", health: "LR" };

const YELLOW = "stroke:#d4a017,stroke-width:2px";

/** The diagram's text, one statement a line. */
export function viewMermaid(view: View): string {
  const { nodes, edges } = drawn(view);
  const ids = mermaidIds(view);
  // Intents right to left: an intent that serves another sits to its right, the arrow pointing to what it serves, and
  // the intents serving one stack in a column; the codebase left to right.
  const out = [`%% ${view.schema} ${view.title}`, `flowchart ${DIRECTION[view.name]}`];
  // Groups nest as the view nests them; a group is drawn when a drawn node is in it or in a group inside it. The
  // intents view draws one kind, an intent's own code: its PAL-file groups say nothing about what serves what.
  const drawnGroup = (id: string) => view.name === "codebase" || view.name === "flow" || view.name === "impact" || view.name === "storyboard" || view.groups.find((one) => one.id === id)?.kind === "intent";
  const used = new Set<string>();
  for (const node of nodes) for (let group = node.group; group; group = view.groups.find((one) => one.id === group)?.parent ?? null) if (drawnGroup(group)) used.add(group);
  const children = (parent: string | null) => view.groups.filter((group) => group.parent === parent && used.has(group.id));
  const write = (parent: string | null, indent: string) => {
    for (const node of nodes.filter((one) => (one.group !== null && used.has(one.group) ? one.group : null) === parent)) out.push(`${indent}${ids.get(node.id)}["${label(view, node)}"]`);
    for (const group of children(parent)) {
      out.push(`${indent}subgraph ${groupId(group.id)}["${wrap(group.label).map(escape).join("<br/>")}"]`);
      write(group.id, `${indent}  `);
      out.push(`${indent}end`);
    }
  };
  write(null, "  ");
  const yellow: number[] = [];
  // A flow's calls in written order, after what runs first and the handler, so the diagram reads as the request does.
  const rank = (edge: ViewEdge) => (edge.kind === "runs first" ? 0 : edge.kind === "handles" ? 1 : edge.kind === "calls" ? 2 : 3);
  const line = (edge: ViewEdge) => Number(/:(\d+)$/.exec(edge.place ?? "")?.[1] ?? 0);
  if (view.name === "flow") edges.sort((a, b) => rank(a) - rank(b) || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) || line(a) - line(b));
  edges.forEach((edge, index) => {
    const text = edgeLabel(view, edge);
    out.push(`  ${ids.get(edge.from)} ${edge.states.length ? "-.->" : "-->"}${text ? `|"${escape(text)}"|` : ""} ${ids.get(edge.to)}`);
    if (edge.states.includes("needs review")) yellow.push(index);
  });
  out.push(...classesOf(view).map((line) => `  ${line}`));
  const classes = new Map<string, string[]>();
  for (const node of nodes) {
    const name = classOf(view, node);
    if (name) classes.set(name, [...classes.get(name) ?? [], ids.get(node.id)!]);
  }
  for (const [name, members] of [...classes].sort(([a], [b]) => (a < b ? -1 : 1))) out.push(`  class ${members.join(",")} ${name}`);
  if (yellow.length) out.push(`  linkStyle ${yellow.join(",")} ${YELLOW}`);
  for (const cut of view.omitted) out.push(`%% ${cut.shown} of ${cut.of} ${cut.what} shown, by ${cut.by}; narrower: ${cut.command}`);
  // Where a journey leaves the setup: no box (the side is no entry), a comment line each, with the bridge.
  for (const one of view.walk?.leaves ?? []) out.push(`%% leaves the setup from ${one.from} at ${one.place}: ${one.bridge}`);
  return `${out.join("\n")}\n`;
}

/** What the diagram draws: the forest's whole groups, or the size rule's nodes; a source is its subgraph, not a node. */
function drawn(view: View): { nodes: ViewNode[]; edges: ViewEdge[] } {
  if (view.level === "forest") {
    const { nodes } = forestGroups(view);
    return { nodes: view.nodes.filter((node) => nodes.has(node.id)), edges: view.edges.filter((edge) => edge.kind === "serves" && nodes.has(edge.from) && nodes.has(edge.to)) };
  }
  const priority = (node: ViewNode) => (node.states.includes("if changed") || node.states.includes("code changed") ? 2 : node.states.includes("needs review") ? 1 : 0);
  // A flow keeps its entry, guards and handler first; access draws guards and families (its intents are in the text).
  const first = view.name === "flow" ? (node: ViewNode) => (node.kind === "entry" || node.kind === "guard" || view.picture.columns.some((column) => column.side !== "below" && column.nodes.includes(node.id)) ? 2 : node.kind === "intent" ? 0 : 1)
    : view.name === "intents" || view.name === "impact" ? priority : () => 0;
  const cut = diagramCut(view, (node) => node.kind !== "source" && (view.name !== "access" || node.kind === "guard" || node.kind === "entry"), first);
  return { nodes: cut.nodes, edges: cut.edges };
}

/** Stable Mermaid ids from the model's ids: letters, digits and `_`, `n_` first; a clash takes a number, in id order. */
function mermaidIds(view: View): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const id of view.nodes.map((node) => node.id).sort()) {
    const base = `n_${id.replace(/[^A-Za-z0-9]+/g, "_").replace(/_+$/, "")}`;
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    taken.add(name);
    out.set(id, name);
  }
  return out;
}

const groupId = (id: string) => `g_${id.replace(/^g:/, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;

/** Text inside a quoted label: Mermaid's entity for a double quote, and no markup. */
const escape = (text: string) => text.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;");

/** Two lines: the node, then its facts and states (D4: the state is in the label as well as the class). */
function label(view: View, node: ViewNode): string {
  const facts = node.facts;
  const count = (key: string, one: string, many = `${one}s`) => (facts[key] !== undefined ? `${facts[key]} ${facts[key] === 1 ? one : many}` : "");
  const name = node.kind === "file" && node.group && view.groups.find((group) => group.id === node.group)?.kind === "folder" ? node.label.slice(node.label.lastIndexOf("/") + 1)
    : `${node.order !== undefined && node.storyLevel !== "decision" ? `${node.order} ` : ""}${nodeSlots(node) ? `${node.label} ${nodeSlots(node)}` : node.label}`;
  const what = node.kind === "part" || node.kind === "folder" ? count("files", "file")
    // A file of the codebase view: its lines, then survey's direct measures (the files its code is called from, calls into).
    : node.kind === "file" ? [count("lines", "line"), ...("calledFrom" in facts ? [`called from ${facts.calledFrom} · calls into ${facts.callsInto}`] : [])].filter(Boolean).join(" · ")
    : node.kind === "symbol" && "callers" in facts ? `callers ${facts.callers} · callees ${facts.callees}`
    // A story or a feature of the storyboard: how many decisions its state rolls up.
    : node.rollup ? `${node.rollup.decisions} ${node.rollup.decisions === 1 ? "decision" : "decisions"}`
    : view.name !== "codebase" && view.name !== "intents" && node.kind !== "intent" ? node.place ?? ""
    : "";
  const second = [what, ...node.states].filter(Boolean).join(" · ");
  // The node on its first lines, its facts and states under it; no line wider than a box should be.
  return [...wrap(name), ...(second ? wrap(second) : [])].map(escape).join("<br/>");
}

/** The widest line a box holds, in characters. */
const LINE = 60;

/** Text as lines of at most `LINE` characters: at spaces, else after a `/`, `::` or `_` inside a long name. */
function wrap(text: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    for (const piece of split(word)) {
      const next = line ? `${line}${piece.joined ? "" : " "}${piece.text}` : piece.text;
      if (line && next.length > LINE) { lines.push(line); line = piece.text; } else line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A word too long for one line, cut after its separators; the pieces after the first join without a space. The
 * separators are those of PAL's own labels (`path/file::name`, snake_case slugs), not a language's naming: a label
 * cut elsewhere still reads whole.
 */
function split(word: string): { text: string; joined: boolean }[] {
  if (word.length <= LINE) return [{ text: word, joined: false }];
  return word.split(/(?<=::|\/|_)/).map((text, index) => ({ text, joined: index > 0 }));
}

/** An edge's label: its count, and for a yellow link the short form of its rule. */
function edgeLabel(view: View, edge: ViewEdge): string {
  // A focused view's call says where it is written (file:line on each arrow), a walk how far it went.
  if (view.name !== "codebase" && view.name !== "intents") {
    const yellow = edge.states.includes("needs review") ? "needs review · " : "";
    if (edge.kind === "calls") return `${yellow}${edge.place ?? ""}${edge.count > 1 ? ` (${edge.count} calls)` : ""}`;
    if (edge.kind === "reaches") return `${yellow}${edge.count} ${edge.count === 1 ? "call" : "calls"}${view.name === "flow" ? " up" : ""}`;
    // A journey's bridge link says its bridge: it is no certain link.
    if (edge.kind === "leads to" && edge.reason) return `${yellow}${edge.kind} · ${edge.reason}`;
    return `${yellow}${edge.kind}`;
  }
  const short = edge.states.includes("needs review")
    ? edge.kind === "serves" ? "words include" : edge.kind === "calls" ? "calls its code" : edge.kind === "reaches" && /^Dependency impact|dependency impact/.test(edge.reason ?? "") ? "dependency impact" : "read again"
    : "";
  const count = edge.kind === "uses" || (edge.kind === "calls" && !short) || edge.kind === "typed" ? String(edge.count) : "";
  return [short, count, edge.kind === "typed" ? "typed" : ""].filter(Boolean).join(" ");
}

/** A node's class: red, yellow, or dashed, by its strongest state. */
function classOf(view: View, node: ViewNode): string | null {
  const colour = strongest(view.name, node.states);
  if (view.name === "codebase") return colour === "red" ? "open" : colour === "yellow" ? "note" : colour === "dim" ? "unmapped" : null;
  if (view.name !== "intents") return colour;
  if (colour === "red") return "changed";
  if (colour === "yellow") return "review";
  return node.states.includes("no proof case") ? "noproof" : null;
}
