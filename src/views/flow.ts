/**
 * The flow view: how one request travels. From an entry the framework plugin reports (its method and path), the
 * guards it runs first in the plugin's order, its handler, then what the handler calls in written order, level by
 * level: certain calls only, each with its own `path:line`. Calls that leave the project or that PAL cannot place are
 * counted on their stage, not drawn. On each routine: the intents marked in it, its raises no intent marks, its pinned
 * notes and its open items. A routine that is no entry's handler starts the flow itself, with the entries that reach it.
 */
import { callClass, callKnown, callSites, signatureCalls } from "../engine/calls.js";
import type { SymbolRef } from "../engine/declarations.js";
import { checksWords, entryPoints, type EntryPoint, guardsOf, httpOf } from "../engine/entry-points.js";
import { repoFile } from "../engine/ids.js";
import { reliedOn } from "../engine/dependency-impact.js";
import { enclosingSymbol } from "../engine/intents.js";
import { mainEntries } from "../engine/mains.js";
import type { Mapping } from "../engine/mapping.js";
import { siteRefs } from "../engine/refs.js";
import { ENTRY_DEPTH, entriesReaching } from "../engine/structure.js";
import { CALLABLE, CodeReader, contextCommand, symbolNodeId } from "./code.js";
import { type ReviewFacts, shell } from "./facts.js";
import { type Around, edgeOrder, type FlowJourney, type NextStep, type Picture, pictureColumn, plural, type View, type ViewEdge, type ViewGroup, type ViewNode, VIEW_SCHEMA } from "./model.js";
import { entryOf, hasTemplates, outboundFrom, outboundIn, type PathLink, pulledIn, reachedFrom, RENDER_DEPTH, type RedirectFact, sourceCallees, templateOf, writtenIn } from "../engine/templates.js";
import { siteBridge } from "../engine/bridge-links.js";
import { bridgesOf } from "../engine/bridges.js";
import { aboutWords, BRIDGE_STEP, bridgeLimit, bridgeWords, reachWords } from "../cli/bridge-words.js";
import { askedWords, conditionWords, defaultWhy, firstWords, overWords } from "../cli/template-context.js";
import { entryWord, exactEntries, oneEntryProblem, routeWord } from "./routes.js";
import { pathSetLines } from "./access.js";
import { conditionsAround, insideWords } from "../engine/conditions.js";

export interface FlowOptions {
  review: ReviewFacts;
  /** `--depth`: how many levels of calls below the handler (or the routine it hands the request to) are listed. */
  depth?: number;
}

/** The levels listed by default: the handler's own stages; `--depth` opens more, up to `MAX_FLOW_DEPTH`. */
export const FLOW_DEPTH = 1;
export const MAX_FLOW_DEPTH = 6;
/** The entries that reach a routine listed under it; the rest are counted and a command lists them. */
const REACHED_ROWS = 8;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A tally of calls by their written name, most frequent first. */
type Tally = Map<string, number>;
const add = (tally: Tally, name: string) => tally.set(name, (tally.get(name) ?? 0) + 1);
const total = (tally: Tally) => [...tally.values()].reduce((sum, n) => sum + n, 0);

/** `N calls outside the project (ValueError 5, str 3, … 2 more)`: at most eight names, as context's CALLS, the rest counted. */
function tallyWords(tally: Tally, what: string): string {
  return `${plural(total(tally), "call")} ${what} (${nameList(tally)})`;
}

/** `ValueError 5, str 3, … 2 more`: at most eight names, the most frequent first. */
function nameList(tally: Tally): string {
  const names = [...tally].sort(([a, x], [b, y]) => y - x || byText(a, b));
  return `${names.slice(0, 8).map(([name, n]) => `${name} ${n}`).join(", ")}${names.length > 8 ? `, … ${names.length - 8} more` : ""}`;
}

/** What PAL knows of each call it does not follow (by name only, not resolved), the most frequent first: one line each. */
function knownLines(tally: Tally, known: ReadonlyMap<string, string>): string[] {
  return [...tally].sort(([a, x], [b, y]) => y - x || byText(a, b)).slice(0, 4).flatMap(([name]) => (known.has(name) ? [`  ${name}: ${known.get(name)}`] : []));
}

interface CallsOf {
  /** The certain calls into one definition (or each of several), by callee, in the order of their first call. */
  callees: { ref: SymbolRef; line: number; count: number; at: { line: number; col: number } }[];
  /** Certain call sites: each counted once, however many definitions it names. */
  certain: number;
  outside: Tally;
  /** Calls of a name the language itself provides (`str`, `print`): outside the project, counted and not named. */
  own: number;
  byName: Tally;
  /** Name-only on a name the language's built-in types also have, through an object no written type describes. */
  builtinName: Tally;
  unresolved: Tally;
  /** Calls in the routine's signature (a parameter's default): not its own, not counted above. */
  signature: Tally;
  /** What PAL knows of a call it does not follow, by its written name (the first site's). */
  known: Map<string, string>;
}

/** Code called with certainty from this many files or more is a hub in a flow: its row, not its calls. */
export const HUB_FILES = 10;

const callerFileMaps = new WeakMap<Mapping, Map<string, Map<string, Set<string>>>>();

/** How many files call a definition with certainty (tests not counted), from the source's certain callee map. */
function hubFiles(mapping: Mapping, ref: SymbolRef): number {
  const alias = mapping.catalog.get(ref.file)?.source;
  if (!alias) return 0;
  let bySource = callerFileMaps.get(mapping);
  if (!bySource) callerFileMaps.set(mapping, bySource = new Map());
  let files = bySource.get(alias);
  if (!files) {
    bySource.set(alias, files = new Map());
    for (const [from, targets] of sourceCallees(mapping, alias)) for (const target of targets) {
      const set = files.get(target) ?? new Set();
      set.add(from.slice(0, from.indexOf("#")));
      files.set(target, set);
    }
  }
  return files.get(`${ref.file}#${ref.id}`)?.size ?? 0;
}

