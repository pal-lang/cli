/**
 * `pal-cli survey --view <name> [target] [--format text|mermaid|html] [--out <file>]`: one view of facts PAL already
 * holds, as text (the default), a Mermaid flowchart, one self-contained HTML page (the view and every level below it,
 * to walk offline), or with `--json` its model (`pal-view/1`). A view writes nothing in the project: no PAL file, no
 * record, no baseline, and a file only where `--out` names one. Like context it keeps PAL's cache under `.pal/`
 * current, and its review state is the one `decisions` computes, on the same mapping.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { searchNotes } from "../engine/notes.js";
import { hasAlarm } from "../language/notes.js";
import type { SurveyPart } from "../engine/survey.js";
import { type DecisionChange, waitingParts } from "../workflows/agreement.js";
import { readProjectRecord } from "../workflows/project-record.js";
import type { GlanceRule } from "../workflows/decisions-glance.js";
import { accessView } from "../views/access.js";
import { codebaseLevels, codebaseView } from "../views/codebase.js";
import { coverageView } from "../views/coverage.js";
import { busiestRoutes, entryCount, FLOW_DEPTH, firstRoute, flowView, MAX_FLOW_DEPTH, workspaceEntries } from "../views/flow.js";
import { entriesUnder, entryWord, exactEntries, oneEntryProblem, routeWord, type RouteWord } from "../views/routes.js";
import { shell } from "../views/facts.js";
import { impactView } from "../views/impact.js";
import { journeyView } from "../views/journey.js";
import { RENDER_DEPTH } from "../engine/templates.js";
import type { ReviewFacts, ReviewItem, ReviewRoot } from "../views/facts.js";
import { intentsLevels, intentsView } from "../views/intents.js";
import { storyboardLevels, storyboardView } from "../views/storyboard.js";
import { healthFacts, healthView } from "../views/health.js";
import { PAGE_CAP, pageSize, viewHtml } from "../views/html.js";
import { viewMermaid } from "../views/mermaid.js";
import { VIEWS, viewJson, viewsFor, type View, type ViewName } from "../views/model.js";
import { viewText } from "../views/text.js";
import { type CommandOptions, loadMapping, targetText, useWorkspaceWords } from "./load.js";
import { loadWorkspace } from "../engine/workspace.js";
import type { Mapping } from "../engine/mapping.js";
import { type CommandResult, stopped } from "./output.js";
import { askProblem, type FilingAsk } from "../engine/filing.js";
import { layout, storyboardWorkspace, verbatim, webWorkspace } from "./render.js";

export const FORMATS = ["text", "mermaid", "html"] as const;

export interface ViewOptions {
  /** `--view` with no name (`true`): the list of views. */
  view: string | true;
  format?: string;
  part?: SurveyPart["role"];
  /** `--out <file>`: write the view there (the bytes stdout would print) and say so in one sentence. */
  out?: string;
  /** `--json` was given: the model is printed, so no page is made. */
  json?: boolean;
  /** `--depth`, the flow view's (how many levels of calls it lists) and the journey view's (how deep a link is followed). */
  depth?: number;
  /** `--tests`, the impact view's: test callers in its caller tree. */
  tests?: boolean;
  /** `--category`, `--domain`, `--entity`, the intents and storyboard views': the intents (or stories) filed so. */
  ask?: FilingAsk;
}

const DOCS = "  More (what each shows): pal-cli docs views";

/** What each view takes after its name, in its own words (an error names it). */
const TARGET_WORDS: Record<ViewName, string> = {
  codebase: "a source, a folder, a file, path::name, or a route (/x or 'GET /x': its handler)", intents: "a path or '!slug'",
  flow: "a route (/x or 'GET /x'), an entry's line as path:line, or a routine as path::name",
  journey: "a route (/x or 'GET /x') or an entry's line as path:line",
  access: "a folder, a file, or a route path (/x, 'GET /x', or /admin for every path under it)", impact: "a symbol as path::name or path:line, a route (/x or 'GET /x': its handler), or changed",
  coverage: "a folder, a file, or a route path (the file declaring the entries at or under it)",
  storyboard: "'!slug' (one story, feature or decision) or none (every story)",
  health: "a folder, a file or '!slug' (the counts of that scope; the code files mapped are the whole workspace's)",
};

/** The views that start somewhere and print what to give them when no target is given (flow, impact). */
const NEEDS_TARGET: ReadonlySet<ViewName> = new Set(["flow", "journey", "impact"]);

