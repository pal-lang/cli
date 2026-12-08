/**
 * The access view: what stands before each entry. Entries are grouped by their family (the overview's: a file's routes
 * under their first path segment, its other entries by kind) and by the exact list of guards the framework plugin says
 * run first, so each group is one family's entries that run the same guards; each family shows its guards as written (a guard bound to a call, as the call
 * is written), the intents marked in each guard, and the intents that stand on its file. No role column (decision
 * D8): PAL holds a guard as written and does not follow its arguments to their values; who a guard lets in is said by
 * the intents marked in it. Middleware the plugin reports runs around every request and is said once, apart.
 */
import { namesIn, namesOf } from "../language/names.js";
import type { SymbolRef } from "../engine/declarations.js";
import { checksWords, type EntryPoint, familyKey, guardsOf, httpOf } from "../engine/entry-points.js";
import { governingIntents } from "../engine/intents.js";
import type { Mapping } from "../engine/mapping.js";
import { CodeReader, contextCommand, symbolNodeId } from "./code.js";
import { openItemSentences, type ReviewFacts, shell } from "./facts.js";
import { workspaceEntries } from "./flow.js";
import { bridgeLinksInto, entryKey, hasTemplates, linksInto, templateFacts } from "../engine/templates.js";
import { askedWords, conditionWords, intoWords } from "../cli/template-context.js";
import { BRIDGE_STEP, bridgedAside, bridgeLimit } from "../cli/bridge-words.js";
import { textOf } from "../engine/texts.js";
import { valueReaders } from "../engine/dependency-impact.js";
import { siteRefs } from "../engine/refs.js";
import { conditionsAround, insideWords } from "../engine/conditions.js";
import { entriesUnder, routeWord } from "./routes.js";
import { type Around, diagramCut, edgeOrder, type NextStep, type Picture, pictureColumn, plural, type View, type ViewEdge, type ViewGroup, type ViewNode, VIEW_SCHEMA } from "./model.js";

export interface AccessOptions { review: ReviewFacts }

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: SymbolRef) => `${ref.file}#${ref.id}`;
/** Intents that stand on a file: declared in its PAL file (module, declaration) or marked over its lines. */
const ON_FILE = new Set(["module", "declaration", "span"]);
/** Intents declared in a package map above it: for every file under its folder. */
const AREA = new Set(["package"]);
/** Intents of a source map: by PAL's rule they apply to every file of the source (the workspace map's are left out). */
const SOURCE_WIDE = new Set(["source"]);

/**
 * A guard as written: its name, and the call it is bound to when it is a value (`require_role(ADMIN, EDITOR)`);
 * a name in it bound once at module level to a literal (here or in the file it is imported from) shows its value
 * (`ADMIN = "admin"`), as the lang plugin reports it.
 */
function writtenGuard(mapping: Mapping, reader: CodeReader, ref: SymbolRef): string {
  const code = reader.symbol(ref);
  const value = code && code.kind === "variable" && code.value ? code.value.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim() : null;
  if (!value) return ref.id;
  const file = mapping.catalog.get(ref.file);
  // Each plain name in it, as its language writes names: not a part of a dotted name, not a call.
  const adapter = file ? mapping.index.adapterFor(file.path) : null;
  const open = namesOf(adapter).call.open;
  const valued = file ? namesIn(adapter, value, true).reduceRight((text, { text: name, index }) => {
    if (name.includes(".") || value[index - 1] === "." || value.startsWith(open, index + name.length) || value[index + name.length] === ".") return text;
    const found = textOf(mapping, file, null, name);
    return found ? `${text.slice(0, index)}${name} = ${found.text}${text.slice(index + name.length)}` : text;
  }, value) : value;
  return `${ref.id} = ${valued}`;
}

