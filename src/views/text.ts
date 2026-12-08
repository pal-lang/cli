/**
 * A view as text: the one output a human and an agent both read. It reads only the `View`: every fact, state and
 * command is the model's; this file chooses the order and the words around them. Lines are laid out at 100 columns
 * by the command's renderer (`cli/render.ts`); nothing here is cut but an intent's words on a list row, whose whole
 * words the row's own command prints.
 */
import type { JourneyHop } from "./journey.js";
import { ALONE_NAMED, nodeSlots, plural, type Rollup, type View, type ViewEdge, type ViewNode, viewCategories, viewSlots } from "./model.js";
import { wholeRows } from "../cli/bridge-words.js";
import { healthBody } from "./health.js";

/** The view's text, title first and its next steps last. */
export function viewText(view: View): string {
  wordsSaid = new Set<string>();
  // The intents view's forest and path: the tree first and whole; what is open is said after it (`afterTree`).
  const out: string[] = [title(view), "", ...block("VIEW", [view.question, ...view.summary.slice(0, openAt(view))]), ""];
  const body = BODIES[view.level](view);
  out.push(...body);
  // The storyboard's state words, explained once each, those it printed only.
  if (view.name === "storyboard") out.push(...statesBlock(body).slice(body.at(-1) === "" ? 1 : 0));
  if (body.length && out.at(-1) !== "") out.push("");
  // What this output triggered, a line each, then where every limit is said whole.
  if (view.limits.length) out.push(...block("LIMITS", [...view.limits, "More: pal-cli docs views"]), "");
  out.push("Next step", ...nextLines(view));
  return `${out.join("\n")}\n`;
}

/** `survey: <what follows --view name in the command> --view <name>`: the scope first, as every title gives it. */
function title(view: View): string {
  const prefix = `pal-cli survey --view ${view.name}`;
  const args = view.command.startsWith(prefix) ? view.command.slice(prefix.length).trim() : "";
  // A filter of the whole workspace: the scope first, then the filter.
  return `survey: ${/^--(category|domain|entity) /.test(args) ? `the whole workspace ${args}` : args || "the whole workspace"} --view ${view.name}`;
}

/** A label column (`VIEW`, `USES`) eight wide, its lines under the first one's text. */
function block(label: string, lines: readonly string[]): string[] {
  return lines.map((line, index) => `${index ? "" : label}`.padEnd(8) + line);
}

/** A node's words, cut at a word to `max` characters, in curly double quotes. */
function quoted(words: string, max = 60): string {
  if (words.length <= max) return `“${words}”`;
  const room = words.slice(0, max - 1);
  const at = room.lastIndexOf(" ");
  return `“${(at > 0 ? room.slice(0, at) : room).replace(/[\s,;:.(-]+$/, "")}…”`;
}

const noteLine = (note: ViewNode["notes"][number]) => `[${note.tag}]${viewSlots(note) ? ` ${viewSlots(note)}` : ""} ‘${note.words}’ at ${note.place}`;

/**
 * A node's states and its note counts, as one phrase list. A note filed in a category is a state of code already
 * (`1 security note`), so code counts the others only.
 */
