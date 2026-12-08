/**
 * The intents view: every intent as a forest by what it serves (`^^`), the intents marked under a path, or one intent
 * in the middle with what a change to its words would reopen. State is the review's (`decisions`): its rules, its
 * report and what waits for the human; yellow is reached only by rules the review already runs, each link carrying
 * the rule's own reason. The what-if composes four existing rules and writes nothing.
 */
import { REPRESENTATIVE } from "../cli/output.js";
import { definitionsIn } from "./code.js";
import type { MappedIntent } from "../engine/intents.js";
import { enclosingSymbol } from "../engine/intents.js";
import type { Mapping } from "../engine/mapping.js";
import { askFlags, asks, type FilingAsk, filedBy, filedWords, type Filing, filesAnything, filingOf, NO_ASK } from "../engine/filing.js";
import { dependents } from "../engine/dependency-impact.js";
import { proofState, type GlanceRule } from "../workflows/decisions-glance.js";
import { waitingWords } from "../workflows/agreement.js";
import { ruleNotes } from "../workflows/doubts.js";
import { codeEvidence } from "../workflows/portable-evidence.js";
import { helperKey, impactParts, type AgreementEntry } from "../workflows/project-record.js";
import { itemPlace, openItems, openItemSentences, type ReviewFacts, type ReviewItem, shell, viewNote } from "./facts.js";
import { type Around, diagramCut, edgeOrder, forestGroups, type NextStep, type Picture, pictureColumn, plural, type View, type ViewEdge, type ViewGroup, type ViewNode, type ViewNote, VIEW_SCHEMA, type WhatIfRow } from "./model.js";

export interface IntentsOptions {
  review: ReviewFacts;
  /** `--category`, `--domain`, `--entity`: the forest or a path keeps the intents filed so, and what they serve up to the top. */
  ask?: FilingAsk;
}

const QUESTION = {
  forest: "intents: every intent by what it serves, what is open, and what a change to one would reopen",
  path: "intents: the intents marked under this path, and what they serve",
  intent: "intents: one intent, what serves it, and what a change to its words would reopen",
} as const;

const DEPENDENCY = "Dependency impact";
const CALLABLE: ReadonlySet<string> = new Set(["function", "method"]);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const viewCommand = (target: string | null) => `pal-cli survey --view intents${target ? ` ${shell(target)}` : ""}`;

/** The rules each what-if row and each yellow link stands on, in the review's own terms. */
export const RULES = {
  wording: "a change to an intent's words is a wording item for the human",
  serves: "an intent's agreed words include those of each intent it serves, one level up",
  record: "agreeing new words reopens the code checked against the old ones",
  dependents: "certain callers of the functions its marked code is in, up to 3 calls up",
  marker: "a pal-intent marker that carries words is out of date when they differ from the intent's, which status calls marker_stale",
} as const;

const LIMITS = {
  impact: "A dependency walk stops after 3 calls or 64 links: an intent not marked yellow is not thereby unaffected.",
  dependents: "The callers are certain calls, followed up to 3 calls: code not listed is not thereby unaffected.",
  serves: "Only written ^^ lines are serves links: PAL infers none.",
} as const;

export function intentsView(mapping: Mapping, target: string | null, options: IntentsOptions): View | { problem: string } {
  return viewOf(new Builder(mapping, options.review, options.ask), mapping, target);
}

/**
 * The intents view of a target and the levels below it, as the HTML page holds them: the forest, then each intent in
 * its own form (what serves it, its code, and what a change to its words would reopen), one builder for all. A path
 * or one intent is its level alone. The first is the target's.
 */
export function intentsLevels(mapping: Mapping, target: string | null, options: IntentsOptions): View[] | { problem: string } {
  const builder = new Builder(mapping, options.review, options.ask);
  const first = viewOf(builder, mapping, target);
  if ("problem" in first || first.level !== "forest") return "problem" in first ? first : [first];
  const seen = new Set<string>();
  // The intents the forest shows (a filter keeps some), each with its own level.
  const shown = new Set(first.nodes.filter((node) => node.kind === "intent").map((node) => node.id));
  const intents = mapping.intents.intents.filter((one) => shown.has(intentId(one.slug)) && !seen.has(one.slug) && seen.add(one.slug))
    .sort((a, b) => byText(a.file, b.file) || a.intent.pos.line - b.intent.pos.line || byText(a.slug, b.slug));
  return [first, ...intents.map((intent) => builder.one(intent))];
}

/**
 * The intents other views show beside code: each intent's node as this view makes it (its words, its state now from
 * the review, its pinned notes, the command that opens it), its PAL-file group left out; `null` for no such intent.
 */
export function intentNodeMaker(mapping: Mapping, review: ReviewFacts): (slug: string) => ViewNode | null {
  const builder = new Builder(mapping, review);
  return (slug) => builder.nodeOf(slug);
}

/**
 * What a change to each intent's words would reopen (the one-intent view's what-if rows), from one builder shared by
 * every call; no rows for an intent that is not there.
 */
export function whatIfMaker(mapping: Mapping, review: ReviewFacts): (slug: string) => WhatIfRow[] {
  const builder = new Builder(mapping, review);
  return (slug) => {
    const intent = mapping.intents.intents.find((one) => one.slug === slug);
    return intent ? builder.one(intent).whatIf ?? [] : [];
  };
}

function viewOf(builder: Builder, mapping: Mapping, target: string | null): View | { problem: string } {
  if (target === null || target === ".") return builder.forest();
  if (target.startsWith("!")) {
    const slug = target.slice(1);
    const intent = mapping.intents.intents.find((one) => one.slug === slug);
    if (!intent) return { problem: `no intent is named [${slug}]: every intent, by what it serves: pal-cli survey --view intents` };
    return builder.one(intent);
  }
  return builder.path(target.replace(/\/+$/, ""));
}

class Builder {
  readonly #mapping: Mapping;
  readonly #review: ReviewFacts;
  readonly #rules: Map<string, GlanceRule>;
  readonly #intents: MappedIntent[];
  readonly #bySlug: Map<string, MappedIntent>;
  readonly #servers = new Map<string, string[]>();
  readonly #yellow = new Map<string, { from: string; reason: string; place: string | null; kind: ViewEdge["kind"] }[]>();
  readonly #extra = new Map<string, ViewNode>();
  readonly #nodes = new Map<string, ViewNode>();
  readonly #items = new Map<string, ReviewItem[]>();
  #open: Map<string, ReviewItem> | null = null;
  #evidence: { recorded: ReadonlyMap<string, AgreementEntry>; helpers: ReadonlyMap<string, { file: string; id: string }[]>; keys: ReadonlyMap<string, string[]> } | null = null;
  readonly #ask: FilingAsk;
  #filing: Filing | null | undefined;

