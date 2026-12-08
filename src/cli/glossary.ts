/**
 * `pal-cli glossary [name…]`: the project's domains, categories and entities as its glossary files write them
 * (`pal/_domains.pal`, `pal/_categories.pal`, `pal/_entities.pal`), in written order; with names, only those entries,
 * each in full.
 */
import type { Glossary, GlossaryCategory, GlossaryDomain, GlossaryEntity, GlossaryPlace } from "../engine/glossary.js";
import { CATEGORIES_FILE, DOMAINS_FILE, ENTITIES_FILE } from "../engine/workspace.js";
import { type Filing, filingOf } from "../engine/filing.js";
import type { Mapping } from "../engine/mapping.js";
import { GLOSSARY_CODES } from "../model/codes.js";
import { editDistance } from "../model/edit-distance.js";
import { type CommandOptions, loadMapping } from "./load.js";
import { type CommandResult, count, stopped } from "./output.js";
import { asWritten, words } from "./render.js";

const TOPIC = "pal-cli docs writing/glossary";

/** A start, one entry per glossary file in its own form: the project's own names and words go in their place. */
const STARTER = [
  "A start, one entry per file: each head at column 1, the lines under it indented three spaces",
  `  ${CATEGORIES_FILE}   [tax] Tax           under it: how tax is calculated`,
  `  ${DOMAINS_FILE}      [finance] Finance   under it: what the domain covers, then - tax`,
  `  ${ENTITIES_FILE}     [Invoice] = @<alias>/<module path>::Invoice   under it: what it is`,
];

/** What a count line counts: an intent is in a category by its own words or through an intent it serves. */
const COUNTED = [
  "COUNTED  An intent is in a category by its own {categories:}, or via an intent it serves (^^, at any depth) that is in it; a domain counts the intents of its categories, each once.",
];

export async function glossary(names: readonly string[], options: CommandOptions): Promise<CommandResult> {
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("glossary", [], loaded.errors);
  const { glossary: all, diagnostics } = loaded.mapping;
  const errors = diagnostics.filter(({ code }) => GLOSSARY_CODES.has(code) && code.startsWith("E"));
  const warnings = diagnostics.filter(({ code }) => GLOSSARY_CODES.has(code) && code.startsWith("W"));
  const result = { command: "glossary", base: null, errors: [], warnings: [], jsonErrors: errors, jsonWarnings: warnings, stderr: [], exitCode: 0 as const };
  const none = !all.files.categories && !all.files.domains && !all.files.entities;

  const domains = [...all.domains.values()];
  const categories = [...all.categories.values()];
  const entities = [...all.entities.values()];
  // How much each entry is used: counted only when the project writes a glossary.
  const use = none ? null : usageOf(loaded.mapping);
  if (!names.length) {
    const fields = { glossary: json(all, domains, categories, entities, use) };
    if (none) {
      return { ...result, fields, text: ["glossary: the whole workspace", "",
        `This project writes no glossary yet: ${CATEGORIES_FILE}, ${DOMAINS_FILE} and ${ENTITIES_FILE} are each optional.`, "",
        ...STARTER, "", `How (to write them): ${TOPIC}`, ""].join("\n") };
    }
    // The categories shown: the declared ones, and the built-in ones a domain lists.
    const shown = categories.filter((category) => category.declaredAt || all.domainsOf(category.name).length);
    const title = `glossary: ${count(domains.length, "domain")}, ${count(shown.length, "category", "categories")}, ${count(entities.length, "entity", "entities")}`;
    const out = [title];
    if (all.files.domains) {
      out.push("", "DOMAINS", ...rows(domains.map((domain) => [head(domain.name, domain.shown), domain.declaredAt, domainLines(all, domain, use)])));
      const loose = shown.filter((category) => category.declaredAt && !all.domainsOf(category.name).length);
      if (loose.length) out.push("", "CATEGORIES in no domain", ...rows(loose.map((category) => [head(category.name, category.shown), category.declaredAt, use ? [use.category(category.name)] : []])));
    } else if (shown.length) {
      out.push("", "CATEGORIES", ...rows(shown.map((category) => [head(category.name, category.shown), category.declaredAt, [...said(category.description), ...(use ? [use.category(category.name)] : [])]])));
    }
    if (entities.length) out.push("", "ENTITIES", ...rows(entities.map((entity) => [`[${entity.name}]`, entity.declaredAt, entityLines(entity, use)])));
    // What the counts count, once, when one counts intents through what they serve.
    if (use && [...categories.map(({ name }) => use.counts.category(name).through.length), ...domains.map(({ name }) => use.counts.domain(name).through.length)].some(Boolean)) out.push("", ...COUNTED);
    out.push(...problems(errors.length, warnings.length), "", `Next: ${TOPIC}`, "");
    return { ...result, fields, text: out.join("\n") };
  }

  // Names: each a domain, a category or an entity (an entity without regard to case); one may be more than one.
  const pickedDomains = domains.filter((domain) => names.includes(domain.name));
  const pickedCategories = categories.filter((category) => names.includes(category.name));
  const pickedEntities = entities.filter((entity) => names.some((name) => name.toLowerCase() === entity.name.toLowerCase()));
  const known = [...domains.map(({ name }) => name), ...categories.map(({ name }) => name), ...entities.map(({ name }) => name)];
  for (const name of names) {
    if (known.some((one) => one === name || one.toLowerCase() === name.toLowerCase() && all.entities.has(name.toLowerCase()))) continue;
    const near = known.map((one) => [one, editDistance(one.toLowerCase(), name.toLowerCase())] as const).filter(([, distance]) => distance <= 2).sort((a, b) => a[1] - b[1])[0]?.[0];
    const meant = near ? ` Did you mean \`${near}\`?` : "";
    const then = none ? `How (to write a glossary): ${TOPIC}` : "List (every one): pal-cli glossary";
    return stopped("glossary", [`${name}: no domain, category or entity of this project has this name.${meant}\n  ${then}`]);
  }
  const out = [`glossary: ${names.join(" ")}`];
  if (pickedDomains.length) out.push("", "DOMAINS", ...rows(pickedDomains.map((domain) => [head(domain.name, domain.shown), domain.declaredAt, domainLines(all, domain, use)])));
  if (pickedCategories.length) out.push("", "CATEGORIES", ...rows(pickedCategories.map((category) => [head(category.name, category.shown), category.declaredAt, categoryLines(all, category, use)])));
  if (pickedEntities.length) out.push("", "ENTITIES", ...rows(pickedEntities.map((entity) => [`[${entity.name}]`, entity.declaredAt, entityLines(entity, use)])));
  const first = pickedDomains[0]?.declaredAt ?? pickedCategories.find((one) => one.declaredAt)?.declaredAt ?? pickedEntities[0]?.declaredAt;
  out.push(...problems(errors.length, warnings.length), "", first ? `Open (where it is written): ${first.path}:${first.line}` : `Next: ${TOPIC}`, "");
  return { ...result, fields: { glossary: json(all, pickedDomains, pickedCategories, pickedEntities, use) }, text: out.join("\n") };
}