function marks(node: ViewNode, extra: readonly string[] = []): string {
  const counts = new Map<string, number>();
  const code = node.kind !== "intent" && node.kind !== "case";
  for (const note of node.notes) {
    if (code && note.category) continue;
    const tag = note.category ?? note.tag.split(", ")[0]!;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const notes = [...counts].map(([tag, n]) => `${n} ${tag}${n === 1 || /s$/.test(tag) ? "" : "s"}`);
  return [[...node.states, ...extra].join(", "), notes.join(", ")].filter(Boolean).join(" · ");
}

function nextLines(view: View): string[] {
  // The notes of what this level shows: at the workspace its parts, below it its own files and definitions.
  const notes = view.nodes.filter((node) => view.level === "workspace" || node.kind !== "part").flatMap((node) => node.notes);
  const categories = ["security", "vulnerability"].filter((category) => notes.some((note) => viewCategories(note).includes(category)));
  return [
    ...view.next.map((step) => `  ${step.label}${step.what ? ` (${step.what})` : ""}: ${step.command}`),
    // Scoped to a folder or a file, as note takes them; a part or the workspace lists them all.
    ...(view.name === "codebase" ? categories.map((category) => `  List (the notes in category ${category}): pal-cli note --category ${category}${scope(view)}`) : []),
    // The coverage view has no diagram: its counts are a table; a storyboard with nothing to tell, none to draw.
    ...(view.name === "coverage" || view.name === "health" || (view.name === "storyboard" && !view.nodes.length) ? [] : [`  See (the same as a diagram): ${view.command} --format mermaid`]),
  ];
}

/** ` --scope <path>` for a folder or a file view, as `note` takes it. */
function scope(view: View): string {
  const path = view.level === "folder" || view.level === "file" ? view.target : view.level === "symbol" ? view.target!.slice(0, view.target!.indexOf("::")) : null;
  return path ? ` --scope ${/^[\w@./:=-]+$/.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`}` : "";
}

const nodeOf = (view: View, id: string) => view.nodes.find((node) => node.id === id);
const pad = (cells: readonly string[], widths: readonly number[], right: ReadonlySet<number>) =>
  cells.map((cell, index) => (index === cells.length - 1 ? cell : right.has(index) ? cell.padStart(widths[index]!) : cell.padEnd(widths[index]!))).join("   ").trimEnd();

/** Rows of cells as a table: numbers to the right, the last cell free. */
function table(rows: readonly (readonly string[])[], right: readonly number[], indent = "  "): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, cell.length)));
  return rows.map((row) => `${indent}${pad(row, widths, new Set(right))}`);
}

const fact = (node: ViewNode, key: string) => node.facts[key] ?? 0;
const dash = (n: number) => (n ? String(n) : "-");

// ---------------------------------------------------------------------------------------------------------------
// The codebase view.

/** USES rows between part nodes, in the parts' order: from, to, count, and what a use inside one part is. */
function partUses(view: View, edges: readonly ViewEdge[]): string[] {
  const order = (id: string) => view.nodes.findIndex((node) => node.id === id);
  const sorted = [...edges].sort((a, b) => order(a.from) - order(b.from) || order(a.to) - order(b.to));
  const label = (id: string) => nodeOf(view, id)?.label ?? id;
  const inside = (edge: ViewEdge) => (edge.from !== edge.to ? "" : nodeOf(view, edge.from)!.states.some((state) => state.startsWith("in a cycle")) ? "inside the cycle" : "inside the part");
  return table(sorted.map((edge) => [label(edge.from), "->", label(edge.to), String(edge.count), inside(edge)]), [3]);
}

function workspaceBody(view: View): string[] {
  const out: string[] = [];
  for (const source of view.nodes.filter((node) => node.kind === "source")) {
    const parts = view.nodes.filter((node) => node.kind === "part" && node.group === source.group);
    out.push(`source ${source.label}   ${plural(fact(source, "files"), "code file")} · PAL maps ${fact(source, "palMaps")} · ${plural(fact(source, "entries"), "entry", "entries")}`);
    const rows = table([["PART", "FILES", "LINES", "ENTRIES", "TESTS", "REFUSALS", "PAL", "STATE"],
      ...parts.map((part) => [part.label, String(fact(part, "files")), dash(fact(part, "lines")), dash(fact(part, "entries")), part.label === "none" ? "-" : String(fact(part, "tests")),
        dash(fact(part, "raises")), fact(part, "codeFiles") ? `${fact(part, "palFiles")}/${fact(part, "codeFiles")}` : "-", marks(part)])], [1, 2, 3, 4, 5]);
    // A row past the width: its state on the line under it, by the column's name, so the columns stay columns.
    rows.forEach((row, index) => {
      const state = index ? marks(parts[index - 1]!) : "";
      if ([...row].length <= 100 || !state) out.push(row);
      else out.push(row.slice(0, row.lastIndexOf(state)).trimEnd(), `      state: ${state}`);
    });
    const ids = new Set(parts.map((part) => part.id));
    const edges = view.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
    const total = edges.reduce((sum, edge) => sum + edge.count, 0);
    out.push("", ...block("USES", [`which part uses which (${plural(total, "file-to-file use")}, counted by part)`]), ...partUses(view, edges), "");
  }
  return out;
}

/** One file: its path whole, then its counts and states (less those its group says once), then its pinned notes. */
function fileRows(node: ViewNode, indent: string, said: readonly string[] = []): string[] {
  node = { ...node, states: node.states.filter((state) => !said.includes(state)) };
  // Survey's direct measures first (what a part ranks by), then the file's counts and its file-to-file uses.
  const facts = [...measures(node), plural(fact(node, "lines"), "line"), plural(fact(node, "raises"), "refusal"), plural(fact(node, "entries"), "entry", "entries"),
    `tests ${fact(node, "tests")}`, `used by ${plural(fact(node, "usedBy"), "file")}`, `uses ${plural(fact(node, "uses"), "file")}`];
  return [`${indent}${node.label}`, `${indent}  ${[facts.join(" · "), marks(node)].filter(Boolean).join(" · ")}`, ...node.notes.map((note) => `${indent}  ${noteLine(note)}`)];
}

/** Survey's direct measures of a file, as its part screen prints them: `called from 19 files`, `calls into 18`. */
const measures = (node: ViewNode): string[] => ("calledFrom" in node.facts ? [`called from ${plural(fact(node, "calledFrom"), "file")}`, `calls into ${fact(node, "callsInto")}`] : []);

/** Each file's uses among the drawn files, one row per file that uses any. */
function fileUses(view: View, files: readonly ViewNode[]): string[] {
  const ids = new Set(files.map((file) => file.id));
  return files.flatMap((file) => {
    const used = view.edges.filter((edge) => edge.kind === "uses" && edge.from === file.id && ids.has(edge.to)).map((edge) => nodeOf(view, edge.to)!.label);
    return used.length ? [`  ${file.label} uses ${used.length}: ${used.join(", ")}`] : [];
  });
}

/** A group of files (a part, a folder): its counts, its files by folder, their uses inside it, and its uses across. */
function groupBody(view: View, label: string): string[] {
  const centre = view.nodes[0]!;
  const files = view.nodes.filter((node) => node.kind === "file");
  const head = [`${centre.label} · ${plural(fact(centre, "files"), "file")} · ${plural(fact(centre, "lines"), "line")} · ${plural(fact(centre, "entries"), "entry", "entries")} · ${plural(fact(centre, "raises"), "refusal")}${
    view.level === "part" ? ` · ${plural(fact(centre, "tests"), "test file")} reach it` : ""} · PAL ${fact(centre, "palFiles")}/${fact(centre, "codeFiles")}`, ...(centre.states.length ? [`  ${centre.states.join(", ")}`] : [])];
  const out = [...block(label, head), ""];
  const folders = [...new Set(files.map((file) => file.group))];
  out.push(...block("FILES", [`${plural(files.length, "file")} by folder, then ${view.level === "part" ? "survey's rank" : "path"} (uses: file-to-file, as survey counts them)`]));
  for (const folder of folders) {
    out.push(`  ${view.groups.find((group) => group.id === folder)?.label ?? ""}`);
    // A cycle the whole group is is said once, on the group.
    for (const file of files.filter((one) => one.group === folder)) out.push(...fileRows(file, "    ", centre.states.filter((state) => state.startsWith("in a cycle"))));
  }
  const inside = view.edges.filter((edge) => edge.kind === "uses" && edge.from.startsWith("file:") && edge.to.startsWith("file:"));
  out.push("", ...block("USES", [`inside: ${plural(inside.length, "file-to-file use")}${inside.length ? "" : " (none of these files uses another of them)"}`]), ...fileUses(view, files));
  const across = view.edges.filter((edge) => edge.kind === "uses" && !(edge.from.startsWith("file:") && edge.to.startsWith("file:")));
  const where = view.level === "folder" ? "to and from the files outside it, by their part" : "to and from the other parts";
  if (across.length) out.push("", ...block("ACROSS", [`${where} (${plural(across.reduce((sum, edge) => sum + edge.count, 0), "file-to-file use")}, counted by part)`]), ...partUses(view, across));
  return [...out, ""];
}

function fileBody(view: View): string[] {
  const centre = view.nodes.find((node) => node.kind === "file")!;
  const definitions = view.nodes.filter((node) => node.kind === "symbol" && node.group === `g:${centre.label}`);
  const out = [...block("FILE", [`${[centre.label, plural(fact(centre, "lines"), "line"), plural(fact(centre, "definitions"), "definition"), plural(fact(centre, "raises"), "refusal"), ...measures(centre)].join(" · ")} · used by ${plural(fact(centre, "usedBy"), "file")} · uses ${plural(fact(centre, "uses"), "file")}`,
    ...(centre.states.length ? [`  ${centre.states.join(", ")}`] : []), ...centre.notes.map(noteLine)]), ""];
  out.push(...block("DEFS", [`${plural(definitions.length, "definition")} by line (callers and callees: certain calls, as refs counts them)`]));
  for (const node of definitions) {
    out.push(`  ${node.place}  ${node.label}`, `    ${[`callers ${fact(node, "callers")}`, `callees ${fact(node, "callees")}`, ..."tests" in node.facts ? [`tests ${fact(node, "tests")}`] : []].join(" · ")}${marks(node) ? ` · ${marks(node)}` : ""}`,
      ...node.notes.map((note) => `    ${noteLine(note)}`));
  }
  const ids = new Set(definitions.map((node) => node.id));
  const inside = view.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  out.push("", ...block("CALLS", [`inside the file: ${plural(inside.length, "certain call link")} between its definitions`]),
    ...inside.map((edge) => `  ${nodeOf(view, edge.from)!.label} -> ${nodeOf(view, edge.to)!.label}  (${plural(edge.count, "call")}, at ${edge.place})`));
  const across = view.edges.filter((edge) => edge.kind === "calls" && (edge.from === centre.id || edge.to === centre.id));
  if (across.length) {
    const total = across.reduce((sum, edge) => sum + edge.count, 0);
    out.push("", ...block("ACROSS", [`to and from other files (${plural(total, "certain call link")}, each a caller and a callee)`]),
      ...table(across.map((edge) => edge.from === centre.id ? ["calls", nodeOf(view, edge.to)!.label, String(edge.count)] : ["called from", nodeOf(view, edge.from)!.label, String(edge.count)]), [2]));
  }
  return [...out, ""];
}

function symbolBody(view: View): string[] {
  const centre = view.nodes[0]!;
  const facts = [`callers ${fact(centre, "callers")}`, `callees ${fact(centre, "callees")}`, ..."tests" in centre.facts ? [`tests ${fact(centre, "tests")}`] : []];
  const out = [...block("SYMBOL", [`${centre.label} at ${centre.place}`, `${facts.join(" · ")}${marks(centre) ? ` · ${marks(centre)}` : ""}`, ...centre.notes.map(noteLine)]), ""];
  // Each one by its place and name, then how often and where, on the line under it.
  const row = (edge: ViewEdge, other: ViewNode) => [`  ${other.place}  ${other.label}`,
    `    ${plural(edge.count, edge.kind === "typed" ? "use" : "call")}${edge.place ? ` at ${edge.place}` : ""}${marks(other) ? ` · ${marks(other)}` : ""}`];
  const callers = view.edges.filter((edge) => edge.kind === "calls" && edge.to === centre.id);
  const callees = view.edges.filter((edge) => edge.kind === "calls" && edge.from === centre.id);
  const typed = view.edges.filter((edge) => edge.kind === "typed");
  out.push(...block("CALLERS", [`${callers.length}, certain calls into it (tests not counted)`]), ...callers.flatMap((edge) => row(edge, nodeOf(view, edge.from)!)), "");
  out.push(...block("CALLEES", [`${callees.length}, certain calls it makes into the project`]), ...callees.flatMap((edge) => row(edge, nodeOf(view, edge.to)!)), "");
  out.push(...block("TYPED", [`${typed.length === 1 ? "1 definition names" : `${typed.length} definitions name`} it as a type (an annotation, a caught exception)`]), ...typed.flatMap((edge) => row(edge, nodeOf(view, edge.from)!)), "");
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The intents view.

/** The reasons a node needs review: the yellow links that make it so, each with its sentence and place. */
function reviewReasons(view: View, node: ViewNode): string[] {
  const links = view.edges.filter((edge) => edge.states.includes("needs review") && (edge.kind === "serves" ? edge.from === node.id : edge.to === node.id) && edge.reason);
  return links.map((edge) => {
    const other = nodeOf(view, edge.kind === "serves" ? edge.to : edge.from);
    return `needs review${other && other.kind === "intent" && edge.kind !== "serves" ? ` (from ${other.label})` : ""}: ${edge.reason}${edge.place ? ` (${edge.place})` : ""}`;
  });
}

/**
 * One intent on a list: place, slug and states on a row (states under the slug when the row is too wide), its words
 * under, then where else it is listed. Why it needs review is said after the tree (`afterTree`).
 */
function intentRows(view: View, node: ViewNode, indent: string, also: readonly string[] = []): string[] {
  const label = named(node);
  const head = `${indent}${node.place}  ${label}`;
  const states = marks(node);
  const rows = `${head}  ${states}`.length <= 98 ? [`${head}  ${states}`] : [head, `${" ".repeat(head.length - label.length)}${states}`];
  return [...rows, ...(node.words ? [`${indent}  ${quoted(node.words)}`] : []), ...(also.length ? [`${indent}  (also under ${also.join(", ")})`] : [])];
}

/** Where the forest's and a path's summary stops being counts and starts saying what is open (`Open now: …`). */
function openAt(view: View): number {
  if (view.name !== "intents" || (view.level !== "forest" && view.level !== "path")) return view.summary.length;
  const at = view.summary.findIndex((line) => line.startsWith("Open now:"));
  return at < 0 ? view.summary.length : at;
}

/**
 * After the tree, under headings of their own: what is open (the summary's sentences and the commands that list it),
 * then each intent that needs review with why, a line per link.
 */
function afterTree(view: View, intents: readonly ViewNode[]): string[] {
  const out: string[] = [];
  const open = view.summary.slice(openAt(view));
  if (open.length) out.push("", ...block("OPEN", open));
  const yellow = intents.filter((node) => reviewReasons(view, node).length);
  if (yellow.length) {
    out.push("", `NEEDS REVIEW  ${plural(yellow.length, "intent")}, each with why (the reason on its link)`);
    for (const node of yellow) out.push(`  ${node.place}  ${node.label}`, ...reviewReasons(view, node).map((line) => `    ${line}`));
  }
  return out;
}

/** An intent's name and, when it writes them, its own slots: `[vat] {categories: tax}`. */
const named = (node: ViewNode): string => (nodeSlots(node) ? `${node.label} ${nodeSlots(node)}` : node.label);

/** The intents a node serves and those serving it, by the serves links of the view. */
const servesOf = (view: View, id: string) => view.edges.filter((edge) => edge.kind === "serves" && edge.from === id).map((edge) => edge.to);
const serversOf = (view: View, id: string) => view.edges.filter((edge) => edge.kind === "serves" && edge.to === id).map((edge) => edge.from);

function forestBody(view: View): string[] {
  const intents = view.nodes.filter((node) => node.kind === "intent");
  // A filter that lists no intent: its summary says so, and there is no tree.
  if (!intents.length && / --(category|domain|entity) /.test(`${view.command} `)) return [];
  const tops = intents.filter((node) => !servesOf(view, node.id).length && serversOf(view, node.id).length);
  const alone = intents.filter((node) => !servesOf(view, node.id).length && !serversOf(view, node.id).length);
  const out: string[] = [...block("SERVED", [`${plural(tops.length, "intent")} at the top, each with the intents that serve it under it`])];
  const walk = (node: ViewNode, indent: string, above: string | null, seen: ReadonlySet<string>) => {
    const also = above ? servesOf(view, node.id).filter((id) => id !== above).map((id) => nodeOf(view, id)!.label) : [];
    out.push(...intentRows(view, node, indent, also));
    for (const id of serversOf(view, node.id)) if (!seen.has(id)) walk(nodeOf(view, id)!, `${indent}  `, node.id, new Set([...seen, id]));
  };
  for (const top of tops) walk(top, "  ", null, new Set([top.id]));
  // Intents in a loop of serves links (none at the top): listed once each, so none is left out.
  const listed = new Set(out.join("\n").match(/\[[\w-]+\]/g) ?? []);
  const looped = intents.filter((node) => !listed.has(node.label) && !alone.includes(node));
  if (looped.length) out.push("", ...block("LOOPED", [`${plural(looped.length, "intent")} that serve each other with none at the top`]), ...looped.flatMap((node) => intentRows(view, node, "  ")));
  if (alone.length) out.push("", `ON THEIR OWN  ${plural(alone.length, "intent")} that serve none and that none serves`, ...alone.flatMap((node) => intentRows(view, node, "  ")));
  out.push(...afterTree(view, intents));
  return [...out, ""];
}

function pathBody(view: View): string[] {
  const intents = view.nodes.filter((node) => node.kind === "intent");
  // The intents of the path are those with a serves link from them, or none at all; the others are what they serve.
  const served = intents.filter((node) => serversOf(view, node.id).length);
  const own = intents.filter((node) => !served.includes(node) || servesOf(view, node.id).length);
  const plain = own.filter((node) => !servesOf(view, node.id).length && !serversOf(view, node.id).length);
  const out: string[] = [];
  if (served.length) {
    out.push(...block("SERVED", [`${plural(served.length, "intent")} these serve, each with those of them that serve it under it`]));
    for (const top of served) {
      out.push(...intentRows(view, top, "  "));
      for (const id of serversOf(view, top.id)) {
        const node = nodeOf(view, id)!;
        out.push(...intentRows(view, node, "    ", servesOf(view, id).filter((other) => other !== top.id).map((other) => nodeOf(view, other)!.label)));
      }
    }
  }
  if (plain.length) out.push(...(out.length ? [""] : []), `NEITHER  ${plural(plain.length, "intent")} that serve none of these and that none of these serves`, ...plain.flatMap((node) => intentRows(view, node, "  ")));
  out.push(...afterTree(view, intents));
  return [...out, ""];
}

function intentBody(view: View): string[] {
  const centre = view.nodes.find((node) => node.states.includes("if changed"))!;
  const now = centre.states.filter((state) => state !== "if changed");
  const out = [...block("INTENT", [`${named(centre)} ${centre.words ? `“${centre.words}”` : ""}`.trimEnd(), `  at ${centre.place} · ${[now.join(" · ")].filter(Boolean).join("")}`])];
  // Why it needs review now (an open dependency-impact item): the what-if's own links are below, under their rows.
  for (const line of reviewReasons({ ...view, edges: view.edges.filter((edge) => edge.kind === "reaches" && edge.to === centre.id) }, centre)) out.push(`          ${line}`);
  const marked = view.edges.filter((edge) => edge.from === centre.id && edge.kind === "marked" && !edge.to.startsWith("marker:")).map((edge) => nodeOf(view, edge.to)!);
  out.push(...block("MARKED", marked.length ? marked.map((node) => `${node.place}  ${node.label}`) : [now.includes("served by others, no marker needed") ? "nowhere: the intents that serve it are marked" : "nowhere"]));
  const cases = view.edges.filter((edge) => edge.from === centre.id && edge.kind === "contains").map((edge) => nodeOf(view, edge.to)!);
  out.push(...block("CASES", cases.length ? cases.flatMap((one) => {
    const tests = view.edges.filter((edge) => edge.kind === "proves" && edge.to === one.id).map((edge) => nodeOf(view, edge.from)!);
    return [`${one.label}${one.words ? ` “${one.words}”` : ""}${one.place ? ` at ${one.place}` : ""}`,
      ...(tests.length ? tests.flatMap((test) => [`  tested at ${test.place}`, `    ${test.label}`]) : ["  no test tagged yet"])];
  }) : [now.includes("served by others, no marker needed") ? "none: an intent others serve needs no test of its own" : "none (no proof case)"]));
  if (centre.notes.length) out.push(...block("NOTES", centre.notes.map(noteLine)));
  const serves = servesOf(view, centre.id).map((id) => nodeOf(view, id)!);
  out.push(...block("SERVES", serves.length ? serves.flatMap((node) => [`${node.label} ${node.words ? quoted(node.words) : ""}`.trimEnd(), `  at ${node.place} · ${marks(node)}`]) : ["nothing: no intent stands above it"]));
  const servers = serversOf(view, centre.id).map((id) => nodeOf(view, id)!);
  out.push(`SERVED BY ${plural(servers.length, "intent")}`);
  for (const node of servers) {
    const places = view.edges.filter((edge) => edge.kind === "marked" && edge.from === node.id).map((edge) => nodeOf(view, edge.to)!.place);
    // Its states now; that each is asked again is the IF ITS WORDS CHANGE row's.
    const now = { ...node, states: node.states.filter((state) => state !== "needs review") };
    out.push(`          ${node.label} ${node.words ? quoted(node.words) : ""}`.trimEnd(), `            at ${node.place} · ${marks(now)}`,
      ...places.map((place) => `            marked at ${place}`), ...node.notes.map((note) => `            ${noteLine(note)}`));
  }
  out.push("", ...whatIf(view, centre), "");
  return out;
}

/** IF ITS WORDS CHANGE: the four rules, a row each, with what each would ask; the rule's words under the row. */
function whatIf(view: View, centre: ViewNode): string[] {
  const yellow = view.edges.filter((edge) => edge.states.includes("needs review") && edge.reason);
  const servers = yellow.filter((edge) => edge.kind === "serves" && edge.to === centre.id);
  const code = yellow.filter((edge) => (edge.from === centre.id && (edge.kind === "marked" || edge.kind === "reaches")) || edge.kind === "proves");
  const callers = yellow.filter((edge) => edge.kind === "calls" && edge.to === centre.id);
  const rule = (edge: ViewEdge | undefined) => (edge?.reason ? `(the rule: ${/\(([^()]*)\)$/.exec(edge.reason)?.[1] ?? edge.reason})` : "");
  const markedWith = (id: string) => view.edges.filter((edge) => edge.kind === "marked" && edge.to === id && edge.from.startsWith("intent:")).map((edge) => nodeOf(view, edge.from)!.label);
  const out = ["IF ITS WORDS CHANGE   (what the review would then ask; nothing is changed by this view)",
    `  for the human   ${centre.label} itself: its new words wait for the human's agreement`,
    "    (the rule: a change to an intent's words is a wording item for the human)",
    `  for the human   ${plural(servers.length, "intent")} whose agreed words include its words: ${servers.length ? "each is asked again" : "none"}`,
    ...(servers.length ? [`    (the ${servers.length} under SERVED BY)`, `    ${rule(servers[0])}`] : []),
    `  for you         ${plural(code.length, "place")} of its code ${code.length ? "would be read again, against the new words:" : `(${centre.facts.markers ? "none of it is recorded yet" : "it has no marker"})`}`,
    // Each place on its line, what it is after it, and its name on the next (a test's name is long and whole).
    ...code.flatMap((edge) => {
      const node = nodeOf(view, edge.kind === "proves" ? edge.from : edge.to)!;
      const what = edge.kind === "proves" ? "a proof test" : node.id.startsWith("marker:") ? node.label
        : edge.kind === "marked" ? "its marked code" : edge.reason!.startsWith("a flow stage") ? "a flow stage" : "code it calls";
      return [`    ${node.place}  ${what}`, ...(node.id.startsWith("marker:") ? [] : [`      ${node.label}`])];
    }),
    ...[...new Set(code.map(rule))].map((line) => `    ${line}`),
    `  to look at      the code that calls its marked code: ${callers.length ? plural(callers.length, "caller") : `none${centre.facts.markers ? "" : " (it has no marker)"}`}`,
    ...callers.flatMap((edge) => {
      const node = nodeOf(view, edge.from)!;
      const intents = markedWith(node.id);
      return [`    ${node.place}  in ${node.label.slice(node.label.indexOf("::") + 2)}, ${plural(edge.count, "call")} up`,
        `      ${intents.length ? `marked with ${intents.join(", ")}` : "no intent is marked there"}`];
    }),
    ...(callers.length ? [`    ${rule(callers[0])}`] : [])];
  return out;
}