  constructor(mapping: Mapping, review: ReviewFacts, ask: FilingAsk = NO_ASK) {
    this.#mapping = mapping;
    this.#review = review;
    this.#ask = ask;
    this.#rules = new Map(review.rules.map((rule) => [rule.slug, rule]));
    const seen = new Set<string>();
    this.#intents = [...mapping.intents.intents].filter((one) => !seen.has(one.slug) && seen.add(one.slug))
      .sort((a, b) => byText(a.file, b.file) || a.intent.pos.line - b.intent.pos.line || byText(a.slug, b.slug));
    this.#bySlug = new Map(this.#intents.map((one) => [one.slug, one]));
    for (const intent of this.#intents) for (const slug of this.#reasons(intent)) this.#servers.set(slug, [...this.#servers.get(slug) ?? [], intent.slug]);
    this.#nowYellow();
  }

  /** An intent's node now, outside any group; `null` for no such intent. */
  nodeOf(slug: string): ViewNode | null {
    const intent = this.#bySlug.get(slug);
    return intent ? { ...this.#node(intent), group: null } : null;
  }

  /** The intents an intent serves, those that exist, as written. */
  #reasons(intent: MappedIntent): string[] {
    return [...new Set(intent.reasons)].filter((slug) => this.#bySlug.has(slug) && slug !== intent.slug);
  }

  /** Its words wait for the human (proposed, not only a case). */
  #wordsWait(slug: string): boolean {
    const rule = this.#rules.get(slug);
    if (!rule || rule.standing === "agreed") return false;
    const part = this.#review.waiting.get(slug);
    return !part || part.rule !== null || !part.cases.length;
  }

  /** The open items of the report under an intent's roots, by who closes them; dependency impact apart. */
  #itemsOf(slug: string): ReviewItem[] {
    if (!this.#items.has(slug)) {
      this.#open ??= new Map(openItems(this.#review).map((item) => [item.id, item]));
      const items = this.#open;
      this.#items.set(slug, this.#review.roots.filter((root) => root.slug === slug).flatMap((root) => root.primary.map((id) => items.get(id)).filter((item): item is ReviewItem => !!item)));
    }
    return this.#items.get(slug)!;
  }

  /**
   * Yellow now, by the review's own rules only: (1) each intent that serves an intent whose words wait, as its
   * agreed words include them; (2) each intent an open dependency-impact item names, from the intent marked where
   * the item's code is (or that code itself), with the item's own reason.
   */
  #nowYellow(): void {
    for (const intent of this.#intents) {
      if (!this.#wordsWait(intent.slug)) continue;
      for (const server of this.#servers.get(intent.slug) ?? []) this.#addYellow(server, intent.slug, `its agreed words include those of [${intent.slug}], which wait for the human: it is asked again`, null, "serves");
    }
    for (const root of this.#review.roots) {
      if (!root.slug || !this.#bySlug.has(root.slug)) continue;
      for (const item of this.#itemsOf(root.slug)) {
        if (item.category !== DEPENDENCY) continue;
        const place = itemPlace(item);
        const marked = place ? this.#markedAt(place.path, place.line).filter((slug) => slug !== root.slug) : [];
        // The item's own words: the code it is about (its label less the intent's name) and its reason.
        const name = item.label.replace(/^\[[\w-]+\]\s*/, "") || "code";
        const reason = `dependency impact on ${name}, which its marked code reaches: ${item.reason.replace(/\.$/, "")}`;
        const at = place ? `${place.path}:${place.line}` : null;
        if (marked.length) for (const slug of marked) this.#addYellow(root.slug, slug, reason, at, "reaches");
        else if (place) {
          const id = this.#codeNode(place.path, place.line);
          this.#addYellow(root.slug, id, reason, at, "reaches");
        }
      }
    }
  }

  /** `to` needs review because of `from`: `serves` links from the intent that serves (`to`) to the one it serves. */
  #addYellow(to: string, from: string, reason: string, place: string | null, kind: ViewEdge["kind"]): void {
    const list = this.#yellow.get(to) ?? [];
    list.push({ from, reason, place, kind });
    this.#yellow.set(to, list);
  }

  /** The intents whose marker spans hold a line. */
  #markedAt(path: string, line: number): string[] {
    return this.#intents.filter((intent) => intent.spans.some((span) => span.from === "marker" && span.file === path && span.start <= line && line <= span.end)).map((one) => one.slug);
  }

  /** The intents a caller is marked with: those whose marked lines hold the call, and those marked in its routine. */
  #markedIn(path: string, line: number): string[] {
    const routine = enclosingSymbol(this.#mapping.catalog.get(path)?.scan.symbols ?? [], line, CALLABLE);
    const at = this.#markedAt(path, line);
    if (!routine) return at;
    const [start, end] = [routine.range.start.line, routine.range.end.line];
    const inside = this.#intents.filter((intent) => intent.points.some((point) => point.file === path && point.marker.line >= start && point.marker.line <= end)).map((one) => one.slug);
    return this.#intents.map((one) => one.slug).filter((slug) => at.includes(slug) || inside.includes(slug));
  }

