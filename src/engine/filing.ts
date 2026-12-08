/**
 * Where each intent is filed: the categories and entities its slots write, the categories of the intents it serves
 * (`through`), the domains those categories are in, and the entities its marked code names. Hard links only, each one a
 * reader can check: a domain lists the category (`pal/_domains.pal`), a `^^` line names the intent served, a reference
 * in the marked lines resolves with certainty to a symbol an entity is bound to (`pal/_entities.pal`). Nothing is
 * inferred from words. Built once per mapping, when a command first asks.
 */
import type { Glossary } from "./glossary.js";
import { repoFile } from "./ids.js";
import type { MappedIntent } from "./intents.js";
import type { Mapping } from "./mapping.js";
import { type LocatedNote, searchNotes } from "./notes.js";
import { palNotes } from "./pal-notes.js";
import { refLinks } from "./ref-graph.js";
import { constructorOf } from "./refs.js";
import { typedUses } from "./typed-uses.js";
import { editDistance } from "../model/edit-distance.js";
import { noteCategories } from "../language/notes.js";
import { isWorkspaceMap } from "./workspace.js";

/** An entity an intent involves: written in its slot (`stated`), or named by its marked code (`code`, with the first place). */
export interface EntityLink {
  readonly name: string;
  readonly how: "stated" | "code";
  readonly at?: { readonly file: string; readonly line: number };
}

export interface IntentFiling {
  readonly slug: string;
  /** Written on the intent, in written order. */
  readonly categories: readonly string[];
  /** Stated first (written order), then found in its marked code (glossary order). */
  readonly entities: readonly EntityLink[];
  /** The categories of the intents it serves, at any depth, each with the nearest intent that writes it; never one of its own. */
  readonly through: readonly { readonly category: string; readonly via: string }[];
  /** The domains that list one of its categories (`own`) or one of its `through` categories (`through`), in glossary order. */
  readonly domains: readonly { readonly domain: string; readonly how: "own" | "through" }[];
}

export interface Filing {
  /** Every intent that is filed anywhere (a category, an entity, a domain or a `through`), by slug; written order. */
  readonly intents: ReadonlyMap<string, IntentFiling>;
  readonly byCategory: (name: string) => { own: string[]; through: string[]; notes: LocatedNote[] };
  readonly byDomain: (name: string) => { own: string[]; through: string[]; notes: LocatedNote[] };
  readonly byEntity: (name: string) => { stated: string[]; code: string[]; notes: LocatedNote[] };
}

/** An intent's filing, or none when it is filed nowhere. */
export const isFiled = (filing: IntentFiling | undefined): filing is IntentFiling =>
  !!filing && (filing.categories.length > 0 || filing.entities.length > 0 || filing.through.length > 0 || filing.domains.length > 0);

const built = new WeakMap<Mapping, Filing>();

/** The filing of a mapping, built on first use. A workspace with no glossary file and no slot files nothing. */
export function filingOf(mapping: Mapping): Filing {
  let filing = built.get(mapping);
  if (!filing) built.set(mapping, filing = build(mapping));
  return filing;
}

const anything = new WeakMap<Mapping, boolean>();

/** Whether the workspace can file anything at all: a glossary file, or a slot on an intent or a note (in code or in a PAL file). */
export function filesAnything(mapping: Mapping): boolean {
  let found = anything.get(mapping);
  if (found === undefined) anything.set(mapping, found = scanAnything(mapping));
  return found;
}

/** An intent's filing as `context` carries it: its categories, entities and domains; none when it is filed nowhere. */
export function contextFiling(mapping: Mapping, slug: string): { categories?: string[]; entities?: EntityLink[]; domains?: IntentFiling["domains"][number][] } {
  if (!filesAnything(mapping)) return {};
  const filing = filingOf(mapping).intents.get(slug);
  if (!isFiled(filing)) return {};
  return { categories: [...filing.categories], entities: [...filing.entities], domains: [...filing.domains] };
}