export function accessView(mapping: Mapping, target: string | null, options: AccessOptions): View | { problem: string } {
  // A route path (`/admin`, `'GET /admin/signing-keys'`) names the entries at it or under it; anything else is a folder or
  // a file of the workspace.
  const route = target === null ? null : routeWord(target);
  const path = target === null || target === "." ? null : route ? route.text : target.replace(/\/+$/, "");
  const all = workspaceEntries(mapping);
  const inScope = (file: string) => path === null || file === path || file.startsWith(`${path}/`);
  const routed = route ? new Set(entriesUnder(all, route)) : null;
  // With a route, the middleware of the sources those entries are in still runs around each of them.
  const routedSources = routed ? new Set([...routed].map((entry) => entry.source)) : null;
  const entries = routed ? all.filter((entry) => routed.has(entry) || (entry.kind === "middleware" && routedSources!.has(entry.source))) : all.filter((entry) => inScope(entry.file));
  if (!entries.length || (routed && !routed.size)) {
    if (route) return { problem: `no entry has the path ${route.text}, or a path under it.\n  See (every entry family): pal-cli survey --view access` };
    if (all.length) return { problem: `no entry is declared in a file at or under ${path}: give a folder or a file of the code, or a route path (/x, or 'GET /x').\n  See (every entry family): pal-cli survey --view access` };
  }
  const reader = new CodeReader(mapping, options.review);
  const nodes = new Map<string, ViewNode>();
  const edges: ViewEdge[] = [];
  const groups = new Map<string, ViewGroup>();
  const fileGroup = (file: string) => {
    if (!groups.has(file)) groups.set(file, { id: `g:${file}`, kind: "file", label: file, parent: null, open: `pal-cli survey --view access ${shell(file)}` });
    return `g:${file}`;
  };
  const intentIds: string[] = [];
  const intentNode = (slug: string): string | null => {
    const node = reader.intent(slug);
    if (!node) return null;
    if (!nodes.has(node.id)) { nodes.set(node.id, node); intentIds.push(node.id); }
    return node.id;
  };

  // Around every request: the middleware entries, each with the intents marked in its handler's code.
  const middleware = entries.filter((entry) => entry.kind === "middleware");
  const aroundIds: string[] = [];
  for (const entry of middleware) {
    const id = `middleware:${entry.file}:${entry.range.start.line}`;
    const handler = entry.handler ? reader.symbol(entry.handler) : null;
    const place = `${entry.file}:${entry.range.start.line}`;
    nodes.set(id, { id, kind: "entry", label: `${entry.label}${entry.handler && entry.handler.id !== entry.label ? ` (${entry.handler.id})` : ""}`, words: null, place, group: fileGroup(entry.file), states: [], notes: [], facts: {},
      open: entry.handler && handler ? contextCommand(entry.handler) : `pal-cli context ${shell(place)}` });
    aroundIds.push(id);
    if (entry.handler && handler) {
      for (const { slug, line } of reader.intentsWithin(entry.handler.file, handler.range.start.line, handler.range.end.line)) {
        const intent = intentNode(slug);
        if (intent) edges.push({ from: intent, to: id, kind: "marked", states: [], reason: null, count: 1, place: `${entry.handler.file}:${line}` });
      }
    }
  }

  // The guards, once each: as written, where, and the intents marked in it.
  const guardIds = new Map<string, string>();
  const guardIntents = new Map<string, number>();
  const behind = new Map<string, { entries: number; families: number }>();
  const guardNode = (ref: SymbolRef): string => {
    const known = guardIds.get(refKey(ref));
    if (known) return known;
    const id = symbolNodeId(ref);
    const facts = reader.facts(ref);
    const code = facts?.code;
    const intents = code ? reader.intentsWithin(ref.file, code.range.start.line, code.range.end.line) : [];
    const states = [...(facts ? reader.states(facts, false) : []), ...(intents.length ? [] : ["no intent marked"])];
    const place = code ? `${ref.file}:${code.range.start.line}` : `${ref.file}:1`;
    nodes.set(id, { id, kind: "guard", label: writtenGuard(mapping, reader, ref), words: null, place, group: null, states, notes: facts?.notes ?? [], facts: {}, open: contextCommand(ref) });
    for (const { slug, line } of intents) {
      const intent = intentNode(slug);
      if (intent) edges.push({ from: intent, to: id, kind: "marked", states: [], reason: null, count: 1, place: `${ref.file}:${line}` });
    }
    guardIds.set(refKey(ref), id);
    guardIntents.set(id, intents.length);
    return id;
  };

  // The groups: the overview's families, each split by the guards that run first, as the plugin lists them. A check of
  // what the handler takes (a body validator) is no guard: counted on its group, not a key of it.
  const families = new Map<string, EntryPoint[]>();
  const familyOf = new Map<string, EntryPoint[]>();
  // A config entry (a settings class the framework reads) takes no request: counted, not listed, as survey does.
  const config = entries.filter((entry) => entry.kind === "config").length;
  for (const entry of entries) {
    if (entry.kind === "middleware" || entry.kind === "config") continue;
    const key = `${familyKey(entry, entry.http?.path)}\0${guardsOf(entry).map(refKey).join("\0")}`;
    families.set(key, [...families.get(key) ?? [], entry]);
    familyOf.set(familyKey(entry, entry.http?.path), [...familyOf.get(familyKey(entry, entry.http?.path)) ?? [], entry]);
  }
  // A family as the overview names it: the path its routes all start with, or its kind in brackets.
  const familyWord = (entry: EntryPoint) => {
    const list = familyOf.get(familyKey(entry, entry.http?.path)) ?? [entry];
    if (entry.kind !== "route" || !entry.http?.path?.startsWith("/")) return `(${entry.kind})`;
    const parts = list.map((one) => (one.http?.path ?? "").split("/").filter(Boolean));
    const common: string[] = [];
    for (let at = 0; parts[0]?.[at] !== undefined && parts.every((one) => one[at] === parts[0]![at]); at++) common.push(parts[0]![at]!);
    return `/${common.join("/")}`;
  };
  const familyIds: string[] = [];
  const areaSlugs = new Map<string, string[]>();
  const sourceWide = new Map<string, Set<string>>();
  // A path set's reads are said under the first family it names; later ones point up to them.
  const setsSaid = new Set<string>();
  const onFiles = new Map<string, string[]>();
  const pending: { id: string; slug: string; place: string }[] = [];
  let guarded = 0, unguarded = 0, unmarkedFamilies = 0, open = 0;
  let bridgedAccess = false;
  for (const [key, list] of [...families].sort(([a], [b]) => byText(a, b))) {
    const first = list[0]!;
    const id = `family:${key.replace(/\0/g, "|")}`;
    familyIds.push(id);
    const guards = guardsOf(first).map(guardNode);
    for (const guard of guards) {
      const count = behind.get(guard) ?? { entries: 0, families: 0 };
      behind.set(guard, { entries: count.entries + list.length, families: count.families + 1 });
    }
    // What stands on its file: the intents every entry of the family is governed by there; and those of an area above.
    const governing = list.map((entry) => governingIntents(mapping, entry.file, entry.range.start.line));
    // An inherited intent marked over the entry is marked there: it stands on the file like a module's own.
    const markedOver = (slug: string, entry: EntryPoint) => mapping.intents.intents.find((one) => one.slug === slug)?.spans
      .some((span) => span.from === "marker" && span.file === entry.file && span.start <= entry.range.start.line && entry.range.start.line <= span.end) ?? false;
    const everyMarked = (slug: string) => list.every((entry) => markedOver(slug, entry));
    const common = (levels: ReadonlySet<string>) => governing[0]!.filter((one) => levels.has(one.level) && governing.every((rows) => rows.some((row) => row.slug === one.slug))).map((one) => one.slug);
    const guardSlugs = new Set(edges.filter((edge) => edge.kind === "marked" && guards.includes(edge.to)).map((edge) => edge.from.slice("intent:".length)));
    const inherited = new Set([...AREA, ...SOURCE_WIDE]);
    const onFile = [...common(ON_FILE), ...common(inherited).filter(everyMarked)].filter((slug) => !guardSlugs.has(slug));
    const area = common(AREA).filter((slug) => !everyMarked(slug));
    // A source map's intents apply to every file of the source by PAL's rule: counted once by their PAL file, never
    // printed in front of entries they are not marked over.
    for (const entry of list) for (const row of governingIntents(mapping, entry.file, entry.range.start.line)) {
      if (!SOURCE_WIDE.has(row.level) || markedOver(row.slug, entry)) continue;
      sourceWide.set(row.file, new Set([...sourceWide.get(row.file) ?? [], row.slug]));
    }
    areaSlugs.set(id, [...area, ...onFile]);
    onFiles.set(id, onFile);
    const handlerOpen = list.reduce((sum, entry) => sum + (entry.handler ? reader.facts(entry.handler)?.open ?? 0 : 0), 0);
    open += handlerOpen;
    const states = [...(handlerOpen ? [plural(handlerOpen, "open item")] : []),
      ...(!guards.length ? [area.length ? "no guard runs first under an area-wide intent" : "no guard runs first"] : []),
      ...(guards.length && guards.every((guard) => !guardIntents.get(guard)) ? ["no intent marked in its guards"] : [])];
    if (guards.length) guarded += list.length; else unguarded += list.length;
    if (guards.length && guards.every((guard) => !guardIntents.get(guard))) unmarkedFamilies += 1;
    const place = `${first.file}:${first.range.start.line}`;
    const checked = list.filter((entry) => entry.checks?.length);
    const checks = checked.length ? [`${list.length === 1 ? "it also runs" : checked.length === list.length ? `its ${list.length} entries also run` : `${checked.length} of its ${list.length} entries also run`} checks of what the handler takes, before it (no guard): ${checksWords({ checks: checked.flatMap((entry) => entry.checks!) }).join(", ")}`,
      `  List (each, with its place): pal-cli survey --section entry-points ${shell(checked[0]!.label)} --details`] : [];
    nodes.set(id, { id, kind: "entry", label: `${first.file} ${familyWord(first)} · ${plural(list.length, "entry", "entries")} · first ${first.label}`, words: null, place, group: fileGroup(first.file), states, notes: [],
      facts: { entries: list.length, guards: guards.length, ...(checked.length ? { checks: checked.length } : {}) }, open: `pal-cli survey ${shell(first.file)} --section entry-points`, ...(checks.length ? { asides: checks } : {}) });
    for (const guard of guards) edges.push({ from: id, to: guard, kind: "runs first", states: [], reason: null, count: list.length, place });
    // What names the family's paths beyond its code: templates that link to them, literal path sets in code.
    const asides = familyLinks(mapping, list, setsSaid);
    if (asides.length) nodes.get(id)!.asides = [...nodes.get(id)!.asides ?? [], ...asides];
    // The bridge links into its entries, after them, each site's address whole on its row.
    const bridged = bridgedFamilyLines(mapping, list);
    if (bridged.lines.length) {
      const node = nodes.get(id)!;
      const before = node.asides?.length ?? 0;
      node.asides = [...node.asides ?? [], ...bridged.lines];
      node.addresses = bridged.addresses.map((one) => ({ ...one, aside: before + one.aside }));
      bridgedAccess = true;
    }
    for (const slug of [...onFile, ...area]) {
      const span = mapping.intents.intents.find((one) => one.slug === slug)?.spans.find((one) => one.from === "marker" && one.file === first.file && one.start <= first.range.start.line && first.range.start.line <= one.end);
      const pal = mapping.intents.intents.find((one) => one.slug === slug)!;
      pending.push({ id, slug, place: span ? `${first.file}:${span.start}` : `${pal.file}:${pal.intent.pos.line}` });
    }
  }
  // An intent that stands before every family here is said once, above them, not on each.
  const everywhere = familyIds.length > 1 ? [...new Set(familyIds.flatMap((id) => areaSlugs.get(id) ?? []))].filter((slug) => familyIds.every((id) => areaSlugs.get(id)?.includes(slug))) : [];
  for (const { id, slug, place } of pending) {
    if (everywhere.includes(slug)) continue;
    const intent = intentNode(slug);
    if (intent) edges.push({ from: intent, to: id, kind: "marked", states: [], reason: null, count: 1, place });
  }
  for (const [guard, count] of behind) Object.assign(nodes.get(guard)!.facts, { entries: count.entries, families: count.families });
  const guardOrder = [...guardIds.values()].sort((a, b) => (behind.get(b)?.entries ?? 0) - (behind.get(a)?.entries ?? 0) || byText(nodes.get(a)!.place!, nodes.get(b)!.place!));

  const total = guarded + unguarded + middleware.length + config;
  const summary = [
    "(a guard is shown as written; who it lets in is said by the intents marked in it)",
    ...(all.length ? [] : ["The framework plugins report no entry in this workspace: no source names a framework, or none of its entries was found (bare survey says which)."]),
    `${plural(total, "entry", "entries")}: ${guarded + unguarded} in ${plural(familyIds.length, "group")} (${guarded} behind a guard, ${unguarded} with none)${middleware.length ? `, ${middleware.length} middleware around each request` : ""}${config ? `, ${config} config ${config === 1 ? "entry" : "entries"} counted, not listed (a settings class takes no request)` : ""}.`,
    `A group is one family's entries that run the same guards first: the overview's ${plural(familyOf.size, "family", "families")} (${entries.some((entry) => httpOf(mapping, entry.source).length) ? "a file's routes under their first path segment, or its other entries by kind" : "a file's entries by kind"}), ${familyIds.length > familyOf.size ? `${familyIds.length - familyOf.size} more where a family's entries run different guards` : "none split"}.`,
    `${plural(unmarkedFamilies, "group")} ${unmarkedFamilies === 1 ? "has" : "have"} guards with no intent marked in any of them.`,
    ...(everywhere.length ? [`Before every group here (each declared in a package map, which by PAL's rule applies to every file under its folder): ${everywhere.map((slug) => { const intent = mapping.intents.intents.find((one) => one.slug === slug)!; return `[${slug}] at ${intent.file}:${intent.intent.pos.line}`; }).join(", ")}.`] : []),
    ...[...sourceWide].sort(([a], [b]) => byText(a, b)).flatMap(([file, slugs]) => {
      return [`${file} holds ${plural(slugs.size, "intent")} that, by PAL's rule for a source map, apply to every file of its source; none is marked over these entries, so none is listed before them.`,
        `  See (their words): pal-cli decisions ${shell(file)}`];
    }),
    ...(open ? openItemSentences(options.review).slice(0, 1) : []),
  ];
  const named = [...nodes.values()].some((node) => node.asides?.some((line) => line.startsWith("named in ")));
  // LIMITS and the next step for the bridge links, when any is listed.
  const requested = [...nodes.values()].some((node) => node.asides?.some((line) => line.startsWith("requested by ") && !/^requested by \d+ bridge links? /.test(line)));
  // One line each; the longer words are in the views topic (More, under LIMITS).
  const limits = [
    ...(guardIds.size ? ["A guard's arguments are as written, a name bound once to a literal with its value."] : []),
    ...(requested ? ["requested by: a template's literal path and method that match one entry of the group."] : []),
    ...(named ? ["named in: a path set in code holds its path or a prefix of it; the code's use is not said."] : []),
    ...(bridgedAccess ? [bridgeLimit(mapping)] : []),
    "A check written inside a handler is no guard: the refusals lens lists where code refuses.",
  ];
  const firstFamily = nodes.get(familyIds.find((id) => (nodes.get(id)!.facts.guards ?? 0) > 0) ?? familyIds[0]!);
  const busiest = [...behind].sort(([a, x], [b, y]) => y.entries - x.entries || byText(a, b))[0]?.[0];
  const next: NextStep[] = [
    ...(firstFamily ? [{ label: "List" as const, what: `one group's entries, in ${firstFamily.label.slice(0, firstFamily.label.indexOf(" "))} for example`, command: firstFamily.open }] : []),
    ...(busiest ? [{ label: "See" as const, what: `what ${nodes.get(busiest)!.label.split(" = ")[0]} is run by: its entries and callers`, command: `pal-cli refs ${shell(busiest.slice("symbol:".length))} --up` }] : []),
    ...(bridgedAccess ? [BRIDGE_STEP] : []),
  ];
  const placed = new Set<string>();
  const has = (id: string) => nodes.has(id);
  const picture: Picture = { centre: null, columns: [
    pictureColumn("left", "the guards, as written", guardOrder, has, placed),
    pictureColumn("right", "the groups of entries, by family", familyIds, has, placed),
    pictureColumn("below", "around each request (middleware)", aroundIds, has, placed),
    pictureColumn("below", "the intents marked in the guards and on the files", intentIds, has, placed),
  ].filter((one) => one.nodes.length) };
  const order = (node: ViewNode) => (node.id.startsWith("middleware:") ? 0 : node.kind === "guard" ? 1 : node.kind === "entry" ? 2 : 3);
  const rank = (node: ViewNode) => (node.kind === "guard" ? guardOrder.indexOf(node.id) : 0);
  const list = [...nodes.values()].map((node, index) => ({ node, index })).sort((a, b) => order(a.node) - order(b.node) || rank(a.node) - rank(b.node) || a.index - b.index).map(({ node }) => node);
  const unique = new Map<string, ViewEdge>();
  for (const edge of edges) { const key = `${edge.from}\0${edge.to}\0${edge.kind}`; if (!unique.has(key)) unique.set(key, edge); }
  const view: View = {
    schema: VIEW_SCHEMA, name: "access", title: `access: ${path ?? "the whole workspace"}`, target: path, level: "access",
    question: "access: which guard and which intents stand before each group of entries (a family, split by what runs first)", command: `pal-cli survey --view access${path ? ` ${shell(path)}` : ""}`,
    summary, legend: LEGEND, groups: [...groups.values()].sort((a, b) => byText(a.id, b.id)), nodes: list, edges: [...unique.values()].sort(edgeOrder), limits, omitted: [], next, picture, around: AROUND,
  };
  // The diagram draws guards and families (the intents are in the text); past 60, the most linked, and says so.
  const drawn = (node: ViewNode) => node.kind === "guard" || node.kind === "entry";
  const cut = diagramCut(view, drawn);
  const widest = [...new Set(entries.map((entry) => entry.file.slice(0, entry.file.lastIndexOf("/"))))]
    .map((dir) => ({ dir, n: familyIds.filter((id) => { const place = nodes.get(id)!.place!; return place.slice(0, place.lastIndexOf("/")) === dir; }).length })).sort((a, b) => b.n - a.n || byText(a.dir, b.dir))[0];
  const narrower = widest && widest.dir !== path ? `pal-cli survey --view access ${shell(widest.dir)} --format mermaid` : "pal-cli survey --view access";
  const omitted: View["omitted"] = [{ format: "mermaid", shown: 0, of: intentIds.length, what: "intents (the text lists each with its guard or file)", by: "guards and families only", command: view.command }];
  if (cut.cutNodes) omitted.unshift({ format: "mermaid", shown: cut.nodes.length, of: cut.nodes.length + cut.cutNodes, what: "guards and families", by: "links", command: narrower });
  return { ...view, omitted: intentIds.length ? omitted : omitted.filter((one) => one.shown) };
}

