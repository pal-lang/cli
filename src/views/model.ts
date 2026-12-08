/**
 * The view model `pal-view/1`: one picture of facts PAL already holds, read by every renderer (text, Mermaid; HTML
 * later). A view is a projection: no clustering, no model, no inferred edge, no randomness, no timestamp. The same
 * mapping and record give the same view, byte for byte. Builders (`codebase.ts`, `intents.ts`) make one; renderers
 * (`text.ts`, `mermaid.ts`) read nothing else.
 *
 * Beside the fields the schema names (schema, name, title, target, legend, groups, nodes, edges, limits, omitted),
 * a view carries what its text needs and no renderer may compute: `level` (which of the view's forms it is),
 * `question` (the VIEW line), `command` (the whole command that prints it), `summary` (its counts, as sentences) and
 * `next` (the steps that end its text).
 */

export const VIEW_SCHEMA = "pal-view/1";

export type ViewName = "codebase" | "intents" | "flow" | "journey" | "access" | "impact" | "coverage" | "storyboard" | "health";

export type NodeKind = "source" | "part" | "folder" | "file" | "symbol" | "entry" | "guard" | "intent" | "case" | "test";
export type EdgeKind = "contains" | "uses" | "calls" | "typed" | "serves" | "marked" | "proves" | "handles" | "runs first" | "reaches" | "leads to";
export type Colour = "red" | "yellow" | "dim";
/**
 * The forms: the codebase view's levels, the intents view's whole forest, the intents under a path, one intent; the
 * flow of one entry or one routine, the access table, the impact of a symbol or of what differs from the record, and
 * the coverage tables; the storyboard (the whole board, or a filter of it), and one intent in its stories.
 */
export type ViewLevel = "workspace" | "part" | "folder" | "file" | "symbol" | "forest" | "path" | "intent" | "flow" | "journey" | "access" | "impact" | "coverage" | "storyboard" | "story" | "health";

/**
 * A pinned note, on the node it sits beside: its tag, its first alarm category (`security`, `vulnerability`, or null),
 * its words. `categories` and `entities`: its slots' names, present only when it writes them (an addition to
 * `pal-view/1`; a reader that does not know them reads `category` as before).
 */
/** `written`: `pal` for a note written in an intent's block of a PAL file; absent for a note in code. */
export interface ViewNote { tag: string; category: string | null; categories?: readonly string[]; entities?: readonly string[]; words: string; place: string; written?: "pal" }

/** A view note's categories: its `categories`, or its one alarm `category`. */
export function viewCategories(note: Pick<ViewNote, "category" | "categories">): readonly string[] {
  return note.categories ?? (note.category ? [note.category] : []);
}

/** A view note's slots as the source writes them, `{categories: …} {entities: …}`; `""` when it carries none. */
export function viewSlots(note: Pick<ViewNote, "category" | "categories" | "entities">): string {
  const categories = viewCategories(note);
  const entities = note.entities ?? [];
  return [categories.length ? `{categories: ${categories.join(", ")}}` : "", entities.length ? `{entities: ${entities.join(", ")}}` : ""].filter(Boolean).join(" ");
}