function scanAnything(mapping: Mapping): boolean {
  const { files } = mapping.glossary;
  if (files.categories || files.domains || files.entities) return true;
  if (mapping.intents.intents.some(({ intent }) => intent.categories.length || intent.entities.length)) return true;
  for (const file of mapping.catalog.values()) if (file.scan.notes?.some((note) => noteCategories(note).length || note.entities?.length)) return true;
  return palNotes(mapping.workspace).some((note) => noteCategories(note).length || note.entities?.length);
}

function build(mapping: Mapping): Filing {
  const glossary = mapping.glossary;
  const seen = new Set<string>();
  const intents = mapping.intents.intents.filter((one) => !seen.has(one.slug) && seen.add(one.slug));
  const bySlug = new Map(intents.map((one) => [one.slug, one]));
  const spelled = (name: string) => glossary.entities.get(name.toLowerCase())?.name ?? name;
  const own = new Map(intents.map((one) => [one.slug, [...new Set(one.intent.categories.map(({ name }) => name))]]));
  const fromCode = codeEntities(mapping, intents);
  const domainRank = new Map([...glossary.domains.keys()].map((name, index) => [name, index]));
  const out = new Map<string, IntentFiling>();
  for (const intent of intents) {
    const categories = own.get(intent.slug)!;
    // Up the serves links, nearest first, each intent once (the links are checked acyclic; the walk is safe anyway).
    const through: { category: string; via: string }[] = [];
    const visited = new Set([intent.slug]);
    let level = intent.reasons.filter((slug) => bySlug.has(slug));
    while (level.length) {
      const next: string[] = [];
      for (const slug of level) {
        if (visited.has(slug)) continue;
        visited.add(slug);
        for (const category of own.get(slug) ?? []) {
          if (categories.includes(category) || through.some((one) => one.category === category)) continue;
          through.push({ category, via: slug });
        }
        next.push(...(bySlug.get(slug)?.reasons ?? []).filter((one) => bySlug.has(one) && !visited.has(one)));
      }
      level = next;
    }
    const stated = [...new Map(intent.intent.entities.map(({ name }) => [name.toLowerCase(), spelled(name)])).values()];
    const entities: EntityLink[] = [...stated.map((name): EntityLink => ({ name, how: "stated" })),
      ...(fromCode.get(intent.slug) ?? []).filter(({ name }) => !stated.some((one) => one.toLowerCase() === name.toLowerCase()))];
    const domains = new Map<string, "own" | "through">();
    for (const category of categories) for (const domain of glossary.domainsOf(category)) domains.set(domain, "own");
    for (const { category } of through) for (const domain of glossary.domainsOf(category)) if (!domains.has(domain)) domains.set(domain, "through");
    const filing: IntentFiling = { slug: intent.slug, categories, entities, through,
      domains: [...domains].map(([domain, how]) => ({ domain, how })).sort((a, b) => (domainRank.get(a.domain) ?? 0) - (domainRank.get(b.domain) ?? 0)) };
    if (isFiled(filing)) out.set(intent.slug, filing);
  }
  let notes: LocatedNote[] | null = null;
  const allNotes = () => (notes ??= searchNotes(mapping, [], undefined, () => true));
  const listed = [...out.values()];
  return {
    intents: out,
    byCategory: (name) => ({
      own: listed.filter((one) => one.categories.includes(name)).map(({ slug }) => slug),
      through: listed.filter((one) => one.through.some(({ category }) => category === name)).map(({ slug }) => slug),
      notes: allNotes().filter((note) => noteCategories(note).includes(name)),
    }),
    byDomain: (name) => {
      const categories = glossary.domains.get(name)?.categories ?? [];
      return {
        own: listed.filter((one) => one.domains.some(({ domain, how }) => domain === name && how === "own")).map(({ slug }) => slug),
        through: listed.filter((one) => one.domains.some(({ domain, how }) => domain === name && how === "through")).map(({ slug }) => slug),
        notes: allNotes().filter((note) => noteCategories(note).some((category) => categories.includes(category))),
      };
    },
    byEntity: (name) => {
      const key = name.toLowerCase();
      const has = (one: IntentFiling, how: EntityLink["how"]) => one.entities.some((link) => link.how === how && link.name.toLowerCase() === key);
      return {
        stated: listed.filter((one) => has(one, "stated")).map(({ slug }) => slug),
        code: listed.filter((one) => has(one, "code")).map(({ slug }) => slug),
        notes: allNotes().filter((note) => (note.entities ?? []).some((one) => one.toLowerCase() === key)),
      };
    },
  };
}