/** The review state of a view that reads none (coverage): nothing open, nothing waiting. */
const EMPTY_REVIEW: ReviewFacts = { rules: [], items: [], roots: [], waiting: new Map(), doubtNotes: 0, evidence: () => [] };

/** A flow, a journey or an impact with no target: what it takes, and a command that runs one on this workspace. */
function guide(name: "flow" | "impact" | "journey", mapping: Parameters<typeof firstRoute>[0]): CommandResult {
  if (name === "journey") {
    const route = firstRoute(mapping);
    const lines = ["VIEW    journey: how a journey goes from one entry to the next; it starts at a route (/x or 'GET /x') or an entry's line (path:line).",
      `        This workspace has ${entryCount(mapping)} entries.`, "", "Next step",
      ...(route ? [`  See (where ${route.label} leads, for example): pal-cli survey --view journey ${shell(route.label.startsWith("/") || /^[A-Z]+ \//.test(route.label) ? route.label : route.place)}`] : []),
      "  List (every entry, with its place): pal-cli survey --section entry-points"];
    const steps = lines.filter((line) => line.includes(": pal-cli ")).map((line) => line.slice(line.indexOf(": pal-cli ") + 2));
    return { command: "survey", base: null, fields: { view: null, next: steps }, errors: [], warnings: [], text: ["survey: --view journey", "", ...lines, ""].join("\n"), stderr: [], exitCode: 0 };
  }
  const route = name === "flow" ? firstRoute(mapping) : null;
  // The routes with the most intents in reach first: where a flow says the most.
  const busy = name === "flow" ? busiestRoutes(mapping, 4) : [];
  const lines = name === "flow"
    ? [`VIEW    flow: how one request travels; it starts at a route (/x or 'GET /x'), an entry's line (path:line) or a routine (path::name).`, `        This workspace has ${entryCount(mapping)} entries.`, "", "Next step",
      ...(busy.length ? busy.map((one) => `  See (how ${one.label} travels, ${one.intents} ${one.intents === 1 ? "intent" : "intents"} in reach): ${one.command}`)
        : route ? [`  See (how ${route.label} travels, for example): pal-cli survey --view flow ${route.place}`] : []), "  List (every entry, with its place): pal-cli survey --section entry-points"]
    : ["VIEW    impact: what a symbol (path::name or path:line) or your change (changed) reaches.", "", "Next step", "  See (what differs from the PAL record reaches): pal-cli survey --view impact changed"];
  const steps = lines.filter((line) => line.includes(": pal-cli ")).map((line) => line.slice(line.indexOf(": pal-cli ") + 2));
  return { command: "survey", base: null, fields: { view: null, next: steps }, errors: [], warnings: [], text: [`survey: --view ${name}`, "", ...lines, ""].join("\n"), stderr: [], exitCode: 0 };
}

/**
 * The views, one row each with its whole command: `survey --view` with no name. A workspace with no source that serves
 * HTTP and no template engine on is shown no journey, and the flow of a call (`viewsFor`).
 */
export function viewsBlock(): string[] {
  const shown = viewsFor(webWorkspace(), storyboardWorkspace());
  const width = Math.max(...shown.map((one) => one.name.length));
  return [`VIEWS  ${shown.length}  (pictures of the facts PAL holds, as text, a Mermaid diagram or one HTML page)`,
    ...shown.flatMap((one) => [`  ${one.name.padEnd(width)}  ${one.question}`, `    See: ${one.command}`])];
}