const BODIES: Record<View["level"], (view: View) => string[]> = {
  workspace: workspaceBody,
  part: (view) => groupBody(view, "PART"),
  folder: (view) => groupBody(view, "FOLDER"),
  file: fileBody,
  symbol: symbolBody,
  forest: forestBody,
  path: pathBody,
  intent: intentBody,
  storyboard: boardBody,
  story: storyBody,
  flow: flowBody,
  journey: journeyBody,
  access: accessBody,
  impact: impactBody,
  coverage: coverageBody,
  health: healthBody,
};

// ---------------------------------------------------------------------------------------------------------------
// The focused views: flow, access, impact, coverage.

/** The line a `path:line` place names. */
const lineOf = (place: string | null) => Number(/:(\d+)(?:-\d+)?$/.exec(place ?? "")?.[1] ?? 0);

/** An intent on a row of code: its name, its words cut to what the width leaves, its states. */
function intentLine(node: ViewNode, indent: string): string[] {
  const states = marks(node);
  const tail = states ? ` · ${states}` : "";
  // Its words whole, once per output (an intent's words are what PAL exists to show); again: the slug and its state.
  const label = named(node);
  if (!node.words) return [`${indent}${label}${tail}`];
  if (wordsSaid.has(node.id)) return [`${indent}${label}${tail} (words above)`];
  wordsSaid.add(node.id);
  const one = `${indent}${label} “${node.words}”${tail}`;
  return [...one].length <= 100 ? [one] : [`${indent}${label}${tail}`, `${indent}  “${node.words}”`];
}

