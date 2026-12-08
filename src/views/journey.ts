/**
 * The journey view: how a journey goes from one entry to the next. From one entry, the entries its NEXT ENTRIES links
 * reach (the flow view's: the forms, links and fetches of the pages its code renders, the paths handed to them, its
 * redirects and the HTTP requests its code sends, each a literal path matched to one entry), breadth first, each entry
 * once, up to a stated cap. A link whose path is built at run time (a value in it, an address from elsewhere) is where
 * the walk stops, said with its place and its text as written. Hard links only: no target is offered for it.
 */
import { type EntryPoint, httpOf } from "../engine/entry-points.js";
import { bridgesOf } from "../engine/bridges.js";
import type { Mapping } from "../engine/mapping.js";
import { entryLinks, MAX_FLOW_DEPTH, workspaceEntries } from "./flow.js";
import { RENDER_DEPTH } from "../engine/templates.js";
import { shell, type ReviewFacts } from "./facts.js";
import { type Around, edgeOrder, type NextStep, type Picture, pictureColumn, plural, type View, type ViewEdge, type ViewGroup, type ViewNode, VIEW_SCHEMA } from "./model.js";
import { entryWord, exactEntries, oneEntryProblem, routeWord } from "./routes.js";
import { BRIDGE_STEP, bridgeLimit } from "../cli/bridge-words.js";

/** The entries a journey lists at most: past them the walk stops and says so. */
export const JOURNEY_CAP = 30;

export interface JourneyOptions {
  review: ReviewFacts;
  /** `--depth`, as the flow view's: how many certain calls from each entry's handler a link is followed (NEXT ENTRIES). */
  depth?: number;
}

/** One hop of the walk: from an entry to the next, how the link is written and where, and the conditions around it. */
export interface JourneyHop {
  step: number;
  from: string;
  to: string;
  /** A certain link (a literal path matched to one entry), or a bridge link: declared in the bridges file, never certain. */
  link: "certain" | "bridge";
  /** A bridge link: the bridge in words (`by bridge desk_to_ledger (pal-bridges.toml:20)`). */
  bridge?: string;
  /** How the link is written: kind, method and path (`form POST /account/login`). */
  asked: string;
  /** A bridge link: the end of `asked` after its address as written (the name it was read through, and where). */
  through?: string;
  place: string;
  condition: string | null;
  /** The entry was listed before: the hop is printed, the entry is not walked again. */
  again?: true;
}

/** Where the walk cannot go on: a link from an entry that is built at run time or reaches no single entry. */
export interface JourneyStop { from: string; place: string; asked: string; why: string; /** A declared bridge's link that resolves no single entry. */ bridge?: true; /** As on a hop. */ through?: string }

/** Where the walk leaves the setup: a link a declared bridge sends to a side outside it, with the side and the bridge. */
export interface JourneyLeave { from: string; place: string; asked: string; side: string; state: string; about: string | null; bridge: string; /** As on a hop. */ through?: string }

/**
 * What the entries walked lead to deeper than the walk's depth, within `MAX_FLOW_DEPTH` certain calls: the pages they
 * render there and the entries their links reach there (none of them reached by the walk); `null` at the deepest walk.
 */
export interface JourneyDeeper { depth: number; pages: string[]; entries: string[]; command: string }

export interface JourneyWalk { hops: JourneyHop[]; stops: JourneyStop[]; capped: boolean; quiet: string[]; depth: number; deeper?: JourneyDeeper;
  /** The links to sides outside this setup, by a declared bridge (only with a bridges file). */
  leaves?: JourneyLeave[];
  /** Entries of a source that serves no HTTP, reached by a bridge link, from which no site PAL reads leads on. */
  still?: string[] }

/** The one entry a target names: a route at exactly that path, or the entry declared on a line. */
function startOf(mapping: Mapping, target: string): EntryPoint | { problem: string } {
  const entries = workspaceEntries(mapping).filter((entry) => entry.handler);
  const word = routeWord(target);
  if (word) {
    const exact = exactEntries(entries, word);
    if (!exact.length) return { problem: oneEntryProblem("flow", entries, word).replace("--view flow", "--view journey").replace("a flow starts at one entry", "a journey starts at one entry") };
    if (exact.length > 1) return { problem: `${exact.length} entries have the path ${word.text} (${exact.map((entry) => entry.label).join(", ")}): give one with its method.\n  Run (the first): pal-cli survey --view journey ${entryWord(exact[0]!)}` };
    return exact[0]!;
  }
  const place = /^(.*?):(\d+)$/.exec(target);
  const at = place ? entries.find((entry) => entry.file === place[1] && entry.range.start.line === Number(place[2])) : undefined;
  if (at) return at;
  return { problem: `a journey starts at one entry: give its route (/x or 'GET /x') or the line it is declared on (path:line).\n  List (every entry, with its place): pal-cli survey --section entry-points` };
}