export interface ViewNode {
  id: string;
  kind: NodeKind;
  label: string;
  /** An intent's or a case's words; null for code. */
  words: string | null;
  /** `path:line` (or `path:line-line`); null for a group of files. */
  place: string | null;
  group: string | null;
  /** Phrases from the view's fixed list (`STATES`), in the order the text prints them. */
  states: string[];
  notes: ViewNote[];
  facts: Record<string, number>;
  /** The whole command that opens it. */
  open: string;
  /** The refusals in its code that no intent's marker governs, as context's REFUSES lists them: the code's text and place,
   * and its kind in words when its source refuses in more than one way. */
  refusals?: { text: string; place: string; kind?: string }[];
  /** Sentences that count what its rows leave out (the calls that leave the project, by name), printed under it. */
  asides?: string[];
  /**
   * The asides that hold an address as written (a site a declared bridge matches): which aside, and where in it the
   * address starts and ends. The text never breaks a row inside it.
   */
  addresses?: { aside: number; at: number; end: number }[];
  /**
   * An intent's filing, present only when it has one (an addition to `pal-view/1`): its own categories, its entities
   * (stated on it, or named in its marked code at a place), the categories it reaches through what it serves (nearest
   * first, with the intent that carries each), and the domains of both, own or through.
   */
  filing?: ViewFiling;
  /**
   * The storyboard view's, on intent nodes (additions to `pal-view/1`): its level in the stories, derived from the serves
   * links and the place it is written (`story`, `feature`, `decision`); whether a story is it or above it; the stories
   * above it, nearest first.
   */
  storyLevel?: "story" | "feature" | "decision";
  inStory?: boolean;
  stories?: string[];
  /** Its position among the children of the parent it is shown under (a story or a feature in no story: among those). */
  order?: number;
  /** A story's or a feature's roll-up over the distinct decisions beneath it (its state is the roll-up's word). */
  rollup?: Rollup;
  /** A story on the whole board: each domain it is listed under, and how many decisions beneath it are in that domain. */
  inDomains?: { domain: string; decisions: number }[];
  /** A story or a feature on a filtered board: how many decisions beneath it the filter files. */
  filed?: number;
  /**
   * A story no feature serves: how many decisions serve it directly (absent when a feature serves it, or nothing does).
   * A fact read from the serves links, never a fault: a story's features usually stand between it and its decisions.
   */
  onlyDecisions?: number;
  /**
   * A story every decision beneath which is also beneath each of these other stories, in written order (absent when
   * no other story holds them all). A fact, never a fault.
   */
  alsoBeneath?: string[];
  /** A decision in one intent's storyboard: its marked places and its proof tests, by place (never code text). */
  enforced?: { marked: string[]; tests: { test: string; place: string }[] };
  /**
   * The storyboard's, on an intent with an open item of its own (an addition to `pal-view/1`): why, for the human and
   * for you, in the words review uses for each item (`wording changed`, `its code changed since its last review`).
   */
  openFor?: OpenFor;
}

/** Why an intent is open, by who closes it: a few words per item, each said once. */
export interface OpenFor { human?: string[]; you?: string[] }

/**
 * The state of the decisions beneath a story or a feature, each decision counted once: tested (every case has a tagged
 * test), agreed (agreed, not all cases tested, or no case), proposed (its words or a case not agreed yet); those with an
 * open item by who closes it, those that need review, those with no marker yet; the pinned notes over it and beneath it
 * (doubts, and notes filed security or vulnerability).
 */
export interface Rollup {
  decisions: number;
  tested: number;
  agreed: number;
  proposed: number;
  openHuman: number;
  openAgent: number;
  needsReview: number;
  unmarked: number;
  doubts: number;
  alarms: number;
  /** The decisions beneath it with no proof case (none of their cases has a test tagged with it); absent when none. */
  noProof?: number;
  /**
   * The decisions beneath it that are also beneath another story (a decision serving features of two stories), and
   * those other stories in written order; absent when none is. Totals over the board count each decision once.
   */
  shared?: { decisions: number; stories: string[] };
}

/** Most decisions that stand alone the storyboard's text names, each with its place; the JSON's `alone` lists every one. */
export const ALONE_NAMED = 5;

/** The storyboard's counts over the whole workspace. */
export interface StoryboardCounts { stories: number; features: number; decisions: number; featuresInNoStory: number; standAlone: number }

/** An intent node's filing, as `decisions --json` gives it. */
export interface ViewFiling {
  categories: string[];
  entities: { name: string; how: "stated" | "code"; at?: { file: string; line: number } }[];
  domains: { domain: string; how: "own" | "through" }[];
  through: { category: string; via: string }[];
}

/** A node's own slots as its PAL writes them (stated entities only), `{categories: …} {entities: …}`; `""` for none. */
export function nodeSlots(node: Pick<ViewNode, "filing">): string {
  if (!node.filing) return "";
  const entities = node.filing.entities.filter(({ how }) => how === "stated").map(({ name }) => name);
  return [node.filing.categories.length ? `{categories: ${node.filing.categories.join(", ")}}` : "", entities.length ? `{entities: ${entities.join(", ")}}` : ""].filter(Boolean).join(" ");
}

export interface ViewEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  states: string[];
  /** A whole sentence when a state needs one. */
  reason: string | null;
  count: number;
  place: string | null;
}