/** How many refusals with no intent a routine of a view lists before it counts the rest (one more is listed, not counted). */
const REFUSALS_SHOWN = 3;
const folds = (node: ViewNode) => (node.refusals?.length ?? 0) > REFUSALS_SHOWN + 1;

/** The intents whose words this output has printed whole already (the focused views say each intent's words once). */
let wordsSaid = new Set<string>();

/** What a node of code carries, each on its own line: the intents marked in it, its notes, refusals, asides, states. */
function codeLines(view: View, node: ViewNode, indent: string, said: readonly string[] = []): string[] {
  const intents = view.edges.filter((edge) => edge.kind === "marked" && edge.to === node.id).map((edge) => nodeOf(view, edge.from)!).filter((one) => one.kind === "intent");
  const quiet = new Set([...said, ...node.refusals?.length ? [node.states.find((state) => / no intent marked$/.test(state) && state !== "no intent marked") ?? ""] : []]);
  const states = node.states.filter((state) => !quiet.has(state));
  return [
    ...intents.flatMap((intent) => intentLine(intent, indent)),
    ...(states.length ? [`${indent}${states.join(" · ")}`] : []),
    ...node.notes.map((note) => `${indent}${noteLine(note)}`),
    // A routine's refusals with no intent, the first three; the rest counted, with the command that lists them.
    ...(node.refusals ?? []).slice(0, folds(node) ? REFUSALS_SHOWN : undefined).map((one) => `${indent}refuses here, no intent marked: ${one.text} at ${one.place}${one.kind ? ` · ${one.kind}` : ""}`),
    ...(folds(node) ? [`${indent}… ${node.refusals!.length - REFUSALS_SHOWN} more in ${node.label}; every one: pal-cli survey ${(node.place ?? "").replace(/:\d+(?:-\d+)?$/, "")} --section refusals`] : []),
    ...(node.asides ?? []).flatMap((line, index) => asideRows(node, line, index, indent)),
  ];
}

/** An aside as rows: one that holds an address as written (`addresses`) is never broken inside it. */
function asideRows(node: ViewNode, line: string, index: number, indent: string): string[] {
  const address = node.addresses?.find((one) => one.aside === index);
  if (!address) return [`${indent}${line}`];
  return wholeRows(`${indent}${line.slice(0, address.at)}`, line.slice(address.at, address.end), `${indent}  `, line.slice(address.end));
}

/** A row that names a call and the code it reaches: on one line when it fits, else the definition under it. */
function callRow(indent: string, head: string, tail: string, under: string): string[] {
  const one = `${indent}${head}   ${tail}`;
  return [...one].length <= 100 ? [one] : [`${indent}${head}`, `${under}${tail}`];
}

function flowBody(view: View): string[] {
  // The handler (or the routine the flow starts at): what entries handle or reach; the picture centres the routine it
  // hands the request to.
  const start = view.edges.find((edge) => edge.kind === "handles" || (edge.kind === "reaches" && nodeOf(view, edge.from)!.kind === "entry"))?.to ?? view.picture.centre!;
  const centre = nodeOf(view, start)!;
  const into = (id: string, kind: ViewEdge["kind"]) => view.edges.filter((edge) => edge.kind === kind && edge.to === id);
  const from = (id: string, kind: ViewEdge["kind"]) => view.edges.filter((edge) => edge.kind === kind && edge.from === id);
  const entries = into(centre.id, "handles").map((edge) => nodeOf(view, edge.from)!);
  const out: string[] = [];
  const guardsOf = (entry: ViewNode) => from(entry.id, "runs first").map((edge) => nodeOf(view, edge.to)!);
  const guards = [...new Map(entries.flatMap(guardsOf).map((node) => [node.id, node])).values()];
  if (entries.length === 1) out.push(`ENTRY   ${entries[0]!.label}   ${entries[0]!.place}`);
  else if (entries.length) {
    out.push(`ENTRIES ${plural(entries.length, "entry", "entries")} share this handler`);
    for (const entry of entries) out.push(`  ${entry.label}   ${entry.place}${guardsOf(entry).length ? `   runs first: ${guardsOf(entry).map((one) => one.label).join(", ")}` : "   no guard runs first"}`);
  }
  if (entries.length) {
    if (!guards.length) out.push("RUNS FIRST none: the framework plugin reports no guard for this entry");
    else {
      out.push(`RUNS FIRST ${plural(guards.length, "guard")}, in the order the framework plugin lists them`);
      for (const guard of guards) out.push(...callRow("  ", guard.label, guard.place ?? "", "    "), ...codeLines(view, guard, "    "));
    }
    // What runs first on what the handler takes, not a guard (a body validator): by kind, each with its place.
    for (const line of [...new Set(entries.flatMap((entry) => entry.asides ?? []))]) out.push(`  ${line}`);
    out.push("");
  }
  const reached = into(centre.id, "reaches").map((edge) => ({ edge, node: nodeOf(view, edge.from)! }));
  out.push(`${entries.length ? "HANDLER" : "ROUTINE"} ${centre.label}   ${centre.place}`, ...codeLines(view, centre, "          "));
  if (!entries.length) {
    out.push(...block("REACHED", reached.length ? [`from ${plural(reached.length, "entry", "entries")}, nearest first (entry, its place, calls up to here)`] : ["from no entry within the walk up (LIMITS)"]));
    out.push(...table(reached.map(({ edge, node }) => [node.label, node.place ?? "", plural(edge.count, "call") + " up"]), []));
  }
  out.push("");
  // The calls: a tree in written order; a routine already shown is a row that says where.
  const children = (id: string) => from(id, "calls").sort((a, b) => lineOf(a.place) - lineOf(b.place) || (a.to < b.to ? -1 : 1));
  const level = new Map<string, number>([[centre.id, 0]]);
  for (let queue = [centre.id]; queue.length;) {
    const next: string[] = [];
    for (const id of queue) for (const edge of children(id)) if (!level.has(edge.to)) { level.set(edge.to, level.get(id)! + 1); next.push(edge.to); }
    queue = next;
  }
  const full = new Map<string, string>();
  const number = (id: string, prefix: string, depth: number) => {
    children(id).forEach((edge, index) => {
      const num = `${prefix}${index + 1}`;
      const node = nodeOf(view, edge.to)!;
      if (node.kind !== "symbol" || full.has(edge.to) || edge.to === centre.id || level.get(edge.to) !== depth + 1) return;
      full.set(edge.to, num);
      number(edge.to, `${num}.`, depth + 1);
    });
  };
  number(centre.id, "", 0);
  const calls = children(centre.id);
  out.push(...block("CALLS", calls.length ? [`in written order, each as the call's place -> the routine at its definition (${view.command.includes("--depth") ? "--depth" : "the default depth"})`] : ["none into the project: what it calls is counted above"]));
  const walk = (id: string, prefix: string, indent: string) => {
    children(id).forEach((edge, index) => {
      const num = `${prefix}${index + 1}`;
      const node = nodeOf(view, edge.to)!;
      const times = edge.count > 1 ? ` (${edge.count} calls)` : "";
      const head = `${num}  ${edge.place} -> ${node.label}${times}`;
      const sub = `${indent}${" ".repeat(num.length + 2)}`;
      const inside = edge.reason ? [`${sub}${edge.reason}`] : [];
      if (full.get(edge.to) === num) {
        out.push(...callRow(indent, head, node.place ?? "", `${sub}defined at `), ...inside, ...codeLines(view, node, `${sub}  `));
        walk(edge.to, `${num}.`, `${indent}  `);
      } else {
        const where = node.kind === "guard" ? "runs first, above" : edge.to === centre.id ? "the handler, above" : full.has(edge.to) ? `shown at ${full.get(edge.to)}` : node.kind === "symbol" ? "shown above" : node.place ?? "";
        out.push(...callRow(indent, head, where, `${sub}`), ...inside);
      }
    });
  };
  walk(centre.id, "", "  ");
  if (view.journey) out.push("", ...journeyLines(view.journey));
  return [...out, ""];
}

