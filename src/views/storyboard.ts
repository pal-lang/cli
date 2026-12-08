/**
 * The storyboard view: the project's stories, each with the features that serve it in written order and the state of
 * the decisions beneath, by domain; the features in no story; the count of decisions that stand alone. A story is an
 * intent written in the workspace map that others serve (or that nothing serves yet and no marker places: named, not
 * broken down); a feature serves something and is served, or is served and written elsewhere (a feature in no story);
 * a decision is served by nothing (`storyLevels`, engine/filing.ts). Every node is the intents view's own
 * (`intentNodeMaker`): its words, its state from the review, its pinned notes; a story's or a feature's state is the
 * roll-up of the decisions beneath it. No node holds code text: this view reads no code, only places.
 */
import type { Mapping } from "../engine/mapping.js";
import type { MappedIntent } from "../engine/intents.js";
import { askFlags, asks, type FilingAsk, filedBy, filedWords, type Filing, filesAnything, filingOf, NO_ASK, type StoryPlace, storyCounts, storyLevels } from "../engine/filing.js";
import type { GlanceRule } from "../workflows/decisions-glance.js";
import type { ReviewFacts, ReviewItem } from "./facts.js";
import { openItems, openReason, shell } from "./facts.js";
import { intentNodeMaker } from "./intents.js";
import { ALONE_NAMED, type NextStep, type OpenFor, type Picture, pictureColumn, plural, type Rollup, type StoryboardCounts, type View, type ViewEdge, type ViewGroup, type ViewNode, VIEW_SCHEMA, edgeOrder } from "./model.js";

export interface StoryboardOptions {
  review: ReviewFacts;
  /** `--category`, `--domain`, `--entity`: the stories and the features in no story filed so (themselves or beneath). */
  ask?: FilingAsk;
}

const QUESTION = {
  storyboard: "storyboard: how the product's stories are told: each story, the features that serve it in written order, and the state of the decisions beneath",
  story: "storyboard: one intent in its stories: the stories it belongs to, then what serves it in the order the story happens",
} as const;

const LIMITS = {
  serves: "Only written ^^ lines are serves links: PAL infers none.",
  story: "A story is an intent written in the workspace map (pal/_map.pal) that others serve; nothing else makes one.",
} as const;

const viewCommand = (target: string | null) => `pal-cli survey --view storyboard${target ? ` ${shell(target)}` : ""}`;
const intentId = (slug: string) => `intent:${slug}`;
const slugOf = (id: string) => id.slice("intent:".length);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const ROLE_RANK: Record<string, number> = { workspace: 0, source: 1, package: 2, module: 3 };

/** The roll-up's word, in its order of precedence: the first that holds. */
export const ROLLUP_WORDS = ["not broken down", "open", "proposed", "agreed", "tested"] as const;

export function storyboardView(mapping: Mapping, target: string | null, options: StoryboardOptions): View | { problem: string } {
  const board = new Board(mapping, options.review, options.ask ?? NO_ASK);
  return board.view(target);
}

/**
 * The storyboard of a target and the levels below it, as the HTML page holds them: the whole board (or a filter of it),
 * then each story's own level and each feature in no story's own level. One intent is its level alone.
 */
export function storyboardLevels(mapping: Mapping, target: string | null, options: StoryboardOptions): View[] | { problem: string } {
  const board = new Board(mapping, options.review, options.ask ?? NO_ASK);
  const first = board.view(target);
  if ("problem" in first || first.level !== "storyboard") return "problem" in first ? first : [first];
  const heads = first.nodes.filter((node) => node.storyLevel === "story" || (node.storyLevel === "feature" && !node.inStory && !first.edges.some((edge) => edge.kind === "serves" && edge.from === node.id)));
  return [first, ...heads.map((node) => board.one(slugOf(node.id)))];
}

/**
 * Every intent of the workspace as the whole storyboard places it, in story order (each story in written order, then
 * what serves it in the order a walk of the story meets it, then every other intent in written order): its node (the
 * intents view's, with its level, its roll-up when it is a story or a feature, and its marked places and tests) and the
 * intents that serve it, in that order. What the hub snapshot is built from: no state is computed a second way.
 */