/**
 * The entities each intent's marked code names: a reference inside a marker's governed lines that resolves with
 * certainty to a symbol an entity is bound to (or to that class's constructor), or a typed use of it there. Direct
 * references only, never through a call. The first place, by file and line, is kept.
 */
function codeEntities(mapping: Mapping, intents: readonly MappedIntent[]): Map<string, EntityLink[]> {
  const out = new Map<string, EntityLink[]>();
  const entities = [...mapping.glossary.entities.values()].filter(({ symbols }) => symbols.length);
  if (!entities.length) return out;
  const marked = intents.map((intent) => ({ slug: intent.slug, spans: intent.spans.filter(({ from }) => from === "marker") })).filter(({ spans }) => spans.length);
  if (!marked.length) return out;
  for (const entity of entities) {
    const places: { file: string; line: number }[] = [];
    for (const symbol of entity.symbols) {
      const ref = { file: symbol.file, id: symbol.symbol };
      const made = constructorOf(mapping.index, ref);
      for (const target of made ? [ref, made] : [ref]) {
        for (const link of refLinks(mapping, target, "up")) {
          for (const site of link.sites) if (site.match === "certain") places.push({ file: repoFile(mapping, site.file), line: site.line });
        }
      }
      for (const use of typedUses(mapping, ref)) places.push({ file: use.file, line: use.line });
    }
    if (!places.length) continue;
    places.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
    for (const { slug, spans } of marked) {
      const at = places.find((place) => spans.some((span) => span.file === place.file && span.start <= place.line && place.line <= span.end));
      if (at) out.set(slug, [...out.get(slug) ?? [], { name: entity.name, how: "code", at }]);
    }
  }
  return out;
}

/** What a reader asks to list: names of each flag, several of one flag any of them, different flags all of them. */
export interface FilingAsk {
  readonly categories: readonly string[];
  readonly domains: readonly string[];
  readonly entities: readonly string[];
}

export const NO_ASK: FilingAsk = { categories: [], domains: [], entities: [] };

/** Whether anything is asked. */
export const asks = (ask: FilingAsk): boolean => ask.categories.length + ask.domains.length + ask.entities.length > 0;

/**
 * The first name asked that the glossary does not hold, as one sentence naming the nearest, and where to look; `null`
 * when every name is known. `extra`: category names the command also takes (`note` for `note --category`).
 */