export async function surveyView(target: readonly string[] | undefined, options: CommandOptions & ViewOptions): Promise<CommandResult> {
  if (options.view === true) {
    // The workspace's sources and plugins only (no mapping): whether its views include the web's.
    try {
      const workspace = (options as { loaded?: Mapping }).loaded?.workspace ?? await loadWorkspace(options.root, options);
      if (workspace.config) useWorkspaceWords(workspace, options.root);
    } catch { /* the list as for any workspace */ }
    const text = ["survey: --view", "", ...viewsBlock(), "", "Next step", DOCS, ""].join("\n");
    // `takes` and `needsTarget` say what a view's target is, for a reader that asks for one (the editor's Open View).
    const views = viewsFor(webWorkspace(), storyboardWorkspace()).map(({ name, question, command, page }) => ({ name, question, command, takes: TARGET_WORDS[name], needsTarget: NEEDS_TARGET.has(name), ...(page === false ? { page } : {}) }));
    return { command: "survey", base: null, fields: { views }, errors: [], warnings: [], text, stderr: [], exitCode: 0 };
  }
  const name = options.view;
  if (!VIEWS.some((one) => one.name === name)) return stopped("survey", [`no view named '${name}'. The views: ${VIEWS.map((one) => one.name).join(", ")}.\n${DOCS}`]);
  const format = options.format ?? "text";
  if (!(FORMATS as readonly string[]).includes(format)) return stopped("survey", [`--format: one of ${FORMATS.join(", ")}.`]);
  if ((target ?? []).length > 1) return stopped("survey", [`--view ${name} takes one target: ${TARGET_WORDS[name as ViewName]}.`]);
  if (options.part && name !== "codebase") return stopped("survey", [`--part: the codebase view's parts; the ${name} view takes ${TARGET_WORDS[name as ViewName]}.`]);
  if (options.depth !== undefined && (!Number.isInteger(options.depth) || options.depth < 1 || options.depth > MAX_FLOW_DEPTH)) {
    return stopped("survey", [name === "journey" ? `--depth: with --view journey, a whole number from 1 to ${MAX_FLOW_DEPTH} (how many certain calls from each entry's handler a link is followed; ${RENDER_DEPTH} when not given).`
      : `--depth: with --view flow, a whole number from 1 to ${MAX_FLOW_DEPTH} (the levels of calls it lists; ${FLOW_DEPTH} when not given).`]);
  }
  // The coverage view is counts by part and folder: a table says them, a diagram would not.
  if (name === "coverage" && format === "mermaid") return stopped("survey", ["the coverage view has no diagram: its facts are counts by part and by folder, which its text tables show.\n  See (as text): pal-cli survey --view coverage"]);
  // The health view is counts on one screen: text, or its model with --json.
  if (name === "health" && format !== "text") return stopped("survey", [`the health view has no ${format === "mermaid" ? "diagram" : "page"}: its facts are counts, which its text shows (--json: its model).\n  See (as text): pal-cli survey --view health`]);
  if (options.out !== undefined && options.json) return stopped("survey", ["--out writes a view's text, Mermaid or HTML; --json prints its model to stdout."]);
  if (options.out !== undefined && !options.out.trim()) return stopped("survey", ["--out: give the file to write, as --out intents.html."]);
  // Loaded as context loads it: PAL's cache under .pal/ (scans, derived facts, the survey summary) is kept current.
  // The review below is decisions': it never writes the record or a baseline (only status records baselines).
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("survey", [], loaded.errors);
  const mapping = loaded.mapping;
  if (options.ask) {
    const problem = askProblem(mapping.glossary, options.ask);
    if (problem) return stopped("survey", [problem]);
    if (target?.[0]?.startsWith("!")) return stopped("survey", [name === "storyboard" ? "--category, --domain and --entity filter the stories of the whole board; one intent ('!slug') is shown whole, in its stories."
      : "--category, --domain and --entity filter the intents of the forest or of a path; one intent ('!slug') is shown whole, with its filing in its details."]);
  }
  const given = target?.[0];
  // A route (`/account/login`, `POST /account/token`, `/admin` for the entries under it) is a target every view takes, not a
  // path of this machine: the flow and access views read it themselves; the others take the place it names.
  const word = given !== undefined ? routeWord(given) : null;
  const routed = word && name !== "flow" && name !== "journey" && name !== "access" ? routePlace(name as ViewName, mapping, word) : null;
  if (routed && "problem" in routed) return stopped("survey", [routed.problem]);
  const scope = given === undefined ? null : routed ? routed.place : word || given.startsWith("!") || given.startsWith("@") || given.includes("::") ? given.trim() : targetText(given, options);
  // A flow or an impact names where it starts: with no target, what to give it, with a real example.
  if (scope === null && (name === "flow" || name === "impact" || name === "journey")) return guide(name, mapping);
  // The coverage view reads survey's facts and the markers only: it needs no review.
  const review = name === "coverage" ? null : await reviewFacts(options, mapping, []);
  if (review && "problem" in review) return stopped("survey", [review.problem]);
  const facts = review ?? EMPTY_REVIEW;
  const viewOptions = { review: facts, ...(options.part ? { part: options.part } : {}), ...(options.ask ? { ask: options.ask } : {}) };
  const build = (): View | { problem: string } => {
    if (name === "codebase") return codebaseView(mapping, scope, viewOptions);
    if (name === "intents") return intentsView(mapping, scope, { review: facts, ...(options.ask ? { ask: options.ask } : {}) });
    if (name === "storyboard") return storyboardView(mapping, scope, { review: facts, ...(options.ask ? { ask: options.ask } : {}) });
    if (name === "flow") return flowView(mapping, scope!, { review: facts, ...(options.depth !== undefined ? { depth: options.depth } : {}) });
    if (name === "journey") return journeyView(mapping, scope!, { review: facts, ...(options.depth !== undefined ? { depth: options.depth } : {}) });
    if (name === "access") return accessView(mapping, scope, { review: facts });
    if (name === "impact") return impactView(mapping, scope!, { review: facts, tests: options.tests === true });
    return coverageView(mapping, scope);
  };
  if (name === "health") {
    const facts = await healthFacts(mapping, scope, options, review!);
    if ("problem" in facts) return stopped("survey", [facts.problem]);
    const view = healthView(facts, scope);
    const fields = { view: viewJson(view) };
    if (options.out !== undefined) return written(options, layout(viewText(view)), fields, `the health view of ${scopeWords(view)} as text.`);
    return { command: "survey", base: null, fields, errors: [], warnings: [], text: viewText(view), stderr: [], exitCode: 0 };
  }
  if (format === "html" && !options.json) {
    const levels = name === "codebase" ? codebaseLevels(mapping, scope, viewOptions) : name === "intents" ? intentsLevels(mapping, scope, viewOptions)
      : name === "storyboard" ? storyboardLevels(mapping, scope, viewOptions) : (() => { const one = build(); return "problem" in one ? one : [one]; })();
    if ("problem" in levels) return stopped("survey", [levels.problem]);
    const page = fitted(levels, options.root);
    const view = levels[0]!;
    const fields = { view: viewJson(view) };
    if (options.out === undefined) return { command: "survey", base: null, fields, errors: [], warnings: [], text: page.html, raw: true, stderr: [], exitCode: 0 };
    return written(options, page.html, fields, `${pageWhat(page.levels)}${page.left ? ` ${page.left}` : ""}`);
  }
  const built = build();
  if ("problem" in built) return stopped("survey", [built.problem]);
  const view = built;
  const text = format === "mermaid" ? verbatim(viewMermaid(view).trimEnd()) + "\n" : viewText(view);
  const fields = { view: viewJson(view) };
  if (options.out !== undefined) return written(options, layout(text), fields, `the ${view.name} view of ${scopeWords(view)} as ${format === "mermaid" ? "a Mermaid diagram" : "text"}.`);
  return { command: "survey", base: null, fields, errors: [], warnings: [], text, stderr: [], exitCode: 0 };
}