export function storyboardIntents(mapping: Mapping, review: ReviewFacts): { slug: string; node: ViewNode; parts: string[] }[] {
  return new Board(mapping, review, NO_ASK).every();
}

class Board {
  readonly #mapping: Mapping;
  readonly #review: ReviewFacts;
  readonly #ask: FilingAsk;
  readonly #intents: MappedIntent[];
  readonly #bySlug: Map<string, MappedIntent>;
  readonly #levels: ReadonlyMap<string, StoryPlace>;
  readonly #reasons = new Map<string, string[]>();
  readonly #servers = new Map<string, string[]>();
  readonly #rules: Map<string, GlanceRule>;
  readonly #make: (slug: string) => ViewNode | null;
  readonly #base = new Map<string, ViewNode>();
  readonly #rollups = new Map<string, Rollup>();
  #filing: Filing | null | undefined;
  #open: Map<string, ReviewItem> | undefined;

  constructor(mapping: Mapping, review: ReviewFacts, ask: FilingAsk) {
    this.#mapping = mapping;
    this.#review = review;
    this.#ask = ask;
    const roles = new Map(mapping.workspace.files.map((file) => [file.path, ROLE_RANK[file.role] ?? 4]));
    const seen = new Set<string>();
    // Written order: the workspace map, then source maps, then package maps by path, then module files by path; by line.
    this.#intents = mapping.intents.intents.filter((one) => !seen.has(one.slug) && seen.add(one.slug))
      .sort((a, b) => (roles.get(a.file) ?? 4) - (roles.get(b.file) ?? 4) || byText(a.file, b.file) || a.intent.pos.line - b.intent.pos.line || byText(a.slug, b.slug));
    this.#bySlug = new Map(this.#intents.map((one) => [one.slug, one]));
    this.#levels = storyLevels(mapping);
    for (const intent of this.#intents) this.#reasons.set(intent.slug, [...new Set(intent.reasons)].filter((slug) => slug !== intent.slug && this.#bySlug.has(slug)));
    for (const intent of this.#intents) for (const slug of this.#reasons.get(intent.slug)!) this.#servers.set(slug, [...this.#servers.get(slug) ?? [], intent.slug]);
    this.#rules = new Map(review.rules.map((rule) => [rule.slug, rule]));
    this.#make = intentNodeMaker(mapping, review);
  }

  #level(slug: string): StoryPlace { return this.#levels.get(slug)!; }
  #children(slug: string): string[] { return this.#servers.get(slug) ?? []; }

  /** Every intent beneath one (what serves it, at any depth), each once, in the order a walk of the story meets them. */
  #beneath(slug: string): string[] {
    const out: string[] = [];
    const seen = new Set([slug]);
    const walk = (one: string) => { for (const child of this.#children(one)) if (!seen.has(child)) { seen.add(child); out.push(child); walk(child); } };
    walk(slug);
    return out;
  }

  #filed(): Filing | null {
    if (this.#filing === undefined) this.#filing = filesAnything(this.#mapping) ? filingOf(this.#mapping) : null;
    return this.#filing;
  }

  /**
   * Why an intent is open, by who closes it: the review's open items on it that make its "open:" states (a dependency
   * impact is "needs review", not open), each in the words review uses for it (`openReason`); none when nothing is open.
   */
  #openFor(slug: string): OpenFor | null {
    this.#open ??= new Map(openItems(this.#review).map((item) => [item.id, item]));
    const items = this.#review.roots.filter((root) => root.slug === slug).flatMap((root) => root.primary.map((id) => this.#open!.get(id)).filter((item): item is ReviewItem => !!item))
      .filter((item) => item.category !== "Dependency impact");
    const why = (mine: ReviewItem[]) => [...new Set(mine.map((item) => openReason(item, this.#review.changed?.get(slug))))];
    const human = why(items.filter((item) => item.closableBy === "human"));
    const you = why(items.filter((item) => item.closableBy !== "human"));
    return human.length || you.length ? { ...(human.length ? { human } : {}), ...(you.length ? { you } : {}) } : null;
  }

  /** An intent's node as the intents view makes it, made once. */
  #node(slug: string): ViewNode {
    if (!this.#base.has(slug)) this.#base.set(slug, this.#make(slug)!);
    return this.#base.get(slug)!;
  }

  /** Every intent in story order, each once, with its node and what serves it (`storyboardIntents`). */
  every(): { slug: string; node: ViewNode; parts: string[] }[] {
    const order: string[] = [];
    const seen = new Set<string>();
    const add = (slug: string) => { if (!seen.has(slug)) { seen.add(slug); order.push(slug); } };
    for (const intent of this.#intents) if (this.#level(intent.slug).storyLevel === "story") { add(intent.slug); for (const one of this.#beneath(intent.slug)) add(one); }
    for (const intent of this.#intents) add(intent.slug);
    return order.map((slug) => ({ slug, node: this.#viewNode(slug, null, true), parts: [...this.#children(slug)] }));
  }

  /** The roll-up of a story or a feature, over the distinct decisions beneath it; notes over it and everything beneath. */
  rollup(slug: string): Rollup {
    const known = this.#rollups.get(slug);
    if (known) return known;
    const below = this.#beneath(slug);
    const decisions = below.filter((one) => this.#level(one).storyLevel === "decision").map((one) => this.#node(one));
    const has = (node: ViewNode, state: string) => node.states.includes(state);
    const proposed = (node: ViewNode) => has(node, "proposed") || node.states.some((state) => /not agreed yet$/.test(state));
    const tested = (node: ViewNode) => !proposed(node) && has(node, "tested");
    const notes = [slug, ...below].flatMap((one) => this.#node(one).notes);
    const rollup: Rollup = {
      decisions: decisions.length,
      tested: decisions.filter(tested).length,
      agreed: decisions.filter((node) => !proposed(node) && !tested(node)).length,
      proposed: decisions.filter(proposed).length,
      openHuman: decisions.filter((node) => has(node, "open: for the human")).length,
      openAgent: decisions.filter((node) => has(node, "open: for you")).length,
      needsReview: decisions.filter((node) => has(node, "needs review")).length,
      unmarked: decisions.filter((node) => !(node.facts.markers ?? 0)).length,
      doubts: notes.filter((note) => note.category === null && note.tag.split(", ").includes("doubt")).length,
      alarms: notes.filter((note) => note.category !== null).length,
    };
    const noProof = decisions.filter((node) => has(node, "no proof case")).length;
    if (noProof) rollup.noProof = noProof;
    // A decision beneath it that also belongs to another story: said, so two stories' counts are not read as a sum.
    const place = this.#level(slug);
    const mine = new Set(place.storyLevel === "story" ? [slug] : place.stories);
    const sharing = below.filter((one) => this.#level(one).storyLevel === "decision" && this.#level(one).stories.some((story) => !mine.has(story)));
    if (sharing.length) {
      const others = new Set(sharing.flatMap((one) => this.#level(one).stories.filter((story) => !mine.has(story))));
      rollup.shared = { decisions: sharing.length, stories: this.#stories().filter((story) => others.has(story)) };
    }
    this.#rollups.set(slug, rollup);
    return rollup;
  }

  /** The roll-up's word: not broken down, open, proposed, agreed, tested (the first that holds). */
  word(slug: string): string {
    const rollup = this.rollup(slug);
    if (!rollup.decisions) return "not broken down";
    if (rollup.openHuman || rollup.openAgent) return "open";
    const own = [slug, ...this.#beneath(slug)].some((one) => this.#level(one).storyLevel !== "decision" && this.#node(one).states.some((state) => state === "proposed" || /not agreed yet$/.test(state)));
    if (rollup.proposed || own) return "proposed";
    return rollup.tested === rollup.decisions ? "tested" : "agreed";
  }

  /**
   * A node of this view: the intents view's node, with its place in the stories; a story or a feature with its roll-up
   * (its state is the roll-up's word) and its level's command; a decision with its marked places and tests when asked.
   */
  #viewNode(slug: string, order: number | null, enforced: boolean): ViewNode {
    const base = this.#node(slug);
    const place = this.#level(slug);
    const head = place.storyLevel !== "decision";
    const rule = this.#rules.get(slug);
    const openFor = this.#openFor(slug);
    return {
      ...base, group: null,
      states: head ? [this.word(slug)] : base.states,
      open: head ? viewCommand(`!${slug}`) : base.open,
      storyLevel: place.storyLevel, inStory: place.inStory, stories: [...place.stories],
      ...(order !== null ? { order } : {}),
      ...(head ? { rollup: this.rollup(slug) } : {}),
      ...(place.storyLevel === "story" ? this.#storyFacts(slug) : {}),
      ...(!head && enforced ? { enforced: { marked: (rule?.places ?? []).map((one) => `${one.path}:${one.line}`),
        tests: (rule?.cases ?? []).flatMap((one) => one.tests.map((test) => ({ test: test.test, place: `${test.file}:${test.line}` }))) } } : {}),
      ...(openFor ? { openFor } : {}),
    };
  }

  /**
   * Two facts of a story's serves links, said when they hold, never as a fault: no feature serves it (only decisions
   * do, directly), and the other stories that hold every decision beneath it.
   */
  #storyFacts(slug: string): Pick<ViewNode, "onlyDecisions" | "alsoBeneath"> {
    const children = this.#children(slug);
    const decisions = this.#beneath(slug).filter((one) => this.#level(one).storyLevel === "decision");
    let others: Set<string> | null = null;
    for (const one of decisions) {
      const above = this.#level(one).stories.filter((story) => story !== slug);
      others = others ? new Set(above.filter((story) => others!.has(story))) : new Set(above);
    }
    const all = others && others.size ? this.#stories().filter((story) => others!.has(story)) : [];
    return {
      ...(children.length && children.every((one) => this.#level(one).storyLevel === "decision") ? { onlyDecisions: children.length } : {}),
      ...(all.length ? { alsoBeneath: all } : {}),
    };
  }

  /**
   * What rewording a story or a feature asks of the human, as the intents view's what-if counts it from the same serves
   * links: its own words, and each intent that serves it directly (an intent's agreed words include those it serves).
   */
  #rewordCost(slug: string): string {
    const n = this.#children(slug).length;
    return `If its words are changed, the human must agree again to ${plural(1 + n, "intent")}: [${slug}] itself${n ? ` and the ${n} that ${n === 1 ? "serves" : "serve"} it directly, whose agreed words rest on its words` : ""}.`;
  }

  /** The serves links among these intents, from the intent that serves to the one it serves, with the `^^` line's place. */
  #edges(slugs: ReadonlySet<string>): ViewEdge[] {
    const edges: ViewEdge[] = [];
    for (const slug of slugs) {
      const intent = this.#bySlug.get(slug)!;
      for (const reason of this.#reasons.get(slug)!) {
        if (!slugs.has(reason)) continue;
        const written = intent.intent.reasons?.find((one) => one.slug === reason);
        edges.push({ from: intentId(slug), to: intentId(reason), kind: "serves", states: [], reason: null, count: 1, place: written ? `${intent.file}:${written.pos.line}` : null });
      }
    }
    return edges.sort(edgeOrder);
  }

  /** The domains an intent is listed under by its own categories (a story: by its own or those of any intent beneath). */
  #ownDomains(slugs: readonly string[]): string[] {
    const filing = this.#filed();
    if (!filing) return [];
    const domains = new Set(slugs.flatMap((one) => (filing.intents.get(one)?.domains ?? []).filter(({ how }) => how === "own").map(({ domain }) => domain)));
    return [...this.#mapping.glossary.domains.keys()].filter((name) => domains.has(name));
  }

  /** How many of the decisions beneath a story are in a domain (own or through what they serve). */
  inDomain(slug: string, domain: string): number {
    const filing = this.#filed();
    return this.#beneath(slug).filter((one) => this.#level(one).storyLevel === "decision" && (filing?.intents.get(one)?.domains ?? []).some((entry) => entry.domain === domain)).length;
  }

  /** Whether the filter lists an intent: it, or any intent beneath it, filed so. */
  #listed(slug: string): boolean {
    if (!asks(this.#ask)) return true;
    const filing = this.#filed();
    return [slug, ...this.#beneath(slug)].some((one) => filedBy(filing?.intents.get(one), this.#ask));
  }

  /** The decisions beneath a story the filter files (own or through). */
  #filedBeneath(slug: string): number {
    const filing = this.#filed();
    return this.#beneath(slug).filter((one) => this.#level(one).storyLevel === "decision" && filedBy(filing?.intents.get(one), this.#ask)).length;
  }

  counts(): StoryboardCounts {
    return {
      ...storyCounts(this.#mapping, this.#intents.map(({ slug }) => slug)),
      featuresInNoStory: this.#looseFeatures().length,
      standAlone: this.#alone().length,
    };
  }

  /** The decisions that stand alone: they serve nothing and nothing serves them; in written order. */
  #alone(): string[] {
    return this.#intents.filter((one) => this.#level(one.slug).storyLevel === "decision" && !this.#reasons.get(one.slug)!.length && !this.#children(one.slug).length).map(({ slug }) => slug);
  }

  /** The features in no story: served, serving nothing, written outside the workspace map; in written order. */
  #looseFeatures(): string[] {
    return this.#intents.filter((one) => this.#level(one.slug).storyLevel === "feature" && !this.#reasons.get(one.slug)!.length).map(({ slug }) => slug);
  }

  #stories(): string[] {
    return this.#intents.filter((one) => this.#level(one.slug).storyLevel === "story").map(({ slug }) => slug);
  }

  view(target: string | null): View | { problem: string } {
    if (target === null || target === ".") return this.board();
    if (!target.startsWith("!")) return { problem: `the storyboard view takes '!slug' (one story, feature or decision) or no target: the whole board: ${viewCommand(null)}` };
    const slug = target.slice(1);
    if (!this.#bySlug.has(slug)) return { problem: `no intent is named [${slug}]: every story: ${viewCommand(null)}` };
    return this.one(slug);
  }

  /** The whole board, or a filter of it. */
  board(): View {
    const filtered = asks(this.#ask);
    const counts = this.counts();
    const stories = this.#stories().filter((slug) => this.#listed(slug));
    const loose = this.#looseFeatures().filter((slug) => this.#listed(slug));
    const words = filedWords(this.#ask);
    // Nothing to tell: no serves link and no story.
    if (!filtered && !counts.stories && !counts.features) {
      return this.#view("storyboard", null, QUESTION.storyboard, [`No intent serves another yet (no ^^ line) and none is a story yet: there is nothing to show; every intent is a decision.`],
        [], [], [], [], [{ label: "How", what: "to name this project's stories", command: "pal-cli docs workflow/storyboard" },
          { label: "How", what: "what a story, a feature and a decision are, and where each is written", command: "pal-cli docs writing/storyboard" }], { centre: null, columns: [] }, counts);
    }
    // The stories, every feature beneath them, the features in no story and theirs: decisions are counted, not drawn.
    const heads = [...stories, ...loose];
    const features = heads.flatMap((slug) => this.#beneath(slug)).filter((slug) => this.#level(slug).storyLevel === "feature");
    const shown = [...new Set([...heads, ...(filtered ? heads.flatMap((slug) => this.#children(slug).filter((one) => this.#level(one).storyLevel === "feature")) : features)])];
    const keep = new Set(shown);
    const order = this.#orders(stories, loose, keep);
    const groups: ViewGroup[] = [];
    const listedUnder = new Map<string, string[]>();
    for (const name of this.#mapping.glossary.domains.keys()) {
      const mine = stories.filter((slug) => this.#ownDomains([slug, ...this.#beneath(slug)]).includes(name));
      if (!mine.length) continue;
      const domain = this.#mapping.glossary.domains.get(name)!;
      groups.push({ id: `domain:${name}`, kind: "domain", label: `[${name}] ${domain.shown}`, title: domain.shown, parent: null, description: domain.description, categories: [...domain.categories] });
      for (const slug of mine) listedUnder.set(slug, [...listedUnder.get(slug) ?? [], `domain:${name}`]);
    }
    const unfiled = stories.filter((slug) => !listedUnder.has(slug));
    if (unfiled.length) groups.push({ id: "section:not-filed", kind: "section", label: "NOT FILED: stories in no domain", parent: null });
    if (loose.length) groups.push({ id: "section:no-story", kind: "section", label: "FEATURES IN NO STORY: others serve them, they serve no story", parent: null });
    groups.push(...this.#categoryGroups(stories.flatMap((slug) => [slug, ...this.#beneath(slug)])));
    const nodes = shown.map((slug) => {
      const node = this.#viewNode(slug, order.get(slug) ?? null, false);
      const group = listedUnder.get(slug)?.[0] ?? (unfiled.includes(slug) ? "section:not-filed" : loose.includes(slug) ? "section:no-story" : null);
      const domains = (listedUnder.get(slug) ?? []).map((id) => ({ domain: id.slice("domain:".length), decisions: this.inDomain(slug, id.slice("domain:".length)) }));
      const heads = stories.includes(slug) || loose.includes(slug);
      return { ...node, group, ...(domains.length ? { inDomains: domains } : {}), ...(filtered && heads ? { filed: this.#filedBeneath(slug) } : {}) };
    });
    const edges = this.#edges(keep);
    const summary = filtered
      ? [stories.length || loose.length ? `${plural(stories.length, "story", "stories")} ${words}${loose.length ? `; ${plural(loose.length, "feature")} in no story ${words}` : ""}.` : `No story and no feature in no story is ${words}.`]
      : [`${plural(counts.stories, "story", "stories")}, ${plural(counts.features, "feature")}, ${plural(counts.decisions, "decision")}; ${plural(counts.featuresInNoStory, "feature")} in no story, ${plural(counts.standAlone, "decision")} ${counts.standAlone === 1 ? "stands" : "stand"} alone.`];
    const first = stories[0] ?? loose[0];
    // The decisions that stand alone, each with its place: the text names the first few, the JSON every one.
    // Each with its words and states, as a decision row of a story has them.
    const alone = filtered ? [] : this.#alone().map((slug) => {
      const node = this.#viewNode(slug, null, false);
      return { slug, place: `${this.#bySlug.get(slug)!.file}:${this.#bySlug.get(slug)!.intent.pos.line}`, words: node.words, states: node.states, ...(node.openFor ? { openFor: node.openFor } : {}) };
    });
    const next: NextStep[] = [
      ...(first ? [{ label: "See" as const, what: `one ${stories.length ? "story" : "feature"} in full, [${first}] for example`, command: viewCommand(`!${first}`) }] : []),
      ...(filtered ? [{ label: "List" as const, what: "their decisions", command: `pal-cli decisions ${askFlags(this.#ask)}` }, { label: "Open" as const, what: "every story", command: viewCommand(null) }]
        : alone.length > ALONE_NAMED ? [{ label: "List" as const, what: "every decision that stands alone, with its place: the alone list of its JSON", command: `${viewCommand(null)} --json` }]
        : alone.length ? [{ label: "List" as const, what: "every decision, one line each", command: "pal-cli decisions" }] : []),
      ...(!stories.length || loose.length ? [{ label: "How" as const, what: "to name this project's stories and hang features on them", command: "pal-cli docs workflow/storyboard" }] : []),
    ];
    const placed = new Set<string>();
    const has = (id: string) => keep.has(slugOf(id));
    const picture: Picture = { centre: null, columns: [
      pictureColumn("left", "stories, in written order", stories.map(intentId), has, placed),
      pictureColumn("right", "their features, in the order each story happens", shown.filter((slug) => this.#level(slug).inStory).map(intentId), has, placed),
      pictureColumn("below", "features in no story, and the features under them", shown.map(intentId), has, placed),
    ].filter((one) => one.nodes.length) };
    const view = this.#view("storyboard", null, QUESTION.storyboard, summary, groups, nodes, edges, [LIMITS.story, LIMITS.serves], next, picture, counts);
    const multi = Object.fromEntries([...listedUnder].filter(([, list]) => list.length > 1).map(([slug, list]) => [intentId(slug), list]));
    return { ...view, outline: { nest: "serves", ...(Object.keys(multi).length ? { groupsOf: multi } : {}) }, ...(alone.length ? { alone } : {}) };
  }

  /** The glossary's categories these intents write or reach, so a page can show each one's words. */
  #categoryGroups(slugs: readonly string[]): ViewGroup[] {
    const filing = this.#filed();
    if (!filing) return [];
    const used = new Set(slugs.flatMap((one) => [...filing.intents.get(one)?.categories ?? [], ...(filing.intents.get(one)?.through ?? []).map(({ category }) => category)]));
    return [...this.#mapping.glossary.categories.values()].filter((one) => used.has(one.name))
      .map((one): ViewGroup => ({ id: `category:${one.name}`, kind: "category", label: `[${one.name}] ${one.shown}`, title: one.shown, parent: null, description: one.description }));
  }

  /** The glossary's domains these intents are in (own or through), with their words; no node is grouped under them. */
  #domainGroups(slugs: readonly string[]): ViewGroup[] {
    const filing = this.#filed();
    if (!filing) return [];
    const used = new Set(slugs.flatMap((one) => (filing.intents.get(one)?.domains ?? []).map(({ domain }) => domain)));
    return [...this.#mapping.glossary.domains.values()].filter((one) => used.has(one.name))
      .map((one): ViewGroup => ({ id: `domain:${one.name}`, kind: "domain", label: `[${one.name}] ${one.shown}`, title: one.shown, parent: null, description: one.description, categories: [...one.categories] }));
  }

  /** Each node's position among the children of the parent it is first shown under (heads: among their own list). */
  #orders(stories: readonly string[], loose: readonly string[], keep: ReadonlySet<string>): Map<string, number> {
    const order = new Map<string, number>();
    stories.forEach((slug, index) => order.set(slug, index + 1));
    loose.forEach((slug, index) => order.set(slug, index + 1));
    const walk = (slug: string, seen: Set<string>) => {
      this.#children(slug).filter((one) => keep.has(one)).forEach((child, index) => {
        if (!order.has(child)) order.set(child, index + 1);
        if (!seen.has(child)) walk(child, new Set([...seen, child]));
      });
    };
    for (const slug of [...stories, ...loose]) walk(slug, new Set([slug]));
    return order;
  }

  /**
   * One intent in its stories: the paths up to each story it belongs to (or that it belongs to none), then the intent
   * with everything that serves it, in the order the story happens, decisions with their marked places and tests.
   */
  one(slug: string): View {
    const place = this.#level(slug);
    const below = this.#beneath(slug);
    // Up: every intent on a path from it to the top.
    const above: string[] = [];
    const seen = new Set([slug]);
    let ring = this.#reasons.get(slug)!;
    while (ring.length) {
      const next: string[] = [];
      for (const one of ring) { if (seen.has(one)) continue; seen.add(one); above.push(one); next.push(...this.#reasons.get(one)!); }
      ring = next;
    }
    const keep = new Set([slug, ...below, ...above]);
    const order = new Map<string, number>();
    const walk = (one: string, path: Set<string>) => {
      this.#children(one).forEach((child, index) => {
        if (!order.has(child)) order.set(child, index + 1);
        if (!path.has(child)) walk(child, new Set([...path, child]));
      });
    };
    walk(slug, new Set([slug]));
    const nodes = [slug, ...below, ...above].map((one) => this.#viewNode(one, order.get(one) ?? null, below.includes(one) || one === slug));
    const edges = this.#edges(keep);
    const decisions = below.filter((one) => this.#level(one).storyLevel === "decision");
    const domains = place.storyLevel === "story" ? this.#ownDomains([slug, ...below]) : [];
    const what = place.storyLevel === "story" ? "story" : place.storyLevel;
    const summary = [
      ...(place.storyLevel === "story"
        ? [`[${slug}] is a story${domains.length ? ` in ${domains.map((name) => `${name} (${this.inDomain(slug, name)} of ${decisions.length} ${decisions.length === 1 ? "decision" : "decisions"})`).join(", ")}` : ", in no domain"}: ${plural(below.filter((one) => this.#level(one).storyLevel === "feature").length, "feature")} and ${plural(decisions.length, "decision")} beneath it.`]
        : place.inStory ? [`[${slug}] is a ${what} of ${plural(place.stories.length, "story", "stories")}: ${place.stories.map((one) => `[${one}]`).join(", ")}.`]
        : place.storyLevel === "feature" && !this.#reasons.get(slug)!.length ? [`[${slug}] is a feature in no story: others serve it, it serves nothing, and it is written in ${this.#bySlug.get(slug)!.file}, not in the workspace map.`]
        : [`[${slug}] is a ${what} in no story: no intent above it is a story.`]),
      ...(place.storyLevel !== "decision" ? [this.#rewordCost(slug)] : []),
    ];
    const next: NextStep[] = [
      { label: "See", what: "its words and cases in full", command: `pal-cli decisions ${shell(`!${slug}`)} --details` },
      ...(place.inStory || place.storyLevel === "story" ? [] : [{ label: "How" as const, what: "to name the story it belongs to and hang it there", command: "pal-cli docs workflow/storyboard" }]),
      { label: "Open", what: "every story", command: viewCommand(null) },
      ...(place.storyLevel !== "decision" ? [{ label: "See" as const, what: "what rewording it reopens, intent by intent", command: `pal-cli survey --view intents ${shell(`!${slug}`)}` }] : []),
    ];
    const placed = new Set<string>([intentId(slug)]);
    const has = (id: string) => keep.has(slugOf(id));
    const picture: Picture = { centre: intentId(slug), columns: [
      pictureColumn("left", "what it serves, up to the stories", above.map(intentId), has, placed),
      { side: "centre" as const, heading: `the ${what}`, nodes: [intentId(slug)] },
      pictureColumn("right", "its features, in the order the story happens", below.filter((one) => this.#level(one).storyLevel === "feature").map(intentId), has, placed),
      pictureColumn("below", "its decisions", decisions.map(intentId), has, placed),
    ].filter((one) => one.nodes.length) };
    const all = [slug, ...below, ...above];
    const view = this.#view("story", `!${slug}`, QUESTION.story, summary, [...this.#domainGroups(all), ...this.#categoryGroups(all)], nodes, edges, [LIMITS.story, LIMITS.serves], next, picture, null);
    return { ...view, outline: { nest: "serves" } };
  }

  #view(level: View["level"], target: string | null, question: string, summary: string[], groups: ViewGroup[], nodes: ViewNode[], edges: ViewEdge[], limits: string[], next: NextStep[], picture: Picture, counts: StoryboardCounts | null): View {
    const filter = asks(this.#ask) && level === "storyboard" ? this.#ask : null;
    return {
      schema: VIEW_SCHEMA, name: "storyboard", title: `storyboard: ${target ?? "the whole workspace"}${filter ? `, ${filedWords(filter)}` : ""}`, target, level, question,
      command: `${viewCommand(target)}${filter ? ` ${askFlags(filter)}` : ""}`,
      summary, legend: LEGEND, groups, nodes, edges, limits, omitted: [], next, picture, around: AROUND, ...(counts ? { counts } : {}),
    };
  }

}

const LEGEND: View["legend"] = [
  { state: "open", colour: "red", meaning: "a decision beneath it has an open item" },
  { state: "proposed", colour: "red", meaning: "its words, or those of a decision beneath it, wait for the human" },
  { state: "not broken down", colour: "dim", meaning: "no decision serves it yet" },
  { state: "needs review", colour: "yellow", meaning: "reached from something changed; the reason is on the link" },
];

/** Any other node's picture: what it serves on the left, what serves it on the right. */
const AROUND: View["around"] = { left: { heading: "what it serves", end: "from" }, right: { heading: "what serves it", end: "to" } };