/**
 * A group: a source, a folder, a file or a part (codebase), a PAL file, or an intent's own code (intents, one intent).
 * `open`: the whole command that prints what the group holds as a view of its own, when there is one (a folder, a file).
 * The intents view adds, only when an intent of it is filed, the glossary's entries its nodes name: a `domain` (its
 * `categories` in the glossary's order), a `category` and an `entity`, each with its title as `label` and its
 * `description`; no node is grouped under them (a node's `filing` names them). The storyboard groups its stories under
 * their domains, and under a `section` (a heading of the view's own: the stories in no domain, the features in no story).
 */
export interface ViewGroup { id: string; kind: "source" | "folder" | "file" | "part" | "intent" | "domain" | "category" | "entity" | "section"; label: string; parent: string | null; open?: string;
  /** A glossary entry's title, as a screen shows its name (the storyboard's domains and categories). */
  title?: string;
  /** Counts a view rolls up by group (impact: the callers in a file, the entries they lead to, the tests that call them). */
  facts?: Record<string, number>;
  /** A glossary entry's words. */
  description?: string;
  /** A domain's categories, by name. */
  categories?: string[] }

/** One column of a picture: its heading and its nodes, in the model's order; `group`: the group it shows, if one. */
export interface PictureColumn { side: "left" | "centre" | "right" | "below"; heading: string; nodes: string[]; group?: string }

/**
 * How an outline of the view nests its nodes: under the node each links to by `nest` (an intent under each intent it
 * serves), and, with `alone`, the nodes with no such link at all last, under that heading.
 */
export interface Outline { nest: EdgeKind; alone?: string;
  /** A node listed under more groups than its own (a story told in two domains): every group it is listed under, by node id. */
  groupsOf?: Record<string, string[]> }

/**
 * How a picture of the view lays its nodes out in columns, by rule (the HTML renderer draws it): the node it is about
 * in the centre (or none, for an overview), what links to it on one side, what it links to on the other, and what it
 * holds below. The builder places every node; a renderer only draws.
 */
export interface Picture { centre: string | null; columns: PictureColumn[] }

/**
 * The picture of any other node of the view, by its links: the column headings, and which end of a link the node is
 * for each side (`from`: the links that start at it).
 */
export interface Around { left: { heading: string; end: "from" | "to" }; right: { heading: string; end: "from" | "to" } }

/**
 * One row of what a change to an intent's words would reopen (the one-intent form): the node the review would then
 * ask about, the link that reaches it, who would close it, the review's rule, the row's sentence, and the states the
 * what-if adds to the node and to the link (the node's states without them are its state now).
 */
export interface WhatIfRow {
  owner: "for the human" | "for you" | "to look at";
  rule: string;
  node: string;
  link: { from: string; to: string; kind: EdgeKind } | null;
  reason: string;
  adds: string[];
  linkAdds: string[];
}

export interface LegendRow { state: string; colour: Colour; meaning: string }

/** What a format could not show, and the command that shows it (text is never cut, so only a diagram has these). */
export interface Omitted { format: "mermaid"; shown: number; of: number; what: string; by: string; command: string }

/** A step that ends the text: its label, what it opens, and the whole command. */
/** `Next`: the one recommended action (the health view's). */
export interface NextStep { label: "Next" | "Open" | "See" | "List" | "How"; what: string; command: string }

export interface View {
  schema: typeof VIEW_SCHEMA;
  name: ViewName;
  title: string;
  /** The target as given after the view's name (`app/services`, `!slug`, `app --part core`); null: the whole workspace. */
  target: string | null;
  level: ViewLevel;
  question: string;
  command: string;
  summary: string[];
  legend: LegendRow[];
  groups: ViewGroup[];
  nodes: ViewNode[];
  edges: ViewEdge[];
  limits: string[];
  omitted: Omitted[];
  next: NextStep[];
  /** The picture of this level, by rule (what the HTML draws first). */
  picture: Picture;
  /** How a picture of any other node of the view reads its links. */
  around: Around;
  /** The one-intent form only: what a change to its words would reopen, a row per node. */
  whatIf?: WhatIfRow[];
  /** How an outline nests the nodes, when they nest (the intents view); none: by groups only. */
  outline?: Outline;
  /** The journey view only: its hops, where the walk stops, and whether it reached its cap. */
  walk?: import("./journey.js").JourneyWalk;
  /** The flow view only: the templates its routines render and the entries its pages and redirects lead to. */
  journey?: FlowJourney;
  /** The storyboard's whole-board levels only: its counts over the workspace. */
  counts?: StoryboardCounts;
  /**
   * The storyboard's whole board only: every decision that stands alone (serves nothing, nothing serves it), in written
   * order, with its words, its states and why it is open (`openFor`) as a decision row of a story has them.
   */
  alone?: { slug: string; place: string; words?: string | null; states?: string[]; openFor?: OpenFor }[];
  /** The health view only: its counts, each from the command that prints it (an addition to `pal-view/1`). */
  health?: import("./health.js").HealthFacts;
}

