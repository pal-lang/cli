import { codeFile, repoFile } from "../engine/ids.js";
import { shellWord } from "./reporting.js";
import { noteWords } from "./render.js";
import type { Mapping } from "../engine/mapping.js";
import { type LocatedNote, type NoteMatch, searchNotes } from "../engine/notes.js";
import { doubtRules } from "../workflows/doubts.js";
import { resolveTarget } from "../engine/targets.js";
import { editDistance } from "../engine/intents.js";
import { alarmOf, noteCategories, noteSlots, noteTag } from "../language/notes.js";
import { askFlags, askProblem, asks, askWords, type FilingAsk, noteFiledBy } from "../engine/filing.js";
import { type CommandOptions, loadMapping, targetText } from "./load.js";
import { type CommandResult, count, stopped } from "./output.js";

export interface NoteOptions {
  scope?: string;
  /** `--category`, repeatable: an alarm category, a declared one, or `note` (no alarm category). */
  category?: string | readonly string[];
  /** `--domain`, repeatable: the notes that write a category the domain lists. */
  domain?: readonly string[];
  /** `--entity`, repeatable: the notes that write the entity. */
  entity?: readonly string[];
  offset?: number;
  limit?: number;
  /** Every note, unfiltered and paged, in the item shape (the language server's `pal/notes`); no flag gives it. */
  every?: boolean;
}