/** A routine's own calls: certain ones by callee, the rest tallied by why they are not followed. */
function callsOf(mapping: Mapping, ref: SymbolRef): CallsOf {
  const file = mapping.catalog.get(ref.file);
  const out: CallsOf = { callees: [], certain: 0, outside: new Map(), own: 0, byName: new Map(), builtinName: new Map(), unresolved: new Map(), signature: new Map(), known: new Map() };
  if (!file) return out;
  const seen = new Map<string, { ref: SymbolRef; line: number; count: number; at: { line: number; col: number } }>();
  for (const text of signatureCalls(mapping.index, file, ref.id)) add(out.signature, text);
  for (const { site, ref: resolved } of callSites(mapping.index, file, ref.id)) {
    // One kind per call site, as calls and context's CALLS count them.
    const kind = callClass(mapping.index, file, site, resolved);
    if (kind === "certain" && resolved.kind === "certain") {
      out.certain += 1;
      for (const target of resolved.targets) {
        if (!mapping.index.symbol(target)) continue;
        const key = `${target.file}#${target.id}`;
        if (key === `${ref.file}#${ref.id}`) continue;
        const known = seen.get(key);
        if (known) known.count += 1;
        else { const one = { ref: { file: target.file, id: target.id }, line: site.position.line, count: 1, at: site.position }; seen.set(key, one); out.callees.push(one); }
      }
      continue;
    }
    // A name the language itself provides (`bool`, `print`): counted, not named.
    if (kind === "outside" && resolved.kind === "none") { out.own += 1; continue; }
    add(kind === "name-only" ? out.byName : kind === "builtin-name" ? out.builtinName : kind === "outside" ? out.outside : out.unresolved, site.text);
    if ((kind === "name-only" || kind === "unresolved") && !out.known.has(site.text)) out.known.set(site.text, callKnown(mapping, file, site, resolved));
  }
  return out;
}

/** Where a flow starts: an entry or entries and their handler, or a routine on its own. */
type Start = { entries: EntryPoint[]; handler: SymbolRef } | { entries: []; handler: SymbolRef };

/** Every entry of the workspace, mains among them, in file and line order. */
export function workspaceEntries(mapping: Mapping): EntryPoint[] {
  let found: EntryPoint[] = [];
  try { found = entryPoints(mapping).entries; } catch { found = []; }
  const mains = (mapping.workspace.config?.sources ?? []).flatMap((source) => mainEntries(mapping, source.alias));
  return [...found, ...mains].sort((a, b) => byText(a.file, b.file) || a.range.start.line - b.range.start.line || a.range.start.col - b.range.start.col);
}

/** The start a target names, or why it names none. */
function startOf(mapping: Mapping, target: string): Start | { problem: string } {
  const entries = workspaceEntries(mapping);
  const handled = (ref: SymbolRef) => entries.filter((entry) => entry.handler?.file === ref.file && entry.handler.id === ref.id);
  // A file's entries, when it has any: the error lists them, else it says what to give.
  const entriesHint = (path: string) => entries.some((entry) => entry.file === path)
    ? `\n  List (the entries of this file): pal-cli survey ${shell(path)} --section entry-points`
    : `\n  List (every entry, with its place): pal-cli survey --section entry-points`;
  // A route as the framework plugin reports it: its path, with or without its method (`/account/login`, `POST /account/token`).
  const route = routeWord(target);
  if (route) {
    const { path } = route;
    const matching = exactEntries(entries, route).filter((entry) => entry.handler);
    const handlers = [...new Map(matching.map((entry) => [`${entry.handler!.file}#${entry.handler!.id}`, entry])).values()];
    // None at exactly that path: the entries under it, if any, with the command that starts at the first.
    if (!matching.length) return { problem: oneEntryProblem("flow", entries, route) };
    if (handlers.length > 1) {
      const places = matching.map((entry) => `${entry.label} at ${entry.file}:${entry.range.start.line}`).join(", ");
      return { problem: `${matching.length} entries have the path ${path}: ${places}.\n  Run (the first): pal-cli survey --view flow ${shell(`${matching[0]!.file}:${matching[0]!.range.start.line}`)}` };
    }
    const handler = matching[0]!.handler!;
    if (!mapping.catalog.get(handler.file)?.scan.symbols.some((one) => one.id === handler.id)) return { problem: `${matching[0]!.label} runs the top-level code of ${handler.file}, not a routine.\n  See (the file's place and users): pal-cli survey ${shell(handler.file)}` };
    return { entries: matching as [], handler };
  }
  const symbolAt = target.indexOf("::");
  if (symbolAt > 0) {
    const path = target.slice(0, symbolAt);
    const id = target.slice(symbolAt + 2);
    const file = mapping.catalog.get(path);
    if (!file || file.test) return { problem: `${path} is no product file of a source: give an entry's line as path:line, or a routine as path::name.` };
    const symbol = file.scan.symbols.find((one) => one.id === id);
    if (!symbol) return { problem: `${path} defines no ${id}: give a routine as path::name, as refs and context print it, or the route itself (/x or GET /x).${entriesHint(path)}` };
    if (!CALLABLE.has(symbol.kind)) return { problem: `${path}::${id} is a ${symbol.kind}, not a routine: give one of its methods, or an entry's line as path:line.` };
    const ref = { file: path, id };
    return { entries: handled(ref) as [], handler: ref };
  }
  const place = /^(.*?):(\d+)(?:-\d+)?$/.exec(target);
  if (!place || !mapping.catalog.has(place[1]!)) {
    const file = mapping.catalog.get(target.replace(/\/+$/, ""));
    return { problem: file ? `a flow starts at one place: give an entry's line as ${target}:<line>, or a routine as ${target}::<name>.\n  List (the entries of this file): pal-cli survey ${shell(target)} --section entry-points`
      : `no code file is at ${target}: give an entry's line as path:line, or a routine as path::name.\n  List (every entry, with its place): pal-cli survey --section entry-points` };
  }
  const path = place[1]!;
  const line = Number(place[2]);
  const file = mapping.catalog.get(path)!;
  if (file.test) return { problem: `${path} is a test file: a flow starts at an entry or a routine of the product code (calls on a test lists what that test calls).` };
  // An entry declared on that line (its decorator, its registration), else an entry whose lines hold it.
  const exact = entries.filter((entry) => entry.file === path && entry.range.start.line === line && entry.handler);
  const holding = exact.length ? exact : entries.filter((entry) => entry.file === path && entry.range.start.line <= line && line <= entry.range.end.line && entry.handler);
  if (holding.length) {
    const handler = holding[0]!.handler!;
    if (!mapping.catalog.get(handler.file)?.scan.symbols.some((one) => one.id === handler.id)) return { problem: `${holding[0]!.label} at ${path}:${line} runs the top-level code of ${handler.file}, not a routine.\n  See (the file's place and users): pal-cli survey ${shell(handler.file)}` };
    return { entries: holding.filter((entry) => entry.handler!.file === handler.file && entry.handler!.id === handler.id) as [], handler };
  }
  const routine = enclosingSymbol(file.scan.symbols, line, CALLABLE);
  if (!routine) return { problem: `${path}:${line} is in no routine and on no entry: give an entry's line, a routine as path::name, or the route itself (/x or GET /x).${entriesHint(path)}` };
  const ref = { file: path, id: routine.id };
  return { entries: handled(ref) as [], handler: ref };
}

