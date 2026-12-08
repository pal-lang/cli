/**
 * The impact view: what a symbol, or what differs from the PAL record, reaches. The target in the middle; upward, its
 * callers in code level by level (certain calls, tests only with `--tests`) to the entries that reach it, at most 5
 * calls up as context's ENTRIES walks; the intents marked in it, and those a change to it reaches by dependency
 * impact's own walk (`potentialImpacts`: 3 calls, 64 links), each link on the way carrying the reason; the tests that
 * reach it (context's TESTS). Where a walk met its limit the view says so with the count: what is not listed is not
 * thereby unaffected. The `changed` form starts from the code the review's open items are about.
 */
import { guardsOf, httpOf } from "../engine/entry-points.js";
import type { SymbolRef } from "../engine/declarations.js";
import { MAX_HOPS, MAX_LINKS, potentialImpacts, valueReaders } from "../engine/dependency-impact.js";
import type { EntryPoint } from "../engine/entry-points.js";
import { repoFile } from "../engine/ids.js";
import { enclosingSymbol } from "../engine/intents.js";
import { type EveryRequest, middlewareWithin } from "../engine/ref-graph.js";
import type { Mapping } from "../engine/mapping.js";
import { certainCallers, isWholeClass, membersBeside, membersOf } from "../engine/ref-graph.js";
import { ENTRY_DEPTH, testsOf } from "../engine/structure.js";
import { TEST_DEPTH, testsReaching } from "../engine/test-reach.js";
import { typedUses } from "../engine/typed-uses.js";
import { CALLABLE, CodeReader, contextCommand, definitionsIn, symbolNodeId } from "./code.js";
import { isImplementation, itemPlace, openItems, type ReviewFacts, type ReviewItem, shell } from "./facts.js";
import { workspaceEntries } from "./flow.js";
import { bridgeLinksInto, linksInto, sourceCallees } from "../engine/templates.js";
import { BRIDGE_STEP, bridgedAside, bridgeLimit } from "../cli/bridge-words.js";
import { intoWords } from "../cli/template-context.js";
import { askedWords } from "../cli/template-context.js";
import { type Around, edgeOrder, type NextStep, type Picture, pictureColumn, plural, type View, type ViewEdge, type ViewGroup, type ViewNode, VIEW_SCHEMA } from "./model.js";