/** An entry's words, quoted; none when it has none (E210 says so at its place). */
function said(description: string): string[] {
  return description ? [words(description)] : [];
}

function head(name: string, shown: string): string {
  return `[${name}] ${shown}`;
}

/**
 * A domain's words and how much it holds, then its categories: one line each, its name and shown name, then how much
 * it is used in a column (`[tax] Tax   14 intents, 3 more via an intent they serve, 2 notes`).
 */
function domainLines(all: Glossary, domain: GlossaryDomain, use: Usage | null): string[] {
  const listed = domain.categories.map((name) => {
    const category = all.categories.get(name);
    if (!category) return `[${name}] (not declared)`;
    return `${head(name, category.shown)}${category.builtin && !category.declaredAt ? " (built in)" : ""}`;
  });
  if (!listed.length) return [...said(domain.description), ...(use ? [`in all: ${use.domain(domain.name)}`] : []), "groups no category"];
  if (!use) return [...said(domain.description), listed.join(" · ")];
  const width = Math.max(...listed.map((one) => one.length));
  return [...said(domain.description), `in all: ${use.domain(domain.name)}`,
    ...listed.map((one, index) => `${one.padEnd(width)}   ${use.category(domain.categories[index]!)}`)];
}

/** A category in full: its words, the domains that list it, and how much it is used. */
function categoryLines(all: Glossary, category: GlossaryCategory, use: Usage | null): string[] {
  const description = category.declaredAt ? said(category.description) : [`built in, not declared in ${CATEGORIES_FILE}`];
  const domains = all.domainsOf(category.name).map((name) => head(name, all.domains.get(name)!.shown));
  return [...description, ...(all.files.domains ? [domains.length ? `in ${domains.join(" · ")}` : "in no domain"] : []),
    ...(use ? [use.category(category.name), ...(use.counts.category(category.name).listed ? [`Next: pal-cli decisions --category ${category.name}`] : [])] : [])];
}

/**
 * An entity's words, then each code symbol it is (`is path:line  Symbol`), or that it names none; then the intents
 * that involve it, stated or found in their marked code, by domain, and the command that lists them.
 */
function entityLines(entity: GlossaryEntity, use: Usage | null): string[] {
  const symbols = entity.symbols.map((one) => `is ${one.file}:${one.line}  ${one.symbol}`);
  const unresolved = entity.unresolved.map((ref) => `not resolved: ${asWritten(ref)} (E213)`);
  const used = use ? use.entity(entity.name) : null;
  return [...said(entity.description), ...(symbols.length || unresolved.length ? [...symbols, ...unresolved] : ["no code symbol"]),
    ...(used ? [used.line, ...(used.listed ? [`Next: pal-cli decisions --entity ${entity.name}`] : [])] : [])];
}