/**
 * Where a request leads after its handler, from hard links only: the templates the handler renders (in its body or
 * within a few certain calls), then the entries the rendered pages' forms, links and fetches request and the code's
 * redirects send to (a literal path matched to one entry), each with what runs first; the rest counted and placed.
 */
export interface FlowJourney {
  renders: { template: string; place: string; in: string | null; via: string[] }[];
  next: { label: string; place: string; handler: string | null; first: string; open: string;
    /**
     * `bridge`: a bridge link (declared in the bridges file, never a certain link), the bridge in words. `through`:
     * on a bridge link, the end of `asked` after its address as written (the name it was read through and where that
     * is bound), so the text keeps the address whole on its row and prints the place whole on the next.
     */
    from: { place: string; asked: string; condition: string | null; bridge?: string; through?: string }[] }[];
  /** Links that reach no single entry: several entries, none, or a path built at run time; each placed. `bridge`: a declared link that resolves none. */
  open: { place: string; asked: string; why: string; bridge?: true; /** As on `from`: the end of `asked` after its address. */ through?: string }[];
  /** Links a declared bridge sends to a side outside this setup: the side, its state and `about` as written, the bridge in words. */
  leaves?: { place: string; asked: string; side: string; state: string; about: string | null; bridge: string; /** As on `from`. */ through?: string }[];
  /** Some entry is reached by a bridge link. */
  byBridge?: true;
  /** Requests of the templates the rendered pages pull in (a layout's menu), counted per template. */
  pulled: { template: string; requests: number }[];
  /** Some link is written by an entry's name (matched to the entries of that name), not by a literal path. */
  byName?: true;
}

/** An intent's states in every view that shows intents (the intents view's own list). */
const INTENT_STATES = ["agreed", "proposed", "1 case not agreed yet", "N cases not agreed yet", "code changed", "no proof case", "tested", "N of N cases tested",
  "served by N", "served by others, no marker needed", "open: for you", "open: for the human", "needs review", "if changed", "outside this filter"] as const;
const INTENT_COLOURS: Record<string, Colour> = { proposed: "red", "1 case not agreed yet": "red", "N cases not agreed yet": "red", "code changed": "red", "open: for you": "red",
  "open: for the human": "red", "if changed": "red", "needs review": "yellow" };
/** What code carries in every view: its open items in the review report, and the notes pinned in it in a category. */
const CODE_STATES = ["1 open item", "N open items", "1 security note", "N security notes", "1 vulnerability note", "N vulnerability notes"] as const;
const CODE_COLOURS: Record<string, Colour> = { "1 open item": "red", "N open items": "red", "1 security note": "yellow", "N security notes": "yellow", "1 vulnerability note": "yellow",
  "N vulnerability notes": "yellow" };

/** Every view's states: the fixed phrases, a number written N. An unknown state is a test failure (`validate`). */
export const STATES: Record<ViewName, readonly string[]> = {
  codebase: ["no PAL file", "in a cycle of N files", "no test reaches it", ...CODE_STATES],
  intents: [...INTENT_STATES],
  flow: [...INTENT_STATES, ...CODE_STATES, "1 refusal, no intent marked", "N refusals, no intent marked", "no intent marked", "1 call below, not followed",
    "N calls below, not followed"],
  access: [...INTENT_STATES, ...CODE_STATES, "no guard runs first", "no guard runs first under an area-wide intent", "no intent marked in its guards", "no intent marked"],
  impact: [...INTENT_STATES, ...CODE_STATES, "walk stopped here"],
  coverage: ["no PAL file", "rank N of N by refusals no intent governs"],
  journey: [],
  storyboard: [...INTENT_STATES, "not broken down", "open"],
  health: [],
};