export function flowView(mapping: Mapping, target: string, options: FlowOptions): View | { problem: string } {
  const start = startOf(mapping, target);
  if ("problem" in start) return start;
  const depth = options.depth ?? FLOW_DEPTH;
  const reader = new CodeReader(mapping, options.review);
  const nodes = new Map<string, ViewNode>();
  const edges: ViewEdge[] = [];
  const groups = new Map<string, ViewGroup>();
  const fileGroup = (path: string) => {
    if (!groups.has(path)) groups.set(path, { id: `g:${path}`, kind: "file", label: path, parent: null });
    return `g:${path}`;
  };
  const intentsAt: string[] = [];
  let refusals = 0;
  let openTotal = 0;
  /** A definition's node, made once: its intents linked to it, its refusals and notes on it. */
  const codeNode = (ref: SymbolRef, kind: "symbol" | "guard"): string => {
    const id = symbolNodeId(ref);
    if (nodes.has(id)) return id;
    const facts = reader.facts(ref)!;
    const states = reader.states(facts);
    if (kind === "guard" && !facts.intents.length) states.push("no intent marked");
    const range = facts.lines[1] > facts.lines[0] ? `${ref.file}:${facts.lines[0]}-${facts.lines[1]}` : `${ref.file}:${facts.lines[0]}`;
    nodes.set(id, { id, kind, label: ref.id, words: null, place: range, group: fileGroup(ref.file), states, notes: facts.notes, facts: {}, open: contextCommand(ref),
      ...(facts.refusals.length ? { refusals: facts.refusals } : {}) });
    refusals += facts.refusals.length;
    openTotal += facts.open;
    for (const { slug, line } of facts.intents) {
      const intent = reader.intent(slug);
      if (!intent) continue;
      if (!nodes.has(intent.id)) { nodes.set(intent.id, intent); intentsAt.push(intent.id); }
      edges.push({ from: intent.id, to: id, kind: "marked", states: [], reason: null, count: 1, place: `${ref.file}:${line}` });
    }
    return id;
  };

  // The entries, what each runs first, and its handler.
  const entryIds: string[] = [];
  const guardIds: string[] = [];
  const handlerId = codeNode(start.handler, "symbol");
  for (const entry of start.entries) {
    const id = `entry:${entry.file}:${entry.range.start.line}:${entry.range.start.col}`;
    entryIds.push(id);
    const place = `${entry.file}:${entry.range.start.line}`;
    // A check of what the handler takes (a body validator, by the framework plugin's kind) runs first too, but is no
    // guard: said on the entry, by kind, each with its place.
    const checks = (entry.checks ?? []).map((check) => {
      const code = mapping.index.symbol(check)?.symbol;
      return `${check.id} (${check.file}${code ? `:${code.range.start.line}` : ""})`;
    });
    nodes.set(id, { id, kind: "entry", label: entry.label, words: null, place, group: fileGroup(entry.file), states: [], notes: [],
      facts: { guards: guardsOf(entry).length, ...(checks.length ? { checks: checks.length } : {}) }, open: `pal-cli context ${shell(place)}`,
      ...(checks.length ? { asides: [`also before the handler, on what it takes (no guard): ${checksWords(entry).join(", ")}: ${checks.join(", ")}`] } : {}) });
    guardsOf(entry).forEach((guard) => {
      const guardId = codeNode(guard, "guard");
      if (!guardIds.includes(guardId)) guardIds.push(guardId);
      edges.push({ from: id, to: guardId, kind: "runs first", states: [], reason: null, count: 1, place });
    });
    edges.push({ from: id, to: handlerId, kind: "handles", states: [], reason: null, count: 1, place });
  }
  // What the access view says of the entry's family before any guard: the middleware run around every request, and
  // the path sets in code that name its path, where they are read and the condition middleware tests them under.
  const firstEntry = start.entries[0];
  if (firstEntry && firstEntry.kind === "route") {
    const around = workspaceEntries(mapping).filter((entry) => entry.kind === "middleware" && entry.source === firstEntry.source);
    const lines = [...(around.length ? [`around every request: ${around.map((one) => `${one.label.replace(/^\S+ middleware /, "")} (${one.file}:${one.range.start.line})`).join(", ")}`] : []),
      ...pathSetLines(mapping, [firstEntry], new Set())];
    const id = entryIds[0]!;
    if (lines.length) nodes.get(id)!.asides = [...lines, ...nodes.get(id)!.asides ?? []];
  }
  // A routine on its own: the entries that reach it, nearest first.
  let reached: ReturnType<typeof entriesReaching> = undefined;
  if (!start.entries.length) {
    reached = entriesReaching(mapping, start.handler, false);
    for (const row of reached?.rows.slice(0, REACHED_ROWS) ?? []) {
      const path = repoFile(mapping, row.file);
      const place = `${path}:${row.line}`;
      const id = `entry:${place}`;
      if (nodes.has(id)) continue;
      entryIds.push(id);
      nodes.set(id, { id, kind: "entry", label: row.label, words: null, place, group: fileGroup(path), states: [], notes: [], facts: { calls: row.hops }, open: `pal-cli survey --view flow ${shell(place)}` });
      edges.push({ from: id, to: handlerId, kind: "reaches", states: [], reason: null, count: row.hops, place });
    }
  }

  // The calls, level by level. A routine the start hands the request to alone (its only new call into the project)
  // does not use up a level: the levels count from it.
  const shownBefore = new Set(nodes.keys());
  const levelOf = new Map<string, number>([[handlerId, 0]]);
  const handsOn: string[] = [];
  const below: string[][] = [];
  let cut = 0;
  let hubs = 0;
  let frontier: SymbolRef[] = [start.handler];
  let chain = true;
  let startRef: SymbolRef = start.handler;
  for (let level = 0; frontier.length; level++) {
    const next: SymbolRef[] = [];
    for (const ref of frontier) {
      const from = symbolNodeId(ref);
      const own = levelOf.get(from)!;
      const calls = callsOf(mapping, ref);
      const node = nodes.get(from)!;
      const expand = own < depth;
      if (!expand) {
        const n = calls.callees.length;
        if (n && nodes.get(from)!.kind === "symbol") { node.states.push(`${plural(n, "call")} below, not followed`); node.facts.below = n; cut += 1; }
        continue;
      }
      // Each call site once, in one kind: they add up to the routine's calls, as calls and context's CALLS count them.
      node.facts.calls = calls.certain;
      node.facts.outside = total(calls.outside) + calls.own;
      node.facts.byName = total(calls.byName);
      node.facts.builtinName = total(calls.builtinName);
      node.facts.unresolved = total(calls.unresolved);
      if (calls.signature.size) node.facts.signature = total(calls.signature);
      const outsideWords = calls.own ? `${plural(total(calls.outside) + calls.own, "call")} outside the project (${calls.own} of the language's own names, not listed${calls.outside.size ? `; ${nameList(calls.outside)}` : ""})` : null;
      const asides = [...(outsideWords ? [outsideWords] : calls.outside.size ? [tallyWords(calls.outside, "outside the project")] : []), ...(calls.byName.size ? [tallyWords(calls.byName, "matched by name only")] : []),
        ...(calls.builtinName.size ? [tallyWords(calls.builtinName, "on a name built-in types also have")] : []),
        ...(calls.unresolved.size ? [tallyWords(calls.unresolved, "not resolved")] : []),
        ...(calls.signature.size ? [tallyWords(calls.signature, "in its signature, not counted")] : [])];
      if (asides.length) node.asides = [`also ${asides.join("; ")}`, ...knownLines(calls.byName, calls.known), ...knownLines(calls.unresolved, calls.known)];
      const fresh: string[] = [];
      for (const callee of calls.callees) {
        const code = reader.symbol(callee.ref);
        if (!code) continue;
        const id = symbolNodeId(callee.ref);
        const known = nodes.has(id);
        codeNode(callee.ref, nodes.get(id)?.kind === "guard" ? "guard" : "symbol");
        // The conditions written around the call, as written, never evaluated (the lang plugin's conditions).
        const inside = insideWords(ref.file, conditionsAround(mapping, ref.file, ref.id, callee.at));
        edges.push({ from, to: id, kind: "calls", states: [], reason: inside, count: callee.count, place: `${ref.file}:${callee.line}` });
        if (known || levelOf.has(id)) continue;
        fresh.push(id);
        levelOf.set(id, own + 1);
        // A hub (as the hubs lens counts: certain callers in many files) prints its row; its calls are not listed in
        // every flow it is on, only in its own.
        const callerFiles = depth > 1 ? hubFiles(mapping, callee.ref) : 0;
        if (callerFiles >= HUB_FILES) {
          const node = nodes.get(id)!;
          if (!node.facts.hub) {
            node.facts.hub = callerFiles;
            node.asides = [...node.asides ?? [], `a hub: called from ${plural(callerFiles, "file")}; its calls are not listed here. Its own flow: pal-cli survey --view flow ${shell(`${callee.ref.file}::${callee.ref.id}`)}`];
            hubs += 1;
          }
          continue;
        }
        if (CALLABLE.has(code.kind)) next.push(callee.ref);
      }
      if (fresh.length) below.push([from, ...fresh]);
      // The hand-on: the start's only new call is a routine, which then stands where the start stood.
      const fresh2 = fresh.filter((id) => !shownBefore.has(id));
      if (chain && own === 0 && fresh2.length === 1 && next.length === 1 && symbolNodeId(next[0]!) === fresh2[0] && handsOn.length < MAX_FLOW_DEPTH) {
        levelOf.set(fresh2[0]!, 0);
        handsOn.push(ref.id);
        startRef = next[0]!;
      } else if (own === 0) chain = false;
    }
    frontier = next;
  }

  // A stage that renders a template or redirects says so on its own row, with the place. A site a declared bridge
  // matches says the bridge instead (its address whole on its row, then its place and the bridge under it); a source
  // that serves no HTTP calls out, in the words of a bridge only.
  let bridged = false;
  const bridgeRow = (verb: string, redirect: RedirectFact): { line: string; at: number; end: number; about: string | null } | null => {
    const found = redirect.built || redirect.entries.length !== 1 ? siteBridge(mapping, redirect) : null;
    if (!found) return null;
    bridged = true;
    const address = redirect.path.replace(/\s+/g, " ").trim();
    const line = `${verb} ${address} at ${redirect.file}:${redirect.line}${redirect.bound ? `, through ${redirect.bound.name} bound at ${redirect.bound.file}:${redirect.bound.line}` : ""}, ${bridgeWords(mapping, found, true)}`;
    // What the project wrote of a side outside the setup, on its own row under it.
    return { line, at: verb.length + 1, end: verb.length + 1 + address.length, about: found.state === "outside" && found.about !== null ? aboutWords(found) : null };
  };
  for (const node of nodes.values()) {
    if (node.kind !== "symbol" && node.kind !== "guard") continue;
    const ref = { file: node.group!.slice(2), id: node.label };
    const { renders, redirects } = writtenIn(mapping, ref.file, ref.id);
    const whole: { aside: number; at: number; end: number }[] = [];
    const before = node.asides?.length ?? 0;
    const lines = [...renders.map((render) => `renders ${render.template ?? (render.name !== null ? `"${render.name}" (no template under the roots has this name)` : `${render.text} (a name built at run time, not followed)`)} at ${render.file}:${render.line}`)];
    for (const redirect of [...redirects, ...outboundIn(mapping, ref.file, ref.id)]) {
      const verb = redirect.kind !== "http" ? "redirects to" : httpOf(mapping, redirect.source).length ? `sends HTTP ${redirect.method ?? ""} to`.replace("  ", " ") : "calls out to";
      const row = bridgeRow(verb, redirect);
      if (row) { whole.push({ aside: before + lines.length, at: row.at, end: row.end }); lines.push(row.line, ...(row.about ? [`  ${row.about}`] : [])); continue; }
      // A request of a source that serves no route is read for a bridge alone: none that no bridge matches is said.
      if (!redirects.includes(redirect)) continue;
      lines.push(((redirect: RedirectFact) => {
        const where = redirect.built ? `${redirect.path} (built at run time, not followed)` : redirect.entries.length === 1 ? entryOf(mapping, redirect.entries[0]!)?.label ?? redirect.path
          : `${redirect.path} (${redirect.name !== undefined ? (redirect.entries.length ? `several entries have the name ${redirect.name}` : `names no entry: ${redirect.name}`)
            : redirect.entries.length ? "several entries match" : "no entry has this path"})`;
        return `${verb} ${where} at ${redirect.file}:${redirect.line}${redirect.bound ? `, through ${redirect.bound.name} bound at ${redirect.bound.file}:${redirect.bound.line}` : ""}`;
      })(redirect));
    }
    if (lines.length) node.asides = [...node.asides ?? [], ...lines];
    if (whole.length) node.addresses = whole;
  }
  // The journey walks as far as the calls listed, and never less than a render's own measure.
  const journeyDepth = Math.max(RENDER_DEPTH, depth);
  const startSource = start.entries[0]?.source ?? mapping.catalog.get(start.handler.file)?.source ?? null;
  const journey = flowJourney(mapping, start.handler, startSource, journeyDepth);
  // A row said by a declared bridge: the bridges lens is one step away, and LIMITS says where the bridge is declared.
  const bridgedFlow = bridged || !!journey?.byBridge || !!journey?.leaves?.length || !!journey?.open.some((one) => one.bridge);
  // What travels is a request only through a framework that serves HTTP; else a call.
  const travels = startSource !== null && httpOf(mapping, startSource).length ? "the request" : "the call";
  const handler = nodes.get(handlerId)!;
  const first = start.entries[0];
  const handedTo = startRef === start.handler ? null : startRef.id;
  const counted = handedTo ?? handler.label;
  const levels = `${plural(depth, "level")} of calls below ${handsOn.length ? handedTo : "the handler"}`;
  const question = first ? `flow: how ${first.label} travels: what runs first, the handler, and ${levels}`
    : `flow: what ${handler.label} calls, in written order, ${plural(depth, "level")} down`;
  const intents = intentsAt.length;
  // Deciders, as the area lens counts them: code on the way that holds an intent or refuses.
  const deciders = [...nodes.values()].filter((node) => (node.kind === "symbol" || node.kind === "guard")
    && (edges.some((edge) => edge.kind === "marked" && edge.to === node.id) || (node.refusals?.length ?? 0) > 0)).length;
  // The header is about this request: what is on its way, not the workspace's review counts.
  const summary = [
    "(a row is a call: its place, then the routine it calls and where that is defined; certain calls only, in written order)",
    `On the way: ${plural(deciders, "decider")} (code that holds an intent or refuses): ${plural(intents, "intent")} marked, ${plural(refusals, "refusal")} no intent marks; ${plural(openTotal, "open item")} of the review in its code.`,
  ];
  if (!first && reached) {
    summary.push(reached.total ? `Reached from ${plural(reached.total, "entry", "entries")} within ${ENTRY_DEPTH} calls up${reached.total > REACHED_ROWS ? `; the nearest ${REACHED_ROWS} are under REACHED` : ""}.`
      : `No entry reaches it within ${ENTRY_DEPTH} certain calls up.`);
  }
  // Only what applied to this flow: each kind of call it counted and did not follow, a sentence each.
  const applied = (fact: string) => [...nodes.values()].some((node) => (node.facts[fact] ?? 0) > 0);
  // Only what applied to this flow, one line each; the longer words are in the views topic (More, under LIMITS).
  const limits = [
    ...(applied("byName") ? ["A call matched by name only is counted on its routine, not followed."] : []),
    ...(applied("builtinName") ? ["A call on a name built-in types also have is counted apart, not followed."] : []),
    ...(applied("outside") ? ["A call outside the project (a library, the language's own) is counted, not followed."] : []),
    ...(applied("unresolved") ? ["A call PAL cannot place (a name dispatched at run time) is counted, not followed."] : []),
    ...(applied("signature") ? ["A call in a parameter's default runs where the routine is called: not counted."] : []),
    ...(cut ? [`Listed: ${levels}; ${plural(cut, "routine")} below that count${cut === 1 ? "s its" : " their"} calls.`] : []),
    ...(hubs ? [`A hub (called from ${HUB_FILES} or more files) prints its row, not its calls: ${plural(hubs, "hub")} here.`] : []),
    ...(edges.some((edge) => edge.kind === "calls" && edge.reason) ? ["inside: the conditions around a call, as written, outermost first; never evaluated."] : []),
    ...(handsOn.length ? [`${handsOn.join(", then ")} hand${handsOn.length === 1 ? "s" : ""} ${travels} to ${handedTo} alone: the levels count from it.`] : []),
    ...(reached?.stopped && !first ? [`The walk up stops ${ENTRY_DEPTH} calls up: an entry further away is not listed.`] : []),
    ...(journey ? [`NEXT ENTRIES: literal paths${journey.byName ? " or entries' names" : ""} that match one entry${journey.byBridge ? ", or bridge links" : ""}, within ${journeyDepth} certain calls${journeyDepth < MAX_FLOW_DEPTH ? ` (--depth ${MAX_FLOW_DEPTH}: ${MAX_FLOW_DEPTH})` : ""}.`] : []),
    ...(journey?.open.some((one) => !one.bridge) ? ["A path or template name built at run time is counted and placed, not followed."] : []),
    ...(bridgedFlow ? [bridgeLimit(mapping)] : []),
  ];
  const command = `pal-cli survey --view flow ${shell(target)}${options.depth !== undefined ? ` --depth ${depth}` : ""}`;
  const next: NextStep[] = [];
  if (cut && depth < MAX_FLOW_DEPTH) next.push({ label: "See", what: "one level deeper", command: `pal-cli survey --view flow ${shell(target)} --depth ${depth + 1}` });
  // The routine to open first: the first stage with an intent marked in it, else the first stage.
  const stages = (below[0] ?? []).slice(1).map((id) => nodes.get(id)!).filter((node) => node.kind === "symbol");
  const firstStage = stages.find((node) => edges.some((edge) => edge.kind === "marked" && edge.to === node.id)) ?? stages[0] ?? null;
  if (firstStage && firstStage.kind === "symbol") next.push({ label: "Open", what: `a routine in full, ${firstStage.label} for example`, command: firstStage.open });
  // A start with calls on a name built-in types also have: the same list names their candidates too.
  const startCalls = nodes.get(symbolNodeId(startRef))?.facts.builtinName ? " --with-name-only" : "";
  next.push({ label: "List", what: `every call of ${counted}, with what PAL knows${startCalls ? ", candidates by name too" : " of each"}`, command: `pal-cli calls ${shell(`${startRef.file}::${startRef.id}`)}${startCalls}` });
  if (!first && reached && reached.rows[0]) {
    const entry = nodes.get(entryIds[0]!)!;
    next.push({ label: "See", what: `${travels === "the request" ? "how a request travels" : "how it travels"} from ${entry.label}`, command: entry.open });
  }
  if (journey?.next[0]) next.push({ label: "See", what: `how the first next entry travels, ${journey.next[0].label}`, command: journey.next[0].open });
  if (bridgedFlow) next.push(BRIDGE_STEP);
  if (!first && reached && reached.total > REACHED_ROWS) next.push({ label: "List", what: "the users one level up at a time, up to the entries", command: `pal-cli refs ${shell(`${start.handler.file}::${start.handler.id}`)} --up all --code` });

  // The picture: the entry and what runs first on the left, the handler in the centre, its calls on the right, and
  // below each routine whose calls are listed, a column of them; then the intents marked on the way.
  // The routine the levels count from stands in the centre: the handler, or the routine it hands the request to (then
  // the handler stands on the left with the entry and its guards).
  const startId = symbolNodeId(startRef);
  const placed = new Set<string>([startId]);
  const has = (id: string) => nodes.has(id);
  const columns = [
    pictureColumn("left", first ? `the entry, what runs first${startId === handlerId ? "" : " and the handler"}` : "the entries that reach it", [...entryIds, ...guardIds, ...startId === handlerId ? [] : [handlerId]], has, placed),
    { side: "centre" as const, heading: startId === handlerId ? (first ? "the handler" : "the routine") : `the routine ${handler.label} hands ${travels} to`, nodes: [startId] },
    pictureColumn("right", "what it calls, in written order", (below.find(([from]) => from === startId) ?? []).slice(1), has, placed),
    ...below.filter(([from]) => from !== startId && from !== handlerId).map(([from, ...ids]) => pictureColumn("below", `${nodes.get(from!)!.label} calls`, ids, has, placed)),
    pictureColumn("below", "the intents marked on the way", intentsAt, has, placed),
  ].filter((one) => one.nodes.length);
  const picture: Picture = { centre: startId, columns };
  const list = [...nodes.values()];
  const order = (node: ViewNode) => (node.kind === "entry" ? 0 : node.kind === "guard" ? 1 : node.kind === "intent" ? 3 : 2);
  const sorted = list.map((node, index) => ({ node, index })).sort((a, b) => order(a.node) - order(b.node) || a.index - b.index).map(({ node }) => node);
  const unique = new Map<string, ViewEdge>();
  for (const edge of edges) { const key = `${edge.from}\0${edge.to}\0${edge.kind}`; if (!unique.has(key)) unique.set(key, edge); }
  const groupList = [...groups.values()].sort((a, b) => byText(a.id, b.id));
  return {
    schema: VIEW_SCHEMA, name: "flow", title: `flow: ${target}`, target, level: "flow", question, command, summary, legend: LEGEND, groups: groupList,
    nodes: sorted, edges: [...unique.values()].sort(edgeOrder), limits, omitted: [], next, picture, around: AROUND, ...(journey ? { journey } : {}),
  };
}