export function askProblem(glossary: Glossary, ask: FilingAsk, extra: readonly string[] = []): string | null {
  const none = !glossary.files.categories && !glossary.files.domains && !glossary.files.entities;
  const kinds = [
    ["--category", "category", ask.categories, [...extra, ...glossary.categories.keys()], false],
    ["--domain", "domain", ask.domains, [...glossary.domains.keys()], false],
    ["--entity", "entity", ask.entities, [...glossary.entities.values()].map(({ name }) => name), true],
  ] as const;
  for (const [flag, what, names, known, caseless] of kinds) {
    for (const name of names) {
      if (known.some((one) => (caseless ? one.toLowerCase() === name.toLowerCase() : one === name))) continue;
      const near = known.map((one) => [one, editDistance(one.toLowerCase(), name.toLowerCase())] as const).filter(([, distance]) => distance <= 2)
        .sort((a, b) => a[1] - b[1])[0]?.[0];
      const then = none ? "This project writes no glossary yet.\n  How (to write one): pal-cli docs writing/glossary" : "\n  List (every one): pal-cli glossary";
      return `${flag} ${name}: no ${what} of this project has this name.${near ? ` Did you mean \`${near}\`?` : ""}${none ? ` ${then}` : then}`;
    }
  }
  return null;
}

/** What was asked, in words: `domain finance`, `categories tax or accounting and entity Invoice`. */
export function askWords(ask: FilingAsk): string {
  const part = (one: string, many: string, names: readonly string[]) => (names.length ? `${names.length === 1 ? one : many} ${names.join(" or ")}` : "");
  return [part("category", "categories", ask.categories), part("domain", "domains", ask.domains), part("entity", "entities", ask.entities)].filter(Boolean).join(" and ");
}

/** A filter as a title says it: `in domain finance`, `in category tax and with entity Invoice`. */
export function filedWords(ask: FilingAsk): string {
  const part = (one: string, many: string, names: readonly string[], lead: string) => (names.length ? `${lead} ${names.length === 1 ? one : many} ${names.join(" or ")}` : "");
  return [part("category", "categories", ask.categories, "in"), part("domain", "domains", ask.domains, "in"), part("entity", "entities", ask.entities, "with")].filter(Boolean).join(" and ");
}

/** The ask as the command's flags: `--domain finance --entity Invoice`. */
export function askFlags(ask: FilingAsk): string {
  return [...ask.categories.map((name) => `--category ${name}`), ...ask.domains.map((name) => `--domain ${name}`), ...ask.entities.map((name) => `--entity ${name}`)].join(" ");
}

/** How an intent is listed by one flag's names: by what it writes itself, only through what it serves or its code, or not. */
type Hit = "own" | "other" | null;

function hits(filing: IntentFiling | undefined, ask: FilingAsk): Hit[] {
  const out: Hit[] = [];
  if (ask.categories.length) {
    out.push(!filing ? null : filing.categories.some((one) => ask.categories.includes(one)) ? "own"
      : filing.through.some(({ category }) => ask.categories.includes(category)) ? "other" : null);
  }
  if (ask.domains.length) {
    out.push(!filing ? null : filing.domains.some(({ domain, how }) => how === "own" && ask.domains.includes(domain)) ? "own"
      : filing.domains.some(({ domain }) => ask.domains.includes(domain)) ? "other" : null);
  }
  if (ask.entities.length) {
    const wanted = ask.entities.map((name) => name.toLowerCase());
    const named = (how: EntityLink["how"]) => filing?.entities.some((link) => link.how === how && wanted.includes(link.name.toLowerCase()));
    out.push(named("stated") ? "own" : named("code") ? "other" : null);
  }
  return out;
}

/** Whether an intent is listed by the ask: each flag's names any of them, every flag given. */
export function filedBy(filing: IntentFiling | undefined, ask: FilingAsk): boolean {
  return hits(filing, ask).every((hit) => hit !== null);
}

/**
 * The lines that say why an intent is listed when what it writes itself does not: through the intent it serves
 * (`through [sso_sign_in] {categories: sign_in}`), or an entity its marked code names (`{entities: Invoice} in its
 * marked code at app/billing.py:41`). None when its own slots list it.
 */
export function whyFiled(filing: IntentFiling | undefined, ask: FilingAsk, glossary: Glossary): string[] {
  if (!filing) return [];
  const out: string[] = [];
  const [category, domain, entity] = [ask.categories.length ? "c" : null, ask.domains.length ? "d" : null, ask.entities.length ? "e" : null];
  const kinds = [category, domain, entity].filter(Boolean);
  const each = hits(filing, ask);
  const at = (kind: string) => each[kinds.indexOf(kind)];
  const via = new Map<string, string[]>();
  const add = (slug: string, name: string) => { const list = via.get(slug) ?? []; if (!list.includes(name)) list.push(name); via.set(slug, list); };
  if (category && at("c") === "other") {
    for (const one of filing.through) if (ask.categories.includes(one.category)) add(one.via, one.category);
  }
  if (domain && at("d") === "other") {
    for (const one of filing.through) if (glossary.domainsOf(one.category).some((name) => ask.domains.includes(name))) add(one.via, one.category);
  }
  for (const [slug, names] of via) out.push(`through [${slug}] {categories: ${names.join(", ")}}`);
  if (entity && at("e") === "other") {
    const wanted = ask.entities.map((name) => name.toLowerCase());
    for (const link of filing.entities) {
      if (link.how === "code" && wanted.includes(link.name.toLowerCase())) out.push(`{entities: ${link.name}} named in its marked code at ${link.at!.file}:${link.at!.line}`);
    }
  }
  return out;
}

/**
 * A note's domains: those the glossary lists one of the note's own categories under, in the glossary's order (names only;
 * a note has no "through"). What `note --domain` filters by and what the hub snapshot sends.
 */
export function noteDomains(note: { category?: string; categories?: readonly string[] }, glossary: Glossary): string[] {
  const categories = noteCategories(note);
  if (!categories.length) return [];
  return [...glossary.domains.values()].filter((domain) => domain.categories.some((one) => categories.includes(one))).map((domain) => domain.name);
}

/** Whether a note is listed by the ask: by the categories and entities written on it only (a note inherits nothing). */
export function noteFiledBy(note: { category?: string; categories?: readonly string[]; entities?: readonly string[] }, ask: FilingAsk, glossary: Glossary): boolean {
  const categories = noteCategories(note);
  const alarm = categories.some((one) => one === "security" || one === "vulnerability");
  if (ask.categories.length && !ask.categories.some((one) => (one === "note" ? !alarm : categories.includes(one)))) return false;
  if (ask.domains.length) {
    const domains = noteDomains(note, glossary);
    if (!ask.domains.some((name) => domains.includes(name))) return false;
  }
  if (ask.entities.length) {
    const wanted = ask.entities.map((name) => name.toLowerCase());
    if (!(note.entities ?? []).some((one) => wanted.includes(one.toLowerCase()))) return false;
  }
  return true;
}

/** An intent's filing as JSON adds it: its categories, entities (with how), domains (with how) and through. */
export function filingFields(filing: IntentFiling | undefined): { categories: string[]; entities: EntityLink[]; domains: IntentFiling["domains"][number][]; through: IntentFiling["through"][number][] } | Record<string, never> {
  if (!isFiled(filing)) return {};
  return { categories: [...filing.categories], entities: [...filing.entities], domains: [...filing.domains], through: [...filing.through] };
}

/**
 * Where an intent stands in the project's stories, derived from the serves links (`^^`) and the place it is written,
 * never declared. A story: it serves nothing, others serve it, and it is written in the workspace map (or nothing
 * serves it yet, it has no marker, and it is written there: a story named, not broken down yet). A feature: others
 * serve it and it serves something, or others serve it, it serves nothing and it is written anywhere else (a feature
 * in no story). A decision: nothing serves it. `stories`: the stories above it, walking up the serves links at any
 * depth, nearest first (none for a story itself); `inStory`: it is a story or one is above it.
 */
export type StoryLevel = "story" | "feature" | "decision";
export interface StoryPlace {
  readonly storyLevel: StoryLevel;
  readonly inStory: boolean;
  readonly stories: readonly string[];
}

const placed = new WeakMap<Mapping, ReadonlyMap<string, StoryPlace>>();

/** Every intent's place in the stories, by slug (an intent written twice: its first), built on first use. */
export function storyLevels(mapping: Mapping): ReadonlyMap<string, StoryPlace> {
  let levels = placed.get(mapping);
  if (!levels) placed.set(mapping, levels = buildLevels(mapping));
  return levels;
}

/** One intent's place in the stories; `null` for no such intent. */
export function storyLevelOf(mapping: Mapping, slug: string): StoryPlace | null {
  return storyLevels(mapping).get(slug) ?? null;
}

/** Whether any intent serves another: with none, every intent is a decision and no story has a feature. */
export function servesAnything(mapping: Mapping): boolean {
  let found = linked.get(mapping);
  if (found === undefined) {
    const known = new Set(mapping.intents.intents.map(({ slug }) => slug));
    linked.set(mapping, found = mapping.intents.intents.some((one) => one.reasons.some((slug) => slug !== one.slug && known.has(slug))));
  }
  return found;
}

const linked = new WeakMap<Mapping, boolean>();

/**
 * How many intents are stories, features and decisions, each intent counted once at its one level (the storyboard's
 * counts, and those `decisions` puts on its count line); `slugs`: only these intents. The three add up to the intents
 * counted, whatever an intent serves: one that serves two others is still one intent at one level.
 */
export function storyCounts(mapping: Mapping, slugs?: Iterable<string>): { stories: number; features: number; decisions: number } {
  const levels = storyLevels(mapping);
  const counts = { stories: 0, features: 0, decisions: 0 };
  for (const slug of new Set(slugs ?? levels.keys())) {
    const level = levels.get(slug)?.storyLevel;
    if (level === "story") counts.stories++;
    else if (level === "feature") counts.features++;
    else if (level === "decision") counts.decisions++;
  }
  return counts;
}

/** An intent's place in the stories as JSON adds it (`decisions --json`); none when no intent serves another. */
export function storyFields(mapping: Mapping, slug: string): StoryPlace | Record<string, never> {
  if (!servesAnything(mapping)) return {};
  const place = storyLevelOf(mapping, slug);
  return place ? { storyLevel: place.storyLevel, inStory: place.inStory, stories: [...place.stories] } : {};
}

function buildLevels(mapping: Mapping): ReadonlyMap<string, StoryPlace> {
  const seen = new Set<string>();
  const intents = mapping.intents.intents.filter((one) => !seen.has(one.slug) && seen.add(one.slug));
  const bySlug = new Map(intents.map((one) => [one.slug, one]));
  const reasons = new Map(intents.map((one) => [one.slug, [...new Set(one.reasons)].filter((slug) => slug !== one.slug && bySlug.has(slug))]));
  const served = new Set(intents.flatMap((one) => reasons.get(one.slug)!));
  const level = new Map<string, StoryLevel>();
  for (const one of intents) {
    const serves = reasons.get(one.slug)!.length > 0;
    const servedBy = served.has(one.slug);
    const inMap = isWorkspaceMap(one.file);
    level.set(one.slug, !serves && servedBy ? (inMap ? "story" : "feature")
      : !serves && inMap && one.points.length === 0 ? "story"
      : serves && servedBy ? "feature" : "decision");
  }
  const out = new Map<string, StoryPlace>();
  for (const one of intents) {
    const own = level.get(one.slug)!;
    // Up the serves links, nearest first, each intent once (the links are checked acyclic; the walk is safe anyway).
    const stories: string[] = [];
    const visited = new Set([one.slug]);
    let ring = reasons.get(one.slug)!;
    while (ring.length) {
      const next: string[] = [];
      for (const slug of ring) {
        if (visited.has(slug)) continue;
        visited.add(slug);
        if (level.get(slug) === "story") stories.push(slug);
        next.push(...reasons.get(slug)!.filter((up) => !visited.has(up)));
      }
      ring = next;
    }
    out.set(one.slug, { storyLevel: own, inStory: own === "story" || stories.length > 0, stories });
  }
  return out;
}

/** An intent's own slots as its PAL writes them (stated entities only): `{categories: tax} {entities: Invoice}`; `""` for none. */
export function ownSlots(filing: IntentFiling | undefined): string {
  if (!filing) return "";
  const entities = filing.entities.filter(({ how }) => how === "stated").map(({ name }) => name);
  return [filing.categories.length ? `{categories: ${filing.categories.join(", ")}}` : "", entities.length ? `{entities: ${entities.join(", ")}}` : ""].filter(Boolean).join(" ");
}