/** Each state's colour, when it has one (colour only repeats the text). */
export const COLOURS: Record<ViewName, Record<string, Colour>> = {
  codebase: { ...CODE_COLOURS, "no PAL file": "dim" },
  intents: { ...INTENT_COLOURS },
  flow: { ...INTENT_COLOURS, ...CODE_COLOURS, "1 refusal, no intent marked": "yellow", "N refusals, no intent marked": "yellow", "no intent marked": "dim" },
  access: { ...INTENT_COLOURS, ...CODE_COLOURS, "no guard runs first under an area-wide intent": "yellow", "no intent marked in its guards": "dim", "no intent marked": "dim" },
  impact: { ...INTENT_COLOURS, ...CODE_COLOURS },
  coverage: { "no PAL file": "dim", "rank N of N by refusals no intent governs": "yellow" },
  journey: {},
  storyboard: { ...INTENT_COLOURS, open: "red", "not broken down": "dim" },
  health: {},
};

/** The fixed form of a state: each number written N (`in a cycle of 42 files` is `in a cycle of N files`). */
export const stateForm = (state: string): string => state.replace(/\b\d+\b/g, "N");

/** The colour a state has in its view, if any. */
export function colourOf(name: ViewName, state: string): Colour | null {
  return COLOURS[name][stateForm(state)] ?? COLOURS[name][state] ?? null;
}

/** The strongest colour of a list of states: red over yellow over dim. */
export function strongest(name: ViewName, states: readonly string[]): Colour | null {
  const colours = new Set(states.map((state) => colourOf(name, state)));
  return colours.has("red") ? "red" : colours.has("yellow") ? "yellow" : colours.has("dim") ? "dim" : null;
}

/** `n thing` or `n things`. */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Edges in the one order every view keeps: by `from`, then `to`, then kind. */
export function edgeOrder(a: ViewEdge, b: ViewEdge): number {
  return byText(a.from, b.from) || byText(a.to, b.to) || byText(a.kind, b.kind);
}

/** The problems of a view: an unknown state, an edge to an undeclared node, a duplicate id, an unsorted edge list. */
export function validate(view: View): string[] {
  const problems: string[] = [];
  if (view.schema !== VIEW_SCHEMA) problems.push(`schema ${String(view.schema)}`);
  if (!(view.name in STATES)) problems.push(`unknown view ${String(view.name)}`);
  const known = new Set(STATES[view.name] ?? []);
  const ids = new Set<string>();
  for (const node of view.nodes) {
    if (ids.has(node.id)) problems.push(`duplicate node ${node.id}`);
    ids.add(node.id);
    for (const state of node.states) if (!known.has(stateForm(state)) && !known.has(state)) problems.push(`node ${node.id}: unknown state "${state}"`);
    if (node.group !== null && !view.groups.some((group) => group.id === node.group)) problems.push(`node ${node.id}: undeclared group ${node.group}`);
    if (!/^pal-cli /.test(node.open)) problems.push(`node ${node.id}: open is no command`);
    for (const note of node.notes) if (!/:\d+$/.test(note.place)) problems.push(`node ${node.id}: note place ${note.place}`);
  }
  const groups = new Set<string>();
  for (const group of view.groups) {
    if (groups.has(group.id)) problems.push(`duplicate group ${group.id}`);
    groups.add(group.id);
    if (group.parent !== null && !view.groups.some((one) => one.id === group.parent)) problems.push(`group ${group.id}: undeclared parent ${group.parent}`);
  }
  view.edges.forEach((edge, index) => {
    if (!ids.has(edge.from)) problems.push(`edge ${index}: undeclared from ${edge.from}`);
    if (!ids.has(edge.to)) problems.push(`edge ${index}: undeclared to ${edge.to}`);
    for (const state of edge.states) if (!known.has(stateForm(state)) && !known.has(state)) problems.push(`edge ${index}: unknown state "${state}"`);
    if (edge.states.length && edge.reason === null && edge.states.includes("needs review")) problems.push(`edge ${index}: needs review without a reason`);
    if (index > 0 && edgeOrder(view.edges[index - 1]!, edge) > 0) problems.push(`edge ${index}: out of order`);
  });
  for (const step of view.next) if (!/^pal-cli /.test(step.command)) problems.push(`next step "${step.what}": no command`);
  for (const cut of view.omitted) if (!/^pal-cli /.test(cut.command)) problems.push(`omitted ${cut.what}: no command`);
  for (const group of view.groups) if (group.open !== undefined && !/^pal-cli /.test(group.open)) problems.push(`group ${group.id}: open is no command`);
  // A picture places each node of the view once, the centre in the centre column.
  const placed = new Set<string>();
  if (view.picture.centre !== null && !ids.has(view.picture.centre)) problems.push(`picture: undeclared centre ${view.picture.centre}`);
  for (const column of view.picture.columns) for (const id of column.nodes) {
    if (!ids.has(id)) problems.push(`picture ${column.heading}: undeclared node ${id}`);
    if (placed.has(id)) problems.push(`picture ${column.heading}: ${id} placed twice`);
    placed.add(id);
  }
  if (view.picture.centre !== null && !view.picture.columns.some((column) => column.side === "centre" && column.nodes.includes(view.picture.centre!))) problems.push("picture: the centre is in no centre column");
  const byId = new Map(view.nodes.map((node) => [node.id, node]));
  for (const row of view.whatIf ?? []) {
    const node = byId.get(row.node);
    if (!node) { problems.push(`what-if: undeclared node ${row.node}`); continue; }
    for (const state of row.adds) if (!node.states.includes(state)) problems.push(`what-if ${row.node}: adds "${state}" it does not carry`);
    const link = row.link ? view.edges.find((edge) => edge.from === row.link!.from && edge.to === row.link!.to && edge.kind === row.link!.kind) : null;
    if (row.link && !link) problems.push(`what-if ${row.node}: no link ${row.link.from} -> ${row.link.to}`);
    for (const state of row.linkAdds) if (link && !link.states.includes(state)) problems.push(`what-if ${row.node}: its link does not carry "${state}"`);
  }
  return problems;
}