/**
 * The place a route names for a view that takes a place, not a route: the impact and codebase views the handler of the
 * one entry at exactly that path; the intents and coverage views the file that declares the entries at or under it,
 * when they are in one file. Otherwise why not, with the command that works.
 */
function routePlace(name: ViewName, mapping: Parameters<typeof workspaceEntries>[0], word: RouteWord): { place: string } | { problem: string } {
  const entries = workspaceEntries(mapping);
  if (name === "impact" || name === "codebase") {
    const exact = exactEntries(entries, word).filter((entry) => entry.handler);
    const handlers = [...new Map(exact.map((entry) => [`${entry.handler!.file}::${entry.handler!.id}`, entry])).values()];
    if (!handlers.length) return { problem: oneEntryProblem(name, entries, word) };
    if (handlers.length > 1) return { problem: `${handlers.length} entries have the path ${word.text}, each with its own handler (${handlers.map((entry) => entry.label).join(", ")}): give one with its method.\n  Run (the first): pal-cli survey --view ${name} ${entryWord(handlers[0]!)}` };
    return { place: `${handlers[0]!.handler!.file}::${handlers[0]!.handler!.id}` };
  }
  const under = entriesUnder(entries, word);
  // None under it: the words every view says for a route that names no entry.
  if (!under.length) return { problem: oneEntryProblem("flow", entries, word) };
  const files = [...new Set(under.map((entry) => entry.file))].sort();
  if (files.length === 1) return { place: files[0]! };
  return { problem: `the entries at or under ${word.text} are declared in ${files.length} files (${files.slice(0, 3).join(", ")}${files.length > 3 ? `, … ${files.length - 3} more` : ""}): the ${name} view takes one folder or file.\n  Run (the first): pal-cli survey --view ${name} ${shell(files[0]!)}` };
}

