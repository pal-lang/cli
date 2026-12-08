/**
 * The human's glance (`pal-cli decisions` with no target): every rule of the project, one line each, grouped by the
 * code file where it is marked, with the place to jump to. Facts only: the sentence, the marker's `file:line`,
 * whether every case has a proof test, proposed, a doubt, code changed since it was last checked. Inside a file, rules whose marked code refuses come first
 * (the language plugin's refusal sites), then the rest; each by line. No weight is inferred.
 */
import { REPRESENTATIVE } from "../cli/output.js";
import { endOf } from "../engine/draft.js";
import { sourceOf } from "../engine/ids.js";
import type { MappedIntent } from "../engine/intents.js";
import type { Mapping } from "../engine/mapping.js";
import { refusalsOf } from "../engine/refusals.js";
import { doubtsFor } from "./doubts.js";
import { WIDTH, words } from "../cli/render.js";
import { cutWords } from "../model/cut.js";
import { type EntityLink, type Filing, filingFields, type IntentFiling, type StoryLevel, storyFields } from "../engine/filing.js";

/** Lines of a file, 1-based and inclusive. */
export interface GlancePlace {
  path: string;
  line: number;
  endLine: number;
}

/** A case of a rule: written in PAL, or only tagged on a test by the agent. */
export interface GlanceCase {
  name: string;
  /** Its words in PAL; `null` for a case only a test's tag names. */
  text: string | null;
  /** Its lines in PAL; `null` when it is not written there. */
  pal: GlancePlace | null;
  /** Each proof test: the tag's line through the first line of the test it tags. */
  tests: { file: string; test: string; line: number; endLine: number }[];
}

/** A rule's open items, by who closes them: the human, the agent, or implementation work first. */
export interface GlanceOpen {
  human: number;
  agent: number;
  implement: number;
}

export interface GlanceRule {
  slug: string;
  text: string;
  /** The code file of its first marker, or its PAL file when no marker places it. */
  file: string;
  line: number | null;
  /** Marked places beyond the first. */
  more: number;
  /** Cases with a proof test over the cases it needs; `null` when it names none. */
  tests: string | null;
  standing: "agreed" | "proposed";
  doubt: boolean;
  /** Its marked code holds a refusal site. */
  refuses: boolean;
  /** How many rules name it as their reason (`^^`); such a rule needs no marker and no test of its own. */
  under?: number;
  /** Its code, or a helper it relies on, changed since it was last checked or agreed (review shows what). */
  changed?: boolean;
  /** The source of its file (the alias in pal.toml); `null` for a rule written at the project's root and marked nowhere. */
  source: string | null;
  /** Its block in PAL: the head line through its wording, `^^` and `??` lines. */
  pal: GlancePlace;
  /** The decisions it exists because of (its `^^` line), as written; empty when it names none. */
  reasons: string[];
  /** Every marked place: each marker's line through the end of what it governs, by file and line. */
  places: GlancePlace[];
  /** Its cases with their proof tests, written ones first in PAL's order. */
  cases: GlanceCase[];
  /** Its open items in the report, by who closes them. */
  open: GlanceOpen;
  /**
   * Where it is filed, present only when it is filed somewhere: the categories it writes, its entities (written, or
   * named by its marked code), the domains of its categories (its own or through what it serves), and the categories of
   * the intents it serves with the nearest one that writes each.
   */
  categories?: string[];
  entities?: EntityLink[];
  domains?: IntentFiling["domains"][number][];
  through?: IntentFiling["through"][number][];
  /**
   * Where it stands in the project's stories, present only when some intent serves another: story, feature or
   * decision (derived from the serves links and the place it is written), whether a story is it or above it, and the
   * stories above it, nearest first.
   */
  storyLevel?: StoryLevel;
  inStory?: boolean;
  stories?: readonly string[];
}

/** Cases with a proof test over the cases a rule needs, `1/2`; `null` when it names none and is not proven. */
export function testsOf(intent: MappedIntent): string | null {
  const total = Math.max(intent.intent.count?.min ?? 1, intent.intent.cases.length, intent.cases.length);
  return intent.intent.prove || intent.intent.cases.length ? `${intent.cases.filter((one) => one.tests.length > 0).length}/${total}` : null;
}

/** The order the glance and a file's view list intents in, said above the list. */
export const GLANCE_ORDER = "(in each file: first the intents whose marked code refuses something, with \"refuses\" on their row; then the rest; each group by line)";