const LEGEND: View["legend"] = [
  { state: "N open items", colour: "red", meaning: "the review report has open items in a handler of the family" },
  { state: "no guard runs first under an area-wide intent", colour: "yellow", meaning: "an intent covers the folder and the plugin reports no guard: read it" },
  { state: "no intent marked in its guards", colour: "dim", meaning: "PAL cannot say whom these guards let in" },
];

/** Any other node's picture: the links that start at it on the left, those that end at it on the right. */
const AROUND: Around = { left: { heading: "what it runs first, or the code it is marked in", end: "from" }, right: { heading: "what runs it first, or the intents marked in it", end: "to" } };

/**
 * The hard links into a family's entries from outside its code: the templates whose forms, links or fetches request one
 * of them (the first two places, with the conditions written around them), and the module-level path sets in code
 * that hold their paths, each as written.
 */
function familyLinks(mapping: Mapping, list: readonly EntryPoint[], said: Set<string>): string[] {
  if (!hasTemplates(mapping) && !list.some((entry) => httpOf(mapping, entry.source).length)) return [];
  const out: string[] = [];
  const links = list.flatMap((entry) => linksInto(mapping, entry).filter((link) => link.template).map((link) => ({ entry, link })));
  if (links.length) {
    const templates = new Set(links.map(({ link }) => link.template));
    out.push(`requested by ${plural(links.length, "form, link or fetch", "forms, links and fetches")} in ${plural(templates.size, "template")}${links.length > 2 ? ", the first two:" : ":"}`);
    for (const { link } of links.slice(0, 2)) {
      const condition = conditionWords(link.template!, link);
      out.push(`  ${link.template}:${link.line}  ${askedWords(link)}`, ...(condition ? [`    ${condition}`] : []));
    }
  }
  return [...out, ...pathSetLines(mapping, list, said)];
}