/** How much each entry is used, in words and as counts. */
interface Usage {
  readonly category: (name: string) => string;
  readonly domain: (name: string) => string;
  readonly entity: (name: string) => { line: string; listed: boolean };
  readonly counts: {
    category: (name: string) => { intents: string[]; through: string[]; notes: number; listed: boolean };
    domain: (name: string) => { intents: string[]; through: string[]; notes: number };
    entity: (name: string) => { stated: string[]; code: string[]; notes: number; domains: Record<string, number> };
  };
}

/** `14 intents, 3 more via an intent they serve, 2 notes`, or `not used yet`. */
function usedWords(own: number, through: number, notes: number): string {
  const parts = [own ? count(own, "intent") : "", through ? `${own ? `${through} more` : count(through, "intent")} via an intent they serve` : "", notes ? count(notes, "note") : ""].filter(Boolean);
  return parts.length ? parts.join(", ") : "not used yet";
}

function usageOf(mapping: Mapping): Usage {
  const filing: Filing = filingOf(mapping);
  const category = (name: string) => {
    const found = filing.byCategory(name);
    return { intents: found.own, through: found.through, notes: found.notes.length, listed: found.own.length + found.through.length > 0 };
  };
  const domain = (name: string) => {
    const found = filing.byDomain(name);
    return { intents: found.own, through: found.through, notes: found.notes.length };
  };
  const entity = (name: string) => {
    const found = filing.byEntity(name);
    // The domains of the intents that involve it, each counted once per intent, in glossary order.
    const domains: Record<string, number> = {};
    for (const domainName of mapping.glossary.domains.keys()) {
      const n = [...found.stated, ...found.code].filter((slug) => filing.intents.get(slug)?.domains.some(({ domain: one }) => one === domainName)).length;
      if (n) domains[domainName] = n;
    }
    return { stated: found.stated, code: found.code, notes: found.notes.length, domains };
  };
  return {
    category: (name) => { const one = category(name); return usedWords(one.intents.length, one.through.length, one.notes); },
    domain: (name) => { const one = domain(name); return usedWords(one.intents.length, one.through.length, one.notes); },
    entity: (name) => {
      const one = entity(name);
      const intents = one.stated.length + one.code.length;
      if (!intents && !one.notes) return { line: "not used yet", listed: false };
      const by = Object.entries(one.domains).map(([domainName, n]) => `${domainName} ${n}`).join(", ");
      const how = [one.stated.length ? `${one.stated.length} stated` : "", one.code.length ? `${one.code.length} from code` : ""].filter(Boolean).join(", ");
      const line = intents ? `in ${count(intents, "intent")} (${how})${by ? `: ${by}` : ""}${one.notes ? `; ${count(one.notes, "note")}` : ""}` : `in ${count(one.notes, "note")}, no intent`;
      return { line, listed: intents > 0 };
    },
    counts: { category, domain, entity },
  };
}

/** Each entry's row (its name, then its place in a column) and its lines two deeper. */
function rows(entries: readonly (readonly [label: string, at: GlossaryPlace | null, lines: readonly string[]])[]): string[] {
  const width = Math.max(...entries.map(([label]) => label.length));
  return entries.flatMap(([label, at, lines]) => [
    at ? `  ${label.padEnd(width)}   ${at.path}:${at.line}` : `  ${label}`,
    ...lines.map((line) => `    ${line}`),
  ]);
}

/** The glossary's own errors and warnings, counted, and where each is said with its fix. */
function problems(errors: number, warnings: number): string[] {
  if (!errors && !warnings) return [];
  const said = [errors ? count(errors, "error") : null, warnings ? count(warnings, "warning") : null].filter(Boolean).join(" and ");
  return ["", `The glossary files have ${said}; each is listed with its place and fix.`, "  Run: pal-cli status"];
}

/**
 * The JSON: each entry as the glossary holds it; with a glossary written, each also carries `usage`: the slugs of the
 * intents that write it (`intents`, an entity's `stated`), of those listed through what they serve (`through`) or by
 * their marked code (`code`), and how many notes write it.
 */
function json(all: Glossary, domains: readonly GlossaryDomain[], categories: readonly GlossaryCategory[], entities: readonly GlossaryEntity[], use: Usage | null): Record<string, unknown> {
  if (!use) return { files: all.files, domains, categories, entities };
  return {
    files: all.files,
    domains: domains.map((one) => ({ ...one, usage: use.counts.domain(one.name) })),
    categories: categories.map((one) => { const { listed, ...usage } = use.counts.category(one.name); void listed; return { ...one, usage }; }),
    entities: entities.map((one) => ({ ...one, usage: use.counts.entity(one.name) })),
  };
}