/** A bridged row's words up to the end of its address as written: what follows (`through`) goes on its own row when it must. */
const addressOf = (one: { asked: string; through?: string }): string => (one.through ? one.asked.slice(0, -one.through.length) : one.asked);

/** RENDERS and NEXT ENTRIES of a flow: the pages the handler renders, then the entries they and its redirects lead to. */
function journeyLines(journey: NonNullable<View["journey"]>): string[] {
  const out: string[] = [];
  if (journey.renders.length) {
    out.push(...block("RENDERS", [`${plural(journey.renders.length, "template")} (each where the render is written${journey.renders.some((one) => one.via.length) ? ", and the calls on the way" : ""})`]));
    for (const one of journey.renders) out.push(...callRow("  ", one.template, `at ${one.place}${one.via.length ? ` via ${one.via.join(" -> ")}` : ""}`, "    "));
  }
  if (out.length) out.push("");
  out.push(`NEXT ENTRIES  ${journey.next.length}  (what the pages' forms, links and fetches request, the redirects send to and the code's HTTP requests ask, a literal path${journey.byName ? " or an entry's name" : ""} matched to one entry${journey.byBridge ? ", or a bridge link the project declares" : ""}; each with what runs first)`);
  // A bridge link's place and address as written whole on its row, the bridge under it.
  const fromLines = (from: NonNullable<View["journey"]>["next"][number]["from"]) => [
    ...from.slice(0, 3).flatMap((one) => [...(one.bridge ? wholeRows(`    from ${one.place}  `, addressOf(one), "      ", one.through ?? "")
      : [`    from ${one.place}  ${one.asked}`]),
      ...(one.condition ? [`      ${one.condition}`] : []), ...(one.bridge ? [`      ${one.bridge}`] : [])]),
    ...(from.length > 3 ? [`    … and ${from.length - 3} more places`] : [])];
  for (const entry of journey.next) {
    out.push(...callRow("  ", entry.label, `${entry.place}${entry.handler ? `  ${entry.handler}` : ""}`, "    "), `    ${entry.first}`, ...fromLines(entry.from));
  }
  if (!journey.next.length) out.push(`  none: no literal path${journey.byName ? " or entry's name" : ""} of the pages or the redirects matches one entry`);
  if (journey.open.length) {
    const declared = journey.open.some((one) => one.bridge);
    out.push(`  not followed: ${journey.open.length} (a path or name built at run time, or no single entry matches${declared ? ", or a bridge link resolves no single entry" : ""})`);
    for (const one of journey.open.slice(0, 5)) out.push(...(one.bridge ? [...wholeRows(`    ${one.place}  `, addressOf(one), "      ", one.through ?? ""), `      ${one.why}`] : [`    ${one.place}  ${one.asked}: ${one.why}`]));
    if (journey.open.length > 5) out.push(`    … ${journey.open.length - 5} more`);
  }
  if (journey.leaves?.length) out.push("", ...leavesLines(journey.leaves.map((one) => ({ ...one, from: null }))));
  if (journey.pulled.length) {
    const total = journey.pulled.reduce((sum, one) => sum + one.requests, 0);
    out.push(`  also on the pages, from what they pull in: ${plural(total, "request")} (${journey.pulled.slice(0, 3).map((one) => `${one.template} ${one.requests}`).join(", ")}${journey.pulled.length > 3 ? `, … ${journey.pulled.length - 3} more` : ""})`,
      `    See (their requests and entries): pal-cli context ${journey.pulled[0]!.template}`);
  }
  return out;
}

/**
 * LEAVES THE SETUP: the links a declared bridge sends to a side outside this setup, by side: the side and what the
 * project wrote of it, then each link's place (and the entry it is written for, in a journey), its address as written
 * whole, and the bridge.
 */
function leavesLines(leaves: readonly { from: string | null; place: string; asked: string; side: string; about: string | null; bridge: string; through?: string }[]): string[] {
  const sides = [...new Set(leaves.map((one) => one.side))];
  const out = [`LEAVES THE SETUP  ${plural(leaves.length, "link")} to ${plural(sides.length, "side")} outside this setup, by side (each declared in a bridge)`];
  for (const side of sides) {
    const mine = leaves.filter((one) => one.side === side);
    out.push(`  ${side}${mine[0]!.about !== null ? `  ‘${mine[0]!.about}’` : ""}`);
    for (const one of mine) out.push(...wholeRows(`    ${one.from !== null ? `${one.from}   ` : ""}${one.from !== null ? "" : `${one.place}  `}`, addressOf(one), "      ", one.through ?? ""),
      `      ${one.from !== null ? `at ${one.place}: ` : ""}${one.bridge}`);
  }
  return out;
}

/**
 * The journey: its hops step by step, each `from -> to` with how the link is written and where, the conditions around
 * it; then where the walk stops, each with its place and the path as written.
 */
function journeyBody(view: View): string[] {
  const walk = view.walk;
  if (!walk) return [];
  const out: string[] = [];
  const certain = walk.hops;
  // One row per hop (an entry to the next): how each link is written and where, under it; the same hop written in
  // several places is one row with each place.
  const grouped = (hops: readonly JourneyHop[]) => {
    const rows = new Map<string, JourneyHop[]>();
    for (const hop of hops) rows.set(`${hop.step}\0${hop.from}\0${hop.to}`, [...rows.get(`${hop.step}\0${hop.from}\0${hop.to}`) ?? [], hop]);
    return [...rows.values()];
  };
  const hopLines = (hops: readonly JourneyHop[], note: string) => {
    const hop = hops[0]!;
    const back = hop.from === hop.to ? "   (back to itself)" : hop.again ? "   (listed above: not walked again)" : "";
    return [`  ${hop.step}  ${hop.from} -> ${hop.to}${back}${note}`, ...hops.slice(0, 3).flatMap((one) => {
      // A bridge link: its address as written whole, then the bridge (never a certain link).
      if (one.bridge) return [...wholeRows("       ", addressOf(one), "         ", `${one.through ?? ""}, at ${one.place}`), ...(one.condition ? [`         ${one.condition}`] : []), `         ${one.bridge}`];
      const both = `       ${one.asked}, at ${one.place}`;
      return [...([...both].length <= 100 ? [both] : [`       ${one.asked}`, `         at ${one.place}`]), ...(one.condition ? [`         ${one.condition}`] : [])];
    }), ...(hops.length > 3 ? [`       … and ${hops.length - 3} more places`] : [])];
  };
  const rows = grouped(certain);
  const bridges = certain.filter((hop) => hop.link === "bridge").length;
  const links = bridges ? `${plural(certain.length - bridges, "certain link")} and ${plural(bridges, "bridge link")}` : plural(certain.length, "certain link");
  out.push(`HOPS  ${plural(rows.length, "hop")} by ${links}, step by step (STEP  FROM -> TO, then each link as written, and where)`);
  if (!certain.length) out.push("  none: no link of this entry is a literal path that matches one entry");
  for (const hops of rows) out.push(...hopLines(hops, ""));
  if (walk.stops.length || walk.quiet.length || walk.capped || walk.still?.length) {
    out.push("", `STOPS  ${plural(walk.stops.length, "link")} PAL cannot follow, by the entry it is written for`);
    for (const stop of walk.stops) out.push(...(stop.bridge ? wholeRows(`  ${stop.from}   `, addressOf(stop), "       ", stop.through ?? "") : [`  ${stop.from}   ${stop.asked}`]), `       at ${stop.place}: ${stop.why}`);
    if (walk.quiet.length) out.push(`  ${walk.quiet.join(", ")}: no form, link, redirect or request PAL reads leads on from ${walk.quiet.length === 1 ? "it" : "them"}`);
    // An entry of a source that serves no HTTP, in a bridge's words.
    if (walk.still?.length) out.push(`  ${walk.still.join(", ")}: no site a bridge matches leads on from ${walk.still.length === 1 ? "it" : "them"}`);
    if (walk.capped) out.push("  the cap: the walk lists so many entries at most; the rest are not walked");
  }
  if (walk.leaves?.length) out.push("", ...leavesLines(walk.leaves));
  return out;
}