export async function note(query: string | readonly string[] | undefined, options: CommandOptions & NoteOptions): Promise<CommandResult> {
  const written = typeof query === "string" ? [query] : query ?? [];
  const normalized = written.map(noteTag);
  const tags = [...new Set(normalized.filter((tag) => tag !== null))];
  if (normalized.includes(null)) return stopped("note", ["Give tags of up to 48 letters, digits, hyphens or underscores each."]);
  const { scope, offset = 0, limit = 20 } = options;
  // Several values of one flag: any of them; different flags: all of them. A note is listed by what it writes only.
  const ask: FilingAsk = { categories: options.category === undefined ? [] : typeof options.category === "string" ? [options.category] : [...options.category],
    domains: [...options.domain ?? []], entities: [...options.entity ?? []] };
  const asked = asks(ask);
  // One category alone, as before the other flags: its JSON field and its words stay.
  const category = ask.categories.length === 1 ? ask.categories[0] : undefined;
  const every = options.every === true;
  // The command for one tag, with the scope given.
  const commandFor = (tag: string) => `pal-cli note ${shellWord(tag)}${scope !== undefined ? ` --scope ${shellWord(scope)}` : ""}`;
  if (!tags.length && !asked && scope === undefined && !every) {
    // No tag given: the tags the code's notes carry, counted, each with the command that lists its notes.
    const loaded = await loadMapping(options);
    if ("errors" in loaded) return stopped("note", [], loaded.errors);
    const found = searchNotes(loaded.mapping, [], undefined, () => true);
    const counts = tagCounts(found);
    // Where the notes are written: the code, and PAL files when one is written there.
    const where = found.some((item) => item.on !== undefined) ? "the code and PAL files" : "the code";
    return stopped("note", [counts.length ? `Give a tag, or --category. The tags in ${where}:\n${counts.map(([tag, n]) => `  ${tag} (${n}): ${commandFor(tag)}`).join("\n")}`
      : "No note is written yet. How to write one: pal-cli docs writing/note"]);
  }
  if (!Number.isSafeInteger(offset) || offset < 0) return stopped("note", ["--offset: expected a nonnegative whole number."]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return stopped("note", ["--limit: expected a whole number from 1 to 100."]);
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("note", [], loaded.errors);

  const { mapping } = loaded;
  // A name the project does not hold: said with the nearest (`note` is the notes with no alarm category).
  const problem = asked ? askProblem(mapping.glossary, ask, ["note"]) : null;
  if (problem) return stopped("note", [problem]);
  const keep = asked ? (one: Parameters<typeof noteFiledBy>[0]) => noteFiledBy(one, ask, mapping.glossary) : undefined;
  const target = scope === undefined ? null : resolveTarget(mapping, targetText(scope, options));
  if (target && ("problem" in target || target.kind !== "path")) {
    return stopped("note", [`Scope ${scope}: ${"problem" in target ? target.problem : "give a real-code file, directory or source alias."}`]);
  }
  const alias = scope === undefined ? undefined : /^@([^/]+)\/?$/.exec(scope)?.[1];
  // A note in a PAL file is tested by the code its file covers; the workspace map covers none (`path` ""): no scope holds it.
  const inScope = ({ path, source }: { path: string; source: string }) => alias ? source === alias :
    target === null || (path !== "" && (path === target.path || (target.dir && (target.path === "." || path.startsWith(`${target.path}/`)))));
  const where = scope === undefined ? "the whole workspace" : scope;
  // A scope with no tag: every tag its notes carry, counted, with the command for each.
  if (!tags.length && !asked && !every) {
    const counts = tagCounts(searchNotes(mapping, [], undefined, inScope));
    const fields = { query: null, scope, notes: [], total: 0, offset, limit, next_offset: null, tags: Object.fromEntries(counts) };
    const inside = searchNotes(mapping, [], undefined, inScope);
    // A few notes: the notes themselves, under each tag's count; more, the counts and the command for each.
    const few = inside.length <= 10;
    const spansHere = mapping.intents.intents.flatMap(({ slug, spans: all }) => all.filter(({ from }) => from === "marker").map((one) => ({ slug, ...one })));
    const ruleHere = (file: string, line: number) => spansHere.filter((one) => one.file === repoFile(mapping, file) && one.start <= line && line <= one.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.slug ?? null;
    const noteRow = (item: LocatedNote) => {
      const [at, tagged] = /^(\S+) (.*)$/.exec(noteLocation(item))!.slice(1) as [string, string];
      const rule = ruleHere(item.file, item.line);
      return `    ${tagged} ${noteWords(item.text)} at ${at}${item.on !== undefined ? pinWords(item.on) : rule ? ` in [${rule}]` : ""}`;
    };
    const rows = [`note: every tag in ${where} · ${count(inside.length, "note")}`, "",
      ...(counts.length ? [few ? "Notes in this scope, by tag (a note with two tags is under each)" : "Tags in this scope",
        ...counts.flatMap(([tag, n]) => [`  ${tag} (${n})`, ...(few ? inside.filter((item) => item.tags.includes(tag)).map(noteRow) : []),
          // With the notes printed, one tag's own list is a step only when several tags are listed.
          ...(!few ? [`    List: ${commandFor(tag)}`] : counts.length > 1 ? [`    List (this tag's notes alone): ${commandFor(tag)}`] : [])])]
        : [`  No note in ${where}. How to write one: pal-cli docs writing/note`])];
    // The next step, as every note output ends: the first note's place, and its intent when it lies in one.
    const firstNote = inside[0];
    const firstIntent = inside.map((item) => ruleHere(item.file, item.line)).find(Boolean);
    if (firstNote) {
      const first = firstStep(mapping, firstNote);
      rows.push("", "Next step", first.line, ...(firstIntent && firstIntent !== first.slug ? [`  See (a note's intent): pal-cli decisions ${shellWord(`!${firstIntent}`)}`] : []));
    }
    return { command: "note", base: null, fields, errors: [], warnings: [], text: rows.join("\n") + "\n", stderr: [], exitCode: 0 };
  }
  const all = searchNotes(mapping, tags, undefined, inScope, keep);
  const notes = withRules(mapping, all.slice(offset, offset + limit));
  const next_offset = offset + notes.length < all.length ? offset + notes.length : null;
  const fields = { query: tags.length > 1 ? tags : tags[0] ?? null, scope: scope ?? ".",
    ...(category === undefined ? {} : { category }),
    // Anything beyond one category: what was asked, whole.
    ...(asked && (ask.categories.length > 1 || ask.domains.length || ask.entities.length) ? { filter: ask } : {}),
    notes, total: all.length, offset, limit, next_offset };
  const filterWords = askWords(ask);
  const label = !asked ? "" : ` · ${filterWords}`;
  // The rule whose marked lines hold a note: the row names it.
  const spans = mapping.intents.intents.flatMap(({ slug, spans: all }) => all.filter(({ from }) => from === "marker").map((one) => ({ slug, ...one })));
  const ruleAt = (file: string, line: number) => {
    const path = repoFile(mapping, file);
    return spans.filter((one) => one.file === path && one.start <= line && line <= one.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.slug ?? null;
  };
  // A person's note: its tags, their words in ‘…’, then where it is (cli/render.ts), and the rule it lies in.
  // A doubt names the intent it sits beside, as the JSON's `rule` does (text equals JSON): `in [x]` when its marked
  // lines hold the note, `beside [x]` when the note sits next to them; any other note, the intent whose lines hold it.
  const intentOf = (item: (typeof notes)[number]) => {
    const inside = ruleAt(item.file, item.line);
    // A note written in a PAL file: the intent whose block holds it, by its level, or none.
    if (item.on !== undefined) return pinWords(item.on);
    const beside = "rule" in item ? item.rule?.slug ?? null : undefined;
    if (beside === undefined) return inside ? ` in [${inside}]` : "";
    return beside === null ? "" : beside === inside ? ` in [${beside}]` : ` beside [${beside}]`;
  };
  const said = (item: (typeof notes)[number], matched = "") => {
    const [at, tagged] = /^(\S+) (.*)$/.exec(noteLocation(item))!.slice(1) as [string, string];
    return `  ${tagged}${matched} ${noteWords(item.text)} at ${at}${intentOf(item)}`;
  };
  // A category alone names the category, not "every tag"; the same heading form as a tag's list.
  const named = tags.length ? tags.join(", ") : asked ? filterWords : "every note";
  // Which page: "notes 21 to 40 of 43"; all of them at once: "3 notes".
  const page = !all.length ? "0 notes" : notes.length === all.length ? count(all.length, "note") : `notes ${offset + 1} to ${offset + notes.length} of ${all.length}`;
  const rows = [`note: ${named} in ${where}${tags.length ? label : ""} · ${page}`];
  // A tag whose notes are also filed under a category (a doubt filed as a security matter): the count says so, as
  // status counts it apart.
  const filed = tags.length ? all.filter((item) => item.match === "exact" && alarmOf(noteCategories(item)) !== null) : [];
  const filedLine = !filed.length ? null : (`  ${count(all.filter((item) => item.match === "exact").length, "note")} tagged ${tags.map((tag) => `[${tag}]`).join(" or ")} (${filed.length === 1 ? "1 of them a" : `${filed.length} of them`} ${[...new Set(filed.map((item) => alarmOf(noteCategories(item))))].join(" or ")} ${filed.length === 1 ? "note" : "notes"}, which status counts apart)`);
  if (!tags.length && notes.length) rows.push("", asked ? `Notes ${ask.entities.length && !ask.categories.length && !ask.domains.length ? "with" : "in"} ${filterWords}` : "Notes", ...notes.map((item) => said(item)));
  for (const match of ["exact", "close"] as const) {
    const group = notes.filter((item) => item.match === match);
    if (!group.length) continue;
    // Each heading says what put a note under it: its tag exactly, or another form of the tag's last word.
    const asked = tags.map((tag) => `[${tag}]`).join(" or ");
    rows.push("", match === "exact" ? `Notes tagged ${asked}${filedLine ? `\n${filedLine}` : ""}` : `Notes with a close tag (another form of its last word, such as ${closeExample(tags[0] ?? "")}, or one letter off; each names its tag)`);
    // The tag a note matched is named only when it is not the one asked for.
    for (const item of group) rows.push(said(item, item.matched_query && item.matched_query !== item.matched_tag ? ` (${item.matched_tag} matches ${item.matched_query})` : ""));
  }
  // Nothing in a category: the categories in use, each with the command that lists its notes.
  if (!all.length && asked && !tags.length) {
    // `note`, then the project's categories in glossary order (the built-in alarm categories last unless declared).
    const used = ["note", ...mapping.glossary.categories.keys()].map((one) => [one, searchNotes(mapping, [], undefined, inScope, (item) => noteFiledBy(item, { categories: [one], domains: [], entities: [] }, mapping.glossary)).length] as const)
      .filter(([one, n]) => n && !ask.categories.includes(one));
    rows.push("", `  No note in ${filterWords}${scope === undefined ? "" : ` in ${where}`}.${used.length ? ` In use: ${used.map(([one, n]) => `--category ${one} (${n}${one === "note" ? ", the notes with no category written" : ""})`).join(", ")}` : ""}`,
      ...used.map(([one]) => `  List: pal-cli note --category ${one}${scope !== undefined ? ` --scope ${shellWord(scope)}` : ""}`));
  }
  // The next step for what the rows list: a note's place, its rule, the next page.
  const first = notes[0];
  const firstRule = notes.map((item) => ("rule" in item ? item.rule?.slug : null) ?? ruleAt(item.file, item.line)).find(Boolean);
  if (first) {
    const opened = firstStep(mapping, first);
    const flags = asked ? askFlags(ask).split(" ") : [];
    const again = next_offset === null ? null : ["pal-cli", "note", ...tags.map(shellWord), ...flags, ...(scope !== undefined ? ["--scope", shellWord(scope)] : []),
      ...(options.limit !== undefined ? ["--limit", String(limit)] : []), "--offset", String(next_offset)].join(" ");
    rows.push("", "Next step", opened.line,
      ...(firstRule && firstRule !== opened.slug ? [`  See (a note's intent): pal-cli decisions ${shellWord(`!${firstRule}`)}`] : []),
      ...(again ? [`  Next (page): ${again}`] : []),
      // Every one at once, when they fit one page (at most 100).
      ...(all.length > notes.length && all.length <= 100 ? [`  List (all ${all.length} at once): ${["pal-cli", "note", ...tags.map(shellWord), ...flags, ...(scope !== undefined ? ["--scope", shellWord(scope)] : []), "--limit", String(all.length)].join(" ")}`]
        : all.length > 100 && next_offset !== null ? ["  (at most 100 notes a page: the next page follows with --offset)"] : []));
  }
  // Nothing found for a tag: name the tags the notes in this scope do use, so a wrong guess is seen as one.
  if (!all.length && tags.length) {
    const used = tagCounts(searchNotes(mapping, [], undefined, inScope));
    // A tag one or two letters off one in use: named, so the typo is seen as one.
    const close = used.map(([tag]) => tag).find((tag) => tags.some((asked) => editDistance(asked, tag) <= 2));
    rows.push("", `  No ${tags.map((tag) => `[${tag}]`).join(" or ")} note in ${where}.${close ? ` Did you mean [${close}]?` : ""}`);
    if (used.length) rows.push(`  Tags in use here: ${used.map(([tag, n]) => `${tag} (${n})`).join(", ")}`, ...used.map(([tag]) => `  List: ${commandFor(tag)}`));
    else rows.push(`  No note in ${where} at all. How to write one: pal-cli docs writing/note`);
  }
  return { command: "note", base: null, fields, errors: [], warnings: [], text: rows.join("\n") + "\n", stderr: [], exitCode: 0 };
}

/**
 * Where a note written in a PAL file is pinned, after its place: ` on the story [x]`, ` on the feature [x]`,
 * ` on the decision [x]`, or ` (in a PAL file, on no intent)`.
 */
function pinWords(on: NonNullable<LocatedNote["on"]> | null): string {
  return on === null ? " (in a PAL file, on no intent)" : ` on the ${on.level} [${on.slug}]`;
}

/**
 * The first line of the next step for the first note listed: a note in code, its place; a note written in a PAL file
 * on a story or a feature, the storyboard for it; on a decision, the decision; on no intent, its place. `slug`: the
 * intent the line names, so the line after it does not name it again.
 */
function firstStep(mapping: Mapping, first: LocatedNote): { line: string; slug: string | null } {
  const on = first.on;
  if (on) return on.level === "decision"
    ? { line: `  See (the first note's decision): pal-cli decisions ${shellWord(`!${on.slug}`)}`, slug: on.slug }
    : { line: `  See (the first note's ${on.level}): pal-cli survey --view storyboard ${shellWord(`!${on.slug}`)}`, slug: on.slug };
  return { line: `  Open (the first note's place): pal-cli context ${repoFile(mapping, first.file)}:${first.line}`, slug: null };
}

/** Each tag of these notes with how many carry it, most first. */
function tagCounts(notes: readonly { tags: readonly string[] }[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const found of notes) for (const tag of found.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * A doubt names the rule it sits beside (`rule`: its slug and words), as approve and decisions show it with that rule;
 * `null` when it sits beside none. Other notes carry no `rule`.
 */
function withRules(mapping: Mapping, notes: readonly NoteMatch[]): (NoteMatch & { rule?: { slug: string; text: string } | null })[] {
  const paths = new Map<string, string>();
  const owners = new Map<string, Map<number, string | undefined>>();
  return notes.map((item) => {
    // A note written in a PAL file names its intent in `on`.
    if (!item.tags.includes("doubt") || item.on !== undefined) return item;
    if (!paths.size) for (const path of mapping.catalog.keys()) paths.set(codeFile(mapping, path), path);
    const path = paths.get(item.file);
    if (path !== undefined && !owners.has(path)) owners.set(path, doubtRules(mapping, path));
    const slug = path === undefined ? undefined : owners.get(path)!.get(item.line);
    const intent = slug === undefined ? undefined : mapping.intents.intents.find((one) => one.slug === slug);
    const { matched_tag, matched_query, match, ...located } = item;
    // `rule` sits with the note's own fields, before what the search matched.
    return { ...located, rule: intent ? { slug: intent.slug, text: intent.intent.text } : null,
      ...(matched_tag !== undefined ? { matched_tag } : {}), ...(matched_query !== undefined ? { matched_query } : {}), ...(match !== undefined ? { match } : {}) };
  });
}

export function noteLocation(item: Pick<LocatedNote, "file" | "line" | "tags" | "category"> & Partial<Pick<LocatedNote, "categories" | "entities">>): string {
  // Its slots as the source writes them: `{categories: security, sign_in} {entities: Invoice}`.
  const slots = noteSlots(item);
  const category = slots ? ` ${slots}` : "";
  // `path:line`: a note's column is in the JSON (docs workflow/reading: one form for a place).
  return `${item.file}:${item.line} [${item.tags.join(", ")}]${category}`;
}

/** A close form of a tag, for the heading: `missing-tests` for `missing-test`, `doubts` for `doubt`. */
function closeExample(tag: string): string {
  return `[${/s$/.test(tag) ? tag.slice(0, -1) : `${tag}s`}]`;
}