/** Where an intent sorts in that order: its first marked file and line, and whether its marked code refuses. */
export function glanceKey(mapping: Mapping, slug: string): { file: string; refuses: boolean; line: number } {
  const intent = mapping.intents.intents.find((one) => one.slug === slug);
  const marked = (intent?.spans ?? []).filter(({ from }) => from === "marker").sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
  const refuses = marked.some(({ file, start, end }) => refusalsOf(mapping.catalog.get(file)?.scan).some(({ line }) => line >= start && line <= end));
  return { file: marked[0]?.file ?? intent?.file ?? "", refuses, line: marked[0]?.start ?? 0 };
}

/** Each rule's marked places after its first, `path:line` as its row prints the first (text only, not in JSON). */
const OTHER_PLACES = new WeakMap<GlanceRule, string[]>();

/** In the order the glance prints them: by file path, then refusing rules first, then by line. */
export function glanceRules(mapping: Mapping, rows: readonly { key: string; wording: string; standing: string }[],
  changed: ReadonlySet<string> = new Set(), open: ReadonlyMap<string, GlanceOpen> = new Map(), filing: Filing | null = null): GlanceRule[] {
  const parseOf = (path: string) => mapping.workspace.files.find((file) => file.path === path)?.parse;
  const sources = mapping.workspace.config?.sources ?? [];
  return rows.map((row): GlanceRule => {
    let others: string[] = [];
    const [, palFile, , slug] = JSON.parse(row.key) as [unknown, string, unknown, string];
    const text = (() => {
      try { return ((JSON.parse(row.wording) as { text?: string }).text ?? "").replace(/\s+/g, " ").trim(); } catch { return ""; }
    })();
    const intent = mapping.intents.intents.find((one) => one.slug === slug);
    const marked = (intent?.spans ?? []).filter(({ from }) => from === "marker")
      .sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
    const first = marked[0];
    others = [...new Set(marked.map(({ file, start }) => `${file}:${start}`))].slice(1);
    const refuses = marked.some(({ file, start, end }) =>
      refusalsOf(mapping.catalog.get(file)?.scan).some(({ line }) => line >= start && line <= end));
    const tests = intent ? testsOf(intent) : null;
    const file = first?.file ?? palFile;
    const parse = intent && parseOf(intent.file);
    const head = intent?.intent.pos.line ?? 1;
    // The marker's own line through the end of what it governs, as the Worklist's marker rows open it.
    const places = [...new Map((intent?.points ?? []).map(({ file: path, marker }) => {
      const end = marker.span ? marker.span.end.line - (marker.span.end.col === 1 ? 1 : 0) : marker.line;
      return [`${path}:${marker.line}`, { path, line: marker.line, endLine: Math.max(marker.line, end) }] as const;
    })).values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
    const cases = (intent?.cases ?? []).map(({ name, tests: tagged }): GlanceCase => {
      const written = intent!.intent.cases.find((one) => one.name === name);
      return {
        name, text: written?.text ?? null,
        pal: written && parse ? { path: intent!.file, line: written.pos.line, endLine: Math.max(written.pos.line, endOf(parse, written)) } : null,
        tests: tagged.map(({ file: path, test, line }) => {
          const scan = mapping.catalog.get(path)?.scan;
          const unit = scan?.testUnits.find(({ id }) => id === test) ?? scan?.testGroups?.find(({ id }) => id === test);
          return { file: path, test, line, endLine: Math.max(line, unit?.range.start.line ?? line) };
        }),
      };
    });
    const rule: GlanceRule = {
      slug, text, file, line: first?.start ?? null,
      more: new Set(marked.map(({ file, start }) => `${file}:${start}`)).size - (first ? 1 : 0),
      tests, standing: row.standing === "agreed" ? "agreed" : "proposed",
      doubt: doubtsFor(mapping, slug).length > 0, refuses,
      ...(intent?.under.length ? { under: intent.under.length } : {}),
      ...(changed.has(slug) ? { changed: true } : {}),
      source: (first ? sourceOf(mapping, file)?.alias : sources.find(({ pal }) => palFile.startsWith(`${pal}/`))?.alias) ?? null,
      pal: { path: intent?.file ?? palFile, line: head, endLine: intent && parse ? Math.max(head, endOf(parse, intent.intent)) : head },
      reasons: intent?.reasons ?? [], places, cases,
      open: open.get(slug) ?? { human: 0, agent: 0, implement: 0 },
      ...(filing ? filingFields(filing.intents.get(slug)) : {}),
      ...storyFields(mapping, slug),
    };
    OTHER_PLACES.set(rule, others);
    return rule;
  }).sort((a, b) => a.file.localeCompare(b.file) || Number(b.refuses) - Number(a.refuses) || (a.line ?? 0) - (b.line ?? 0) || a.slug.localeCompare(b.slug));
}

/** The proof state in the words every command uses (docs workflow/reading): tested, N of M cases tested, no proof case. */
export function proofState(tests: string | null): string {
  if (tests === null) return "no proof case";
  const [done, all] = tests.split("/").map(Number) as [number, number];
  return done === all ? "tested" : `${done} of ${all} cases tested`;
}

/**
 * Grouped by file, in the order glanceRules gives: the file once, then per rule its line, its name, its state, and on
 * the next line its words (cut to one line). A decision other rules name as their reason is listed by its PAL line.
 */
export function glanceLines(rules: readonly GlanceRule[], waiting: ReadonlyMap<string, string> = new Map(), match: readonly string[] = [],
  why: ReadonlyMap<string, readonly string[]> = new Map()): string[] {
  // A rule marked in several files is source-wide: listed under the PAL file that writes it, not its first code file.
  const filesOf = (rule: GlanceRule) => new Set(rule.places.map(({ path }) => path)).size;
  const wide = (rule: GlanceRule) => filesOf(rule) > 1;
  const groupOf = (rule: GlanceRule) => (wide(rule) ? rule.pal.path : rule.file);
  const byFile = new Map<string, GlanceRule[]>();
  for (const rule of rules) byFile.set(groupOf(rule), [...(byFile.get(groupOf(rule)) ?? []), rule]);
  const parent = (rule: GlanceRule) => rule.line === null && !!rule.under;
  // Each row names its place whole, so it is copied as it is: the code line, or the PAL line when no marker places it
  // (or when the rule is source-wide).
  const place = (rule: GlanceRule) => (wide(rule) || rule.line === null ? `${rule.pal.path}:${rule.pal.line}` : `${rule.file}:${rule.line}`);
  const marksOf = (rule: GlanceRule) => {
    // A decision other rules exist because of is held by them: no test of its own is missing.
    const tested = rule.tests === null && rule.under ? null : proofState(rule.tests);
    const under = rule.under ? [`served by ${rule.under} ${rule.under === 1 ? "intent" : "intents"}`] : [];
    // Its other places are named on a line of their own under its words (also marked at ...).
    const more = wide(rule) ? [`marked in ${filesOf(rule)} files`] : [];
    const standing = rule.standing === "proposed" ? [waiting.get(rule.slug) ?? "proposed"] : [];
    // The order the list states, seen on the row: an intent whose marked code refuses says so.
    return [...(rule.refuses && !wide(rule) ? ["refuses"] : []), ...(rule.line === null && !parent(rule) ? ["not marked"] : []), ...(tested ? [tested] : []), ...under, ...more,
      ...standing, ...(rule.doubt ? ["doubt"] : []), ...(rule.changed ? ["code changed"] : [])].join(", ");
  };
  const out: string[] = [];
  // The code files first, in path order; then the PAL files' blocks under their own heading lines: the source-wide
  // intents, then the intents others serve (so no PAL file sits between two code files).
  const rank = (group: GlanceRule[]) => (group.every(parent) ? 2 : group.every(wide) ? 1 : 0);
  const ordered = [...byFile].sort(([, a], [, b]) => rank(a) - rank(b));
  for (const [file, group] of ordered) {
    // The place column as wide as this file's own rows need.
    const width = Math.max(0, ...group.map((rule) => place(rule).length));
    const parents = group.every(parent);
    const sourceWide = group.every(wide);
    out.push(`${file}  ${parents ? `${group.length} ${group.length === 1 ? "intent" : "intents"} served by others, no marker needed`
      : sourceWide ? `${group.length} source-wide ${group.length === 1 ? "intent" : "intents"} (${group.length === 1 ? "it applies" : "they apply"} in every file of the source)`
      : `${group.length} ${group.length === 1 ? "intent" : "intents"}`}`);
    for (const rule of group) {
      // The state stays whole on one line: past the width it goes under the slug, never split.
      // Its own slots after its slug, as its PAL writes them (decisions --category and its kin list by them).
      const slots = glanceSlots(rule);
      const named = `[${rule.slug}]${slots ? ` ${slots}` : ""}`;
      const row = `  ${place(rule).padEnd(width)}  ${named}  ${marksOf(rule)}`.trimEnd();
      if (row.length <= WIDTH - 2 || !marksOf(rule)) out.push(row);
      else out.push(`  ${place(rule).padEnd(width)}  ${named}`, `${" ".repeat(width + 4)}${marksOf(rule)}`);
      // Listed by a filter through what it serves or by its marked code: why, one line each.
      for (const line of why.get(rule.slug) ?? []) out.push(`${" ".repeat(4)}${line}`);
      // One line of words at most, under the slug: a longer sentence is cut at a word, `…` before the closing quote.
      // The section indents its lines two more (the Rules heading).
      const indent = 4;
      // --match: a matching word the cut would hide is shown, so the sentence is printed whole (it wraps).
      const cut = rule.text ? cutWords(rule.text, WIDTH - indent - 2 - 2) : "";
      const stem = (word: string) => { const part = word.replace(/(?:ations?|ions?|ing|ed|es|e|s)$/, ""); return part.length >= 4 ? part : word; };
      void stem;
      // --match: every hit's words whole, so the words that matched are seen (nothing is cut).
      if (rule.text) out.push(`${" ".repeat(indent)}${words(match.length ? rule.text : cut)}`);
      // Its other marked places, each whole (the first is the row's own).
      const others = wide(rule) ? [] : OTHER_PLACES.get(rule) ?? [];
      if (others.length) out.push(`${" ".repeat(indent)}also marked at ${others.join(", ")}`);
    }
  }
  return out;
}

/** A rule's own slots as its PAL writes them (stated entities only), `""` for none. */
export function glanceSlots(rule: Pick<GlanceRule, "categories" | "entities">): string {
  const entities = (rule.entities ?? []).filter(({ how }) => how === "stated").map(({ name }) => name);
  const categories = rule.categories ?? [];
  return [categories.length ? `{categories: ${categories.join(", ")}}` : "", entities.length ? `{entities: ${entities.join(", ")}}` : ""].filter(Boolean).join(" ");
}

/**
 * The counts of the line above the list: the files the intents are in; those whose words are not agreed (`proposed`),
 * those whose words are agreed and only a case waits (`casesOnly`), the rest agreed; those with no proof case, with a
 * doubt beside them, with code changed since agreed; and those marked nowhere that nothing serves (`unmarked`, a
 * decisions row's "not marked"). `survey --view health` prints the same counts.
 */
export function glanceCounts(rules: readonly GlanceRule[], waiting: ReadonlyMap<string, string> = new Map()) {
  const files = new Set(rules.map(({ file }) => file)).size;
  // A rule whose words are agreed and only a case waits is said at that level (docs workflow/reading).
  const casesOnly = rules.filter(({ slug, standing }) => standing === "proposed" && /not agreed yet$/.test(waiting.get(slug) ?? "")).length;
  const proposed = rules.filter(({ standing }) => standing === "proposed").length - casesOnly;
  const untested = rules.filter(({ tests, under }) => tests === null && !under).length;
  const doubts = rules.filter(({ doubt }) => doubt).length;
  const changed = rules.filter((rule) => rule.changed).length;
  const unmarked = rules.filter((rule) => rule.line === null && !rule.under).length;
  return { intents: rules.length, files, casesOnly, proposed, agreed: rules.length - proposed - casesOnly, untested, doubts, changed, unmarked };
}

/**
 * One line of counts above the list. `levels`: what the intents are, as the storyboard counts them (given when the
 * project has a serves link), so the two totals can be read against each other.
 */
export function glanceSummary(rules: readonly GlanceRule[], waiting: ReadonlyMap<string, string> = new Map(), doubtNotes?: number,
  levels?: { stories: number; features: number; decisions: number }): string {
  const { files, casesOnly, proposed, untested, doubts, changed } = glanceCounts(rules, waiting);
  const kinds = levels ? ` (${[[levels.stories, "story", "stories"], [levels.features, "feature", "features"], [levels.decisions, "decision", "decisions"]].map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(", ")})` : "";
  return `${rules.length} ${rules.length === 1 ? "intent" : "intents"} in ${files} ${files === 1 ? "file" : "files"}${kinds}: ${proposed} proposed, ${casesOnly ? `${casesOnly} with a case not agreed yet, ` : ""}${untested} with no proof case${untested ? ` ${REPRESENTATIVE}` : ""}, ${doubts} with a doubt beside ${doubts === 1 ? "it" : "them"}${doubtNotes ? ` (${doubtNotes} doubt ${doubtNotes === 1 ? "note" : "notes"} in all)` : ""}${changed ? `, ${changed} with code changed since it was agreed` : ""}\n${GLANCE_ORDER}`;
}