/**
 * The bridge links into a family's entries: the sites of other code a declared bridge matches to one of them, the
 * first two with the calling source and the bridge; "requested by" for a source that serves HTTP, "reached by" for
 * any other. Never certain links. None without a bridges file. `addresses`: where each site's address is in its line.
 */
function bridgedFamilyLines(mapping: Mapping, list: readonly EntryPoint[]): { lines: string[]; addresses: { aside: number; at: number; end: number }[] } {
  const links = list.flatMap((entry) => bridgeLinksInto(mapping, entry));
  if (!links.length) return { lines: [], addresses: [] };
  const http = list.some((entry) => httpOf(mapping, entry.source).length);
  const sources = [...new Set(links.map((link) => link.source ?? ""))];
  const lines = [`${http ? "requested" : "reached"} by ${plural(links.length, "bridge link")} from ${sources.join(", ")}${links.length > 2 ? ", the first two:" : ":"}`];
  const addresses: { aside: number; at: number; end: number }[] = [];
  for (const link of links.slice(0, 2)) {
    const row = bridgedAside(link, http, "  ");
    addresses.push({ aside: lines.length, at: row.at, end: row.end });
    lines.push(row.line, `    ${intoWords(mapping, link)}`);
  }
  return { lines, addresses };
}

/**
 * The module-level path sets in code that hold the paths of these entries (or a prefix of them ending in /), each as
 * written, with where it is read and where middleware tests the routine that reads it, the condition as written; a set
 * already said (`said`) points up to it. What the code does with the set is not said.
 */