/** `--out`: the bytes written where it says, and the one sentence that says what they hold (no label: no command follows). */
function written(options: CommandOptions & ViewOptions, bytes: string, fields: Record<string, unknown>, what: string): CommandResult {
  const path = options.out!;
  try {
    writeFileSync(resolve(options.cwd, path), bytes);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return stopped("survey", [`--out: cannot write ${path}${code === "ENOENT" ? ": its folder does not exist" : code === "EISDIR" ? ": it is a folder" : code ? ` (${code})` : ""}.`]);
  }
  return { command: "survey", base: null, fields: { ...fields, out: path }, errors: [], warnings: [], text: `Wrote ${path}: ${what}\n`, stderr: [], exitCode: 0 };
}

/** The scope as the text's title gives it: what follows `--view <name>` in the command, or the whole workspace. */
const scopeWords = (view: View) => {
  const args = view.command.slice(`pal-cli survey --view ${view.name}`.length).trim();
  // A filter of the whole workspace: the scope first, then the filter.
  return /^--(category|domain|entity) /.test(args) ? `the whole workspace ${args}` : args || "the whole workspace";
};

/** What a page holds, in one sentence: the view, its scope, its counts, and the levels below it. */
function pageWhat(levels: readonly View[]): string {
  const first = levels[0]!;
  const count = (level: View["level"]) => levels.filter((one) => one.level === level).length;
  const nodes = (kind: string) => first.nodes.filter((node) => node.kind === kind).length;
  const head = `the ${first.name} view of ${scopeWords(first)} as one HTML page`;
  if (first.name === "intents") {
    if (first.level === "intent") {
      const column = (heading: string) => first.picture.columns.find((one) => one.heading === heading)?.nodes.length ?? 0;
      const own = first.picture.columns.filter((one) => one.side === "below").reduce((sum, one) => sum + one.nodes.length, 0);
      return `${head}: ${first.nodes.find((node) => node.id === first.picture.centre)!.label}, ${plural(column("what it serves"), "intent")} it serves, ${plural(column("what serves it"), "intent")} serving it, ${plural(own, "place, case or test", "places, cases and tests")} in and around its code, and what a change to its words would reopen (${plural(first.whatIf?.length ?? 0, "row")}).`;
    }
    const serves = first.edges.filter((edge) => edge.kind === "serves").length;
    const ones = count("intent");
    return `${head}: ${plural(nodes("intent"), "intent")}, ${plural(serves, "serves link")}${ones ? `, and each intent's own level with what a change to its words would reopen (${ones} of them)` : ""}.`;
  }
  if (first.name === "storyboard" && first.level === "storyboard") {
    const of = (level: string) => first.nodes.filter((node) => node.storyLevel === level).length;
    return `${head}: ${plural(of("story"), "story", "stories")}, ${plural(of("feature"), "feature")}${count("story") ? `, and the own level of each story and each feature in no story (${count("story")} of them)` : ""}.`;
  }
  if (first.name !== "codebase") return `${head}: ${plural(first.nodes.length, "node")} and ${plural(first.edges.length, "link")}.`;
  const below = [plural(count("part"), "part"), plural(count("folder"), "folder"), plural(count("file"), "file")].filter((text) => !text.startsWith("0 "));
  const definitions = levels.filter((one) => one.level === "file").reduce((sum, one) => sum + one.nodes.filter((node) => node.kind === "symbol" && node.group === `g:${one.target}`).length, 0);
  return `${head}${below.length ? `, with every level below it: ${below.join(", ")}${definitions ? ` and their ${plural(definitions, "definition")}` : ""}` : ""}.`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The page within its cap (3 MB): every level when it fits; past it, the levels below the target are left out a
 * kind at a time (intents: the levels of the intents no other serves first; the codebase: the files, then the
 * folders), each said under LIMITS with the command that prints it.
 */
function fitted(levels: readonly View[], root: string): { html: string; levels: View[]; left: string } {
  const first = levels[0]!;
  const notes: string[] = [];
  if (first.name === "codebase" && levels.some((one) => one.level === "file")) {
    notes.push(`A definition's own picture (its callers and callees in other files, and what names it as a type) is not in this page; its details give the command that prints it. For one: ${firstSymbolCommand(levels)}`);
  }
  // Each step: what it keeps, the page's sentence (with a command), and the sentence --out prints (none).
  const steps: { keep: (view: View) => boolean; note: string; said: string }[] = first.name === "intents"
    ? [{ keep: (view) => view.level !== "intent" || view.nodes.some((node) => node.id === view.picture.centre && (node.facts.servedBy ?? 0) > 0),
        note: `The own level of an intent no other intent serves (with what a change to its words would reopen) is left out to keep this page under 3 MB; its details give its command. For one: ${firstOne(levels)}`,
        said: "The own levels of the intents no other intent serves are left out, to keep it under 3 MB." },
      { keep: (view) => view.level !== "intent", note: "No intent's own level is in this page, to keep it under 3 MB; each intent's details give its command.",
        said: "No intent's own level is in it, to keep it under 3 MB." }]
    : [{ keep: (view) => view.level !== "file", note: "No file's own level is in this page, to keep it under 3 MB; each file's details give its command.",
        said: "The files' own levels are left out, to keep it under 3 MB." },
      { keep: (view) => view.level !== "file" && view.level !== "folder", note: "No folder's or file's own level is in this page, to keep it under 3 MB; their details give the command.",
        said: "The folders' and files' own levels are left out, to keep it under 3 MB." }];
  let kept = [...levels];
  let html = viewHtml(kept, { root, notes });
  let left = "";
  for (const step of steps) {
    if (pageSize(html) <= PAGE_CAP) break;
    kept = levels.filter((view, index) => index === 0 || step.keep(view));
    const said = [...notes, step.note];
    html = viewHtml(kept, { root, notes: said });
    left = step.said;
  }
  return { html, levels: kept, left };
}

const firstSymbolCommand = (levels: readonly View[]) => levels.find((one) => one.level === "file" && one.nodes.some((node) => node.kind === "symbol"))?.nodes.find((node) => node.kind === "symbol")?.open
  ?? "pal-cli survey --view codebase app/x.py::name";
const firstOne = (levels: readonly View[]) => levels.find((one) => one.level === "intent")?.command ?? "pal-cli survey --view intents '!slug'";

/** The review state of the mapping, as `decisions` computes it for the whole workspace. */
export async function reviewFacts(options: CommandOptions, mapping: ReviewFactsMapping, inputs: readonly string[]): Promise<ReviewFacts | { problem: string }> {
  const { portableReview, ruleChange } = await import("../workflows/portable-review.js");
  const result = await portableReview("decisions", inputs, { ...options, loaded: mapping } as Parameters<typeof portableReview>[2]);
  if (result.exitCode === 2) return { problem: result.stderr.join("\n") || "the review could not be computed" };
  const fields = result.fields as { rules?: GlanceRule[]; report?: { items?: ReviewItem[]; roots?: ReviewRoot[] } };
  // A doubt filed under an alarm category is counted with those; one under a project category is still a doubt.
  const doubtNotes = searchNotes(mapping, ["doubt"], undefined, () => true).filter((note) => note.match === "exact" && !hasAlarm(note.categories)).length;
  // The record, read once: what waits for the human, and what was checked against the agreed words.
  let record: ReturnType<typeof readProjectRecord>["record"] | null = null;
  try { record = readProjectRecord(options.root).record; } catch { record = null; }
  const waiting = record ? waitingParts(mapping, options.root, record.agreements) : new Map<string, never>();
  const evidence = record?.evidence ?? [];
  // What changed on each intent whose words wait, in the words review's open-items sentence puts after it.
  const changed = new Map<string, string>();
  for (const change of (result.fields as { proposedDecisions?: DecisionChange[] }).proposedDecisions ?? []) {
    let slug: unknown;
    try { slug = (JSON.parse(change.key) as unknown[])[3]; } catch { continue; }
    const what = typeof slug === "string" ? ruleChange(change) : null;
    if (what && !changed.has(slug as string)) changed.set(slug as string, what);
  }
  return { rules: fields.rules ?? [], items: fields.report?.items ?? [], roots: fields.report?.roots ?? [], waiting, doubtNotes, evidence: () => evidence, changed };
}

type ReviewFactsMapping = Parameters<typeof waitingParts>[0];

/** Whether a name is a view. */
export const isView = (name: string): name is ViewName => VIEWS.some((one) => one.name === name);