/**
 * What a diagram of the view shows: at most `MAX_NODES` nodes and `MAX_EDGES` edges. Over that, the nodes with the
 * most uses (the counts of the edges they touch; ties by id), and the heaviest edges among them (ties by order).
 * Pure: the builder records the cut in `omitted` with the command that shows the rest, the Mermaid renderer draws it.
 */
export const MAX_NODES = 60;
export const MAX_EDGES = 150;

export interface DiagramCut { nodes: ViewNode[]; edges: ViewEdge[]; cutNodes: number; cutEdges: number }

export function diagramCut(view: Pick<View, "nodes" | "edges">, drawn: (node: ViewNode) => boolean = () => true, first: (node: ViewNode) => number = () => 0): DiagramCut {
  const candidates = view.nodes.filter(drawn);
  const weight = new Map<string, number>();
  for (const edge of view.edges) {
    weight.set(edge.from, (weight.get(edge.from) ?? 0) + edge.count);
    weight.set(edge.to, (weight.get(edge.to) ?? 0) + edge.count);
  }
  const ranked = [...candidates].sort((a, b) => first(b) - first(a) || (weight.get(b.id) ?? 0) - (weight.get(a.id) ?? 0) || byText(a.id, b.id));
  const kept = new Set((candidates.length > MAX_NODES ? ranked.slice(0, MAX_NODES) : candidates).map((node) => node.id));
  const nodes = view.nodes.filter((node) => kept.has(node.id));
  const among = view.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to));
  const heaviest = among.length > MAX_EDGES
    ? new Set([...among].sort((a, b) => b.count - a.count || edgeOrder(a, b)).slice(0, MAX_EDGES)) : new Set(among);
  const edges = among.filter((edge) => heaviest.has(edge));
  return { nodes, edges, cutNodes: candidates.length - nodes.length, cutEdges: view.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to)).length - edges.length };
}

/**
 * The forest's groups a diagram can hold: each top intent with the intents that serve it, whole, the groups with a red
 * or yellow member first, then in PAL order, while the nodes stay within the size rule.
 */