export function pathSetLines(mapping: Mapping, list: readonly EntryPoint[], said: Set<string>): string[] {
  if (!list.some((entry) => httpOf(mapping, entry.source).length)) return [];
  const out: string[] = [];
  const keys = new Set(list.map(entryKey));
  const sets = templateFacts(mapping).pathSets.flatMap((set) => set.values.filter((value) => value.entries.some((key) => keys.has(key))).map((value) => ({ set, value })));
  for (const { set, value } of sets.slice(0, 3)) {
    const named = value.entries.filter((key) => keys.has(key)).length;
    const again = said.has(`${set.file}:${set.line}`);
    const use = again ? [] : pathSetUse(mapping, set);
    if (use.length) said.add(`${set.file}:${set.line}`);
    out.push(`named in ${set.file}:${set.line} ${set.name} ("${value.value}"${named < list.length ? `, ${named} of ${list.length}` : ""})${again ? ", read as said above" : ""}`);
    out.push(...use.map((line) => `  ${line}`));
  }
  return out;
}

/**
 * Where a path set is read (the routine that reads it, by place), and where a middleware the framework runs around
 * every request calls that routine inside a condition: the condition as written, with its place. What the code does
 * with the set is not said: it is the code's.
 */
function pathSetUse(mapping: Mapping, set: { file: string; line: number; name: string }): string[] {
  const symbol = mapping.catalog.get(set.file)?.scan.symbols.find((one) => one.parent === null && one.name === set.name);
  if (!symbol) return [];
  const readers = valueReaders(mapping, { file: set.file, id: symbol.id });
  if (!readers.length) return [];
  const read = readers.map(({ caller, sites }) => `${sites[0]!.file}:${sites[0]!.line}${caller.id === "(top level)" ? "" : ` in ${caller.id}`}`);
  const out = [`read at ${read.slice(0, 2).join(", ")}${read.length > 2 ? `, … ${read.length - 2} more` : ""}`];
  // A middleware's code that calls a reading routine inside a condition (or tests its result in one).
  const middleware = workspaceEntries(mapping).filter((entry) => entry.kind === "middleware" && entry.http?.wraps === "every" && entry.handler);
  for (const { caller } of readers) {
    if (caller.id === "(top level)") continue;
    for (const entry of middleware) {
      const owner = entry.handler!;
      const file = mapping.catalog.get(owner.file);
      if (!file) continue;
      for (const site of file.scan.referenceSites) {
        if (!site.call || !(site.in === owner.id || site.in?.startsWith(`${owner.id}.`))) continue;
        // Only a call whose dotted text ends in the routine's name can name it: the others are not resolved.
        const last = caller.id.slice(caller.id.lastIndexOf(".") + 1);
        if (site.text !== last && !site.text.endsWith(`.${last}`)) continue;
        const ref = siteRefs(mapping.index, file, site);
        if (ref.kind !== "certain" || !ref.targets.some((target) => target.file === caller.file && target.id === caller.id)) continue;
        // The condition whose own text holds the call (`if is_public_route(path):`), else the conditions around it.
        const held = (file.scan.conditions ?? []).find((one) => !one.kind && one.in === site.in && one.line === site.position.line && (one.body.start.line > site.position.line || one.body.start.col > site.position.col));
        const around = held ? [] : conditionsAround(mapping, file.path, site.in, site.position);
        if (!held && !around.length) continue;
        out.push(held ? `${entry.label}, around every request, tests it at ${file.path}:${held.line}: ${held.text}`
          : `${entry.label}, around every request, calls it at ${file.path}:${site.position.line}, ${insideWords(file.path, around)}`);
      }
    }
  }
  return out;
}