export interface ImpactOptions {
  review: ReviewFacts;
  /** `--tests`: the caller tree lists the tests that call each node too. */
  tests: boolean;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (ref: SymbolRef) => `${ref.file}#${ref.id}`;
const TOP = "(top level)";

/** A module-level value: a variable with no parent (dependency impact follows the code that reads it). */
function isValue(mapping: Mapping, ref: SymbolRef): boolean {
  const symbol = mapping.catalog.get(ref.file)?.scan.symbols.find((one) => one.id === ref.id);
  return symbol?.kind === "variable" && symbol.parent === null;
}

/** The definition around a line: a routine, a class, or a value bound at module level on that line. */
function definitionAt(mapping: Mapping, path: string, line: number): SymbolRef | null {
  const symbols = mapping.catalog.get(path)?.scan.symbols ?? [];
  const routine = enclosingSymbol(symbols, line, CALLABLE) ?? enclosingSymbol(symbols, line, definitionsIn(mapping, path));
  if (routine) return { file: path, id: routine.id };
  const value = symbols.find((one) => one.kind === "variable" && one.parent === null && one.range.start.line <= line && line <= one.range.end.line);
  return value ? { file: path, id: value.id } : null;
}

/** The code the review's open items are about (not a wording, not a diagnostic): what differs from the PAL record. */
export function changedCode(mapping: Mapping, review: ReviewFacts): { ref: SymbolRef; items: ReviewItem[] }[] {
  const found = new Map<string, { ref: SymbolRef; items: ReviewItem[] }>();
  for (const item of openItems(review)) {
    if (item.kind === "wording" || isImplementation(item)) continue;
    const place = itemPlace(item);
    const file = place ? mapping.catalog.get(place.path) : undefined;
    if (!place || !file || file.test) continue;
    const ref = definitionAt(mapping, place.path, place.line);
    if (!ref) continue;
    const known = found.get(key(ref));
    if (known) known.items.push(item); else found.set(key(ref), { ref, items: [item] });
  }
  return [...found.values()].sort((a, b) => byText(a.ref.file, b.ref.file) || byText(a.ref.id, b.ref.id));
}

/** The symbol a target names, or why it names none. */
function targetOf(mapping: Mapping, target: string): SymbolRef | { problem: string } {
  const at = target.indexOf("::");
  if (at > 0) {
    const path = target.slice(0, at);
    const id = target.slice(at + 2);
    const file = mapping.catalog.get(path);
    if (!file || file.test) return { problem: `${path} is no product file of a source: give a symbol as path::name or path:line, or changed.` };
    if (!file.scan.symbols.some((one) => one.id === id)) return { problem: `${path} defines no ${id}: give a symbol as path::name, as refs and context print it.` };
    return { file: path, id };
  }
  const place = /^(.*?):(\d+)(?:-\d+)?$/.exec(target);
  if (place && mapping.catalog.has(place[1]!)) {
    if (mapping.catalog.get(place[1]!)!.test) return { problem: `${place[1]} is a test file: the impact view starts from product code.` };
    return definitionAt(mapping, place[1]!, Number(place[2])) ?? { problem: `${target} is in no definition: give a routine, a class or a value bound at module level.` };
  }
  return { problem: `${target} names no symbol: give one as path::name or path:line, or changed.\n  See (the definitions of a file, if it is one): pal-cli survey --view codebase ${shell(target)}` };
}

/**
 * `, and every request, through X (place)`: the middleware the framework runs around every request whose code reaches
 * one of the seeds within the same walk; empty when none does.
 */
function everyWords(mapping: Mapping, seeds: readonly SymbolRef[]): string {
  const found = new Map<string, EveryRequest>();
  for (const ref of seeds) {
    const alias = mapping.catalog.get(ref.file)?.source;
    if (!alias) continue;
    // The source's certain callee map, stored as a derived fact: no graph walk on a warm run.
    for (const one of middlewareWithin(mapping, alias, ENTRY_DEPTH, sourceCallees(mapping, alias)).get(`${ref.file}#${ref.id}`) ?? []) found.set(one.place, one);
  }
  return found.size ? `, and every request, through ${[...found.values()].map((one) => `${one.label} (${one.place})`).join(", ")}` : "";
}

export function impactView(mapping: Mapping, target: string, options: ImpactOptions): View | { problem: string } {
  const changed = target === "changed";
  const seeds: { ref: SymbolRef; items: ReviewItem[] }[] = changed ? changedCode(mapping, options.review) : (() => {
    const one = targetOf(mapping, target);
    return "problem" in one ? [] : [{ ref: one, items: [] }];
  })();
  if (!changed && !seeds.length) return targetOf(mapping, target) as { problem: string };
  const reader = new CodeReader(mapping, options.review);
  const nodes = new Map<string, ViewNode>();
  const edges: ViewEdge[] = [];
  const groups = new Map<string, ViewGroup>();
  const fileGroup = (path: string) => {
    if (!groups.has(path)) groups.set(path, { id: `g:${path}`, kind: "file", label: path, parent: null });
    return `g:${path}`;
  };
  const entries = workspaceEntries(mapping);
  const byHandler = new Map<string, EntryPoint[]>();
  const byGuard = new Map<string, EntryPoint[]>();
  for (const entry of entries) {
    if (entry.handler) byHandler.set(key(entry.handler), [...byHandler.get(key(entry.handler)) ?? [], entry]);
    for (const guard of entry.guards) byGuard.set(key(guard), [...byGuard.get(key(guard)) ?? [], entry]);
  }
  const codeNode = (ref: SymbolRef, states: readonly string[] = []): string => {
    const id = ref.id === TOP ? `file:${ref.file}` : symbolNodeId(ref);
    if (nodes.has(id)) return id;
    const facts = ref.id === TOP ? null : reader.facts(ref);
    const place = facts ? (facts.lines[1] > facts.lines[0] ? `${ref.file}:${facts.lines[0]}-${facts.lines[1]}` : `${ref.file}:${facts.lines[0]}`) : `${ref.file}:1`;
    nodes.set(id, { id, kind: ref.id === TOP ? "file" : "symbol", label: ref.id === TOP ? `${ref.file} (top level)` : ref.id, words: null, place, group: fileGroup(ref.file),
      states: [...states, ...(facts ? reader.states(facts, false) : [])], notes: facts?.notes ?? [], facts: {},
      open: ref.id === TOP ? `pal-cli context ${shell(`${ref.file}:1`)}` : contextCommand(ref) });
    return id;
  };
  // The source of each entry node: whether a framework of it serves HTTP decides the words of how it is reached.
  const entrySources = new Map<string, string>();
  let bridgedImpact = false;
  const entryNode = (entry: EntryPoint): string => {
    const place = `${entry.file}:${entry.range.start.line}`;
    const id = `entry:${place}:${entry.range.start.col}`;
    entrySources.set(id, entry.source);
    if (!nodes.has(id)) {
      // The templates whose forms, links or fetches request it: a change to its handler reaches those pages too.
      const asked = linksInto(mapping, entry).filter((link) => link.template);
      const requested = asked.length ? [`requested by ${plural(asked.length, "form, link or fetch", "forms, links and fetches")} in templates, first ${asked[0]!.template}:${asked[0]!.line} ${askedWords(asked[0]!)}`] : [];
      const asides = [...(guardsOf(entry).length ? [`runs first: ${guardsOf(entry).map((guard) => guard.id).join(", ")}`] : []), ...requested];
      // The sites a declared bridge matches to it: a change to its handler reaches them too (never certain links).
      const bridged = bridgeLinksInto(mapping, entry);
      const addresses: { aside: number; at: number; end: number }[] = [];
      if (bridged.length) {
        const http = httpOf(mapping, entry.source).length > 0;
        const row = bridgedAside(bridged[0]!, http, `${http ? "requested" : "reached"} by ${plural(bridged.length, "bridge link")}, first `);
        addresses.push({ aside: asides.length, at: row.at, end: row.end });
        asides.push(row.line, `  ${intoWords(mapping, bridged[0]!)}`);
        bridgedImpact = true;
      }
      nodes.set(id, { id, kind: "entry", label: entry.label, words: null, place, group: fileGroup(entry.file), states: [], notes: [],
        facts: { guards: guardsOf(entry).length, ...(asked.length ? { templates: asked.length } : {}), ...(bridged.length ? { bridged: bridged.length } : {}) }, open: `pal-cli survey --view flow ${shell(place)}`,
        ...(asides.length ? { asides } : {}), ...(addresses.length ? { addresses } : {}) });
    }
    return id;
  };
  const seedIds: string[] = [];
  const levels: string[][] = [];
  const entryIds: string[] = [];
  const testIds: string[] = [];
  let stopped = 0;
  const reachedFrom = new Map<string, Set<string>>();
  const callerRefs = new Map<string, SymbolRef>();
  for (const seed of seeds) {
    const whole = !changed && isWholeClass(mapping, seed.ref);
    const seedId = codeNode(seed.ref, [changed ? "code changed" : "if changed"]);
    seedIds.push(seedId);
    // Upward, level by level: certain callers in code (a value: the code that reads it), each once.
    const members = whole ? membersOf(mapping, seed.ref) : [seed.ref];
    const own = new Set(members.map(key));
    const seen = new Set(own);
    const attach = (ref: SymbolRef, id: string) => {
      for (const entry of byHandler.get(key(ref)) ?? []) { const one = entryNode(entry); if (!entryIds.includes(one)) entryIds.push(one); edges.push({ from: one, to: id, kind: "handles", states: [], reason: null, count: 1, place: nodes.get(one)!.place }); }
      for (const entry of byGuard.get(key(ref)) ?? []) { const one = entryNode(entry); if (!entryIds.includes(one)) entryIds.push(one); edges.push({ from: one, to: id, kind: "runs first", states: [], reason: null, count: 1, place: nodes.get(one)!.place }); }
      if (options.tests && ref.id !== TOP) {
        for (const unit of testsReaching(mapping, [ref]).units) {
          const testId = `test:${unit.file}::${unit.unit}`;
          if (!nodes.has(testId)) { nodes.set(testId, { id: testId, kind: "test", label: unit.unit, words: null, place: `${unit.file}:${unit.line}`, group: fileGroup(unit.file), states: [], notes: [], facts: {}, open: `pal-cli context ${shell(`${unit.file}:${unit.line}`)}` }); testIds.push(testId); }
          edges.push({ from: testId, to: id, kind: "calls", states: [], reason: null, count: 1, place: `${unit.file}:${unit.line}` });
        }
      }
    };
    for (const member of members) attach(member, seedId);
    let frontier: { ref: SymbolRef; id: string }[] = members.map((ref) => ({ ref, id: seedId }));
    // Callers up to ENTRY_DEPTH - 1 calls: the entry that runs one is then at most ENTRY_DEPTH calls away.
    for (let level = 1; level <= ENTRY_DEPTH && frontier.length; level++) {
      const next: { ref: SymbolRef; id: string }[] = [];
      const row: string[] = [];
      for (const { ref, id } of frontier) {
        const links = ref.id === TOP ? [] : level === 1 && isValue(mapping, ref)
          ? valueReaders(mapping, ref).map(({ caller, sites }) => ({ caller, sites, read: true }))
          : [...certainCallers(mapping, ref)].map(({ caller, sites }) => ({ caller, sites: sites.map((site) => ({ file: repoFile(mapping, site.file), line: site.line })), read: false }));
        for (const { caller, sites, read } of links) {
          if (seen.has(key(caller))) {
            // Already drawn: the link still counts, the caller is not walked again.
            const known = caller.id === TOP ? `file:${caller.file}` : symbolNodeId(caller);
            if (nodes.has(known) && known !== id && !edges.some((edge) => edge.from === known && edge.to === id)) edges.push({ from: known, to: id, kind: read ? "reaches" : "calls", states: [], reason: null, count: sites.length, place: `${sites[0]!.file}:${sites[0]!.line}` });
            continue;
          }
          if (level === ENTRY_DEPTH) { if (!nodes.get(id)!.states.includes("walk stopped here")) { nodes.get(id)!.states.push("walk stopped here"); stopped += 1; } continue; }
          seen.add(key(caller));
          const callerId = codeNode(caller);
          callerRefs.set(callerId, caller);
          (reachedFrom.get(callerId) ?? reachedFrom.set(callerId, new Set()).get(callerId)!).add(seedId);
          edges.push({ from: callerId, to: id, kind: read ? "reaches" : "calls", states: [], reason: null, count: sites.length, place: `${sites[0]!.file}:${sites[0]!.line}` });
          row.push(callerId);
          attach(caller, callerId);
          next.push({ ref: caller, id: callerId });
        }
      }
      if (row.length) (levels[level - 1] ??= []).push(...row);
      frontier = next;
    }
  }

  // The intents: marked in the target's code, and those a change to it reaches (dependency impact's walk).
  const intentIds: string[] = [];
  const intentNode = (slug: string): string | null => {
    const node = reader.intent(slug);
    if (!node) return null;
    if (!nodes.has(node.id)) { nodes.set(node.id, node); intentIds.push(node.id); }
    return node.id;
  };
  let walks = 0, limited = 0;
  const reachedIntents = new Set<string>();
  const markedIntents = new Set<string>();
  for (const seed of seeds) {
    const seedId = symbolNodeId(seed.ref);
    const whole = !changed && isWholeClass(mapping, seed.ref);
    const code = reader.symbol(seed.ref)!;
    // Taken whole, the type's own lines and those of each member declared beside it (`@owner`).
    const marked = whole || !definitionsIn(mapping, seed.ref.file).has(code.kind)
      ? [{ file: seed.ref.file, found: reader.intentsWithin(seed.ref.file, code.range.start.line, code.range.end.line) }, ...(whole ? membersBeside(mapping, seed.ref).map((member) => ({ file: member.file, found: reader.intentsWithin(member.file, member.symbol.range.start.line, member.symbol.range.end.line) })) : [])]
      : [{ file: seed.ref.file, found: reader.facts(seed.ref)!.intents }];
    for (const { file, found } of marked) for (const { slug, line } of found) {
      const id = intentNode(slug);
      if (!id) continue;
      markedIntents.add(id);
      edges.push({ from: id, to: seedId, kind: "marked", states: [], reason: null, count: 1, place: `${file}:${line}` });
    }
    const members = whole ? membersOf(mapping, seed.ref) : [seed.ref];
    for (const walk of potentialImpacts(mapping, members)) {
      walks += 1;
      if (walk.limited) limited += 1;
      for (const { intent, path } of walk.evidence) {
        const id = intentNode(intent.slug);
        if (!id || markedIntents.has(id) && edges.some((edge) => edge.kind === "marked" && edge.from === id && edge.to === seedId)) continue;
        const hops = [...path].reverse().map((hop) => ({ ref: { file: repoFile(mapping, hop.file), id: hop.caller.includes("::") ? hop.caller.slice(hop.caller.indexOf("::") + 2) : TOP }, place: `${repoFile(mapping, hop.file)}:${hop.line}` }));
        const item = seed.items.find((one) => one.label.startsWith(`[${intent.slug}]`)) ?? openItems(options.review).find((one) => one.category === "Dependency impact" && one.label.startsWith(`[${intent.slug}]`) && itemPlace(one)?.path === seed.ref.file
          && reader.owner(seed.ref.file, itemPlace(one)!.line) === seed.ref.id);
        const chain = hops.map((hop) => `${hop.ref.id === TOP ? "top-level code" : hop.ref.id} at ${hop.place}`).join(", then ");
        const reason = item ? `${item.reason.replace(/\.$/, "")} (the review's item on [${intent.slug}])`
          : `calls its code: a change here reaches its marked code in ${plural(hops.length, "call")}: ${chain}`;
        if (edges.some((edge) => edge.kind === "reaches" && edge.from === seedId && edge.to === id)) continue;
        reachedIntents.add(id);
        edges.push({ from: seedId, to: id, kind: "reaches", states: ["needs review"], reason, count: hops.length, place: hops.at(-1)?.place ?? null });
        const node = nodes.get(id)!;
        if (!node.states.includes("needs review")) nodes.set(id, { ...node, states: [...node.states, "needs review"] });
        // Each link on the way, where the caller tree drew it.
        let below = seedId;
        for (const hop of hops) {
          const at = hop.ref.id === TOP ? `file:${hop.ref.file}` : symbolNodeId(hop.ref);
          const link = edges.find((edge) => edge.from === at && edge.to === below && (edge.kind === "calls" || edge.kind === "reaches"));
          if (link) {
            link.states = ["needs review"];
            link.reason = link.reason ? `${link.reason.replace(/\.$/, "")}, [${intent.slug}]` : `on the way to [${intent.slug}]`;
          }
          below = at;
        }
      }
    }
  }

  // The tests that reach it, as context's TESTS counts them; and its typed uses.
  const testFacts = seeds.map((seed) => {
    const whole = !changed && isWholeClass(mapping, seed.ref);
    const members = whole ? membersOf(mapping, seed.ref) : [seed.ref];
    return { seed, tests: testsOf(mapping, members), typed: ["class", "interface", "enum", "type"].includes(reader.symbol(seed.ref)?.kind ?? "") ? typedUses(mapping, seed.ref).length : null };
  });
  for (const { seed, tests, typed } of testFacts) {
    const node = nodes.get(symbolNodeId(seed.ref))!;
    node.facts = { ...node.facts, testsDirect: tests.direct.total, testsTagged: tests.tagged, testFilesFurther: tests.further.total, ...(typed !== null ? { typed } : {}) };
  }
  const callersCode = new Set(levels.flat().filter((id) => !seedIds.includes(id))).size;
  // By file: its callers, the entries they lead to (up the drawn links), the test functions that call one directly.
  const entriesAbove = new Map<string, Set<string>>();
  const into = new Map<string, ViewEdge[]>();
  for (const edge of edges) into.set(edge.to, [...into.get(edge.to) ?? [], edge]);
  const above = (id: string, path: Set<string> = new Set()): Set<string> => {
    const known = entriesAbove.get(id);
    if (known) return known;
    const found = new Set<string>();
    if (path.has(id)) return found;
    path.add(id);
    for (const edge of into.get(id) ?? []) {
      if (edge.kind === "handles" || edge.kind === "runs first") found.add(edge.from);
      else if ((edge.kind === "calls" || edge.kind === "reaches") && callerRefs.has(edge.from)) for (const one of above(edge.from, path)) found.add(one);
    }
    path.delete(id);
    entriesAbove.set(id, found);
    return found;
  };
  const byFile = new Map<string, string[]>();
  for (const id of callerRefs.keys()) { const group = nodes.get(id)!.group!; byFile.set(group, [...byFile.get(group) ?? [], id]); }
  for (const [group, ids] of byFile) {
    const leads = new Set(ids.flatMap((id) => [...above(id)]));
    const tests = testsReaching(mapping, ids.flatMap((id) => (callerRefs.get(id)!.id === TOP ? [] : [callerRefs.get(id)!])));
    // The node's group is `g:<path>`; the map is by path.
    groups.get(group.slice("g:".length))!.facts = { callers: ids.length, entries: leads.size, testsDirect: tests.units.length };
  }
  const first = seeds[0];
  const name = changed ? "the code that differs from the PAL record" : first!.ref.id;
  const summary = [
    changed ? "(what differs from the record: the code the review's open items are about, not a git diff; each node says which changed code reaches it)"
      : "(callers are certain calls in code, up to the entries; tests are under TESTS, and --tests adds them to the tree)",
    ...(changed && !seeds.length ? ["Nothing in the code differs from the PAL record: the review has no open item about code."] : []),
    `${plural(callersCode, "caller")} in code within ${ENTRY_DEPTH - 1} calls up; ${plural(entryIds.length, "entry", "entries")} ${entryIds.length === 1 ? "reaches" : "reach"} ${changed ? "that code" : "it"} within ${ENTRY_DEPTH} calls (its handler or guards, then calls)${everyWords(mapping, seeds.map(({ ref }) => ref))}; ${plural(reachedIntents.size, "intent")} reached, ${plural(markedIntents.size, "intent")} marked in it.`,
  ];
  // Only what applied, one line each; the longer words are in the views topic (More, under LIMITS).
  const limits = [
    `Callers are certain calls in code, ${ENTRY_DEPTH - 1} calls up; an entry is at most ${ENTRY_DEPTH} calls away.`,
    ...(stopped ? [`The walk stopped with callers left at ${plural(stopped, "node")} (walk stopped here).`] : []),
    // Only when a walk met it: a limit that cut nothing is no limit of this output.
    ...(limited ? [`The intents walk stops after ${MAX_HOPS} calls or ${MAX_LINKS} links: ${limited} of ${plural(walks, "walk")} met it.`] : []),
    `A test counts when it reaches the code within ${TEST_DEPTH} certain calls (not a string naming it).`,
    ...(bridgedImpact ? [bridgeLimit(mapping)] : []),
  ];
  const next: NextStep[] = [];
  if (changed) {
    next.push({ label: "List", what: "what differs, item by item", command: "pal-cli review changed" });
    if (first) next.push({ label: "See", what: `one changed definition alone, ${first.ref.id} for example`, command: `pal-cli survey --view impact ${shell(`${first.ref.file}::${first.ref.id}`)}` });
  } else {
    next.push({ label: "List", what: "each test that reaches it, with its place", command: contextCommand(first!.ref) });
    if (!options.tests && testFacts[0]!.tests.direct.total) next.push({ label: "See", what: "the tests in the caller tree too", command: `pal-cli survey --view impact ${shell(target)} --tests` });
    const entry = entryIds[0];
    const web = entry !== undefined && httpOf(mapping, entrySources.get(entry) ?? null).length > 0;
    if (entry) next.push({ label: "See", what: `${web ? "how a request reaches it" : "how it is reached"}, from ${nodes.get(entry)!.label}`, command: nodes.get(entry)!.open });
  }
  if (bridgedImpact) next.push(BRIDGE_STEP);
  const placed = new Set<string>();
  const has = (id: string) => nodes.has(id);
  const picture: Picture = { centre: seeds.length === 1 ? seedIds[0]! : null, columns: [
    pictureColumn("left", "its callers, 1 call up", levels[0] ?? [], has, placed),
    { side: "centre" as const, heading: changed ? "what differs from the record" : "the target", nodes: seedIds.filter((id) => !placed.has(id) && placed.add(id)) },
    pictureColumn("right", "the intents marked in it or reached", intentIds, has, placed),
    ...levels.slice(1).map((ids, index) => pictureColumn("below", `callers ${index + 2} calls up`, ids, has, placed)),
    pictureColumn("below", "the entries that reach it", entryIds, has, placed),
    pictureColumn("below", "tests that call them", testIds, has, placed),
  ].filter((one) => one.nodes.length) };
  for (const [id, from] of reachedFrom) if (changed && seeds.length > 1) nodes.get(id)!.facts.reaches = from.size;
  const order = (node: ViewNode) => (seedIds.includes(node.id) ? 0 : node.kind === "intent" ? 2 : node.kind === "entry" ? 3 : node.kind === "test" ? 4 : 1);
  const list = [...nodes.values()].map((node, index) => ({ node, index })).sort((a, b) => order(a.node) - order(b.node) || a.index - b.index).map(({ node }) => node);
  const unique = new Map<string, ViewEdge>();
  for (const edge of edges) { const k = `${edge.from}\0${edge.to}\0${edge.kind}`; if (!unique.has(k)) unique.set(k, edge); }
  return {
    schema: VIEW_SCHEMA, name: "impact", title: `impact: ${target}`, target, level: "impact",
    question: `impact: what ${name} reaches upward, the intents it touches, and the tests that reach it`,
    command: `pal-cli survey --view impact ${shell(target)}${options.tests ? " --tests" : ""}`, summary, legend: LEGEND, groups: [...groups.values()].sort((a, b) => byText(a.id, b.id)),
    nodes: list, edges: [...unique.values()].sort(edgeOrder), limits, omitted: [], next, picture, around: AROUND,
  };
}

const LEGEND: View["legend"] = [
  { state: "if changed", colour: "red", meaning: "the symbol whose change this view follows" },
  { state: "code changed", colour: "red", meaning: "it differs from the PAL record (an open item of the review)" },
  { state: "needs review", colour: "yellow", meaning: "a change there reaches it; the reason is on the link" },
  { state: "N open items", colour: "red", meaning: "the review report has open items in its code" },
];

/** Any other node's picture: what calls it on the left, what it calls or reaches on the right. */
const AROUND: Around = { left: { heading: "what calls it, or is marked in it", end: "to" }, right: { heading: "what it calls or reaches", end: "from" } };