export function forestGroups(view: Pick<View, "nodes" | "edges">): { shown: string[]; left: string[]; nodes: Set<string> } {
  const serves = view.edges.filter((edge) => edge.kind === "serves");
  const tops = view.nodes.filter((node) => node.kind === "intent" && serves.some((edge) => edge.to === node.id) && !serves.some((edge) => edge.from === node.id));
  const members = (top: string) => [top, ...serves.filter((edge) => edge.to === top).map((edge) => edge.from)];
  const loud = (id: string) => strongest("intents", view.nodes.find((node) => node.id === id)?.states ?? []) !== null;
  const ranked = [...tops].sort((a, b) => Number(members(b.id).some(loud)) - Number(members(a.id).some(loud)) || view.nodes.indexOf(a) - view.nodes.indexOf(b));
  const nodes = new Set<string>();
  const shown: string[] = [];
  const left: string[] = [];
  let links = 0;
  for (const top of ranked) {
    const own = members(top.id);
    const added = own.filter((id) => !nodes.has(id)).length;
    const edges = serves.filter((edge) => edge.to === top.id).length;
    if (nodes.size + added > MAX_NODES || links + edges > MAX_EDGES) { left.push(top.id); continue; }
    for (const id of own) nodes.add(id);
    links += edges;
    shown.push(top.id);
  }
  return { shown, left, nodes };
}

/** A view's JSON as `--json` prints it inside the envelope: the model, fields in the schema's order. */
export function viewJson(view: View): View {
  return {
    schema: view.schema, name: view.name, title: view.title, target: view.target, level: view.level, question: view.question, command: view.command,
    summary: view.summary, legend: view.legend, groups: view.groups, nodes: view.nodes, edges: view.edges, limits: view.limits,
    omitted: view.omitted, next: view.next, picture: view.picture, around: view.around, ...(view.outline ? { outline: view.outline } : {}),
    ...(view.whatIf ? { whatIf: view.whatIf } : {}), ...(view.journey ? { journey: view.journey } : {}), ...(view.walk ? { walk: view.walk } : {}),
    ...(view.counts ? { counts: view.counts } : {}), ...(view.alone ? { alone: view.alone } : {}), ...(view.health ? { health: view.health } : {}),
  };
}

/** Each node once, in the order of the ids given; nodes the view does not have are skipped. */
export function pictureColumn(side: PictureColumn["side"], heading: string, ids: Iterable<string>, has: (id: string) => boolean, placed: Set<string>): PictureColumn {
  const nodes: string[] = [];
  for (const id of ids) if (has(id) && !placed.has(id)) { placed.add(id); nodes.push(id); }
  return { side, heading, nodes };
}

/** One row of the views' list. `page: false`: the view has text and JSON only, no diagram and no HTML page. */
export interface ViewRow { name: ViewName; question: string; command: string; page?: false }

/** The views, one row each with its whole command and the question it answers: `survey --view` and its JSON. */
export const VIEWS: readonly ViewRow[] = [
  { name: "codebase", question: "what the workspace is made of: its sources, their parts, and which part uses which", command: "pal-cli survey --view codebase" },
  { name: "intents", question: "every intent by what it serves, what is open, and what a change to one would reopen", command: "pal-cli survey --view intents" },
  { name: "storyboard", question: "each story, its features in written order, and how settled its decisions are", command: "pal-cli survey --view storyboard" },
  { name: "flow", question: "how one request travels: what runs first, its handler, what it calls in order", command: "pal-cli survey --view flow" },
  { name: "journey", question: "how a journey goes from one entry to the next: forms, links, redirects, requests", command: "pal-cli survey --view journey" },
  { name: "access", question: "which guard and which intents stand before each group of entries", command: "pal-cli survey --view access" },
  { name: "impact", question: "what a symbol or your change reaches: callers up to the entries, intents, tests", command: "pal-cli survey --view impact changed" },
  { name: "coverage", question: "where the map ends: PAL files, governed refusals, entries and proofs, by folder", command: "pal-cli survey --view coverage" },
  { name: "health", question: "how far the adoption has come: mapped, agreed, proven, open, problems; one next step", command: "pal-cli survey --view health", page: false },
];

/**
 * The views a workspace is shown: every one, when a source has a framework that serves HTTP or a template engine on;
 * else no journey (it follows forms, links, redirects and requests, and there are none), and the flow says how a call
 * travels from an entry. The storyboard is listed once the workspace's PAL has a `^^` line (`stories`): before, every
 * intent is a decision and it has nothing to show (it still runs, and the docs name it).
 */
export function viewsFor(web: boolean, stories = true): readonly ViewRow[] {
  const listed = stories ? VIEWS : VIEWS.filter((one) => one.name !== "storyboard");
  if (web) return listed;
  return listed.filter((one) => one.name !== "journey").map((one) => (one.name === "flow" ? { ...one, question: "how a call travels from one entry: what runs first, its handler, what it calls in order" } : one));
}