function accessBody(view: View): string[] {
  const out: string[] = [];
  const marked = (id: string) => view.edges.filter((edge) => edge.kind === "marked" && edge.to === id).map((edge) => nodeOf(view, edge.from)!);
  const around = view.nodes.filter((node) => node.id.startsWith("middleware:"));
  if (around.length) {
    out.push(...block("AROUND", [`${plural(around.length, "middleware entry", "middleware entries")} the framework runs around each request, before any guard`]));
    for (const node of around) out.push(`  ${node.place}   ${node.label}`, ...marked(node.id).flatMap((intent) => intentLine(intent, "    ")));
    out.push("");
  }
  const guards = view.nodes.filter((node) => node.kind === "guard");
  out.push(`GUARDS  ${plural(guards.length, "guard")}, each as written, with the intents marked in it`);
  for (const guard of guards) {
    out.push(...callRow("  ", guard.label, `${guard.place} · runs first for ${plural(guard.facts.entries ?? 0, "entry", "entries")} in ${plural(guard.facts.families ?? 0, "group")}${guard.states.length ? ` · ${guard.states.join(" · ")}` : ""}`, "    "));
    out.push(...marked(guard.id).flatMap((intent) => intentLine(intent, "    ")), ...guard.notes.map((note) => `    ${noteLine(note)}`));
  }
  const families = view.nodes.filter((node) => node.kind === "entry" && !node.id.startsWith("middleware:"));
  // A family by its first path segment only when a route family is listed (`<file> /<path>`); else by its kind.
  const routed = families.some((family) => family.label.split(" · ")[0]!.split(" ").at(-1)!.startsWith("/"));
  out.push("", `GROUPS  ${plural(families.length, "group")} of entries: each family by file and ${routed ? "first path segment" : "kind"}, split by the guards that run first`);
  // The intents that stand on a file are said once, under its first group.
  const fileSaid = new Map<string, string>();
  for (const family of families) {
    const [file, count, first] = family.label.split(" · ") as [string, string, string];
    const runs = view.edges.filter((edge) => edge.kind === "runs first" && edge.from === family.id).map((edge) => nodeOf(view, edge.to)!.label.split(" = ")[0]!);
    const states = family.states.filter((state) => !state.startsWith("no guard runs first"));
    const row = `  ${file}   ${count}   ${runs.length ? `runs first: ${runs.join(", ")}` : family.states.find((state) => state.startsWith("no guard runs first"))}`;
    // Guards too many for the row: one a line under it, in the plugin's order; no guard, its state on its own line.
    if ([...row].length <= 100) out.push(row);
    else if (runs.length) out.push(`  ${file}   ${count}   runs first:`, ...runs.map((name) => `      ${name}`));
    else out.push(`  ${file}   ${count}`, `      ${family.states.find((state) => state.startsWith("no guard runs first"))}`);
    out.push(`    ${first} at ${family.place}${states.length ? ` · ${states.join(" · ")}` : ""}`, ...(family.asides ?? []).flatMap((line, index) => asideRows(family, line, index, "    ")));
    const own = marked(family.id);
    const onFile = own.map((intent) => intent.label).join(" ");
    const fileOf = file.split(" ")[0]!;
    if (own.length && fileSaid.get(fileOf) !== onFile) out.push(`    on its file: ${onFile}`);
    if (own.length) fileSaid.set(fileOf, onFile);
  }
  // The intents on the files, once each with their words (those of the guards are under GUARDS).
  const onFiles = [...new Map(families.flatMap((family) => marked(family.id)).map((intent) => [intent.id, intent])).values()];
  if (onFiles.length) out.push("", `ON FILES  ${plural(onFiles.length, "intent")} that stand on the groups' files (declared in their PAL file or marked over their lines)`, ...onFiles.flatMap((intent) => intentLine(intent, "  ")));
  return [...out, ""];
}
function impactBody(view: View): string[] {
  const out: string[] = [];
  // The code it starts from: the picture's centre column (an intent may say "code changed" too; it is no start).
  const starts = new Set(view.picture.columns.filter((column) => column.side === "centre").flatMap((column) => column.nodes));
  const seeds = view.nodes.filter((node) => starts.has(node.id));
  const into = (id: string) => view.edges.filter((edge) => edge.to === id);
  const marked = (id: string) => into(id).filter((edge) => edge.kind === "marked").map((edge) => nodeOf(view, edge.from)!);
  const seedState = (node: ViewNode) => node.states.filter((state) => state !== "if changed" && state !== "code changed");
  if (!seeds.length) return ["CHANGED none: nothing in the code differs from the PAL record now", ""];
  out.push(...block(seeds[0]!.states.includes("code changed") ? "CHANGED" : "TARGET", seeds[0]!.states.includes("code changed")
    ? [`${plural(seeds.length, "definition")} the review's open items are about`] : [`${seeds[0]!.label}`]));
  for (const seed of seeds) {
    const lead = seed.states.includes("code changed") ? `  ${seed.label}   ${seed.place}` : `          at ${seed.place}`;
    out.push(`${lead}${seedState(seed).length ? ` · ${seedState(seed).join(" · ")}` : ""}`, ...marked(seed.id).flatMap((intent) => intentLine(intent, seed.states.includes("code changed") ? "    " : "          ")));
  }
  out.push("");
  // Callers: a tree from each target upward, in place order; entries under the code they run.
  const callers = (id: string) => into(id).filter((edge) => (edge.kind === "calls" || edge.kind === "reaches") && nodeOf(view, edge.from)!.kind !== "intent")
    .sort((a, b) => (a.place ?? "") < (b.place ?? "") ? -1 : (a.place ?? "") > (b.place ?? "") ? 1 : 0);
  const entriesOf = (id: string) => into(id).filter((edge) => edge.kind === "handles" || edge.kind === "runs first");
  const seedIds = new Set(seeds.map((seed) => seed.id));
  const total = new Set(view.edges.filter((edge) => (edge.kind === "calls" || edge.kind === "reaches") && !seedIds.has(edge.from) && ["symbol", "file"].includes(nodeOf(view, edge.from)!.kind)).map((edge) => edge.from)).size;
  out.push(...block("CALLERS", [`${plural(total, "caller")} in code, each at the line where it calls, level by level up to the entries`]));
  const shown = new Set<string>(seeds.map((seed) => seed.id));
  const walk = (id: string, indent: string) => {
    for (const edge of entriesOf(id)) {
      const entry = nodeOf(view, edge.from)!;
      // An aside that holds an address as written (a bridge link into it) goes on its own rows, under the entry.
      const whole = new Set((entry.addresses ?? []).map((one) => one.aside));
      out.push(`${indent}entry ${entry.label} at ${entry.place}${edge.kind === "runs first" ? " · runs it first, before the handler" : ""}${(entry.asides ?? []).filter((_, index) => !whole.has(index) && !whole.has(index - 1)).map((line) => ` · ${line}`).join("")}`,
        ...(entry.asides ?? []).flatMap((line, index) => (whole.has(index) || whole.has(index - 1) ? asideRows(entry, line, index, `${indent}  `) : [])));
    }
    for (const edge of callers(id)) {
      const caller = nodeOf(view, edge.from)!;
      const verb = caller.kind === "test" ? "test " : "";
      const times = edge.kind === "reaches" ? ` reads it${edge.count > 1 ? ` (${edge.count} reads)` : ""}` : edge.count > 1 ? ` (${edge.count} calls)` : "";
      const yellow = edge.states.length ? ` · ${edge.states.join(", ")}` : "";
      const states = caller.states.length ? ` · ${caller.states.join(" · ")}` : "";
      if (shown.has(caller.id)) { out.push(`${indent}${edge.place}  ${caller.label}${times}, shown above${yellow}`); continue; }
      shown.add(caller.id);
      out.push(`${indent}${edge.place}  ${verb}${caller.label}${times}${yellow}${states}`);
      walk(caller.id, `${indent}  `);
    }
  };
  for (const seed of seeds) {
    if (seeds.length > 1) out.push(`  ${seed.label}`);
    walk(seed.id, seeds.length > 1 ? "    " : "  ");
  }
  if (!total && !view.edges.some((edge) => edge.kind === "handles" || edge.kind === "runs first")) out.push("  none in code: no certain call names it (search before treating it as unused)");
  out.push("");
  // The callers rolled up by file, most callers first: where a change lands, how far up it goes, what tests it.
  const files = view.groups.filter((group) => group.facts?.callers).sort((a, b) => b.facts!.callers! - a.facts!.callers! || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  if (files.length) {
    out.push(...block("BY FILE", [`${plural(files.length, "file")} ${files.length === 1 ? "holds" : "hold"} the ${plural(total, "caller")} above, most callers first: the entries above them in this tree, and the test functions that call one of them directly`]));
    // The last cell is free in a table: its numbers are set right here.
    const tests = files.map((group) => String(group.facts!.testsDirect ?? 0));
    const width = Math.max(5, ...tests.map((one) => one.length));
    out.push(...table([["FILE", "CALLERS", "ENTRIES", "TESTS".padStart(width)], ...files.map((group, at) => [group.label, String(group.facts!.callers), String(group.facts!.entries ?? 0), tests[at]!.padStart(width)])], [1, 2]), "");
  }
  const reached = view.edges.filter((edge) => edge.kind === "reaches" && seeds.some((seed) => seed.id === edge.from) && nodeOf(view, edge.to)!.kind === "intent");
  const own = seeds.flatMap((seed) => marked(seed.id));
  const intents = [...new Set(reached.map((edge) => edge.to))];
  out.push(...block("INTENTS", [`${plural(intents.length, "intent")} reached (a change here reaches their marked code), ${plural(own.length, "intent")} marked in it (above)`]));
  for (const id of intents) {
    out.push(...intentLine(nodeOf(view, id)!, "  "));
    for (const edge of reached.filter((one) => one.to === id)) out.push(`    ${seeds.length > 1 ? `from ${nodeOf(view, edge.from)!.label}: ` : ""}${edge.reason}`);
  }
  out.push("");
  for (const seed of seeds) {
    const f = seed.facts;
    const direct = f.testsDirect ?? 0, further = f.testFilesFurther ?? 0;
    out.push(...block(seeds.length > 1 && seed !== seeds[0] ? "" : "TESTS", [`${seeds.length > 1 ? `${seed.label}: ` : ""}${direct || further ? `${direct ? `${plural(direct, "test function")} ${direct === 1 ? "calls" : "call"} it directly` : "no test function calls it directly"}${f.testsTagged ? ` (${f.testsTagged} tagged as proof)` : ""}${further ? `; ${further}${direct ? " more" : ""} test ${further === 1 ? "file reaches" : "files reach"} it within 3 calls` : ""}` : "none reach it within 3 certain calls"}`]));
    if ("typed" in f) out.push(`        ${plural(f.typed!, "place")} name${f.typed === 1 ? "s" : ""} it as a type (a parameter, a return or a variable annotation)`);
  }
  return [...out, ""];
}
function coverageBody(view: View): string[] {
  const of = (node: ViewNode, part: string, whole: string) => `${fact(node, part)}/${fact(node, whole)}`;
  const cells = (node: ViewNode) => [of(node, "palFiles", "files"), of(node, "governed", "raises"), of(node, "inReach", "entries"), of(node, "proven", "intents")];
  const head = ["PAL", "GOVERNED", "IN REACH", "PROVEN"];
  const out: string[] = [];
  for (const [label, kind, what] of [["PARTS", "part", "by survey's parts (the rows add up to the totals above)"], ["FOLDERS", "folder", "each folder's own files, most refusals no intent governs first"]] as const) {
    const rows = view.nodes.filter((node) => node.kind === kind);
    if (!rows.length) continue;
    out.push(...block(label, [`${plural(rows.length, kind)}, ${what}`]));
    const lines = table([[kind.toUpperCase(), ...head, "STATE"], ...rows.map((node) => [node.label, ...cells(node), node.states.join(" · ")])], [1, 2, 3, 4]);
    // A row past the width: its state on the line under it, so the columns stay columns.
    lines.forEach((line, index) => {
      const node = index ? rows[index - 1]! : null;
      const state = node ? node.states.join(" · ") : "";
      if ([...line].length <= 100 || !state) out.push(line);
      else out.push(line.slice(0, line.lastIndexOf(state)).trimEnd(), `      state: ${state}`);
    });
    out.push("");
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The storyboard view.

/** A roll-up in words: its word, how many decisions and in what state, then the notes pinned over it and beneath. */
export function rollupLine(word: string, rollup: Rollup): string {
  if (!rollup.decisions) return `${word} · no decision serves it yet`;
  const parts = [rollup.tested ? `${rollup.tested} tested` : "", rollup.agreed ? `${rollup.agreed} agreed` : "", rollup.proposed ? `${rollup.proposed} proposed` : "",
    rollup.openHuman ? `${rollup.openHuman} open for the human` : "", rollup.openAgent ? `${rollup.openAgent} open for you` : "",
    rollup.needsReview ? `${rollup.needsReview} ${rollup.needsReview === 1 ? "needs" : "need"} review` : "", rollup.unmarked ? `${rollup.unmarked} not marked yet` : "",
    rollup.noProof ? `${rollup.noProof} with no proof case` : ""].filter(Boolean);
  const notes = [rollup.doubts ? plural(rollup.doubts, "doubt") : "", rollup.alarms ? plural(rollup.alarms, "security or vulnerability note") : ""].filter(Boolean);
  return `${word} · ${plural(rollup.decisions, "decision")}${sharedWords(rollup)}: ${parts.join(", ")}${notes.length ? ` · ${notes.join(", ")}` : ""}`;
}

/** Most other stories a roll-up names; the rest are counted. */
const SHARED_NAMED = 2;

/** " (2 also in [a])": the decisions beneath it that also belong to another story, at most two of those by name. */
export function sharedWords(rollup: Rollup): string {
  const shared = rollup.shared;
  if (!shared) return "";
  return ` (${shared.decisions} also in ${storyList(shared.stories)})`;
}

/** Stories by name, at most two, then how many more: "[a]", "[a] and [b]", "[a], [b] and 2 more". */
function storyList(stories: readonly string[]): string {
  const named = stories.slice(0, SHARED_NAMED).map((one) => `[${one}]`);
  const rest = stories.length - named.length;
  return rest ? `${named.join(", ")} and ${rest} more` : named.length === 2 ? `${named[0]} and ${named[1]}` : named[0]!;
}

/** A story's two facts of its serves links, when they hold: no feature serves it; another story holds all its decisions. */
export function storyFactLines(node: Pick<ViewNode, "onlyDecisions" | "alsoBeneath">): string[] {
  return [...(node.onlyDecisions ? [`no feature serves it: ${plural(node.onlyDecisions, "decision")} ${node.onlyDecisions === 1 ? "serves" : "serve"} it directly`] : []),
    ...(node.alsoBeneath?.length ? [`every decision beneath it is also beneath ${storyList(node.alsoBeneath)}`] : [])];
}

/**
 * A storyboard node's states with why each "open" is open, in review's words: "open for the human: wording changed".
 * A node with no reason known keeps its states as they are.
 */
export function reasonedStates(node: Pick<ViewNode, "states" | "openFor">): string[] {
  const why = node.openFor;
  if (!why) return node.states;
  return node.states.map((state) => state === "open: for the human" && why.human ? `open for the human: ${why.human.join(" and ")}`
    : state === "open: for you" && why.you ? `open for you: ${why.you.join(" and ")}` : state);
}

/** What waits on a story or a feature itself (not beneath it), in review's words: "itself open for the human: …". */
export function ownOpen(node: Pick<ViewNode, "openFor">): string[] {
  const why = node.openFor;
  if (!why) return [];
  return [[...(why.human ? [`open for the human: ${why.human.join(" and ")}`] : []), ...(why.you ? [`open for you: ${why.you.join(" and ")}`] : [])].join("; ")].map((line) => `itself ${line}`);
}

/**
 * A story or a feature: place and name on a row, its words whole under it, its roll-up, a story's facts, its notes.
 * With `own` (one intent in its stories), also what waits on it itself.
 */
function headRows(node: ViewNode, indent: string, sub: string, lead = "", own = false): string[] {
  return [`${indent}${lead}${node.place}  ${named(node)}`, ...(node.words ? [`${sub}“${node.words}”`] : []),
    ...(node.rollup ? [`${sub}${rollupLine(node.states[0] ?? "", node.rollup)}`] : []), ...(own ? ownOpen(node).map((line) => `${sub}${line}`) : []),
    ...storyFactLines(node).map((line) => `${sub}${line}`), ...node.notes.map((note) => `${sub}${noteLine(note)}`)];
}

/** A decision: name and state on a row (why it is open, when it is), its words under it (whole, or cut on a list), where it is marked, its notes. */
function decisionRows(node: ViewNode, indent: string, sub: string, lead = "", alone = false, whole = false): string[] {
  const label = `${indent}${lead}${named(node)}`;
  const states = `${alone ? "a decision · " : ""}${marks({ ...node, states: reasonedStates(node) })}`;
  const marked = node.enforced?.marked ?? [];
  return [...(`${label}  ${states}`.length <= 98 ? [`${label}  ${states}`] : [label, `${sub}${states}`]), ...(node.words ? [`${sub}${whole ? `“${node.words}”` : quoted(node.words)}`] : []),
    ...(node.enforced ? [marked.length ? `${sub}marked at ${marked[0]}${marked.length > 1 ? ` and ${plural(marked.length - 1, "more place")}` : ""}` : `${sub}no code is marked for it yet`] : []),
    ...node.notes.map((note) => `${sub}${noteLine(note)}`)];
}

/** The nodes that serve one, in the order the story happens. */
const partsOf = (view: View, id: string) => serversOf(view, id).map((one) => nodeOf(view, one)!).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

/**
 * What serves a node, numbered in the order the story happens (1, 2, then 1.1 under 1): a feature with its roll-up
 * and what serves it, a decision with its state and where it is marked. A node met again says where it was shown.
 * `whole` (one intent in its stories, read in full): every sentence whole, and what waits on each feature itself.
 */
function storyRows(view: View, id: string, prefix: string, indent: string, shown: Map<string, string>, depth = Infinity, whole = false): string[] {
  const out: string[] = [];
  const top = nodeOf(view, id)!;
  partsOf(view, id).forEach((node, index) => {
    const num = `${prefix}${index + 1}`;
    const sub = `${indent}${" ".repeat(num.length + 1)}  `;
    const others = servesOf(view, node.id).filter((one) => one !== id).map((one) => nodeOf(view, one)!.label);
    const also = others.length ? [`${sub}also part of ${others.join(", ")}`] : [];
    if (shown.has(node.id)) { out.push(`${indent}${num} ${named(node)}  shown at ${shown.get(node.id)}`); return; }
    shown.set(node.id, num);
    if (node.storyLevel === "decision") { out.push(...decisionRows(node, indent, sub, `${num} `, top.storyLevel === "story", whole), ...also); return; }
    out.push(...headRows(node, indent, sub, `${num} `, whole), ...also);
    if (depth > 1) out.push(...storyRows(view, node.id, `${num}.`, `${indent}  `, shown, depth - 1, whole));
  });
  return out;
}

function boardBody(view: View): string[] {
  if (!view.nodes.length) return [];
  const out: string[] = [];
  const filtered = / --(category|domain|entity) /.test(`${view.command} `);
  const heads = (group: string) => view.nodes.filter((node) => node.group === group || (view.outline?.groupsOf?.[node.id] ?? []).includes(group));
  const story = (node: ViewNode, indent: string, domain: string | null) => {
    const sub = `${indent}  `;
    const count = domain ? node.inDomains?.find((one) => one.domain === domain)?.decisions : undefined;
    out.push(...headRows(node, indent, sub), ...(count !== undefined && node.rollup?.decisions ? [`${sub}${count} of ${plural(node.rollup.decisions, "decision")} in this domain (by their categories or an intent they serve)`] : []),
      ...(filtered && node.filed !== undefined && node.rollup ? [`${sub}${node.filed} of ${plural(node.rollup.decisions, "decision")} ${view.title.slice(view.title.indexOf(", ") + 2)}`] : []),
      // A filter: each story with its first level of features.
      ...(filtered ? storyRows(view, node.id, "", sub, new Map(), 1) : []));
  };
  const domains = view.groups.filter((group) => group.kind === "domain");
  if (filtered) {
    const stories = view.nodes.filter((node) => node.storyLevel === "story");
    if (stories.length) {
      out.push(`STORIES  ${plural(stories.length, "story", "stories")}, each with its first level of features, in the order the story happens`);
      for (const node of stories) story(node, "  ", null);
    }
  } else if (domains.length) {
    out.push(`DOMAINS  ${plural(domains.length, "domain")}, each with the stories told in it (a story told in two is under each)`);
    for (const group of domains) {
      out.push(`  ${group.label}`);
      for (const node of heads(group.id)) story(node, "    ", group.id.slice("domain:".length));
    }
  }
  const unfiled = heads("section:not-filed");
  if (!filtered && unfiled.length) {
    out.push(...(out.length ? [""] : []), `NOT FILED  ${plural(unfiled.length, "story", "stories")} in no domain`);
    for (const node of unfiled) story(node, "  ", null);
  }
  if (!filtered && !view.nodes.some((node) => node.storyLevel === "story")) {
    out.push(...(out.length ? [""] : []), "STORIES  none yet: no intent written in the workspace map is served by another");
  }
  const loose = heads("section:no-story");
  if (loose.length) {
    out.push(...(out.length ? [""] : []), `FEATURES IN NO STORY  ${plural(loose.length, "feature")} others serve that ${loose.length === 1 ? "serves" : "serve"} no story (written outside the workspace map)`);
    for (const node of loose) story(node, "  ", null);
    out.push(`  ${loose.length === 1 ? "It serves" : "Each serves"} no story yet: add ^^ [<story>] under ${loose.length === 1 ? "it" : "each"} when it belongs to one.`);
  }
  if (!filtered && view.counts?.standAlone) {
    // The first few by name and place; the JSON's alone list holds every one (the Next step says so).
    // Each as a decision row of a story has it: its state words (why it is open) and its sentence whole.
    const alone = view.alone ?? [];
    const row = (one: (typeof alone)[number]): ViewNode => ({ id: `intent:${one.slug}`, kind: "intent", label: `[${one.slug}]`, words: one.words ?? null, place: one.place, group: null,
      states: one.states ?? [], notes: [], facts: {}, open: "", ...(one.openFor ? { openFor: one.openFor } : {}) });
    out.push("", `STAND ALONE  ${plural(view.counts.standAlone, "decision")} ${view.counts.standAlone === 1 ? "serves" : "serve"} nothing and nothing serves ${view.counts.standAlone === 1 ? "it" : "them"}`,
      ...alone.slice(0, ALONE_NAMED).flatMap((one) => decisionRows(row(one), "  ", "    ", `${one.place}  `, false, true)), ...(alone.length > ALONE_NAMED ? [`  and ${alone.length - ALONE_NAMED} more`] : []));
  }
  return [...out, ""];
}

function storyBody(view: View): string[] {
  const centre = nodeOf(view, view.picture.centre!)!;
  const out: string[] = [];
  const kind = centre.storyLevel === "story" ? "STORY" : centre.storyLevel === "feature" ? "FEATURE" : "DECISION";
  if (centre.storyLevel !== "story") {
    // Each path up to a story, the story first.
    const paths: string[][] = [];
    const up = (id: string, path: string[]) => {
      const above = servesOf(view, id);
      if (!above.length) { paths.push(path); return; }
      for (const one of above) if (!path.includes(one)) up(one, [one, ...path]);
    };
    up(centre.id, [centre.id]);
    const toStory = paths.filter((path) => nodeOf(view, path[0]!)!.storyLevel === "story");
    if (toStory.length) {
      out.push(`IN STORIES  ${plural(toStory.length, "path")} up to ${plural(centre.stories?.length ?? 0, "story", "stories")}, the story first`);
      for (const path of toStory.slice(0, 10)) out.push(`  ${path.map((id) => nodeOf(view, id)!.label).join(" > ")}`);
      if (toStory.length > 10) out.push(`  … ${toStory.length - 10} more paths`);
    } else {
      out.push(`IN NO STORY  no intent above ${centre.label} is a story${paths.some((path) => path.length > 1) ? `; its paths up end at ${[...new Set(paths.map((path) => nodeOf(view, path[0]!)!.label))].join(", ")}` : ""}`);
      out.push(`  To hang it on one: name the story in pal/_map.pal, then add ^^ [<story>] under ${paths.some((path) => path.length > 1) ? "the top of each path" : centre.label}.`);
    }
    out.push("");
  }
  if (centre.storyLevel === "decision") out.push(kind, ...decisionRows(centre, "  ", "    ", "", false, true));
  else out.push(kind, ...headRows(centre, "  ", "    ", "", true));
  const parts = partsOf(view, centre.id);
  if (parts.length) {
    const features = parts.filter((node) => node.storyLevel === "feature").length;
    out.push("", `${centre.storyLevel === "story" ? "FEATURES" : "SERVED BY"}  ${[features ? plural(features, "feature") : "", parts.length - features ? plural(parts.length - features, "decision") : ""].filter(Boolean).join(" and ")} ${parts.length === 1 ? "serves" : "serve"} it, in the order the story happens`);
    out.push(...storyRows(view, centre.id, "", "  ", new Map(), Infinity, true));
  }
  return [...out, ""];
}

/** The storyboard's state words, each said once in a block of their own when the output prints it, in this order. */
const STATE_WORDS: readonly { word: string; found: RegExp; meaning: string; raw?: true }[] = [
  { word: "proposed", found: /\bproposed\b/, meaning: "its words, or a decision's beneath it, wait for the human's agreement" },
  { word: "agreed", found: /\bagreed\b/, meaning: "the human agreed to its words; on a story or feature: all agreed, not all tested" },
  { word: "tested", found: /\btested\b/, meaning: "every case of it has a test tagged with it (pal-cli verify --run runs them)" },
  { word: "code changed", found: /\bcode changed\b/, meaning: "its marked code changed since the human agreed to it" },
  { word: "no proof case", found: /\bno proof case\b/, meaning: "none of its cases (the examples it lists) has a test tagged with it" },
  { word: "needs review", found: /\bneeds? review\b/, meaning: "something it is linked to changed; the human looks again (pal-cli review)" },
  { word: "open", found: /\bopen\b/, meaning: "an item waits for the human or for you, the agent working here; why follows the colon" },
  { word: "not broken down", found: /\bnot broken down\b/, meaning: "no decision serves it yet" },
  // A story's or a feature's counts: the first three split its decisions, the rest overlap them.
  { word: "counts", found: /\b\d+ decisions?(?: \([^)]*\))?: \d+ /, meaning: "tested, agreed (not all tested) and proposed sum to its decisions; others overlap" },
  // Notes the agent left in the code beside an intent, in writing/note's words for each tag.
  { word: "[doubt]", found: /(?:^|\s)\[doubt\]|\b\d+ doubts?\b/m, meaning: "an agent's note in the code beside it: behavior that may be unintended", raw: true },
  { word: "[missing-test]", found: /(?:^|\s)\[missing-test\]|\b\d+ missing-tests?\b/m, meaning: "an agent's note in the code beside it: what no test proves yet", raw: true },
  { word: "[<kind>]", found: /(?:^|\s)\[(?!doubt\]|missing-test\])[\w-]+(?:, [\w-]+)*\]\s+at \S+:\d+/m, meaning: "any other note an agent left in the code beside it, of that kind", raw: true },
];