  /** A node for the definition around a code line (or the file's top level), kept beside the intents. */
  #codeNode(path: string, line: number, label?: string): string {
    const symbol = enclosingSymbol(this.#mapping.catalog.get(path)?.scan.symbols ?? [], line, definitionsIn(this.#mapping, path));
    const id = symbol ? `symbol:${path}::${symbol.id}` : `file:${path}`;
    if (!this.#extra.has(id)) {
      this.#extra.set(id, { id, kind: symbol ? "symbol" : "file", label: label ?? (symbol ? `${path}::${symbol.id}` : path), words: null,
        place: `${path}:${symbol ? symbol.range.start.line : line}`, group: null, states: [], notes: [], facts: {},
        open: symbol ? `pal-cli context ${shell(`${path}::${symbol.id}`)}` : `pal-cli context ${shell(`${path}:${line}`)}` });
    }
    return id;
  }

  /** The states of an intent now: its standing, code changed, proof, served, open items, and yellow. */
  #states(intent: MappedIntent): string[] {
    const rule = this.#rules.get(intent.slug);
    const servedBy = (this.#servers.get(intent.slug) ?? []).length;
    const standing = !rule || rule.standing === "agreed" ? "agreed"
      : (() => { const part = this.#review.waiting.get(intent.slug); return part && part.rule === null && part.cases.length ? waitingWords(part)! : "proposed"; })();
    const tests = rule?.tests ?? null;
    const items = this.#itemsOf(intent.slug).filter((item) => item.category !== DEPENDENCY);
    const marker = intent.spans.some((span) => span.from === "marker");
    return [standing, ...(rule?.changed ? ["code changed"] : []), ...(tests === null && servedBy ? [] : [proofState(tests)]),
      ...(servedBy ? [`served by ${servedBy}`] : []), ...(servedBy && !marker ? ["served by others, no marker needed"] : []),
      ...(items.some((item) => item.closableBy !== "human") ? ["open: for you"] : []), ...(items.some((item) => item.closableBy === "human") ? ["open: for the human"] : []),
      ...(this.#yellow.has(intent.slug) ? ["needs review"] : [])];
  }

  #notes(slug: string): ViewNote[] {
    return ruleNotes(this.#mapping, slug).map((note) => viewNote(note, note.text, `${note.file}:${note.line}`));
  }

  /** An intent's node now, made once; `extra` states after its own. */
  #node(intent: MappedIntent, extra: readonly string[] = []): ViewNode {
    if (!this.#nodes.has(intent.slug)) this.#nodes.set(intent.slug, this.#made(intent));
    const node = this.#nodes.get(intent.slug)!;
    return extra.length ? { ...node, states: [...node.states, ...extra] } : node;
  }

  /** The project's filing, read once, when the project files anything (none: no node carries `filing`). */
  #filed(): Filing | null {
    if (this.#filing === undefined) this.#filing = filesAnything(this.#mapping) ? filingOf(this.#mapping) : null;
    return this.#filing;
  }

  #made(intent: MappedIntent): ViewNode {
    const rule = this.#rules.get(intent.slug);
    const cases = intent.cases.length;
    const filing = this.#filed()?.intents.get(intent.slug);
    return {
      id: intentId(intent.slug), kind: "intent", label: `[${intent.slug}]`, words: intent.intent.text.replace(/\s+/g, " ").trim(),
      place: `${intent.file}:${intent.intent.pos.line}`, group: `g:${intent.file}`, states: this.#states(intent), notes: this.#notes(intent.slug),
      facts: { serves: this.#reasons(intent).length, servedBy: (this.#servers.get(intent.slug) ?? []).length, cases, casesTested: intent.cases.filter((one) => one.tests.length).length,
        markers: intent.points.length, places: rule?.places.length ?? 0 },
      open: viewCommand(`!${intent.slug}`),
      ...(filing ? { filing: { categories: [...filing.categories], entities: filing.entities.map((one) => ({ ...one })), domains: [...filing.domains], through: [...filing.through] } } : {}),
    };
  }

  /**
   * The glossary's entries the filed nodes name, as groups no node is grouped under (the page's details and its outline
   * by domain read them): the domains, then the categories, then the entities, each in the glossary's order. None when
   * no node is filed.
   */
  #glossaryGroups(nodes: readonly ViewNode[]): ViewGroup[] {
    const filed = nodes.filter((node) => node.filing);
    if (!filed.length) return [];
    const glossary = this.#mapping.glossary;
    const domains = new Set(filed.flatMap((node) => node.filing!.domains.map(({ domain }) => domain)));
    const categories = new Set(filed.flatMap((node) => [...node.filing!.categories, ...node.filing!.through.map(({ category }) => category)]));
    for (const name of domains) for (const category of glossary.domains.get(name)?.categories ?? []) if (categories.has(category)) categories.add(category);
    const entities = new Set(filed.flatMap((node) => node.filing!.entities.map(({ name }) => name.toLowerCase())));
    return [
      ...[...glossary.domains.values()].filter((one) => domains.has(one.name)).map((one): ViewGroup => ({ id: `domain:${one.name}`, kind: "domain", label: `[${one.name}] ${one.shown}`, parent: null,
        description: one.description, categories: [...one.categories] })),
      ...[...glossary.categories.values()].filter((one) => categories.has(one.name)).map((one): ViewGroup => ({ id: `category:${one.name}`, kind: "category", label: `[${one.name}] ${one.shown}`, parent: null,
        description: one.description })),
      ...[...glossary.entities.entries()].filter(([key]) => entities.has(key)).map(([, one]): ViewGroup => ({ id: `entity:${one.name}`, kind: "entity", label: `[${one.name}]`, parent: null,
        description: one.description })),
    ];
  }

  /** The intents the filter lists (all, with none), and those they serve up to the top that it does not, in PAL order. */
  #kept(intents: readonly MappedIntent[]): { kept: MappedIntent[]; above: MappedIntent[] } {
    if (!asks(this.#ask)) return { kept: [...intents], above: [] };
    const filing = this.#filed();
    const kept = intents.filter((one) => filedBy(filing?.intents.get(one.slug), this.#ask));
    const keptSlugs = new Set(kept.map((one) => one.slug));
    const above = new Set<string>();
    let level = kept.flatMap((one) => this.#reasons(one));
    while (level.length) {
      const next: string[] = [];
      for (const slug of level) {
        if (keptSlugs.has(slug) || above.has(slug)) continue;
        above.add(slug);
        next.push(...this.#reasons(this.#bySlug.get(slug)!));
      }
      level = next;
    }
    return { kept, above: this.#intents.filter((one) => above.has(one.slug)) };
  }

  #groups(intents: readonly MappedIntent[]): ViewGroup[] {
    return [...new Set(intents.map((one) => one.file))].sort().map((file) => ({ id: `g:${file}`, kind: "file", label: file, parent: null }));
  }

  /** The serves links among these intents, and the yellow links into them. */
  #edges(slugs: ReadonlySet<string>): ViewEdge[] {
    const edges: ViewEdge[] = [];
    for (const slug of slugs) {
      const intent = this.#bySlug.get(slug)!;
      for (const reason of this.#reasons(intent)) {
        if (!slugs.has(reason)) continue;
        const yellow = (this.#yellow.get(slug) ?? []).find((one) => one.kind === "serves" && one.from === reason);
        const written = intent.intent.reasons?.find((one) => one.slug === reason);
        edges.push({ from: intentId(slug), to: intentId(reason), kind: "serves", states: yellow ? ["needs review"] : [], reason: yellow?.reason ?? null, count: 1,
          place: written ? `${intent.file}:${written.pos.line}` : null });
      }
      for (const yellow of this.#yellow.get(slug) ?? []) {
        if (yellow.kind === "serves") continue;
        const from = yellow.from.includes(":") ? yellow.from : intentId(yellow.from);
        if (!yellow.from.includes(":") && !slugs.has(yellow.from)) continue;
        edges.push({ from, to: intentId(slug), kind: yellow.kind, states: ["needs review"], reason: yellow.reason, count: 1, place: yellow.place });
      }
    }
    return edges;
  }

  /** The counts `decisions` prints for these intents: proposed, a case waiting, no proof case, a doubt beside them. */
  #stateCounts(slugs: readonly string[], doubtNotes: number | null): string {
    const rules = slugs.map((slug) => this.#rules.get(slug)).filter((rule): rule is GlanceRule => !!rule);
    const waiting = (slug: string) => { const part = this.#review.waiting.get(slug); return !!part && part.rule === null && part.cases.length > 0; };
    const cases = rules.filter((rule) => rule.standing === "proposed" && waiting(rule.slug)).length;
    const proposed = rules.filter((rule) => rule.standing === "proposed").length - cases;
    const untested = rules.filter((rule) => rule.tests === null && !rule.under).length;
    const doubts = rules.filter((rule) => rule.doubt).length;
    const changed = rules.filter((rule) => rule.changed).length;
    return `${proposed} proposed, ${cases ? `${cases} with a case not agreed yet, ` : ""}${untested} with no proof case${untested ? ` ${REPRESENTATIVE}` : ""}, ${doubts} with a doubt beside ${doubts === 1 ? "it" : "them"}${doubtNotes ? ` (${plural(doubtNotes, "doubt note")} in all)` : ""}${changed ? `, ${changed} with code changed since it was agreed` : ""}.`;
  }

  /**
   * Red and yellow now, then the open items in the groups review and status name, and how many of them name these
   * intents: for the human or for you (red), or dependency impact (yellow), so each number matches a command's.
   */
  #yellowCounts(slugs: readonly string[]): string[] {
    const red = slugs.filter((slug) => this.#node(this.#bySlug.get(slug)!).states.some((state) => ["proposed", "code changed", "open: for you", "open: for the human"].includes(state) || /not agreed yet$/.test(state))).length;
    const yellow = slugs.filter((slug) => this.#yellow.has(slug)).length;
    const items = [...new Map(slugs.flatMap((slug) => this.#itemsOf(slug)).map((item) => [item.id, item])).values()];
    const human = items.filter((item) => item.category !== DEPENDENCY && item.closableBy === "human").length;
    const impact = items.filter((item) => item.category === DEPENDENCY).length;
    const yours = items.length - human - impact;
    const [first, ...lists] = openItemSentences(this.#review);
    return [`Open now: ${plural(red, "intent")} red (not agreed yet, code changed, or an open item of its own), ${plural(yellow, "intent")} yellow (needs review because of another, the reason on its link).`,
      `${first!}${openItems(this.#review).length ? ` Of them, ${items.length} ${items.length === 1 ? "names" : "name"} ${slugs.length === this.#intents.length ? "an intent" : "one of these intents"}: ${human} for the human and ${yours} for you (open: on the intent, red), ${impact} dependency impact (needs review, yellow).` : ""}`,
      ...lists];
  }


  forest(): View {
    const filtered = asks(this.#ask);
    const { kept, above } = this.#kept(this.#intents);
    const outside = new Set(above.map((one) => one.slug));
    const intents = filtered ? this.#intents.filter((one) => outside.has(one.slug) || kept.includes(one)) : this.#intents;
    const slugs = intents.map((one) => one.slug);
    const all = new Set(slugs);
    const nodes = intents.map((intent) => this.#node(intent, outside.has(intent.slug) ? ["outside this filter"] : []));
    const edges = this.#edges(all);
    const extra = [...new Set(edges.map((edge) => edge.from).filter((id) => this.#extra.has(id)))].map((id) => this.#extra.get(id)!);
    // Within what is shown: an intent at the top is served by a shown one, an intent on its own neither.
    const servers = (one: MappedIntent) => (this.#servers.get(one.slug) ?? []).filter((slug) => all.has(slug));
    const serving = intents.filter((one) => this.#reasons(one).length).length;
    const tops = intents.filter((one) => !this.#reasons(one).length && servers(one).length).length;
    const links = edges.filter((edge) => edge.kind === "serves").length;
    const keptSlugs = kept.map((one) => one.slug);
    const words = filedWords(this.#ask);
    const summary = filtered && !kept.length ? [`No intent is ${words}.`] : [
      ...(filtered ? [`${plural(kept.length, "intent")} ${words}${above.length ? `; ${plural(above.length, "intent")} ${kept.length === 1 ? "it serves" : "they serve"} ${above.length === 1 ? "is" : "are"} shown too, outside this filter, to keep the path to the top` : ""}.`] : []),
      `${plural(slugs.length, "intent")}: ${tops} at the top (others serve them), ${serving} serve another (${plural(links, "serves link")}), ${slugs.length - tops - serving} on their own.`,
      this.#stateCounts(filtered ? keptSlugs : slugs, filtered ? null : this.#review.doubtNotes),
      ...this.#yellowCounts(filtered ? keptSlugs : slugs),
    ];
    const first = kept.find((one) => this.#reasons(one).length) ?? kept[0];
    const next: NextStep[] = [...(first ? [{ label: "See" as const, what: `one intent and what changing it reopens, [${first.slug}] for example`, command: viewCommand(`!${first.slug}`) }] : []),
      ...(filtered && kept.length ? [{ label: "List" as const, what: "these in full", command: `pal-cli decisions ${askFlags(this.#ask)}` }] : []),
      ...(filtered ? [{ label: "Open" as const, what: "every intent", command: viewCommand(null) }] : [])];
    const placed = new Set<string>();
    const has = (id: string) => nodes.some((node) => node.id === id) || extra.some((node) => node.id === id);
    const picture: Picture = { centre: null, columns: [
      pictureColumn("left", "at the top: others serve them", intents.filter((one) => !this.#reasons(one).length && servers(one).length).map((one) => intentId(one.slug)), has, placed),
      pictureColumn("right", "serve another", intents.filter((one) => this.#reasons(one).length).map((one) => intentId(one.slug)), has, placed),
      pictureColumn("below", "on their own: serve none, none serves them", intents.map((one) => intentId(one.slug)), has, placed),
      pictureColumn("below", "code an open dependency-impact item is about", extra.map((node) => node.id), has, placed),
    ].filter((one) => one.nodes.length) };
    const view = this.#view("forest", null, QUESTION.forest, summary, this.#groups(intents), [...nodes, ...extra], edges, [LIMITS.serves, LIMITS.impact], next, picture);
    return this.#forestCut(view);
  }

  /** The intents with a marker in a file at or under the path, and what they serve. */
  path(path: string): View | { problem: string } {
    const under = (file: string) => file === path || file.startsWith(`${path}/`);
    const marked = this.#intents.filter((intent) => intent.points.some((point) => under(point.file)));
    const filtered = asks(this.#ask);
    const own = this.#kept(marked).kept.map((one) => one.slug);
    if (!marked.length) return { problem: `no intent is marked at or under ${path}: every intent, by what it serves: pal-cli survey --view intents` };
    if (!own.length) return { problem: `no intent marked at or under ${path} is ${filedWords(this.#ask)}: every intent ${filedWords(this.#ask)}: ${viewCommand(null)} ${askFlags(this.#ask)}` };
    const ordered = this.#intents.filter((one) => own.includes(one.slug));
    const above = this.#intents.filter((one) => !own.includes(one.slug) && ordered.some((intent) => this.#reasons(intent).includes(one.slug)));
    const slugs = new Set([...ordered, ...above].map((one) => one.slug));
    const filing = filtered ? this.#filed() : null;
    const outside = (intent: MappedIntent) => (filtered && !filedBy(filing?.intents.get(intent.slug), this.#ask) ? ["outside this filter"] : []);
    const nodes = [...ordered, ...above].map((intent) => this.#node(intent, outside(intent))).sort((a, b) => this.#order(a.id) - this.#order(b.id));
    const edges = this.#edges(slugs).filter((edge) => edge.kind !== "serves" || own.includes(edge.from.slice("intent:".length)));
    const extra = [...new Set(edges.map((edge) => edge.from).filter((id) => this.#extra.has(id)))].map((id) => this.#extra.get(id)!);
    const serving = ordered.filter((one) => this.#reasons(one).length).length;
    const servedHere = ordered.filter((one) => !this.#reasons(one).length && ordered.some((other) => this.#reasons(other).includes(one.slug))).length;
    const summary = [
      ...(filtered ? [`${plural(ordered.length, "intent")} marked under ${path} ${filedWords(this.#ask)}, of ${marked.length}.`] : []),
      `${plural(ordered.length, "intent")} marked under ${path}: ${serving} serve another (${plural(edges.filter((edge) => edge.kind === "serves").length, "serves link")}), ${servedHere} are served by them and serve none, ${ordered.length - serving - servedHere} neither.${above.length ? ` The ${plural(above.length, "intent")} they serve from outside this path ${above.length === 1 ? "is" : "are"} shown with ${above.length === 1 ? "it" : "them"}.` : ""}`,
      this.#stateCounts(ordered.map((one) => one.slug), null),
      ...this.#yellowCounts(ordered.map((one) => one.slug)),
    ];
    const next: NextStep[] = [{ label: "See", what: `one intent and what changing it reopens, [${ordered[0]!.slug}] for example`, command: viewCommand(`!${ordered[0]!.slug}`) },
      { label: "List", what: "these in full, with the intents that govern the path from its PAL files and above", command: `pal-cli decisions ${shell(path)}${filtered ? ` ${askFlags(this.#ask)}` : ""}` }, { label: "Open", what: "every intent", command: viewCommand(null) }];
    const placed = new Set<string>();
    const has = (id: string) => nodes.some((node) => node.id === id) || extra.some((node) => node.id === id);
    const picture: Picture = { centre: null, columns: [
      pictureColumn("left", "what they serve", nodes.filter((node) => edges.some((edge) => edge.kind === "serves" && edge.to === node.id)).map((node) => node.id), has, placed),
      pictureColumn("right", "marked under the path, serving another", ordered.filter((one) => this.#reasons(one).length).map((one) => intentId(one.slug)), has, placed),
      pictureColumn("below", "marked under the path, serving none", ordered.map((one) => intentId(one.slug)), has, placed),
      pictureColumn("below", "code an open dependency-impact item is about", extra.map((node) => node.id), has, placed),
    ].filter((one) => one.nodes.length) };
    const view = this.#view("path", path, QUESTION.path, summary, this.#groups([...ordered, ...above]), [...nodes, ...extra], edges, [LIMITS.serves, LIMITS.impact], next, picture);
    return this.#cutBy(view, viewCommand(`!${ordered[0]!.slug}`).concat(" --format mermaid"));
  }

  /** One intent: what it serves, what serves it, its marked code, cases and tests, and what changing its words reopens. */
  one(intent: MappedIntent): View {
    const slug = intent.slug;
    const rule = this.#rules.get(slug);
    const nodes = new Map<string, ViewNode>();
    const edges: ViewEdge[] = [];
    const whatIf: WhatIfRow[] = [];
    const centre = intentId(slug);
    nodes.set(centre, this.#node(intent, ["if changed"]));
    whatIf.push({ owner: "for the human", rule: RULES.wording, node: centre, link: null, reason: "its new words wait for the human's agreement", adds: ["if changed"], linkAdds: [] });
    // A what-if row: the node reads `needs review` (the states it adds are recorded, so its state now is known), and
    // so does its link, with the row's sentence as the link's reason.
    const reopen = (id: string, owner: WhatIfRow["owner"], ruleText: string, edge: ViewEdge | null, reason: string, linkHad: boolean) => {
      const node = nodes.get(id)!;
      const adds = node.states.includes("needs review") ? [] : ["needs review"];
      if (adds.length) nodes.set(id, { ...node, states: [...node.states, "needs review"] });
      whatIf.push({ owner, rule: ruleText, node: id, link: edge ? { from: edge.from, to: edge.to, kind: edge.kind } : null, reason, adds, linkAdds: edge && !linkHad ? ["needs review"] : [] });
    };
    // What it serves, and what serves it (rule b: each is asked again).
    for (const reason of this.#reasons(intent)) {
      nodes.set(intentId(reason), this.#node(this.#bySlug.get(reason)!));
      const written = intent.intent.reasons?.find((one) => one.slug === reason);
      edges.push({ from: centre, to: intentId(reason), kind: "serves", states: [], reason: null, count: 1, place: written ? `${intent.file}:${written.pos.line}` : null });
    }
    const serverPlaces = new Set<string>();
    for (const server of this.#servers.get(slug) ?? []) {
      const other = this.#bySlug.get(server)!;
      nodes.set(intentId(server), this.#node(other));
      const written = other.intent.reasons?.find((one) => one.slug === slug);
      const reason = `its agreed words include those of [${slug}]: it is asked again (${RULES.serves})`;
      const edge: ViewEdge = { from: intentId(server), to: centre, kind: "serves", states: ["needs review"], reason, count: 1, place: written ? `${other.file}:${written.pos.line}` : null };
      edges.push(edge);
      reopen(intentId(server), "for the human", RULES.serves, edge, reason, this.#wordsWait(slug));
      // Where each one is marked, so the code that holds it is one step away.
      for (const place of this.#rules.get(server)?.places ?? []) {
        const id = this.#placeNode(nodes, place.path, place.line, place.endLine);
        serverPlaces.add(id);
        edges.push({ from: intentId(server), to: id, kind: "marked", states: [], reason: null, count: 1, place: `${place.path}:${place.line}` });
      }
    }
    // Its marked code, its cases and their tests.
    const places = rule?.places ?? [];
    const placeIds = new Map<string, string>();
    for (const place of places) {
      const id = this.#placeNode(nodes, place.path, place.line, place.endLine);
      placeIds.set(`${place.path}:${place.line}`, id);
      edges.push({ from: centre, to: id, kind: "marked", states: [], reason: null, count: 1, place: `${place.path}:${place.line}` });
    }
    const testIds = new Map<string, string[]>();
    const caseIds: string[] = [];
    for (const one of rule?.cases ?? []) {
      const caseId = `case:${slug}/${one.name}`;
      caseIds.push(caseId);
      nodes.set(caseId, { id: caseId, kind: "case", label: `case [${one.name}]`, words: one.text, place: one.pal ? `${one.pal.path}:${one.pal.line}` : null,
        group: `g:${intent.file}`, states: one.tests.length ? ["tested"] : ["no proof case"], notes: [], facts: { tests: one.tests.length }, open: `pal-cli decisions ${shell(`!${slug}`)} --details` });
      edges.push({ from: centre, to: caseId, kind: "contains", states: [], reason: null, count: 1, place: null });
      for (const test of one.tests) {
        const testId = `test:${test.file}::${test.test}`;
        if (!nodes.has(testId)) nodes.set(testId, { id: testId, kind: "test", label: test.test, words: null, place: `${test.file}:${test.endLine}`, group: null, states: [], notes: [], facts: {},
          open: `pal-cli context ${shell(`${test.file}:${test.endLine}`)}` });
        testIds.set(testId, [...testIds.get(testId) ?? [], caseId]);
        edges.push({ from: testId, to: caseId, kind: "proves", states: [], reason: null, count: 1, place: `${test.file}:${test.line}` });
      }
    }
    // Rule c: the code recorded as checked against its words is read again.
    const reached: string[] = [];
    for (const row of this.#reopened(intent)) {
      if (row.kind === "intent") {
        for (const [, id] of placeIds) {
          const edge = edges.find((one) => one.from === centre && one.to === id && one.kind === "marked")!;
          const had = edge.states.includes("needs review");
          edge.states = ["needs review"];
          edge.reason = `its marked code, recorded as checked against its words, is read again (${RULES.record})`;
          reopen(id, "for you", RULES.record, edge, edge.reason, had);
        }
      } else if (row.kind === "proof") {
        for (const [testId, cases] of testIds) {
          for (const edge of edges.filter((one) => one.from === testId && cases.includes(one.to))) {
            const had = edge.states.includes("needs review");
            edge.states = ["needs review"];
            edge.reason = `its proof test, recorded as checked against its words, is read again (${RULES.record})`;
            reopen(testId, "for you", RULES.record, edge, edge.reason, had);
          }
        }
      } else {
        const id = this.#placeNode(nodes, row.file, row.line, row.line, row.label);
        const reason = `${row.kind === "helper" ? "code its marked code calls" : "a flow stage its marked code is in"}, recorded as checked against its words, is read again (${RULES.record})`;
        const known = edges.find((one) => one.from === centre && one.to === id && one.kind === "reaches");
        const edge: ViewEdge = known ?? { from: centre, to: id, kind: "reaches", states: ["needs review"], count: 1, place: `${row.file}:${row.line}`, reason };
        if (!known) edges.push(edge);
        reached.push(id);
        reopen(id, "for you", RULES.record, edge, reason, false);
      }
    }
    // A marker that repeats the words is out of date once they change (the worklist's marker_stale).
    const markers: string[] = [];
    for (const point of intent.points.filter((one) => one.marker.kind === "intent" && one.marker.text)) {
      const id = `marker:${point.file}:${point.marker.line}`;
      markers.push(id);
      nodes.set(id, { id, kind: "file", label: `the marker pal-intent: ${slug}`, words: null, place: `${point.file}:${point.marker.line}`, group: null, states: [], notes: [], facts: {},
        open: `pal-cli context ${shell(`${point.file}:${point.marker.line}`)}` });
      const reason = `a marker that repeats its words would be out of date (${RULES.marker})`;
      const edge: ViewEdge = { from: centre, to: id, kind: "marked", states: ["needs review"], count: 1, place: `${point.file}:${point.marker.line}`, reason };
      edges.push(edge);
      reopen(id, "for you", RULES.marker, edge, reason, false);
    }
    // Rule d: the code that calls its marked code, with the intents marked in the routine that calls.
    const callers: string[] = [];
    const markedThere: string[] = [];
    for (const dependent of dependents(this.#mapping, intent, Number.MAX_SAFE_INTEGER).items) {
      const id = this.#placeNode(nodes, dependent.file, dependent.line, dependent.line);
      if (!edges.some((edge) => edge.from === id && edge.to === centre && edge.kind === "calls")) {
        const reason = `calls its marked code, ${plural(dependent.hops, "call")} up: read it again when its words change (${RULES.dependents})`;
        const edge: ViewEdge = { from: id, to: centre, kind: "calls", states: ["needs review"], count: dependent.hops, place: `${dependent.file}:${dependent.line}`, reason };
        edges.push(edge);
        callers.push(id);
        reopen(id, "to look at", RULES.dependents, edge, reason, false);
      }
      for (const marked of this.#markedIn(dependent.file, dependent.line).filter((one) => one !== slug)) {
        if (!nodes.has(intentId(marked))) nodes.set(intentId(marked), this.#node(this.#bySlug.get(marked)!));
        markedThere.push(intentId(marked));
        if (!edges.some((edge) => edge.from === intentId(marked) && edge.to === id && edge.kind === "marked")) edges.push({ from: intentId(marked), to: id, kind: "marked", states: [], reason: null, count: 1, place: `${dependent.file}:${dependent.line}` });
      }
    }
    // Yellow now (an open dependency-impact item names it).
    const reachesNow: string[] = [];
    for (const now of this.#yellow.get(slug) ?? []) {
      if (now.kind === "serves") continue;
      const from = now.from.includes(":") ? now.from : intentId(now.from);
      if (!nodes.has(from)) nodes.set(from, now.from.includes(":") ? this.#extra.get(now.from)! : this.#node(this.#bySlug.get(now.from)!));
      reachesNow.push(from);
      edges.push({ from, to: centre, kind: now.kind, states: ["needs review"], reason: now.reason, count: 1, place: now.place });
    }
    // Two groups apart from the intents, each named for what it holds: the intent's own code (its marked places,
    // cases, tests, and the code its marked code reaches or is called from), and the marked code of the intents that
    // serve it, when that code is not its own.
    const own = `g:!${slug}`;
    const served = `g:!${slug}/served`;
    const linked = new Set(edges.filter((edge) => edge.from === centre || edge.to === centre).flatMap((edge) => [edge.from, edge.to]));
    for (const id of testIds.keys()) linked.add(id);
    const list = [...nodes.values()].map((node) => (node.kind === "intent" ? node : { ...node, group: !linked.has(node.id) && serverPlaces.has(node.id) ? served : own }));
    const holds = (group: string) => list.some((node) => node.group === group);
    const next: NextStep[] = [{ label: "See", what: "its words and cases in full", command: `pal-cli decisions ${shell(`!${slug}`)} --details` },
      ...(places[0] ? [{ label: "Open" as const, what: "its first marked place", command: `pal-cli context ${shell(`${places[0].path}:${places[0].line}`)}` }] : []),
      { label: "Open", what: "every intent", command: viewCommand(null) }];
    const ownTitle = `[${slug}]: ${ownHolds({ code: placeIds.size + markers.length > 0, cases: caseIds.length > 0, tests: testIds.size > 0, reaches: reached.length > 0, callers: callers.length > 0,
      impact: reachesNow.some((id) => !id.startsWith("intent:")) })}`;
    const groups: ViewGroup[] = [...this.#groups([intent, ...list.filter((node) => node.kind === "intent").map((node) => this.#bySlug.get(node.id.slice("intent:".length))!)]),
      ...(holds(own) ? [{ id: own, kind: "intent" as const, label: ownTitle, parent: null }] : []),
      ...(holds(served) ? [{ id: served, kind: "intent" as const, label: `[${slug}]: the marked code of the intents that serve it`, parent: null }] : [])];
    // The picture: what it serves on the left, what serves it on the right, its own code below, a column each.
    const placed = new Set<string>([centre]);
    const has = (id: string) => nodes.has(id);
    const picture: Picture = { centre, columns: [
      pictureColumn("left", "what it serves", this.#reasons(intent).map(intentId), has, placed),
      { side: "centre" as const, heading: "the intent", nodes: [centre] },
      pictureColumn("right", "what serves it", (this.#servers.get(slug) ?? []).map(intentId), has, placed),
      pictureColumn("below", "its marked code", placeIds.values(), has, placed),
      pictureColumn("below", "its markers that repeat its words", markers, has, placed),
      pictureColumn("below", "its cases", caseIds, has, placed),
      pictureColumn("below", "their tests", testIds.keys(), has, placed),
      pictureColumn("below", "the code it reaches, recorded against its words", reached, has, placed),
      pictureColumn("below", "the code that calls its marked code", callers, has, placed),
      pictureColumn("below", "the intents marked in that code", markedThere, has, placed),
      pictureColumn("below", "what reaches it now (dependency impact)", reachesNow, has, placed),
    ].filter((one) => one.nodes.length) };
    const view = this.#view("intent", `!${slug}`, QUESTION.intent, [], groups, list, edges, [LIMITS.dependents, LIMITS.impact], next, picture);
    return this.#cutBy({ ...view, whatIf }, `pal-cli decisions ${shell(`!${slug}`)} --details`);
  }

  /** A node for a code place: the definition around it, by its file and name. */
  #placeNode(nodes: Map<string, ViewNode>, path: string, line: number, endLine: number, label?: string): string {
    const symbol = enclosingSymbol(this.#mapping.catalog.get(path)?.scan.symbols ?? [], line, definitionsIn(this.#mapping, path));
    const id = `place:${path}:${line}`;
    if (!nodes.has(id)) {
      nodes.set(id, { id, kind: symbol ? "symbol" : "file", label: label ?? (symbol ? `${path}::${symbol.id}` : path), words: null,
        place: endLine > line ? `${path}:${line}-${endLine}` : `${path}:${line}`, group: null, states: [], notes: [], facts: {},
        open: `pal-cli context ${shell(`${path}:${line}`)}` });
    }
    return id;
  }

  /**
   * Rule c, as the review applies it to a reworded intent: the record's entries checked against its words (its marked
   * code `intent:`, its proof tests `proof:`, the flow stages it is in), and the helpers its marked code reaches when its
   * own code is recorded. Routine lists stay. What is not recorded is open already, so it is not listed again.
   */
  #reopened(intent: MappedIntent): { kind: "intent" | "proof" | "helper" | "stage"; file: string; line: number; label: string }[] {
    const evidence = this.#evidenceBySlug();
    const slug = intent.slug;
    const out: { kind: "intent" | "proof" | "helper" | "stage"; file: string; line: number; label: string }[] = [];
    const symbolLine = (file: string, id: string) => this.#mapping.catalog.get(file)?.scan.symbols.find((one) => one.id === id)?.range.start.line ?? 1;
    for (const { file, id } of evidence.helpers.get(slug) ?? []) {
      if (evidence.recorded.has(helperKey(file, id)) && evidence.recorded.has(`intent:${slug}`)) out.push({ kind: "helper", file, line: symbolLine(file, id), label: `${file}::${id}` });
    }
    for (const key of evidence.keys.get(slug) ?? []) {
      if (key === `intent:${slug}`) out.push({ kind: "intent", file: "", line: 0, label: "" });
      else if (key === `proof:${slug}`) out.push({ kind: "proof", file: "", line: 0, label: "" });
      else if (key.startsWith("stage:")) {
        const [file, id] = key.slice("stage:".length).split("#") as [string, string];
        out.push({ kind: "stage", file, line: symbolLine(file, id), label: `${file}::${id}` });
      }
    }
    return out.sort((a, b) => byText(a.kind, b.kind) || byText(a.file, b.file) || a.line - b.line);
  }

  /**
   * The code evidence read once for every intent: the helpers each intent's marked code reaches (impact entries), and
   * each code key whose recorded entry was checked against an intent's words, by that intent.
   */
  #evidenceBySlug(): { recorded: ReadonlyMap<string, AgreementEntry>; helpers: ReadonlyMap<string, { file: string; id: string }[]>; keys: ReadonlyMap<string, string[]> } {
    if (this.#evidence) return this.#evidence;
    const recorded = new Map(this.#review.evidence().map((entry) => [entry.key, entry]));
    const slugsOf = (entry: AgreementEntry) => { try { return (JSON.parse(entry.wording) as { slugs?: string[] }).slugs ?? []; } catch { return []; } };
    const helpers = new Map<string, { file: string; id: string }[]>();
    const keys = new Map<string, string[]>();
    for (const entry of codeEvidence(this.#mapping)) {
      if (/^(meta|routine|routines):/.test(entry.key)) continue;
      const parts = impactParts(entry.key);
      if (parts) { if (parts.slug) helpers.set(parts.slug, [...helpers.get(parts.slug) ?? [], { file: parts.file, id: parts.id }]); continue; }
      const before = recorded.get(entry.key);
      if (!before) continue;
      for (const slug of new Set(slugsOf(before))) keys.set(slug, [...keys.get(slug) ?? [], entry.key]);
    }
    this.#evidence = { recorded, helpers, keys };
    return this.#evidence;
  }

  #order(id: string): number {
    const slug = id.slice("intent:".length);
    const at = this.#intents.findIndex((one) => one.slug === slug);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  }

  #view(level: View["level"], target: string | null, question: string, summary: string[], groups: ViewGroup[], nodes: ViewNode[], edges: ViewEdge[], limits: string[], next: NextStep[], picture: Picture): View {
    const unique = new Map<string, ViewEdge>();
    for (const edge of edges) { const key = `${edge.from}\0${edge.to}\0${edge.kind}`; if (!unique.has(key)) unique.set(key, edge); }
    const declared = new Set(groups.map((group) => group.id));
    // A filter is said in the title and is part of the command (the one-intent form takes none).
    const filter = asks(this.#ask) && level !== "intent" ? this.#ask : null;
    return {
      schema: VIEW_SCHEMA, name: "intents", title: `intents: ${target ?? "the whole workspace"}${filter ? `, ${filedWords(filter)}` : ""}`, target, level, question,
      command: `${viewCommand(target)}${filter ? ` ${askFlags(filter)}` : ""}`,
      summary, legend: LEGEND, groups: [...groups, ...this.#glossaryGroups(nodes)], nodes: nodes.map((node) => (node.group && !declared.has(node.group) ? { ...node, group: null } : node)),
      edges: [...unique.values()].sort(edgeOrder), limits, omitted: [], next, picture, around: AROUND,
      outline: level === "forest" ? { nest: "serves", alone: "on their own: serve none, none serves them" } : { nest: "serves" },
    };
  }

  /**
   * The forest's diagram: top intents and the intents that serve them, whole groups only, the groups with a red or
   * yellow member first, then in PAL order, as many as fit.
   */
  #forestCut(view: View): View {
    const cut = forestGroups(view);
    const omitted: View["omitted"] = [];
    if (cut.left.length) {
      const first = cut.left[0]!.slice("intent:".length);
      omitted.push({ format: "mermaid", shown: cut.shown.length, of: cut.shown.length + cut.left.length, what: "groups of a top intent and the intents serving it", by: "open or red members first, then PAL order",
        command: `${viewCommand(`!${first}`)} --format mermaid` });
    }
    // The diagram draws serves links only: an intent on its own is in the text, not in the diagram.
    const serves = view.edges.filter((edge) => edge.kind === "serves");
    const alone = view.nodes.filter((node) => node.kind === "intent" && !serves.some((edge) => edge.from === node.id || edge.to === node.id));
    if (alone.length) omitted.push({ format: "mermaid", shown: 0, of: alone.length, what: "intents on their own (they serve none, none serves them)", by: "serves links only", command: viewCommand(null) });
    return { ...view, omitted };
  }

  #cutBy(view: View, narrower: string): View {
    const cut = diagramCut(view, () => true, (node) => (node.states.includes("if changed") ? 2 : node.states.includes("needs review") ? 1 : 0));
    const omitted: View["omitted"] = [];
    if (cut.cutNodes) omitted.push({ format: "mermaid", shown: cut.nodes.length, of: cut.nodes.length + cut.cutNodes, what: "nodes", by: "the intent and what needs review first, then uses", command: narrower });
    if (cut.cutEdges) omitted.push({ format: "mermaid", shown: cut.edges.length, of: cut.edges.length + cut.cutEdges, what: "links", by: "count", command: narrower });
    return { ...view, omitted };
  }
}

const LEGEND: View["legend"] = [
  { state: "proposed", colour: "red", meaning: "its words wait for the human" },
  { state: "1 case not agreed yet", colour: "red", meaning: "a case waits for the human" },
  { state: "code changed", colour: "red", meaning: "its code changed since it was last checked" },
  { state: "open: for you", colour: "red", meaning: "the review has an open item of its own" },
  { state: "if changed", colour: "red", meaning: "the intent whose words would change" },
  { state: "needs review", colour: "yellow", meaning: "reached from something changed; the reason is on the link" },
];

const intentId = (slug: string) => `intent:${slug}`;

/** Any other node's picture: what it serves or points to on the left, what serves it or points to it on the right. */
const AROUND: Around = { left: { heading: "what it serves or points to", end: "from" }, right: { heading: "what serves it or points to it", end: "to" } };

/** What an intent's own group holds, said in its title: its code, cases and tests, then the code around it. */
function ownHolds(has: { code: boolean; cases: boolean; tests: boolean; reaches: boolean; callers: boolean; impact: boolean }): string {
  const own = [has.code ? "code" : "", has.cases ? "cases" : "", has.tests ? "tests" : ""].filter(Boolean);
  const parts = [...(own.length ? [`its ${and(own)}`] : []), ...(has.reaches ? ["the code it reaches"] : []), ...(has.callers ? ["the code that calls it"] : []),
    ...(has.impact ? ["the code an open item says reaches it"] : [])];
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

/** `a`, `a and b`, `a, b and c`. */
const and = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