export function journeyView(mapping: Mapping, target: string, options: JourneyOptions): View | { problem: string } {
  const start = startOf(mapping, target);
  if ("problem" in start) return start;
  const depth = options.depth ?? RENDER_DEPTH;
  const entries = workspaceEntries(mapping);
  const keyOf = (entry: EntryPoint) => `${entry.file}:${entry.range.start.line}`;
  const byPlace = new Map(entries.map((entry) => [keyOf(entry), entry]));
  const nodes = new Map<string, ViewNode>();
  const groups = new Map<string, ViewGroup>();
  const edges: ViewEdge[] = [];
  const nodeOf = (entry: EntryPoint, step: number): string => {
    const id = `entry:${keyOf(entry)}`;
    if (!nodes.has(id)) {
      const group = `g:${entry.file}`;
      if (!groups.has(group)) groups.set(group, { id: group, kind: "file", label: entry.file, parent: null });
      nodes.set(id, { id, kind: "entry", label: entry.label, words: null, place: keyOf(entry), group, states: [], notes: [], facts: { step },
        open: `pal-cli survey --view flow ${entryWord(entry)}` });
    }
    return id;
  };
  const walk: JourneyWalk = { hops: [], stops: [], capped: false, quiet: [], depth };
  const walked: EntryPoint[] = [];
  nodeOf(start, 0);
  const seen = new Set([keyOf(start)]);
  let frontier: EntryPoint[] = [start];
  for (let step = 1; frontier.length; step++) {
    const next: EntryPoint[] = [];
    for (const from of frontier) {
      walked.push(from);
      const links = entryLinks(mapping, from, depth);
      if (!links || (!links.next.length && !links.open.length && !links.leaves?.length)) {
        if (!httpOf(mapping, from.source).length && bridgesOf(mapping).found) (walk.still ??= []).push(from.label);
        else walk.quiet.push(from.label);
        continue;
      }
      for (const row of links.next) {
        const to = byPlace.get(row.place);
        if (!to) continue;
        const again = seen.has(keyOf(to));
        if (!again && seen.size >= JOURNEY_CAP) { walk.capped = true; continue; }
        const toId = nodeOf(to, step);
        for (const one of row.from) {
          walk.hops.push({ step, from: from.label, to: to.label, link: one.bridge ? "bridge" : "certain", ...(one.bridge ? { bridge: one.bridge } : {}), asked: one.asked, ...(one.through ? { through: one.through } : {}), place: one.place, condition: one.condition, ...(again ? { again: true as const } : {}) });
          edges.push({ from: nodeOf(from, step - 1), to: toId, kind: "leads to", states: [], reason: one.bridge ?? null, count: 1, place: one.place });
        }
        if (!again) { seen.add(keyOf(to)); next.push(to); }
      }
      for (const one of links.open) walk.stops.push({ from: from.label, place: one.place, asked: one.asked, why: one.why, ...(one.bridge ? { bridge: true as const } : {}), ...(one.through ? { through: one.through } : {}) });
      for (const one of links.leaves ?? []) (walk.leaves ??= []).push({ from: from.label, ...one });
    }
    frontier = next;
  }
  // Deeper than the walk: the pages the entries walked render and the entries their links reach, within the flow's
  // deepest walk, that this walk did not reach. Said with the command that walks that deep; never a silent zero.
  if (depth < MAX_FLOW_DEPTH) {
    const pages = new Set<string>();
    const deeper = new Set<string>();
    for (const from of walked) {
      const near = entryLinks(mapping, from, depth);
      const far = entryLinks(mapping, from, MAX_FLOW_DEPTH);
      if (!far) continue;
      const shown = new Set((near?.renders ?? []).map((one) => one.template));
      for (const one of far.renders) if (!shown.has(one.template)) pages.add(one.template);
      for (const row of far.next) {
        const to = byPlace.get(row.place);
        if (to && !seen.has(keyOf(to)) && !(near?.next ?? []).some((one) => one.place === row.place)) deeper.add(to.label);
      }
    }
    if (pages.size || deeper.size) walk.deeper = { depth: MAX_FLOW_DEPTH, pages: [...pages].sort(), entries: [...deeper].sort(), command: `pal-cli survey --view journey ${shell(target)} --depth ${MAX_FLOW_DEPTH}` };
  }
  const bridges = walk.hops.filter((hop) => hop.link === "bridge").length;
  const certain = walk.hops.length - bridges;
  const steps = Math.max(0, ...walk.hops.map((hop) => hop.step));
  const reached = seen.size - 1;
  const leaves = walk.leaves?.length ?? 0;
  // A bridge said anywhere in the walk: the summary, the LIMITS line and the step to the bridges lens.
  const bridged = bridges > 0 || leaves > 0 || walk.stops.some((stop) => stop.bridge);
  const summary = [
    `(a hop is a link written in the code or a page it renders: a literal path matched to one entry${bridged ? ", or a bridge link the project declares" : ""}; breadth first, each entry walked once)`,
    `From ${start.label}: ${plural(reached, "entry", "entries")} reached in ${plural(steps, "step")}, by ${bridges ? `${plural(certain, "certain link")} and ${plural(bridges, "bridge link")}` : plural(certain, "certain link")}, each link within ${plural(depth, "certain call")} of an entry's handler.`,
    ...(walk.deeper ? [`Deeper than ${depth} calls (up to ${walk.deeper.depth}), the entries walked render ${plural(walk.deeper.pages.length, "more page")}${walk.deeper.entries.length ? ` and link to ${plural(walk.deeper.entries.length, "more entry", "more entries")} (${walk.deeper.entries.slice(0, 3).join(", ")}${walk.deeper.entries.length > 3 ? `, … ${walk.deeper.entries.length - 3} more` : ""})` : ""}: --depth ${walk.deeper.depth} walks them.`] : []),
    walk.stops.length || walk.capped || walk.quiet.length || walk.still?.length
      ? `The walk stops at ${[...(walk.stops.length ? [plural(walk.stops.length, "link") + " PAL cannot follow (STOPS)"] : []), ...(walk.quiet.length || walk.still?.length ? [plural(walk.quiet.length + (walk.still?.length ?? 0), "entry", "entries") + " that link nowhere PAL reads"] : []), ...(walk.capped ? [`the cap of ${JOURNEY_CAP} entries`] : [])].join(", and ")}.`
      : "The walk ends: no entry on the way has a link left.",
    ...(leaves ? [`It leaves the setup by ${plural(leaves, "link")} to ${plural(new Set(walk.leaves!.map((one) => one.side)).size, "side")} a bridge declares (LEAVES THE SETUP).`] : []),
  ];
  // Only what applied to this walk, one line each; the longer words are in the views topic (More, under LIMITS).
  const limits = [
    `The walk follows NEXT ENTRIES from each entry's handler, within ${plural(depth, "certain call")} (--depth).`,
    "A hop is a literal path (or a name or default bound to one) that matches one entry.",
    ...(walk.capped ? [`It lists ${JOURNEY_CAP} entries at most.`] : []),
    ...(walk.stops.length ? ["A path built at run time is a stop, said with its place.",
      "What a browser or another service does between two entries is not in the code."] : []),
    ...(bridged ? [bridgeLimit(mapping)] : []),
  ];
  const firstStop = walk.stops[0];
  const next: NextStep[] = [
    ...(walk.deeper ? [{ label: "See" as const, what: `the journey ${walk.deeper.depth} calls deep`, command: walk.deeper.command }] : []),
    { label: "See", what: `how ${start.label} travels inside its handler`, command: `pal-cli survey --view flow ${entryWord(start)}` },
    ...(firstStop ? [{ label: "Open" as const, what: "the first stop, the code that writes its path", command: `pal-cli context ${shell(firstStop.place)}` }] : []),
    ...(bridged ? [BRIDGE_STEP] : []),
  ];
  const startId = `entry:${keyOf(start)}`;
  const byStep = new Map<number, string[]>();
  for (const node of nodes.values()) if (node.id !== startId) byStep.set(node.facts.step ?? 1, [...byStep.get(node.facts.step ?? 1) ?? [], node.id]);
  const placed = new Set<string>([startId]);
  const has = (id: string) => nodes.has(id);
  const picture: Picture = { centre: startId, columns: [
    { side: "centre" as const, heading: "where the journey starts", nodes: [startId] },
    ...[...byStep].sort(([a], [b]) => a - b).map(([step, ids]) => pictureColumn(step === 1 ? "right" : "below", `step ${step}`, ids, has, placed)),
  ].filter((one) => one.nodes.length) };
  const unique = new Map<string, ViewEdge>();
  for (const edge of edges) { const key = `${edge.from}\0${edge.to}\0${edge.place}`; if (!unique.has(key)) unique.set(key, edge); }
  return {
    schema: VIEW_SCHEMA, name: "journey", title: `journey: ${target}`, target, level: "journey",
    question: `journey: the entries ${start.label} leads to, link by link, each with where the link is written`,
    command: `pal-cli survey --view journey ${shell(target)}${options.depth !== undefined ? ` --depth ${depth}` : ""}`, summary, legend: LEGEND, groups: [...groups.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    nodes: [...nodes.values()], edges: [...unique.values()].sort(edgeOrder), limits, omitted: [], next, picture, around: AROUND, walk,
  };
}

const LEGEND: View["legend"] = [
];

const AROUND: Around = { left: { heading: "the entries that lead to it", end: "to" }, right: { heading: "the entries it leads to", end: "from" } };