/**
 * Where the request leads after the handler: the templates it renders and the entries the pages' requests and the
 * code's redirects reach, from the handler's own body and up to `RENDER_DEPTH` certain calls; `null` when there is
 * nothing of the kind (no engine, no redirect).
 */
function flowJourney(mapping: Mapping, handler: SymbolRef, alias: string | null, depth: number, walk = false): FlowJourney | null {
  // A source that serves no HTTP has no requests of its own: only the sites a declared bridge matches, for a journey.
  const calls = walk && alias !== null && !httpOf(mapping, alias).length && bridgesOf(mapping).found;
  if (alias === null || (!calls && !hasTemplates(mapping) && !httpOf(mapping, alias).length)) return null;
  const reached = calls ? { renders: [], redirects: [] } : reachedFrom(mapping, handler, sourceCallees(mapping, alias), depth);
  const outbound = calls ? outboundFrom(mapping, handler, sourceCallees(mapping, alias), depth).filter(({ redirect }) => siteBridge(mapping, redirect)) : [];
  if (!reached.renders.length && !reached.redirects.length && !outbound.length) return null;
  const journey: FlowJourney = { renders: [], next: [], open: [], pulled: [] };
  const byKey = new Map<string, FlowJourney["next"][number]>();
  const add = (link: PathLink, where: string, written = askedWords(link)) => {
    const place = `${where}:${link.line}`;
    if (link.name !== undefined) journey.byName = true;
    const words = `${written}${overWords(mapping, link)}`;
    // A declared bridge's link: to the entry it resolves, a side outside the setup, or none (said why).
    const bridge = link.built || link.entries.length !== 1 ? siteBridge(mapping, { file: where, line: link.line, path: link.path }) : null;
    // A bridged site: what follows its address as written (through a name bound once, and where), kept apart, so a row
    // keeps the address whole and never cuts the place.
    const address = link.path.replace(/\s+/g, " ");
    const at = bridge ? words.indexOf(address) : -1;
    const through = at >= 0 && words.slice(at + address.length).trim() ? { through: words.slice(at + address.length) } : {};
    if (bridge && bridge.state === "outside") {
      (journey.leaves ??= []).push({ place, asked: words, side: bridge.to, state: reachWords(bridge), about: bridge.about, bridge: bridgeWords(mapping, bridge), ...through });
      return;
    }
    if (bridge && bridge.state !== "resolved") return journey.open.push({ place, asked: words, why: bridgeWords(mapping, bridge), bridge: true, ...through });
    if (bridge) {
      const entry = entryOf(mapping, bridge.entries[0]!);
      if (!entry) return;
      journey.byBridge = true;
      let row = byKey.get(bridge.entries[0]!);
      if (!row) {
        byKey.set(bridge.entries[0]!, row = { label: entry.label, place: `${entry.file}:${entry.range.start.line}`, handler: entry.handler?.id ?? null, first: firstWords(mapping, entry), open: `pal-cli survey --view flow ${entryWord(entry)}`, from: [] });
        journey.next.push(row);
      }
      if (!row.from.some((one) => one.place === place)) row.from.push({ place, asked: words, condition: conditionWords(where, link), bridge: bridgeWords(mapping, bridge), ...through });
      return;
    }
    if (link.built) return journey.open.push({ place, asked: words, why: defaultWhy(link) ?? "built at run time" });
    if (link.entries.length !== 1) {
      const why = link.name !== undefined ? (link.entries.length ? `${link.entries.length} entries have the name ${link.name}` : `names no entry: no entry has the name ${link.name}`)
        : link.entries.length ? `${link.entries.length} entries match` : "no entry has this path";
      return journey.open.push({ place, asked: words, why });
    }
    const entry = entryOf(mapping, link.entries[0]!);
    if (!entry) return;
    let row = byKey.get(link.entries[0]!);
    if (!row) {
      const at = `${entry.file}:${entry.range.start.line}`;
      byKey.set(link.entries[0]!, row = { label: entry.label, place: at, handler: entry.handler?.id ?? null, first: firstWords(mapping, entry), open: `pal-cli survey --view flow ${shell(entry.label)}`, from: [] });
      journey.next.push(row);
    }
    if (!row.from.some((one) => one.place === place)) row.from.push({ place, asked: words, condition: conditionWords(where, link) });
    return;
  };
  const pages = new Set<string>();
  for (const { render, via } of reached.renders) {
    if (render.template && !journey.renders.some((one) => one.template === render.template)) journey.renders.push({ template: render.template, place: `${render.file}:${render.line}`, in: render.in, via });
    if (render.template) pages.add(render.template);
    if (render.name === null) journey.open.push({ place: `${render.file}:${render.line}`, asked: `render ${render.text}`, why: "a template name built at run time" });
    for (const handed of render.handed) add(handed, render.file, `${askedWords(handed).replace(/^handed /, "")}, handed to ${render.template ?? render.text} by the render at ${render.file}:${render.line}`);
  }
  for (const page of pages) for (const request of templateOf(mapping, page)?.requests ?? []) add(request, page);
  for (const { redirect } of reached.redirects) add(redirect, redirect.file);
  // A source that serves no HTTP: its site by its address as written (and the name it was read through), no kind.
  for (const { redirect } of outbound) add(redirect, redirect.file, `${redirect.path.replace(/\s+/g, " ")}${redirect.bound ? ` through ${redirect.bound.name}, bound at ${redirect.bound.file}:${redirect.bound.line}` : ""}`);
  // What the pages pull in (a layout, its menu): counted per template, not listed; context on one lists them.
  const counted = new Map<string, number>();
  for (const page of pages) for (const one of pulledIn(mapping, page)) if (!pages.has(one)) counted.set(one, templateOf(mapping, one)?.requests.length ?? 0);
  journey.pulled = [...counted].filter(([, n]) => n).map(([template, requests]) => ({ template, requests }));
  return journey;
}