/** The note words of STATES when an output prints a note written in a PAL file: where a note on an intent is written. */
const PAL_NOTE_WORDS: ReadonlyMap<string, string> = new Map([
  ["[doubt]", "a note on it, written in its PAL block or in the code beside it: behavior that may be unintended"],
  ["[missing-test]", "a note on it, written in its PAL block or in the code beside it: what no test proves yet"],
  ["[<kind>]", "any other note on it, written in its PAL block or in the code beside it, of that kind"],
]);

/**
 * STATES: the state words this storyboard text prints, each with what it means in one line; none when it prints none.
 * Read from the printed rows less what the project wrote (sentences, notes, slugs, places), so a word in a sentence
 * is not taken for a state.
 */
export function statesBlock(body: readonly string[]): string[] {
  const printed = body.map((line) => line.replace(/“[^”]*(”|$)|‘[^’]*(’|$)|\[[^\]]*\]|\S+:\d+(?:-\d+)?/g, " ")).join("\n")
    .replace(/“[^”]*”|‘[^’]*’/gs, " ");
  // A note's tag is read where it heads a note or counts notes on a row, never inside the project's quoted words.
  const rows = body.map((line) => line.replace(/“[^”]*(”|$)|‘[^’]*(’|$)/g, " ")).join("\n").replace(/“[^”]*”|‘[^’]*’/gs, " ");
  const said = STATE_WORDS.filter(({ found, raw }) => found.test(raw ? rows : printed));
  // A note printed at a PAL file's line was written in an intent's block: the note words say both places.
  const inPal = body.some((line) => /’ at \S+\.pal:\d+/.test(line));
  return said.length ? ["", ...block("STATES", said.map(({ word, meaning }) => `${word}: ${inPal ? PAL_NOTE_WORDS.get(word) ?? meaning : meaning}`))] : [];
}