/** Where one entry leads, as its flow's NEXT ENTRIES says it (within the render depth): for the journey view. */
export function entryLinks(mapping: Mapping, entry: EntryPoint, depth = RENDER_DEPTH): FlowJourney | null {
  return entry.handler ? flowJourney(mapping, entry.handler, entry.source, depth, true) : null;
}

/** The first route entry of the workspace, as `path:line`: the example a flow with no target gives. */
export function firstRoute(mapping: Mapping): { place: string; label: string } | null {
  const entry = workspaceEntries(mapping).find((one) => one.kind === "route" && one.handler) ?? workspaceEntries(mapping).find((one) => one.handler);
  return entry ? { place: `${entry.file}:${entry.range.start.line}`, label: entry.label } : null;
}

/**
 * The route entries with the most intents in reach (marked in the handler or a guard, or in code the handler calls
 * within 3 calls, as context's RELIES ON walks), most first, then by place: ready starts for a flow. Each is named
 * by its path when no other entry has it, else by its method and path.
 */
export function busiestRoutes(mapping: Mapping, count: number): { command: string; label: string; intents: number }[] {
  const entries = workspaceEntries(mapping);
  const routes = entries.filter((entry) => entry.kind === "route" && entry.handler && entry.http?.path?.startsWith("/"));
  const marked = new Map<string, { start: number; end: number; slug: string }[]>();
  for (const intent of mapping.intents.intents) for (const span of intent.spans) if (span.from === "marker") marked.set(span.file, [...marked.get(span.file) ?? [], { start: span.start, end: span.end, slug: intent.slug }]);
  const own = (ref: SymbolRef) => {
    const code = mapping.catalog.get(ref.file)?.scan.symbols.find((one) => one.id === ref.id);
    return code ? (marked.get(ref.file) ?? []).filter((span) => span.start <= code.range.end.line && code.range.start.line <= span.end).map((span) => span.slug) : [];
  };
  const ranked = routes.map((entry) => {
    const slugs = new Set([...own(entry.handler!), ...guardsOf(entry).flatMap(own), ...reliedOn(mapping, entry.handler!).map((one) => one.slug)]);
    return { entry, intents: slugs.size };
  }).sort((a, b) => b.intents - a.intents || byText(a.entry.file, b.entry.file) || a.entry.range.start.line - b.entry.range.start.line);
  return ranked.slice(0, count).filter((one) => one.intents > 0).map(({ entry, intents }) => {
    const alone = routes.filter((other) => other.http?.path === entry.http?.path).length === 1;
    return { command: `pal-cli survey --view flow ${alone ? entry.http!.path! : shell(`${entry.http?.method ?? ""} ${entry.http?.path}`.trim())}`, label: entry.label, intents };
  });
}

/** The entries of the workspace a flow can start from. */
export const entryCount = (mapping: Mapping): number => workspaceEntries(mapping).length;

const LEGEND: View["legend"] = [
  { state: "N open items", colour: "red", meaning: "the review report has open items in its code" },
  { state: "proposed", colour: "red", meaning: "an intent marked here waits for the human" },
  { state: "N refusals, no intent marked", colour: "yellow", meaning: "it refuses where no intent's marker says why" },
  { state: "N security notes", colour: "yellow", meaning: "a note filed in category security or vulnerability is pinned in its code" },
  { state: "no intent marked", colour: "dim", meaning: "a guard with no intent marked in it: PAL cannot say whom it lets in" },
];

/** Any other node's picture: what calls it or runs before it on the left, what it calls on the right. */
const AROUND: Around = { left: { heading: "what calls it, runs before it or is marked in it", end: "to" }, right: { heading: "what it calls", end: "from" } };

