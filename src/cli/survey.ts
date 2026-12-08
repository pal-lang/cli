import { kindCount, familyKey, pathParameter } from "../engine/entry-points.js";
import { editDistance } from "../engine/intents.js";
/**
 * `pal-cli survey [<path>]`: a walk over the real code. Bare (or a source or folder), the map: per source its
 * overview, its structural parts and the lenses that cut across them. `--part <name>` opens one part, a file path
 * opens one file, `--section <name>` one lens. `--json` keeps every field.
 */
import { posix } from "node:path";
import type { Mapping } from "../engine/mapping.js";
import type { RefusalKind } from "../language/contract.js";
import { packageName } from "../language/names.js";
import { resolveBatch } from "./batch.js";
import { repoFile } from "../engine/ids.js";
import { sourceSetupFiles, suggestedFrameworks } from "./init.js";
import { ADOPTABLE_FILES, CHURN_DAYS, type LoopStep, PART_ORDER, survey as surveyOf, surveyOwners, type SurveyEntry, type SurveyPart, type SurveyScope, type SurveySlice, type SurveySource } from "../engine/survey.js";
import { containerOf, containers as declaredContainers } from "../engine/containers.js";
import { codeFile } from "../engine/ids.js";
import { type CommandOptions, loadMapping, targetText } from "./load.js";
import { cutCode } from "../model/cut.js";
import { shellWord } from "./reporting.js";
import { servesHttp, VERBATIM, WIDTH } from "./render.js";
import { testLine } from "../workflows/test-place.js";
import { columns, type CommandResult, count, stopped } from "./output.js";
import { viewsBlock } from "./view.js";
import { templateOf } from "../engine/templates.js";
import { templateBriefing, templateFields, templateInput } from "./template-context.js";
import { workspaceEntries } from "../views/flow.js";
import { entriesUnder, routeWord } from "../views/routes.js";
import { bridgesLens, bridgesOverview, bridgesSummary } from "./bridges.js";
import { bridgesOf } from "../engine/bridges.js";
import { bridgeLinks } from "../engine/bridge-links.js";
import { cycleLines, DECIDER_IS, loopLine, loopLines, MEASURE_WORDS, measureCells, NONE_WORDS, PART_IS, PART_MEASURE, PART_RANK, PART_WORDS, RANK_BY, REFUSAL_KIND_WORDS } from "./survey-words.js";

export interface SurveyCommandOptions {
  /** Test reach depth, 1 to 5. */
  depth?: number;
  /** `--details`: with --section entry-points, each entry's refusals listed whole (counted by default). */
  details?: boolean;
  /** `--refusing`: with --section hubs, only the hubs that refuse or hold intents. */
  refusing?: boolean;
  /** `--shared`: with --section areas, also the areas of one shared file each and the core cycle's, listed. */
  shared?: boolean;
  /** `--by callers|entries`: the order of the hubs lens. */
  by?: string;
  /** Read Git history for churn. */
  churn?: boolean;
  /** Print one section only. */
  section?: string;
  /** Rows per section. */
  limit?: number;
  /** Open one structural part: control, core, shared, periphery or isolated. */
  part?: string;
  /** `--view [name]`: one view (codebase, intents), or with no name the list of views. */
  view?: string | true;
  /** `--format text|mermaid|html`: a view's format. */
  format?: string;
  /** `--out <file>`: write a view there. */
  out?: string;
  /** `--json` was given (a view then prints its model, not its page). */
  json?: boolean;
  /** `--tests`, with `--view impact`: the caller tree lists test callers too. */
  tests?: boolean;
  /** `--category`, `--domain`, `--entity`, with `--view intents`: the intents filed so, and what they serve up to the top. */
  category?: string[];
  domain?: string[];
  entity?: string[];
}

export async function survey(path: string | readonly string[] | undefined, options: CommandOptions & SurveyCommandOptions): Promise<CommandResult> {
  // `raises`, the refusals lens's older name, opens it still: the screen and the JSON say its name.
  if (options.section === "raises") options = { ...options, section: "refusals" };
  // A view is resolved first: it loads only what it draws, and none of survey's own sections.
  if (options.view !== undefined) {
    const extra = [options.section !== undefined ? "--section" : "", options.limit !== undefined ? "--limit" : "", options.churn ? "--churn" : "", options.by !== undefined ? "--by" : ""].filter(Boolean);
    if (extra.length) return stopped("survey", [`${extra.join(", ")} and --view: a view takes a target, --part and --format; the sections are survey's own.`]);
    if (options.part !== undefined && !(PART_ORDER as readonly string[]).includes(options.part)) return stopped("survey", [`--part: one of ${PART_ORDER.join(", ")}.${nearest(options.part, PART_ORDER)}`]);
    // --depth is the flow view's (the levels of calls it lists), --tests the impact view's (test callers in its tree).
    if (options.depth !== undefined && options.view !== "flow" && options.view !== "journey") return stopped("survey", ["--depth and --view: with a view, --depth is the flow view's (how many levels of calls it lists) or the journey view's (how many calls down a link is followed); survey's own --depth is its test reach, without --view."]);
    if (options.tests && options.view !== "impact") return stopped("survey", ["--tests: the impact view's (its caller tree lists the tests that call each one too), given with --view impact."]);
    const filters = [options.category?.length ? "--category" : "", options.domain?.length ? "--domain" : "", options.entity?.length ? "--entity" : ""].filter(Boolean);
    if (filters.length && options.view !== "intents" && options.view !== "storyboard") return stopped("survey", [`${filters.join(", ")}: the intents view's filter (the intents filed so, and what they serve up to the top), given with --view intents; or the storyboard's (the stories filed so), given with --view storyboard.`]);
    const { surveyView } = await import("./view.js");
    const { part, format, out, depth, tests, by, category, domain, entity, ...common } = options;
    return surveyView(typeof path === "string" ? [path] : path, { ...common, view: options.view, ...(format !== undefined ? { format } : {}), ...(out !== undefined ? { out } : {}),
      ...(part ? { part: part as SurveyPart["role"] } : {}), ...(depth !== undefined ? { depth } : {}), ...(tests ? { tests: true } : {}),
      ...(filters.length ? { ask: { categories: category ?? [], domains: domain ?? [], entities: entity ?? [] } } : {}) });
  }
  if (options.category?.length || options.domain?.length || options.entity?.length) return stopped("survey", ["--category, --domain and --entity: the intents view's filter, given with --view intents (or --view storyboard)."]);
  if (options.tests) return stopped("survey", ["--tests: the impact view's (its caller tree lists the tests that call each one too), given with --view impact."]);
  if (options.format !== undefined) return stopped("survey", ["--format: the format of a view, given with --view."]);
  if (options.out !== undefined) return stopped("survey", ["--out: where a view is written, given with --view."]);
  if (options.depth !== undefined && (!Number.isInteger(options.depth) || options.depth < 1 || options.depth > 5)) return stopped("survey", ["--depth: expected a whole number from 1 to 5."]);
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 10_000)) return stopped("survey", ["--limit: expected a whole number from 1 to 10000."]);
  if (options.section !== undefined && !(LENSES as readonly string[]).includes(options.section)) return stopped("survey", [`--section: one of ${LENSES.join(", ")}.${nearest(options.section, LENSES)}`]);
  if (options.part !== undefined && !(PART_ORDER as readonly string[]).includes(options.part)) return stopped("survey", [`--part: one of ${PART_ORDER.join(", ")}.${nearest(options.part, PART_ORDER)}`]);
  if (options.part !== undefined && options.section !== undefined) return stopped("survey", ["--part and --section: give one (a part is a set of files, a section a lens across them)."]);
  if (options.by !== undefined && options.section !== "hubs") return stopped("survey", ["--by: the order of the hubs lens, given with --section hubs (callers or entries)."]);
  if (options.refusing && options.section !== "hubs") return stopped("survey", ["--refusing: the hubs lens's, given with --section hubs (only the hubs that refuse or hold intents)."]);
  if (options.shared && options.section !== "areas") return stopped("survey", ["--shared: the areas lens's, given with --section areas (the areas of one shared file each, and the core's, listed too)."]);
  if (options.details && options.section !== "entry-points") return stopped("survey", ["--details: the entry-points lens's, given with --section entry-points (each entry's refusals listed whole)."]);
  if (options.by !== undefined && !(HUB_ORDERS as readonly string[]).includes(options.by)) return stopped("survey", [`--by: one of ${HUB_ORDERS.join(", ")}.${nearest(options.by, HUB_ORDERS)}`]);
  // The bridges lens reads the workspace's bridges file and the sites of its code and pages.
  if (options.section === "bridges") return bridgesLens(typeof path === "string" ? [path] : path, options);
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("survey", [], loaded.errors);
  const mapping = loaded.mapping;
  let given = typeof path === "string" ? [path] : path;
  // With --section areas, a word that is no file or folder names an area (by its name as listed, or its id): the
  // rest are the scope, as without it.
  // With --section entry-points, a route path (`/account`) or a method and path (`'POST /account/token'`) names entries.
  const routeWords = options.section === "entry-points" ? (given ?? []).filter((input) => /^\//.test(input) || /^[A-Za-z]+ \//.test(input)) : [];
  const named = options.section === "areas" ? (given ?? []).filter((input) => "problem" in scopeOf(mapping, input, options)) : routeWords;
  // Any other lens (or a part, or the overview): a route path names the files that declare the entries at it or under
  // it, so every lens takes the same target the views take.
  const filed = options.section !== "entry-points" && options.section !== "areas" ? (given ?? []).map((input) => {
    const word = routeWord(input);
    if (!word) return { input, files: [input] };
    return { input, files: [...new Set(entriesUnder(workspaceEntries(mapping), word).map((entry) => entry.file))].sort() };
  }) : null;
  const noEntry = filed?.find((one) => !one.files.length);
  if (noEntry) return stopped("survey", [`no entry has the path '${noEntry.input}', or a path under it.\n  List (every entry, by file): pal-cli survey --section entry-points --limit ${Math.max(1, workspaceEntries(mapping).length)}`]);
  if (filed?.some((one) => one.files[0] !== one.input)) given = filed.flatMap((one) => one.files);
  const inputs = named.length ? (given!.length > named.length ? given!.filter((input) => !named.includes(input)) : undefined) : given;
  surveyAt = (inputs ?? []).map(shellWord).join(" ");
  testLineOf = (file, name) => testLine(mapping, file, name);
  pathParameterOf = (alias, framework) => pathParameter(mapping, alias, framework);
  packageOfModule = (file, module) => packageName(mapping.index.adapterFor(repoFile(mapping, file)), module);
  fileTests = options.limit ?? 5;
  palFileOf = (code) => mapping.workspace.files.find((one) => one.covers !== null && one.covers !== undefined && repoFile(mapping, one.covers) === code)?.path ?? null;
  // The counts other commands print, so survey says the same numbers with their names (docs workflow/reading).
  const sources = mapping.workspace.config?.sources ?? [];
  surveyFacts = new Map(sources.map((source) => {
    const intents = mapping.intents.intents.filter((one) => sources.length === 1 || one.file.startsWith(`${source.pal}/`) || one.spans.some(({ file: at }) => mapping.catalog.get(at)?.source === source.alias));
    const parents = intents.filter((one) => one.under.length && !one.spans.some(({ from }) => from === "marker")).length;
    const marked = intents.filter((one) => one.spans.some(({ from }) => from === "marker")).length;
    return [source.alias, { testFiles: [...mapping.catalog.values()].filter((one) => one.test && one.source === source.alias).length, rules: intents.length, marked, parents }];
  }));
  if (inputs?.length === 0) return stopped("survey", ["Give at least one path or omit the scope."]);
  // One template a template engine reads, and no lens or part: survey prints what context prints for it (what renders
  // it, what it pulls in and its requests with their entries), under survey's title.
  const template = inputs?.length === 1 && !options.section && !options.part ? templateInput(mapping, repoFile(mapping, targetText(inputs[0]!, options))) : null;
  if (template && template.line === null) {
    const fields = templateFields(mapping, template.path);
    return { command: "survey", base: null, fields, errors: [], warnings: [], stderr: [], exitCode: 0,
      text: `survey: ${shellWord(template.path)}\n\n${templateBriefing(mapping, template.path, null, false)}` };
  }
  const asked = inputs ? resolveBatch(inputs, (input) => scopeOf(mapping, input, options), (scope) => JSON.stringify(scope)) : [{ kind: "all" } as const];
  if ("problem" in asked) return stopped("survey", [asked.problem]);
  // One file: its source is surveyed, so its place in the structure and its users are the source's, then the file shown.
  const single = asked.length === 1 && asked[0]!.kind === "dir" ? asked[0]!.path : null;
  const file = single !== null && mapping.catalog.has(single) ? single : null;
  const scope: SurveyScope[] = file ? [{ kind: "source", alias: mapping.catalog.get(file)!.source }] : asked;
  // A source that names no framework: say whether one looks used, as init does. Survey never guesses entries.
  const config = mapping.workspace.config;
  const unnamed = (config?.sources ?? []).filter((source) => !source.frameworks?.length);
  const suggested = config && unnamed.length
    ? new Map((await suggestedFrameworks(mapping.workspace.root, config, sourceSetupFiles(mapping.workspace.tree))).map(({ source, frameworks }) => [source, frameworks]))
    : new Map<string, string[]>();
  const owners = surveyOwners(mapping);
  const surveyed = surveyOf(mapping, scope, { suggestedFrameworks: suggested, owners: owners.owners, ...(options.churn ? { churn: true } : {}), ...(options.depth !== undefined ? { depth: options.depth } : {}),
    ...(options.section === "hubs" || options.json ? { hubEntries: true } : {}) });
  // How a printed command names each area: its name, quoted for the shell when it must be; its id when the name is also
  // a path (which would be read as the scope) or another source's area has it too.
  const allAreas = surveyed.flatMap((one) => one.areas.areas);
  areaOfEntry = new Map(allAreas.flatMap((area) => area.entries.map((entry) => [`${entry.file}:${entry.line}`, area.name] as const)));
  areaWords = new Map(allAreas.map((area) => [area.id, allAreas.filter((other) => other.name === area.name).length > 1 || !("problem" in scopeOf(mapping, area.name, options)) ? area.id : shellWord(area.name)]));
  // The areas asked for by name: each must be one; a wrong name lists the near ones, each with a command that runs.
  const picked = (options.section === "areas" ? named : []).map((word) => ({ word, found: allAreas.filter((area) => area.name === word || area.id === word) }));
  const missing = picked.find(({ found }) => !found.length);
  if (missing) return stopped("survey", [areaMissing(missing.word, allAreas)]);
  const chosen = new Set(picked.flatMap(({ found }) => found.map((area) => area.id)));
  // The entries a route word names: its path and every path under it, or one method and path.
  const routed = (entry: SurveyEntry) => routeWords.some((word) => {
    const exact = /^([A-Za-z]+) (\/.*)$/.exec(word);
    if (exact) return entry.method?.toUpperCase() === exact[1]!.toUpperCase() && entry.path === exact[2];
    const under = word.endsWith("/") ? word : `${word}/`;
    return word === "/" ? entry.path?.startsWith("/") === true : entry.path === word || entry.path?.startsWith(under) === true;
  });
  if (routeWords.length) {
    const any = surveyed.some((one) => (one.entry_points ?? []).some(routed));
    if (!any) return stopped("survey", [`no entry has the path ${routeWords.map((word) => `'${word}'`).join(" or ")}, or a path under it.\n  List (every entry, by file): pal-cli survey --section entry-points --limit ${Math.max(1, surveyed.reduce((sum, one) => sum + (one.entry_points?.length ?? 0), 0))}`]);
  }
  const result = routeWords.length ? surveyed.filter((one) => (one.entry_points ?? []).some(routed)).map((one) => {
    const entry_points = (one.entry_points ?? []).filter(routed);
    const kinds = new Map<string, number>();
    for (const entry of entry_points) kinds.set(entry.kind, (kinds.get(entry.kind) ?? 0) + 1);
    return { ...one, entry_points, entry_kinds: [...kinds].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([kind, n]) => ({ kind, count: n })) };
  }) : chosen.size ? surveyed.filter((one) => one.areas.areas.some((area) => chosen.has(area.id))).map((one) => {
    const areas = one.areas.areas.filter((area) => chosen.has(area.id));
    const files = new Set(areas.flatMap((area) => area.files.flatMap((dir) => dir.files.map((name) => `@${one.alias}/${dir.dir === "./" ? "" : dir.dir}${name}`))));
    return { ...one, areas: { ...one.areas, areas, shared: one.areas.shared.filter((row) => files.has(row.file)) } };
  }) : surveyed;
  // `--section` narrows the JSON too: each source keeps its identity, totals and that section's fields.
  const keys: Record<SurveySection, readonly string[]> = {
    files: ["files"], containers: ["containers"], owners: ["owners"], "not-scanned": ["not_scanned"], areas: ["areas", "signals"], "entry-points": ["frameworks", "entry_points", "entry_kinds", "guards", "entry_warnings", "entry_points_unknown"],
    structure: ["structure"], templates: ["templates"], hubs: ["hubs", "common_names"], untested: ["test_reach", "untested"], unreferenced: ["no_callers", "unreferenced"], "not-followed": ["no_callers", "not_followed"], slices: ["slices"], modules: ["modules", "markers"], refusals: ["files"],
    "test-only": ["test_only"], adoption: ["files", "markers", "slices", "pal_differs", "unproven"],
  };
  const section = options.section as SurveySection | undefined;
  // A part or a file narrows the JSON as the text: the part's files, or the file with its entries and symbols.
  const narrowed = file ? result.map((one) => fileSlice(one, file))
    : options.part ? result.map((one) => ({ ...one, parts: one.parts.filter((part) => part.role === options.part),
      files: one.files.filter((row) => one.parts.find((part) => part.role === options.part)?.files.includes(row.file)) }))
    : result;
  const shown = section ? narrowed.map((one) => Object.fromEntries(Object.entries(one).filter(([key]) => ["alias", "language", "languages", "path", "totals", ...keys[section]].includes(key)))) : narrowed;
  // Every container the workspace declares, also those no source holds (a workspace member with no source).
  const all = declaredContainers(mapping);
  // A source belongs to the nearest container at or above its path, or to the one inside it its files are in.
  const sourceOf = (dir: string) => (mapping.workspace.config?.sources ?? []).filter((one) => containerOf(all, one.path)?.dir === dir || (dir !== "." && dir.startsWith(`${one.path}/`))).map((one) => `@${one.alias}`);
  const workspace = all.map((container) => ({ name: container.name, dir: container.dir, manifest: container.manifest, sources: sourceOf(container.dir),
    ...(container.member_of ? { member_of: container.member_of } : {}), declares: container.declares,
    entries: container.entries.map((entry) => ({ kind: entry.kind, name: entry.name, target: entry.target, file: entry.file === null ? null : codeFile(mapping, entry.file) })) }));
  const wanted = section === "containers";
  // The overview's BRIDGES line, only when the project has a bridges file (read here, by the overview alone).
  const bridges = !options.section && !options.part && !file && config ? bridgesOf(mapping) : null;
  const linked = bridges?.found ? bridgeLinks(mapping) : null;
  const fields = { sources: shown, ...(wanted && workspace.length ? { containers: workspace } : {}), ...(owners.warnings.length ? { owner_warnings: owners.warnings } : {}),
    ...(bridges?.found ? { bridges: bridgesSummary(bridges, linked) } : {}) };
  const flags = [options.part ? `--part ${options.part}` : "", options.section ? `--section ${options.section}` : "", ...named.map(shellWord), options.by ? `--by ${options.by}` : "", options.refusing ? "--refusing" : "", options.shared ? "--shared" : "",
    options.limit !== undefined ? `--limit ${options.limit}` : "", options.details ? "--details" : "", options.churn ? "--churn" : ""].filter(Boolean).join(" ");
  // The title first (G15): the scope and the flags.
  const title = `survey: ${surveyAt || "the whole workspace"}${flags ? ` ${flags}` : ""}\n\n`;
  const head = title + (wanted && workspace.length > 1 ? workspaceText(workspace, options.limit ?? 12) : "");
  const text = !result.length ? "SURVEY  nothing to survey here: the path holds no product file of a source (test files are not surveyed)\n" : head + surveyText(result, { ...(options.section ? { section: options.section as SurveySection } : {}), ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.part ? { part: options.part as SurveyPart["role"] } : {}), ...(file ? { file } : {}), ...(chosen.size ? { area: true } : {}), ...(options.by ? { by: options.by as HubOrder } : {}),
    ...(options.details ? { details: true } : {}), ...(options.refusing ? { refusing: true } : {}), ...(options.shared ? { shared: true } : {}),
    ...(bridges?.found ? { bridges: bridgesOverview(bridges, linked) } : {}) }) + owners.warnings.map((warning) => `warning ${warning}\n`).join("")
    + (options.churn && result.some((one) => one.signals.sources.churn_note) ? "warning --churn: no Git history here, so churn is left out\n" : "");
  return { command: "survey", base: null, fields, errors: [], warnings: [], text, stderr: [], exitCode: 0 };
}

/**
 * No area has the name asked for (and no file or folder is at that path): the near names, each with the command that
 * opens it, or the command that lists every area.
 */
function areaMissing(word: string, areas: readonly SurveySource["areas"]["areas"][number][]): string {
  const lower = word.toLowerCase();
  const distance = (name: string) => editDistance(name.toLowerCase(), lower);
  const near = [...new Set(areas.map((area) => area.name))]
    .filter((name) => { const one = name.toLowerCase(); return one.includes(lower) || lower.includes(one) || distance(name) <= (word.length <= 4 ? 1 : 2); })
    .sort((a, b) => distance(a) - distance(b) || (a < b ? -1 : 1)).slice(0, 5);
  const open = (name: string) => `pal-cli survey --section areas ${areaWords.get(areas.find((area) => area.name === name)!.id) ?? shellWord(name)}`;
  return [`${word}: no area is named so, and no file or folder is at that path.${near.length ? ` Near names: ${near.join(", ")}.` : ""}`,
    ...(near.length ? near.map((name) => `  Run (${name}): ${open(name)}`) : [`  List (every area): pal-cli survey --section areas --limit ${areas.length}`])].join("\n");
}

function scopeOf(mapping: Mapping, path: string, options: CommandOptions): SurveyScope | { problem: string } {
  const sources = mapping.workspace.config?.sources ?? [];
  const alias = /^@([^/]+)\/?$/.exec(path)?.[1];
  if (alias !== undefined) {
    return sources.some((source) => source.alias === alias) ? { kind: "source", alias } : { problem: `no source has the alias \`${alias}\`.` };
  }
  const dir = repoFile(mapping, targetText(path, options)).replace(/\/+$/, "");
  if (dir === "." || dir === "") return { kind: "all" };
  const source = sources.find((candidate) => candidate.path === dir);
  if (source) return { kind: "source", alias: source.alias };
  if ([...mapping.catalog.keys()].some((file) => file === dir || file.startsWith(`${dir}/`))) return { kind: "dir", path: dir };
  // A template a template engine reads: its own briefing is context's.
  if (templateOf(mapping, dir)) return { problem: `${dir} is a template, not a code file: a lens or a part reads code files; survey on the template alone, or context, briefs on it: pal-cli survey ${shellWord(dir)}` };
  return { problem: "no catalogued real-code file is at or under this path. Bare pal-cli survey shows each source's folders." };
}

/** WORKSPACE: every container the manifests declare, with the sources that hold it and the containers it names. */
function workspaceText(list: readonly { name: string; dir: string; sources: string[]; declares: string[] }[], limit: number): string {
  const rows = list.slice(0, limit).map((one) => [`  ${one.name}`, one.dir, one.sources.length ? one.sources.join(", ") : "no source", one.declares.length ? `uses ${one.declares.join(", ")}` : ""]);
  return [`WORKSPACE (${list.length} containers, from the manifests the language plugins declare)`, ...columns(rows),
    ...(list.length > limit ? [`  … ${list.length - limit} more; every one: pal-cli survey --section containers --limit ${list.length}`] : []), "", ""].join("\n");
}

/**
 * CONTAINERS: the packages the manifests declare that hold this source's files, each with what it uses (declared
 * in its manifest, seen in the graph) and what it declares the runtime or a consumer calls.
 */
function containersText(source: SurveySource, local: (symbol: string) => string, limit: number): string[] {
  if (!source.containers?.length) return [];
  const rows = source.containers.slice(0, limit).map((container) => {
    const uses = container.uses.map((one) => `${one.container} (${[one.declared ? "declared" : "", one.seen ? `seen ${one.seen}` : ""].filter(Boolean).join(", ")})`);
    const entries = container.entries.map((entry) => `${entry.kind} ${entry.name}${entry.file ? "" : " (not a scanned file)"}`);
    return [`  ${container.name}`, container.manifest, count(container.files, "file"),
      uses.length ? `uses ${uses.join(" · ")}` : "",
      entries.length ? entries.join(" · ") : ""];
  });
  const out = [`CONTAINERS (${source.containers.length}, from the manifests the language plugins declare)`, ...columns(rows)];
  if (source.containers.length > limit) out.push(`  … ${source.containers.length - limit} more; every one: ${surveyCommand(`--section containers --limit ${source.containers.length}`)}`);
  out.push("");
  void local;
  return out;
}

/** OWNERS: the project's named owners first, with their certain callers, test reach and PAL state. */
function ownersText(source: SurveySource, local: (symbol: string) => string): string[] {
  if (!source.owners?.length) return [];
  const rows = source.owners.map((owner) => [
    `  ${owner.symbol ? `${local(owner.file)}::${owner.symbol.slice(owner.symbol.indexOf("::") + 2)}` : local(owner.file)}`,
    `${owner.certain} certain${owner.name_only ? ` (+${owner.name_only} name-only)` : ""}`,
    owner.imported_by ? `imported by ${count(owner.imported_by, "file")}` : "",
    owner.tests.length ? `${count(owner.tests.length, "test file")}` : "no test reaches it",
    owner.pal.declaration ? `PAL ${owner.pal.declaration}` : owner.pal.covered ? "PAL file, not declared" : "no PAL yet",
  ]);
  return ["OWNERS (named in [survey] owners)", ...columns(rows), ""];
}

/** An area's risk signals in a few words: `guarded 18 · http 4 · database 9 · sensitive 6 · churn 12`. */
function signalsText(signals: SurveySource["areas"]["areas"][number]["signals"]): string {
  if (!signals) return "";
  const parts = [
    ...(signals.guarded.entries ? [`guarded ${signals.guarded.entries}`] : []),
    ...Object.entries(signals.effects).sort(([a], [b]) => (a < b ? -1 : 1)).map(([category, n]) => `${category} ${n}`),
    ...(signals.sensitive ? [`sensitive ${signals.sensitive}`] : []),
    ...(signals.churn ? [`churn ${signals.churn}`] : []),
  ];
  return parts.join(" · ");
}

type Area = SurveySource["areas"]["areas"][number];

/** The files of an area, by repository path. */
const areaPaths = (source: SurveySource, area: Area) => area.files.flatMap((dir) => dir.files.map((file) => repoOf(source, `@${source.alias}/${dir.dir === "./" ? "" : dir.dir}${file}`)));

/** An area's entries by kind (`13 routes`), or what an area no entry starts is. */
const entryKinds = (area: Area) => area.foundation === "core" ? "the core cycle" : area.foundation === "shared" ? "a shared file"
  : area.entries.length ? [...area.entries.reduce((counts, entry) => counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1), new Map<string, number>())].map(([kind, n]) => count(n, kind)).join(" · ")
  : "-";

/** The command that opens one area whole. */
const areaCommand = (area: Area) => surveyCommand(`--section areas ${areaWords.get(area.id) ?? shellWord(area.name)}`);

/** How the areas were made, as the lens's heading says it. */
function areasBasis(source: SurveySource): string {
  const { areas } = source;
  const none = source.entry_points_unknown ? "no framework named" : "no entry point in scope";
  if (areas.basis === "entry points") {
    const own = areas.areas.filter((area) => area.entries.length).length;
    const core = areas.areas.some((area) => area.foundation === "core");
    const shared = areas.areas.filter((area) => area.foundation === "shared").length;
    return `from entry points along certain calls, stopping at shared and core files: ${own} of entries${core || shared ? `, then ${[...(core ? ["the core"] : []), ...(shared ? [count(shared, "shared file")] : [])].join(" and ")}, each an area of its own` : ""}`;
  }
  if (areas.basis === "containers") return `${none}, so areas are the containers the manifests declare`;
  if (areas.basis === "structure") return `from STRUCTURE: ${none} and one directory, so each control file with what it reaches, the core, and each shared file`;
  if (areas.basis === "none") return `${none}, one directory and no links between files, so the source is one area`;
  return `${none}, so areas are directories`;
}

/**
 * AREAS: one row per area (its entries, files and how many another area holds too, tests, PAL, its first two hubs),
 * the files two or more areas hold, and the command that opens one area whole.
 */
function areasText(source: SurveySource, limit: number, asked: boolean, withShared = false): string[] {
  const { areas } = source;
  if (!areas.areas.length) return [];
  // The areas grown from entries are the list; those of one shared file each, and the core's, are counted with the flag
  // that lists them too.
  const fromEntries = areas.basis === "entry points" ? areas.areas.filter((area) => area.entries.length) : areas.areas;
  const apart = areas.areas.filter((area) => !fromEntries.includes(area));
  const listed = withShared ? areas.areas : fromEntries;
  const shown = listed.slice(0, limit);
  const tested = (source.tests ?? []).length > 0;
  const rows = shown.map((area) => {
    const files = area.files.reduce((sum, dir) => sum + dir.files.length, 0);
    return [`  ${area.name}`, entryKinds(area), `${files}${area.shared_files ? ` (${area.shared_files} shared)` : ""}`, ...(tested ? [String(area.tests.length)] : []),
      `${area.pal.covered_files}/${area.pal.files}`, area.deciders?.[0] ? nameIn(area.deciders[0].symbol) : "-", area.hubs[0] ? nameIn(area.hubs[0].symbol) : "-"];
  });
  const whole = columns(rightAligned([["  AREA", "ENTRIES", "FILES", ...(tested ? ["TESTS"] : []), "PAL", "FIRST DECIDER", "FIRST HUB"], ...rows], tested ? [3] : []), "", "   ");
  // Wider than the screen: the first decider and hub on the line under each row, so the columns stay columns.
  const table = whole.every((line) => [...line].length <= WIDTH) ? whole
    : columns(rightAligned([["  AREA", "ENTRIES", "FILES", ...(tested ? ["TESTS"] : []), "PAL"], ...rows.map((row) => row.slice(0, -2))], tested ? [3] : []), "", "   ")
      .flatMap((line, index) => (index === 0 ? [line, "      first decider · first hub, under each row"] : [line, `      ${rows[index - 1]!.at(-2)} · ${rows[index - 1]!.at(-1)}`]));
  const many = Math.max(areas.areas.length, areas.shared.length);
  const out = [`AREAS  ${areas.areas.length}  (${areasBasis(source)})`,
    "  key  ENTRIES: its entry points by kind; no entry: the core cycle or a shared file",
    "       FILES: its files, and of them how many another area holds too (shared)",
    ...(tested ? ["       TESTS: test files that reach its code"] : []),
    "       PAL: its files with a PAL file, of all of them",
    `       FIRST DECIDER: of the code ${areas.basis === "entry points" ? "its walk reaches" : "of its own"} that holds intents or refuses, one holding intents first${areas.basis === "entry points" ? ", then the one the most of its entries reach" : ""} (one area whole says the order)`,
    `       FIRST HUB: ${areas.basis === "entry points" ? "of the routines its walk reaches (called, or run by the framework; a property read is none), what the most of its entries reach (an area of one entry, or none: its most called)" : "its most called routine"}`,
    ...table];
  if (listed.length > shown.length) out.push(`  … ${listed.length - shown.length} more; every one: ${surveyCommand(`--section areas --limit ${withShared ? many : listed.length}${withShared ? " --shared" : ""}`)}`);
  if (apart.length && !withShared) {
    const core = apart.filter((area) => area.foundation === "core").length;
    const shared = apart.length - core;
    out.push(`  also ${[...(core ? ["the core cycle's area"] : []), ...(shared ? [count(shared, "shared file") + ", an area each"] : [])].join(" and ")}: no entry grows them; the areas above use them`,
      `    List (them too): ${surveyCommand("--section areas --shared")}`);
  }
  if (areas.shared.length) {
    // The first five, or as many as --limit asks for.
    const listed = areas.shared.slice(0, asked ? limit : 5);
    out.push(`  in two or more areas  ${count(areas.shared.length, "file")}, the most areas first: ${listed.map((one) => `${repoOf(source, one.file)} (${one.areas})`).join(", ")}${areas.shared.length > listed.length ? `, … ${areas.shared.length - listed.length} more` : ""}`);
    if (areas.shared.length > listed.length) out.push(`    List (every one, with every area): ${surveyCommand(`--section areas --limit ${many}`)}`);
  }
  if (source.signals.sources.churn === null) {
    out.push(source.signals.sources.churn_note ? "  churn left out: no Git history here" : "  churn left out; read from Git history: pal-cli survey --churn");
  }
  const first = shown.find((area) => area.entries.length >= 2) ?? shown[0]!;
  out.push(`  Open (one area whole: its entries, hubs, files by the entries that reach them, tests; ${first.name} for example): ${areaCommand(first)}`, "");
  return out;
}

/**
 * One area whole: its entries, signals, hubs with their places, its files by how many of its entries reach them (its
 * own files before those another area holds too), what it uses, its tests (the first `limit`) and its sensitive names.
 */
function areaText(source: SurveySource, area: Area, limit: number, legend: boolean, whole = false): string[] {
  const paths = areaPaths(source, area);
  const held = new Map(source.areas.shared.map((one) => [repoOf(source, one.file), one.areas]));
  const tested = (source.tests ?? []).length > 0;
  const n = area.entries.length;
  const role = (file: string) => source.structure.roles[file]?.role;
  const core = area.uses.filter((file) => role(file) === "core");
  const shared = area.uses.filter((file) => role(file) !== "core");
  const head = [entryKinds(area), `${count(paths.length, "file")}${area.shared_files ? `, ${area.shared_files} also in other areas` : ""}`,
    `called from ${count(area.called_from, "other file")}`, ...(area.uses.length ? [`uses ${area.uses.length} shared or core ${area.uses.length === 1 ? "file" : "files"}`] : []),
    ...(tested ? [area.tests.length ? count(area.tests.length, "test file") : "no tests"] : []), `PAL ${area.pal.covered_files}/${area.pal.files}`];
  const out = [`AREA  ${area.name}  ${head.join(" · ")}`, ...familyElsewhere(source, area)];
  // Text files no plugin reads that name its entries' paths (docs): the first places, and how many entries they name.
  const listed = area.entries.flatMap((one) => (source.entry_points ?? []).filter((entry) => entry.file === one.file && entry.line === one.line));
  const documented = listed.filter((entry) => entry.mentions);
  if (documented.length) {
    // The text files by how many of the area's entries they name, then by path: one file and a count by default.
    const byFile = new Map<string, { line: number; entries: Set<string> }>();
    for (const entry of documented) for (const one of entry.mentioned_in ?? []) {
      const known = byFile.get(one.file) ?? { line: one.line, entries: new Set<string>() };
      known.entries.add(`${entry.file}:${entry.line}`);
      known.line = Math.min(known.line, one.line);
      byFile.set(one.file, known);
    }
    const files = [...byFile].sort(([a, x], [b, y]) => y.entries.size - x.entries.size || (a < b ? -1 : a > b ? 1 : 0));
    const lines = documented.reduce((sum, entry) => sum + (entry.mentions ?? 0), 0);
    const [file, first] = files[0]!;
    out.push(`  mentioned in ${repoOf(source, file)}:${first.line} (it names ${first.entries.size} of its ${count(listed.length, "entry", "entries")})${files.length > 1 ? `; ${count(lines, "line")} in ${count(files.length, "text file")} name ${documented.length} of them` : ""} (text files no plugin reads)`);
  }
  const byEntries = n >= 2;
  if (legend) {
    out.push(byEntries
      ? `  key  deciders: ${DECIDER_IS}; of those its walk reaches, the ones holding intents first, then those that only refuse; each by how many of its entries reach it, then intents, then refusals`
      : `  key  deciders: ${DECIDER_IS}; of its own, the ones holding intents first, then by intents, then refusals`,
      byEntries
      ? "       hubs: the functions, methods and classes two or more of its entries reach, the most first; ties: fewer certain callers first"
      : `       hubs: its own functions, methods and classes with two or more certain callers, the most first${n === 1 ? " (its one entry reaches all it reaches)" : ""}`);
    if (byEntries) out.push("       reach: a walk from an entry's handler along certain calls (and calls by a name only one method has), through the area's files and one call into a shared or core file",
      `       N of ${n}: how many of its entries reach it`);
    out.push("       certain callers: the symbols of the source that call it with certainty (tests not counted)",
      "       called from: other files with a certain call into its code",
      ...(area.shared_files ? ["       (N areas): N areas hold the file, this one too"] : []),
      ...(area.uses.length ? ["       uses: the shared and core files it calls into, where its walk stopped"] : []),
      ...(tested ? ["       tests: test files, each with how many of the area's functions, methods and classes it reaches"] : []));
  }
  // Each entry with its place, and what runs first when a guard does.
  if (n) {
    out.push(`  entries  ${n}`);
    const guard = (symbol: string) => symbol.slice(symbol.indexOf("::") + 2);
    const rows = columns(area.entries.map((entry) => [`    ${entry.label}`, `${repoOf(source, entry.file)}:${entry.line}`]), "", "   ");
    // What runs first, on the line under its entry: a row stays inside the width.
    area.entries.forEach((entry, index) => out.push(rows[index]!, ...(entry.guards.length ? [`      runs first: ${entry.guards.map(guard).join(", ")}`] : [])));
  }
  const signals = signalsText(area.signals);
  if (signals) out.push(`  signals  ${signals}`);
  // A long list: its first `limit`, with its count; one command lists them all.
  const cut: number[] = [];
  const first = <T>(list: readonly T[]) => { if (list.length > limit) cut.push(list.length); return list.slice(0, limit); };
  // Every decider is held (JSON gives them all); the text shows the first six, or --limit, and says how many there are.
  const deciders = area.deciders ?? [];
  if (deciders.length) {
    const shown = deciders.slice(0, Math.max(limit, DECIDERS_SHOWN));
    if (shown.length < deciders.length) cut.push(deciders.length);
    out.push(`  deciders  ${shown.length < deciders.length ? `${shown.length} of ${deciders.length}` : deciders.length}  (${byEntries ? `N of ${n} · ` : ""}intents and refusals · its name · where it is defined)`);
    const decides = (one: (typeof deciders)[number]) => [...(one.intents ? [count(one.intents, "intent")] : []), ...(one.raises ? [count(one.raises, "refusal")] : [])].join(", ");
    out.push(...withPlaces(columns(rightAligned(shown.map((one) => [...(byEntries ? [`    ${one.entries ?? 0} of ${n}`] : []), `${byEntries ? "" : "    "}${decides(one)}`, nameIn(one.symbol)]), byEntries ? [0] : []), "", "   "),
      shown.map((one) => (one.line ? `${repoOf(source, one.file)}:${one.line}` : repoOf(source, one.file)))));
  } else if (area.deciders) out.push(`  deciders  none: no code ${byEntries ? "its walk reaches" : "of its own"} refuses or holds an intent`);
  if (area.hubs.length) {
    out.push(`  hubs  ${area.hubs.length}  (${byEntries ? `N of ${n} · ` : ""}certain callers · its name · where it is defined)`);
    out.push(...withPlaces(columns(rightAligned(area.hubs.map((hub) => [...(hub.entries !== undefined ? [`    ${hub.entries} of ${n}`] : []), `${hub.entries !== undefined ? "" : "    "}${hub.certain}`,
      nameIn(hub.symbol)]), byEntries ? [0, 1] : [0]), "", "   "),
      area.hubs.map((hub) => (hub.file && hub.line ? `${repoOf(source, hub.file)}:${hub.line}` : repoOf(source, hub.symbol.slice(0, hub.symbol.indexOf("::")))))));
  } else out.push(`  hubs  none: ${byEntries ? "no code two or more of its entries reach" : "no code of its own has two or more certain callers"}`);
  // Its files: by how many of its entries reach them (the spine, then what hangs off it), its own before shared ones.
  const named = (file: string) => `${file}${held.has(file) ? ` (${held.get(file)} areas)` : ""}`;
  const ordered = (list: readonly string[]) => [...list].sort((a, b) => Number(held.has(a)) - Number(held.has(b)) || (a < b ? -1 : 1));
  out.push(`  files  ${paths.length}${area.shared_files ? `, ${area.shared_files} also in other areas` : ""}${byEntries ? `, by how many of its ${n} entries reach them (its own files first in a row)` : " (its own files first)"}`);
  if (byEntries) {
    const bands = new Map<number, string[]>();
    for (const row of area.file_reach ?? []) bands.set(row.entries, [...bands.get(row.entries) ?? [], repoOf(source, row.file)]);
    out.push(...columns([...bands].sort(([a], [b]) => b - a).map(([reached, files], index) => [`    reached by ${reached}${index === 0 ? ` of ${n}` : ""}`, ordered(files).map(named).join(", ")]), "", "   "));
  } else out.push(`    ${ordered(paths).map(named).join(", ")}`);
  if (area.uses.length) {
    const coreFiles = source.parts.find((part) => part.role === "core")?.files.length ?? core.length;
    const listed = first(shared);
    out.push(`  uses   ${[...(shared.length ? [`${count(shared.length, "shared file")}${listed.length < shared.length ? `, the ${listed.length} most used` : ""}: ${listed.map((file) => repoOf(source, file)).join(", ")}`] : []),
      ...(core.length ? [`${core.length} of the core's ${count(coreFiles, "file")}`] : [])].join("; ")}`);
    if (core.length) out.push(`    Open (the core): pal-cli survey ${source.path === "." ? "." : source.path} --part core`);
  }
  if (tested) {
    const listed = first(area.tests_by_reach);
    const testName = (test: string) => (test.startsWith(`@${source.alias}/`) ? repoOf(source, test) : test);
    out.push(`  tests  ${area.tests_by_reach.length ? `${count(area.tests_by_reach.length, "test file")}${listed.length < area.tests_by_reach.length ? `, the ${listed.length} that reach the most of its code` : ""}: ${listed.map(({ test, symbols }) => `${testName(test)} (${symbols})`).join(", ")}` : "none reaches it"}`);
  }
  // The names with a sensitive word, by name: the count alone sends the reader to the JSON.
  const inArea = new Set(paths);
  const sensitive = source.signals.modules.filter((one) => inArea.has(repoOf(source, one.file))).flatMap((one) => one.sensitive);
  if (sensitive.length) {
    // A word match, not a place: the count and the command, the names when each list is asked for whole.
    if (whole) out.push(`  sensitive  ${count(sensitive.length, "name")} with a sensitive word (${source.signals.sources.sensitive}): ${sensitive.slice(0, limit).join(", ")}`);
    else out.push(`  sensitive  ${count(sensitive.length, "name")} with a sensitive word (${source.signals.sources.sensitive}); the List step below names them`);
    if (sensitive.length > limit || !whole) cut.push(sensitive.length);
  }
  if (cut.length) out.push(`  List (each list whole): ${surveyCommand(`--section areas ${areaWords.get(area.id) ?? shellWord(area.name)} --limit ${Math.max(...cut)}`)}`);
  if (source.signals.sources.churn === null) out.push(source.signals.sources.churn_note ? "  churn left out: no Git history here" : "  churn left out; read from Git history: pal-cli survey --churn");
  out.push("");
  return out;
}

/**
 * TEMPLATES: what the source's template engines read. The totals (rendered from code, pulled in, neither), the links by
 * kind and how each matched an entry, every literal path no entry matches and those several match (each with its
 * place), the paths built at run time (counted, the first placed), the literal path sets in code, and a row per
 * template.
 */
function templatesText(source: SurveySource, limit: number): string[] {
  const t = source.templates;
  if (!t?.files) return [];
  const local = (file: string) => repoOf(source, file);
  const place = (one: { file: string; line: number }) => `${local(one.file)}:${one.line}`;
  const asked = (one: { kind: string; method: string | null; path: string }) => `${one.kind}${one.method ? ` ${one.method}` : ""} ${one.path}`;
  const out = [`TEMPLATES  ${t.files}  (read by ${t.engines.map((one) => `tpl-engine ${one}`).join(", ")}${t.roots.length ? `; names resolve under ${t.roots.map(local).join(", ")}` : "; no folder the names resolve under is written"})`,
    `  read       ${t.rendered} rendered from code, ${t.pulled} pulled in by another template, ${t.neither.length} neither${t.neither.length ? `: ${t.neither.slice(0, 3).map(local).join(", ")}${t.neither.length > 3 ? `, … ${t.neither.length - 3} more` : ""}` : ""}`,
    `  renders    ${count(t.renders.sites, "render")} in code, ${t.renders.resolved} naming a template here${t.renders.built.length ? `, ${t.renders.built.length} by a name built at run time (not followed)` : ""}${t.renders.unresolved.length ? `, ${t.renders.unresolved.length} by a name no template here has` : ""}${t.routes ? `; ${t.routes_rendering} of ${count(t.routes, "route")} render one within 4 certain calls` : ""}`];
  for (const one of [...t.renders.built, ...t.renders.unresolved.map((item) => ({ ...item, text: `"${item.name}"` }))].slice(0, 3)) out.push(`             ${place(one)}   ${one.text}`);
  if (t.requests.length) {
    out.push("  links      by kind, each matched by its literal path and method to the entries (the route matching tests use):");
    out.push(...columns(rightAligned([["KIND", "ALL", "ONE ENTRY", "SEVERAL", "NONE", "BUILT AT RUN TIME"],
      ...t.requests.map((one) => [one.kind, String(one.all), String(one.one), String(one.several), String(one.none), String(one.built)])], [1, 2, 3, 4, 5]), "    "));
    const byOrder = t.requests.reduce((sum, one) => sum + (one.by_order ?? 0), 0);
    const byName = t.requests.reduce((sum, one) => sum + (one.by_name ?? 0), 0);
    out.push("    key  one entry: a certain link; several: candidates, none certain; none: no entry has that path;",
      ...(byOrder ? [`         one entry by route order: ${byOrder} of them match several routes of one file, and the framework serves the first declared`] : []),
      ...(byName ? [`         by name: ${byName} of them name their entry, matched to the entries the framework gives that name`] : []),
      "         built at run time: a path that starts with a value or mixes text and a value, not followed;",
      "         handed: a literal path a render hands its template as a value (/login)");
  }
  // What the templates load by a literal path: scripts and stylesheets no plugin of the source may read.
  const loads = t.loads ?? [];
  if (loads.length) {
    const unread = loads.filter((one) => one.file && !one.read).length;
    const nowhere = loads.filter((one) => !one.file).length;
    out.push(`  loads      ${count(loads.length, "script or stylesheet", "scripts and stylesheets")} by a literal path in ${count(new Set(loads.map((one) => one.template)).size, "template")}: ${unread} ${unread === 1 ? "is a file" : "are files"} no plugin of this source reads${nowhere ? `, ${nowhere} ${nowhere === 1 ? "names" : "name"} no single file of the source` : ""}`);
    for (const one of loads.slice(0, 3)) out.push(`             ${local(one.template)}:${one.line} loads ${one.kind} ${one.path}${one.file ? ` (${one.file}${one.read ? "" : ", not read"})` : ""}`);
    if (loads.length > 3) out.push(`             … ${loads.length - 3} more; each template's: pal-cli context ${local(loads[0]!.template)}`);
  }
  const none = unrequested(source);
  const every = surveyCommand(`--section templates --limit ${Math.max(t.unmatched.length, t.several.length, t.built.length, t.rows.length, none.length, bridgedOnly(source).length, 1)}`);
  // Routes no link PAL holds requests (no template, redirect or code of this source; tests apart).
  if (none.length) {
    out.push(`  NOT REQUESTED  ${count(none.length, "route")} nothing of this source requests by a literal path (no template's form, link or fetch, redirect, path handed to a template or HTTP request of the code; tests apart)`);
    for (const one of none.slice(0, limit)) out.push(`    ${repoOf(source, one.file)}:${one.line}   ${entryRoute(one)}`);
  }
  // Routes no link of this source requests that a declared bridge reaches: requested, by a bridge link (never certain).
  const bridged = bridgedOnly(source);
  if (bridged.length) {
    out.push(`  BY A BRIDGE ONLY  ${count(bridged.length, "route")} no link of this source requests by a literal path that a declared bridge reaches (a bridge link, never a certain one)`);
    for (const one of bridged.slice(0, limit)) out.push(`    ${repoOf(source, one.file)}:${one.line}   ${entryRoute(one)}`, `      ${bridgedWords(source, one.requested!.bridge!)}`);
    out.push(`    See (each bridge, its links and the sites they match): pal-cli survey --section bridges`);
  }
  const unmatched = t.unmatched.filter((one) => one.name === undefined);
  if (unmatched.length) {
    out.push(`  NO ENTRY HAS THE PATH  ${unmatched.length}`);
    for (const one of unmatched.slice(0, limit)) out.push(`    ${place(one)}   ${asked(one)}`, ...(one.near ? [`      an entry differs by a trailing /: ${one.near}`] : []));
  }
  // Links written by an entry's name that no entry of the source has.
  const unnamed = t.unmatched.filter((one) => one.name !== undefined);
  if (unnamed.length) {
    out.push(`  NO ENTRY HAS THE NAME  ${unnamed.length}`);
    for (const one of unnamed.slice(0, limit)) out.push(`    ${place(one)}   ${one.kind}${one.method ? ` ${one.method}` : ""} by the name ${one.name}`);
  }
  if (t.several.length) {
    out.push(`  SEVERAL ENTRIES MATCH  ${t.several.length}  (candidates, none certain)`);
    for (const one of t.several.slice(0, limit)) out.push(`    ${place(one)}   ${asked(one)}`, `      matches ${one.entries.join(", ")}`);
  }
  if (t.built.length) {
    out.push(`  BUILT AT RUN TIME  ${t.built.length}  (counted, not followed)`);
    for (const one of t.built.slice(0, limit)) out.push(`    ${place(one)}   ${one.kind} ${cut(one.path.replace(/\s+/g, " "), 50)}`);
  }
  if (t.path_sets.length) {
    out.push(`  PATH SETS  ${t.path_sets.length}  (module-level sets of path literals in code; what the code does with them is not said)`);
    for (const one of t.path_sets) out.push(`    ${place(one)}   ${one.name}   ${count(one.values, "path")}, naming ${count(one.entries, "entry", "entries")}`);
  }
  const rows = [...t.rows].sort((a, b) => (b.rendered_by + b.pulled_by) - (a.rendered_by + a.pulled_by) || (a.file < b.file ? -1 : 1));
  // The counts first and the template last: a long path then runs past the width alone, the columns stay columns.
  out.push(`  TEMPLATE ROWS  ${t.rows.length}  (the most rendered and pulled in first)`,
    ...columns(rightAligned([["RENDERED BY", "PULLED IN BY", "PULLS", "REQUESTS", "LINES", "TEMPLATE"],
      ...rows.slice(0, limit).map((one) => [String(one.rendered_by), String(one.pulled_by), String(one.pulls), String(one.requests), String(one.lines), local(one.file)])], [0, 1, 2, 3, 4]), "    "));
  if ([t.unmatched.length, t.several.length, t.built.length, t.rows.length, none.length].some((n) => n > limit)) out.push(`  … more rows than shown; every one: ${every}`);
  const first = rows.find((one) => one.requests) ?? rows[0]!;
  out.push(`  Open (a template, ${local(first.file)} for example: what renders it, what it pulls in, each request's entry):`, `    pal-cli context ${local(first.file)}`, "");
  return out;
}

/** NOT SCANNED: files under the source's path that no language of it reads, by extension and top directory. */
function notScannedText(source: SurveySource, limit = 8): string[] {
  const { not_scanned: seen } = source;
  if (!seen.files && !seen.ignored.length) return [];
  const dirs = (list: readonly { dir: string; files: number }[]) => list.map(({ dir, files }) => `${dir} ${files}`).join(" · ");
  const rows = seen.by_extension.slice(0, limit).map(({ extension, files, dirs: where }) => [`  ${extension || "(no extension)"}`, count(files, "file"), dirs(where)]);
  if (seen.by_extension.length > limit) rows.push(["  other", count(seen.by_extension.slice(limit).reduce((sum, one) => sum + one.files, 0), "file"), `${seen.by_extension.length - limit} more extensions; every one: ${surveyCommand(`--section not-scanned --limit ${seen.by_extension.length}`)}`]);
  if (seen.assets.files) rows.push(["  assets", count(seen.assets.files, "file"), seen.assets.extensions.map(({ extension, files }) => `${extension} ${files}`).join(" · ")]);
  if (seen.excluded.files) rows.push(["  excluded", count(seen.excluded.files, "file"), `by exclude: ${dirs(seen.excluded.dirs)}`]);
  const out = [`NOT SCANNED (${count(seen.files, "file")} under ${source.path} that no language of this source reads: PAL sees nothing in them)`, ...columns(rows)];
  if (seen.ignored.length) out.push(`  gitignored  ${seen.ignored.map((path) => repoOf(source, path)).join(", ")}`);
  if (seen.by_extension.length) out.push(`  a language plugin reads more file types, a template engine plugin a source's templates${source.templates ? ` (${source.templates.engines.join(", ")} reads ${count(source.templates.files, "template")} here: ${surveyCommand("--section templates")})` : ""}`,
    "  how a language plugin is written: pal-cli docs plugins/lang", "  and a template engine plugin: pal-cli docs plugins/tpl-engine");
  out.push("");
  return out;
}





/**
 * The text sections; `--section` prints one. The default prints the facts: entry points, files, the most called
 * code, what no test reaches, and the code no reference reaches. The groupings and orderings PAL derives from them
 * (areas, structure, slices) and the configuration views are printed only when asked for.
 */
export const SECTIONS = ["entry-points", "files", "hubs", "untested", "test-only", "unreferenced", "not-followed", "refusals", "not-scanned", "templates", "containers", "owners", "areas", "structure", "slices", "modules", "adoption"] as const;
export type SurveySection = (typeof SECTIONS)[number];

/** Every lens `--section` opens: a source's sections, then the workspace's bridges (cli/bridges.ts). */
export const LENSES = [...SECTIONS, "bridges"] as const;

/** Rows each section shows by default, to fit one screen; `--limit` sets them all, and `--json` lists everything. */
const SHOWN: Record<SurveySection, number> = {
  "entry-points": 16, files: 10, hubs: 8, untested: 6, unreferenced: 6, "not-followed": 4,
  containers: 8, owners: 20, "not-scanned": 8, templates: 12, areas: 12, structure: 8, slices: 5, modules: 40, refusals: 40, "test-only": 8, adoption: 2,
};

const EMPTY: Record<SurveySection, string> = {
  files: "FILES  none in this scope",
  containers: "CONTAINERS  none: no manifest a language plugin declares holds these files",
  owners: "OWNERS  none named: list the code the project names as canonical in pal.toml, as [survey] owners = [ ... ] with files or symbols; how: pal-cli docs setup/config",
  "not-scanned": "NOT SCANNED  none: a language of the source reads every file under its path",
  templates: "TEMPLATES  none: no template engine plugin reads this source's files (pal-cli plugin list --kind tpl-engine)",
  areas: "AREAS  none in this scope",
  structure: "STRUCTURE  none: no file in this scope",
  "entry-points": "ENTRY POINTS  none in this scope",
  hubs: "HUBS  none: no symbol has two or more certain callers",
  untested: "UNTESTED  none: a test reaches every file with a function or class (static reach, not coverage)",
  unreferenced: "UNREFERENCED  none",
  "not-followed": "NOT FOLLOWED  none",
  slices: "SUGGESTED FIRST SLICES  none: no area in this scope",
  modules: "MODULES  none",
  refusals: "REFUSALS  none: no refusal in this scope (or its language plugin captures none)",
  "test-only": "TEST ONLY  none: every routine tests call has a certain caller in the code too, or none is called only by tests",
  adoption: "ADOPTION  none: no code file in this scope",
};

export interface SurveyTextOptions {
  section?: SurveySection;
  limit?: number;
  /** Open one structural part. */
  part?: SurveyPart["role"];
  /** Open one file, repository-relative: the source around it is surveyed, the file shown. */
  file?: string;
  /** With `--section areas`: the areas asked for by name, each shown whole (they are the sources' only areas). */
  area?: boolean;
  /** With `--section hubs`: their order, by caller files (the default) or by the entries that reach them. */
  by?: HubOrder;
  /** With `--section entry-points`: each entry's refusals listed whole. */
  details?: boolean;
  /** With `--section hubs`: only the hubs that refuse or hold intents. */
  refusing?: boolean;
  /** With `--section areas`: the areas of one shared file each, and the core's, listed too. */
  shared?: boolean;
  /** The overview's BRIDGES line and its command, when the project has a bridges file. */
  bridges?: string[];
}

/** The orders the hubs lens takes (`--by`). */
export const HUB_ORDERS = ["callers", "entries"] as const;
export type HubOrder = (typeof HUB_ORDERS)[number];

/** A source at most as large as a first slice has no parts: its file list is the map. */
const small = (source: SurveySource) => source.files.filter((file) => file.definitions > 0).length <= ADOPTABLE_FILES;

/** The `@alias/…` id of a repository path, as structure and entries name files. */
const idOf = (source: SurveySource, path: string) => `@${source.alias}/${source.path === "." ? path : path.startsWith(`${source.path}/`) ? path.slice(source.path.length + 1) : path}`;

/** The folder every file of a source is in (`deckot/` below `src/backend`), or the source's own path. */
const commonDirs = new WeakMap<SurveySource, string>();
const commonDir = (source: SurveySource) => {
  const known = commonDirs.get(source);
  if (known !== undefined) return known;
  const dirs = source.files.map((file) => posix.dirname(repoOf(source, file.file)).split("/"));
  let shared = dirs[0] ?? source.path.split("/");
  for (const dir of dirs.slice(1)) { let at = 0; while (at < shared.length && at < dir.length && shared[at] === dir[at]) at++; shared = shared.slice(0, at); }
  const found = shared.join("/") || ".";
  commonDirs.set(source, found);
  return found;
};

/** A path below the folder all of its source's files share, for rows inside one source. */
const inSource = (source: SurveySource, path: string) => {
  const base = commonDir(source);
  return base !== "." && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
};


/** The libraries a file calls, by top package: `httpx, sqlite3`. */
const librariesOf = (files: readonly SurveySource["files"][number][], shown = 2) => {
  const all = [...new Set(files.flatMap((file) => Object.keys(file.effects).map((module) => packageOfModule(file.file, module))))];
  return all.length ? `${all.slice(0, shown).join(", ")}${all.length > shown ? ` +${all.length - shown}` : ""}` : "-";
};

/** A file's PAL state in a cell: `yes (2 intents)`, `bootstrap`, `-`. */
const palCell = (file: SurveySource["files"][number]) => {
  const intents = file.markers.distinct_intents ?? file.markers.intents;
  const marks = [...(intents ? [count(intents, "intent")] : []), ...(file.markers.anchors ? [count(file.markers.anchors, "anchor")] : [])];
  return `${file.bootstrap ? "bootstrap" : file.pal ? "yes" : "-"}${marks.length ? ` (${marks.join(", ")})` : ""}`;
};

/** How far a test's reach is counted, in the one phrase the overview and the untested lens share. */
function reachWords(depth: number): string {
  return depth === 1 ? "by a direct import or call" : `within ${depth} certain calls`;
}

/** The cycles whose files are in a part, largest first, each with its shared reach (other files counted). */
function cyclesIn(source: SurveySource, part: SurveyPart): { files: string[]; reach: number; reachedBy: number; loop: LoopStep[]; local: { file: string; line: number }[] }[] {
  const own = new Set(part.files.map((file) => idOf(source, repoOf(source, file))));
  return source.structure.cycles.filter((cycle) => cycle.files.length && own.has(cycle.files[0]!)).map((cycle) => {
    const at = source.structure.roles[cycle.files[0]!]!;
    return { files: cycle.files, reach: at.vfo - 1, reachedBy: at.vfi - 1, loop: cycle.loop ?? [], local: cycle.local_imports ?? [] };
  });
}

/** A part's cycles in a few words, for its overview row: `in a cycle of 42 files`, or the cycles it holds. */
function cyclesWords(source: SurveySource, part: SurveyPart): string | null {
  const cycles = cyclesIn(source, part);
  if (!cycles.length) return null;
  if (cycles.length === 1 && cycles[0]!.files.length === part.files.length) return `in a cycle of ${cycles[0]!.files.length} files: each reaches every other, so they share one reach`;
  return `holds ${cycles.length === 1 ? "a cycle" : `${cycles.length} cycles`} of ${cycles.map((cycle) => cycle.files.length).join(" and ")} files: the files of each share one reach`;
}

/** PARTS: one row per structural part, in walking order, with what its files hold; its key files on the line under it. */
function partsText(source: SurveySource): string[] {
  if (!source.parts.length) return [];
  const rows = source.parts.map((part) => [part.role, String(part.files.length), String(part.lines), part.entries ? String(part.entries) : "-",
    (source.tests ?? []).length ? String(part.tests) : "?", part.raises ? String(part.raises) : "-", part.pal.coded ? `${part.pal.covered}/${part.pal.coded}` : "-"]);
  const lines = columns(rightAligned([["PART", "FILES", "LINES", "ENTRIES", "TESTS", "REFUSALS", "PAL"], ...rows], [1, 2, 3, 4, 5]), "  ");
  const at = source.alias ? `pal-cli survey ${source.path === "." ? "." : source.path}` : "pal-cli survey";
  return [`PARTS  ${source.parts.length}`,
    ...source.parts.map((part, index) => `  ${index ? "     " : "key  "}${part.role}: ${PART_WORDS[part.role]}`),
    `       ${PART_IS}`,
    "       PAL: the files with a PAL file, of those with code",
    // The key's long entry broken at its phrases, one rank a line.
    `       key files: a part's first two files below ${commonDir(source)}/, by its rank:`,
    `         ${PART_MEASURE.control} for control; ${PART_MEASURE.core} for core and shared;`,
    `         ${PART_MEASURE.periphery} for periphery`,
    lines[0]!,
    ...source.parts.flatMap((part, index) => {
      const cycles = cyclesWords(source, part);
      return [lines[index + 1]!, ...(cycles ? [`      ${cycles}`] : []),
        `      key files: ${part.files.slice(0, 2).map((file) => repoOf(source, file)).join(", ")}${part.files.length > 2 ? `; every one: ${at} --part ${part.role}` : ""}`];
    }),
    // The files no part holds (nothing of their own to link), so the parts add up to the source's files.
    ...(() => {
      const held = new Set(source.parts.flatMap((part) => part.files));
      const rest = source.files.filter((file) => !held.has(file.file)).map((file) => repoOf(source, file.file));
      return rest.length ? [`  ${"none".padEnd(10)}${String(rest.length).padStart(7)}  not in a part: ${NONE_WORDS}`, `      files: ${rest.join(", ")}`] : [];
    })(),
    ""];
}

/** LENSES: the facts that cut across parts, each with its count; `--section <name>` opens one. */
function lensesText(source: SurveySource): string[] {
  const entries = source.entry_points?.length ?? 0;
  const tested = (source.tests ?? []).length > 0;
  const untested = source.untested.length + source.files.filter((file) => file.definitions > 0 && !file.tests.length && file.tests_by_name.length).length;
  const listed = (source.entry_points ?? []).filter((entry) => entry.kind !== "config").length;
  const config = entries - listed;
  // One row per lens: its count and what is counted, in the words its own section heads it with.
  const items: [string, string, string][] = [
    ["entry-points", source.entry_points_unknown && !entries ? "unknown" : String(entries),
      config ? `the frameworks' entries (${listed} listed by the lens; ${config} config ${config === 1 ? "entry is" : "entries are"} listed with --details)` : "the frameworks' entries"],
    ["refusals", String(source.files.reduce((sum, file) => sum + file.raises.length, 0)), "places the code refuses"],
    ["untested", tested ? String(untested) : "unknown", `code files no test reaches ${reachWords(source.test_reach.depth)}`],
    ["unreferenced", String(source.unreferenced.length), "symbols no caller reaches, not even by name"],
    ...(tested ? [["test-only", String(source.test_only?.length ?? 0), "functions and methods only tests call"] as [string, string, string]] : []),
    ["not-followed", String(source.not_followed.length), "symbols reached only in ways PAL cannot follow"],
    ["hubs", String(source.hubs.filter((hub) => hub.certain >= 2).length), "symbols with two or more certain callers (tests not counted)"],
    ["areas", String(source.areas.areas.length), (() => {
      if (source.areas.basis !== "entry points") return "groups of files to adopt one at a time, each with its hubs and tests";
      const core = source.areas.areas.some((area) => area.foundation === "core");
      const shared = source.areas.areas.filter((area) => area.foundation === "shared").length;
      const apart = [...(core ? ["the core"] : []), ...(shared ? [count(shared, "shared file")] : [])];
      return `entry points with the code they reach, each with its hubs and tests: ${source.areas.areas.filter((area) => area.entries.length).length} from entries${apart.length ? `, then ${apart.join(" and ")}, an area each` : ""}`;
    })()],
    ["slices", String(source.slices.length), (() => {
      const ranked = source.slices.filter((slice) => !slice.foundation);
      const inside = ranked.filter((slice) => slice.inside).length;
      const apart = source.slices.length - ranked.length;
      return `suggested slices to adopt: ${ranked.length - inside} ranked${inside ? `, ${inside} inside them` : ""}${apart ? `, ${apart} of one shared file or the core cycle, not ranked` : ""}`;
    })()],
    ...(source.templates ? [["templates", String(source.templates.files), `templates ${source.templates.engines.join(", ")} reads: what renders each, what it pulls in, its forms, links and fetches${unrequested(source).length ? `; ${count(unrequested(source).length, "route")} nothing of this source requests by a literal path` : ""}`] as [string, string, string]] : []),
    ["structure", String(source.structure.cycles.length), `cycles in the file graph${source.structure.cycles.length ? ` (the largest of ${source.structure.cycles[0]!.files.length} files)` : ""}${source.structure.levels.length ? `, and its ${count(source.structure.levels.length, "level")}` : ""}`],
  ];
  const name = Math.max(...items.map(([one]) => one.length));
  const number = Math.max(...items.map(([, value]) => value.length));
  return [`LENSES  ${items.length}  (each across the ${small(source) ? "files" : "parts"}, opened with --section and its name)`,
    ...items.map(([one, value, what]) => `  ${one.padEnd(name)}  ${value.padStart(number)}  ${what}`),
    `  See (one lens across the ${small(source) ? "files" : "parts"}, the hubs for example): ${surveyCommand("--section hubs")}`, ""];
}

/** One part: its files grouped by folder, ranked by the part's measure, with reach, entries, tests, raises and PAL. */
function partText(source: SurveySource, role: SurveyPart["role"], limit: number): string[] {
  if (small(source)) return [`PART ${role}  this source has no parts: its files fit one list`, `  the list: pal-cli survey @${source.alias}`, ""];
  const part = source.parts.find((one) => one.role === role);
  if (!part) return [`PART ${role}  none in this source`, ...source.parts.map((one) => `  its part ${one.role}: pal-cli survey @${source.alias} --part ${one.role}`), ""];
  const byPath = new Map(source.files.map((file) => [repoOf(source, file.file), file]));
  const shown = part.files.slice(0, limit);
  const kinds = (path: string) => {
    const found = new Map<string, number>();
    for (const entry of source.entry_points ?? []) if (entry.file === idOf(source, path)) found.set(entry.kind, (found.get(entry.kind) ?? 0) + 1);
    return found.size ? [...found].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([kind, n]) => `${kind} ${n}`).join(" · ") : "-";
  };
  const reach = (path: string) => source.structure.roles[idOf(source, path)];
  // What a file guards: the entries its guards run first for (the framework plugin's guards, defined in it).
  const guardedBy = new Map<string, Set<string>>();
  for (const entry of source.entry_points ?? []) for (const guard of entry.guards) {
    const module = guard.slice(0, guard.indexOf("::"));
    const file = source.files.find((one) => one.file.replace(/\.[^./]+$/, "") === module)?.file;
    if (file) guardedBy.set(repoOf(source, file), (guardedBy.get(repoOf(source, file)) ?? new Set()).add(`${entry.file}:${entry.line}`));
  }
  const guarded = (path: string) => guardedBy.get(path)?.size ?? 0;
  // The cycles of this part: said once, first, where their shared numbers are.
  const cycles = cyclesIn(source, part);
  const cycleOf = new Map(cycles.flatMap((cycle) => cycle.files.map((file) => [repoOf(source, file), cycle.files.length] as const)));
  // Folders in the order of their best-ranked file; files in rank order within each.
  const folder = (path: string) => { const dir = posix.dirname(inSource(source, path)); return dir === "." ? "./" : `${dir}/`; };
  const order = [...new Set(shown.map((path) => folder(repoOf(source, path))))];
  const rows = order.flatMap((dir) => shown.filter((path) => folder(repoOf(source, path)) === dir).map((path) => {
    const repo = repoOf(source, path);
    const file = byPath.get(repo)!;
    const at = reach(repo);
    const tests = (source.tests ?? []).length ? `${file.tests.length}${file.tests_by_name.length ? ` (+${file.tests_by_name.length} by name)` : ""}` : "?";
    const libraries = [...new Set(Object.keys(file.effects).map((module) => packageOfModule(file.file, module)))];
    const entries = kinds(repo);
    // The part's own measure first: the direct one it ranks by (lines for the periphery), then reach.
    const lines = `${file.lines} lines`;
    const shared = cycleOf.has(repo) ? ` (shared by its cycle of ${cycleOf.get(repo)} files)` : "";
    const facts = [...(role === "periphery" || role === "isolated" ? [lines] : []), ...measureCells(role, file),
      `reach ${at ? at.vfo - 1 : 0}`, `reached by ${at ? at.vfi - 1 : 0}${shared}`, ...(role === "periphery" || role === "isolated" ? [] : [lines]),
      `tests ${tests}`, `refusals ${file.raises.length ? String(file.raises.length) : "-"}`, ...(file.returns_error?.length ? [`returns an error ${file.returns_error.length}`] : []), `PAL ${palCell(file)}`,
      ...(guarded(repo) ? [`runs first for ${count(guarded(repo), "entry", "entries")}`] : []),
      ...(entries !== "-" ? [`entries: ${entries}`] : []), ...(libraries.length ? [`effect calls: ${libraries.join(", ")}`] : [])];
    return { repo, facts };
  }));
  // A cycle's block first: its size, the reach its files share and why, how they are ranked instead, its loop.
  const listCycle = structureCommand(source);
  const cycleBlock = cycles.slice(0, 3).flatMap((cycle, index) => cycleLines({ size: cycle.files.length, reach: cycle.reach, reachedBy: cycle.reachedBy, loop: cycle.loop },
    cycle.files.length === part.files.length, RANK_BY[role], (file) => repoOf(source, file)).map((line, at) => `  ${index === 0 && at === 0 ? "cycle  " : "       "}${line}`));
  if (cycles.length > 3) cycleBlock.push(`       … ${cycles.length - 3} more cycles in this part, each with its own loop`);
  if (cycles.length) cycleBlock.push(`       List (${cycles.length === 1 ? `the cycle's ${cycles[0]!.files.length} files` : "every cycle's files"}): ${listCycle}`);
  // The key says the terms this screen's rows use, and only those (a mark no row carries is not explained).
  const used = (pattern: RegExp) => rows.some((row) => row.facts.some((fact) => pattern.test(fact)));
  const marks = [...(used(/^PAL yes \(/) ? ["yes (N intents): a PAL file with N intents marked"] : []), ...(used(/^PAL bootstrap/) ? ["bootstrap: the source's first file"] : [])];
  const dashes = [...(used(/^refusals -$/) ? ["refusals -: the file refuses nowhere"] : []), ...(used(/^PAL -$/) ? ["PAL -: it has no PAL file"] : [])];
  // One block a file: its repository path whole (copied as it is), then its facts on the line under it. Where the part
  // leads first: the entry families and the hubs that sit in it.
  const out = [`PART ${role}  ${count(part.files.length, "file")}, below ${commonDir(source)}/`,
    ...partLeads(source, part),
    ...cycleBlock,
    `  key  ${role}: ${PART_WORDS[role]}`,
    `       ${PART_IS}`,
    ...MEASURE_WORDS.filter((line) => !line.startsWith("re-exports") || used(/^re-exports /)).map((line) => `       ${line}`),
    ...(used(/^tests \d+ \(\+/) ? [`       tests: test files that reach it within ${source.test_reach.depth} certain calls (+N by name: only a name matches)`] : []),
    ...(used(/^effect calls: /) ? ["       effect calls: libraries it calls that act outside the program (a database, the network)"] : []),
    ...(used(/^returns an error /) ? [`       refusals: where its code refuses; returns an error: where it returns an error response the framework plugin recognises (a status of 400 or more written in the code). A refusal returned through the project's own routine (an error page) counts only when [survey] refusals names that routine`] : []),
    // The order in two short sentences (G34), and every mark a row carries.
    "       order: the files are grouped by folder. The folders follow the rank of their best file;",
    `         inside a folder, by rank: ${used(/^re-exports /) ? PART_RANK[role].replace(", ties by path", " (one that re-exports: by the files importing through it), ties by path") : PART_RANK[role]}.`,
    ...(marks.length ? [`       PAL: ${marks.join("; ")}`] : []),
    ...(dashes.length ? [`       -: none (${dashes.join("; ")})`] : [])];
  for (const row of rows) out.push(`    ${row.repo}`, `      ${row.facts.join(" · ")}`);
  return [...out, ...(part.files.length > shown.length ? [`  … ${part.files.length - shown.length} more; every one: pal-cli survey ${source.path} --part ${role} --limit ${part.files.length}`] : []), ""];
}

/**
 * What a part holds that a reader opens first: its entry families (a file's routes under their first path segment,
 * its other entries by kind), the most entries first, and its hubs (routines called with certainty from the most
 * files), the first three of each, with the commands for one family and one hub.
 */
function partLeads(source: SurveySource, part: SurveyPart): string[] {
  const files = new Set(part.files.map((file) => repoOf(source, file)));
  const out: string[] = [];
  const entries = (source.entry_points ?? []).filter((entry) => files.has(repoOf(source, entry.file)) && entry.kind !== "config" && entry.kind !== "middleware");
  const families = new Map<string, typeof entries>();
  for (const entry of entries) families.set(familyKey(entry, entry.path), [...families.get(familyKey(entry, entry.path)) ?? [], entry]);
  const named = [...families.values()].map((list) => {
    const route = list[0]!.kind === "route" && list[0]!.path?.startsWith("/");
    const parts = list.map((one) => (one.path ?? "").split("/").filter(Boolean));
    const common: string[] = [];
    for (let at = 0; route && parts[0]?.[at] !== undefined && parts.every((one) => one[at] === parts[0]![at]); at++) common.push(parts[0]![at]!);
    return { word: route ? `/${common.join("/")}` : `(${list[0]!.kind})`, file: repoOf(source, list[0]!.file), count: list.length };
  }).sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
  if (named.length) {
    const apart = (source.entry_points ?? []).filter((entry) => files.has(repoOf(source, entry.file)) && (entry.kind === "config" || entry.kind === "middleware")).length;
    out.push(`  entries  ${count(entries.length, "entry", "entries")}${apart ? ` (and ${apart} config or middleware)` : ""} in ${count(named.length, "family", "families")}, the most first: ${named.slice(0, 3).map((one) => `${one.word} (${one.file}, ${one.count})`).join(", ")}${named.length > 3 ? `, … ${named.length - 3} more` : ""}`);
    const route = named.find((one) => one.word.startsWith("/") && one.word !== "/");
    if (route) out.push(`    List (one family's entries, ${route.word} for example): ${surveyCommand(`--section entry-points ${shellWord(route.word)}`)}`);
  } else out.push("  entries  none in this part");
  const hubs = source.hubs.filter((hub) => hub.certain >= 2 && files.has(repoOf(source, hub.file))).sort((a, b) => b.files - a.files || b.certain - a.certain || (a.symbol < b.symbol ? -1 : 1));
  if (hubs.length) {
    out.push(`  hubs     ${count(hubs.length, "hub")}, the most caller files first: ${hubs.slice(0, 3).map((hub) => `${nameIn(hub.symbol)} (${repoOf(source, hub.file)}, from ${count(hub.files, "file")})`).join(", ")}${hubs.length > 3 ? `, … ${hubs.length - 3} more` : ""}`,
      `    See (callers line by line, ${nameIn(hubs[0]!.symbol)} for example): pal-cli refs ${symbolOf(source, hubs[0]!)}`);
  }
  return out;
}

/** The structure lens of a whole source: every cycle's files, whatever scope printed the step. */
const structureCommand = (source: SurveySource) => `pal-cli survey ${source.path === "." ? "." : source.path} --section structure`;


/** The libraries with effects a file calls, by top package (`httpx, beanie`); each call's line: the file view. */
function effectCalls(file: SurveySource["files"][number]): string {
  return [...new Set(Object.keys(file.effects).map((module) => packageOfModule(file.file, module)))].join(", ");
}

/** The source narrowed to one file: its rows, entries, hubs and symbols, for the file view and its JSON. */
export function fileSlice(source: SurveySource, path: string): SurveySource {
  const own = (file: string) => repoOf(source, file) === path;
  const entries = source.entry_points?.filter((entry) => own(entry.file));
  const kinds = new Map<string, number>();
  for (const entry of entries ?? []) kinds.set(entry.kind, (kinds.get(entry.kind) ?? 0) + 1);
  const id = idOf(source, path);
  return { ...source, files: source.files.filter((file) => own(file.file)),
    ...(entries ? { entry_points: entries, entry_kinds: [...kinds].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([kind, n]) => ({ kind, count: n })) } : {}),
    structure: { ...source.structure, cycles: source.structure.cycles.filter((cycle) => cycle.files.includes(id)) },
    hubs: source.hubs.filter((hub) => own(hub.file)), unreferenced: source.unreferenced.filter((item) => own(item.file)),
    not_followed: source.not_followed.filter((item) => own(item.file)), untested: source.untested.filter((file) => own(file)) };
}

/** A file's PAL in words: `PAL file: pal/x.pal · 10 rules`, the bootstrap file, or none. */
function palWords(file: SurveySource["files"][number], path: string): string {
  const rules = file.markers.distinct_intents ?? file.markers.intents;
  const marks = [...(rules ? [count(rules, "intent")] : []), ...(file.markers.anchors ? [count(file.markers.anchors, "anchor")] : [])];
  const pal = palFileOf(path);
  const head = file.bootstrap ? "PAL: the bootstrap file, covered by the source root map" : pal ? `PAL file: ${pal}` : file.pal ? "PAL file: yes" : "no PAL file";
  return [head, ...marks.map((mark) => `${mark} marked`)].join(" · ");
}

/** The calls into libraries with effects, a library a line: how many, and where. */
function effectLines(file: SurveySource["files"][number], path: string): string[] {
  const top = (module: string) => packageOfModule(file.file, module);
  const byPackage = new Map<string, number[]>();
  for (const [module, lines] of Object.entries(file.effects)) byPackage.set(top(module), [...byPackage.get(top(module)) ?? [], ...lines]);
  if (!byPackage.size) return [];
  return ["  effect calls (into libraries that act outside the program, such as a database or the network):",
    ...[...byPackage].map(([module, lines]) => {
      const unique = [...new Set(lines)].sort((a, b) => a - b);
      return `    ${module}  ${count(unique.length, "call")}, at ${unique.map((line) => `${path}:${line}`).join(", ")}`;
    })];
}

/** A module's package (its top name) by the language plugin of the file that imports it (`packageOf`), set when survey loads the mapping. */
let packageOfModule: (file: string, module: string) => string = (_file, module) => packageName(null, module);
/** The PAL file that covers a repository path, set when survey loads the mapping. */
let palFileOf: (path: string) => string | null = () => null;
/** A test unit's first line in its file (the language plugin's unit), set when survey loads the mapping. */
let testLineOf: (file: string, name: string) => number | null = () => null;
/** A framework's path parameter pattern (`http.pathParameter`), by source and framework id; set per run. */
let pathParameterOf: (alias: string, framework: string) => RegExp | null = () => null;
/** On a file screen, how many test functions a block lists before its count per test file and its List step: 5, or --limit. */
let fileTests = 5;

/** One file: its place in the structure, then its entries, users, tests, effects, raises, hubs and loose symbols. */
function fileText(source: SurveySource, path: string): string[] {
  const one = fileSlice(source, path);
  const file = one.files[0];
  if (!file) return [`FILE  ${path}  is no product file of source ${source.path === "." ? "./" : `${source.path}/`}`, ""];
  const at = source.structure.roles[idOf(source, path)];
  const role = at ? at.role : source.structure.isolated.includes(idOf(source, path)) ? "isolated" : null;
  // A source too small for parts gives no part name: its roles split at a median of a few files.
  const named = role && !small(source) ? `part ${role}` : role ? "" : `not in the graph: ${NONE_WORDS.replace(/^files/, "a file")}`;
  const measures = role || file.called_from || file.calls_into ? measureCells(role === "control" ? "control" : null, file) : [];
  const out = [`FILE  ${path}  ${[named, ...measures, ...(at ? [`reaches ${count(at.vfo - 1, "other file")}, reached by ${at.vfi - 1} (directly or through others)`] : [])].filter(Boolean).join(" · ")}`,
    `  ${count(file.lines, "line")} · ${count(file.definitions, "definition")} · ${palWords(file, path)}`, ""];
  // Its facts: the detail lines of its FILES row (users, tests, test functions, environment), then its cycle and what
  // it uses and calls out to; the one-row table itself would repeat the heading.
  const detail = filesText({ ...one, structure: { ...one.structure, cycles: [] } }, 1, true, Infinity, false, false).slice(1).filter((line) => line !== "");
  const listed = (all: readonly string[]) => all.map((used) => repoOf(source, used)).join(", ");
  // Which cycle it is in, and the shortest loop through it: not every file of the cycle joined by an arrow.
  const cycle = one.structure.cycles[0];
  const loop = file.loop ?? [];
  const cycleText = cycle && loop.length ? [
    `  cycle    one of the ${cycle.files.length} files of a cycle${role && !small(source) ? ` (in part ${role})` : ""}: each reaches every other, so all share this reach.`,
    ...loopLines(loop, (one) => repoOf(source, one), " through it").map((line) => `           ${line}`),
    `           List (the cycle's ${cycle.files.length} files): ${structureCommand(source)}`,
  ] : [];
  out.splice(out.length - 1, 0, ...cycleText, ...detail.map((line) => line.replace(/^ {6}/, "  ")),
    ...(file.uses.length ? [`  uses     ${listed(file.uses)}`] : []),
    ...testOnlyUsed(source, file.uses),
    ...effectLines(file, path));
  out.push(...entryTableText(one, 16, true), ...refusalsText(one, 30), ...returnedText(source, file), ...mostCalledText(one, 8), ...unreferencedList(one, 8), ...notFollowedList(one, 8));
  return out;
}

/** Of the files a file uses, the routines only tests call: a line per file, with the command that lists their callers. */
function testOnlyUsed(source: SurveySource, uses: readonly string[]): string[] {
  const used = new Set(uses.map((one) => repoOf(source, one)));
  const rows = (source.test_only ?? []).filter((item) => used.has(repoOf(source, item.file)));
  if (!rows.length) return [];
  const files = [...new Set(rows.map((item) => repoOf(source, item.file)))];
  return [...files.map((file, index) => {
    const names = rows.filter((item) => repoOf(source, item.file) === file).map((item) => nameIn(item.symbol));
    return `  ${index === 0 ? "test only" : "         "} ${file}: ${names.join(", ")} ${names.length === 1 ? "is" : "are"} called only by tests`;
  }), `           See (their callers, ${nameIn(rows[0]!.symbol)} for example): pal-cli refs ${repoOf(source, rows[0]!.file)}::${nameIn(rows[0]!.symbol)} --up`];
}

/** RETURNS AN ERROR: the error responses a file's code returns, as its framework plugin recognises them. */
function returnedText(source: SurveySource, file: SurveySource["files"][number]): string[] {
  const all = file.returns_error ?? [];
  if (!all.length) return [];
  const path = repoOf(source, file.file);
  return [`RETURNS AN ERROR  ${all.length}  (error responses its code returns, which the framework plugin recognises: refusals counted apart)`,
    ...all.flatMap((one) => [`  ${path}:${one.line}  in ${one.in ?? "the file's top level"}`, `${VERBATIM}      ${one.text}`]), ""];
}

/** Where a screen sits in the walk, and the commands that go one step on: the end of every walk's screen. */
function nextLines(sources: readonly SurveySource[], options: SurveyTextOptions): string[] {
  // Each step one line, its command whole and last (docs workflow/reading); an example names a real file or symbol.
  const pad = "      ";
  if (options.file) {
    const source = sources[0]!;
    const at = source.structure.roles[idOf(source, options.file)];
    const own = source.hubs.find((hub) => repoOf(source, hub.file) === options.file) ?? null;
    const symbol = own ? symbolOf(source, own) : (() => {
      const id = source.files.find((one) => repoOf(source, one.file) === options.file)?.raises.find((one) => one.in)?.in;
      return id ? `${options.file}::${id}` : null;
    })();
    return ["END   the file is the walk's last level: read its code, or follow a symbol",
      ...(symbol ? [`${pad}See (a symbol's callers, ${symbol.split("::").at(-1)} for example): pal-cli refs ${symbol}`] : []),
      `${pad}Open (what governs it): pal-cli context ${options.file}`,
      ...(at && !small(source) ? [`${pad}Open (back to its part): pal-cli survey @${source.alias} --part ${at.role}`] : []),
      `${pad}Open (back to the overview): pal-cli survey @${source.alias}`];
  }
  if (options.part) {
    const source = sources.find((one) => !small(one) && one.parts.some((part) => part.role === options.part));
    if (!source) return [`NEXT  Open (back to the overview): pal-cli survey${sources.length === 1 ? ` @${sources[0]!.alias}` : ""}`];
    const first = source.parts.find((one) => one.role === options.part)!.files[0]!;
    const others = source.parts.map((part) => part.role).filter((role) => role !== options.part);
    const entries = source.parts.find((one) => one.role === options.part)!.entries;
    return [`NEXT  The walk has 3 levels: the overview, then a part (here), then one file.`,
      `${pad}Open (a file, its first row for example): pal-cli survey ${repoOf(source, first)}`,
      ...others.map((role) => `${pad}Open (another part): pal-cli survey @${source.alias} --part ${role}`),
      // A lens covers the whole source (survey takes --part or --section, not both): said so.
      ...(entries ? [`${pad}List (the entry points of the whole source, this part's among them): pal-cli survey @${source.alias} --section entry-points`] : []),
      `${pad}Open (back to the overview): pal-cli survey @${source.alias}`];
  }
  const large = sources.filter((source) => !small(source)).sort((a, b) => b.files.length - a.files.length)[0];
  const part = large?.parts[0];
  const first = sources[0];
  const example = first?.files.filter((one) => one.definitions > 0).sort((a, b) => b.used_by.length - a.used_by.length)[0];
  const file = part?.files[0] ? repoOf(large!, part.files[0]) : example ? repoOf(first!, example.file) : null;
  const hub = first?.hubs.find((one) => one.certain >= 2) ?? first?.hubs[0];
  // Advice in plain sentences first, then each instruction with its command (docs workflow/reading).
  return [
    `NEXT  The walk has ${large ? "3 levels: this overview, then a part, then one file" : "2 levels: this overview, then one file"}. For a task, search the code for its words, then open the files they hit (survey takes no search terms).`,
    ...(large && part ? [`${pad}Open (a part): pal-cli survey @${large.alias} --part ${part.role}`] : []),
    ...(file ? [`${pad}Open (a file, ${file} for example): pal-cli survey ${file}`] : [`${pad}A file: give survey its path.`]),
    `${pad}Open (a lens, the hubs for example): ${surveyCommand("--section hubs")}`,
    ...(sources.length > 1 ? [`${pad}Open (one source): pal-cli survey @${sources[0]!.alias}`] : []),
    ...(hub && first ? [`${pad}See (callers line by line, ${hub.symbol.split("::").at(-1)} for example): pal-cli refs ${symbolOf(first, hub)}`] : []),
    // The lens of what PAL maps is ADOPTION's step, last; with nothing mapped yet, where adopting starts.
    ...(sources.some((source) => source.files.some((file) => file.pal && !file.bootstrap)) ? [] : [`${pad}How (adoption: no PAL file yet; to start from a slice): pal-cli docs workflow/adopt`])];
}





const percent = (value: number) => `${Math.round(value * 100)}%`;

/**
 * STRUCTURE, from the edge down: control files by level, the core cycle, shared files with their fan-in and most
 * called symbols, then how many files are periphery or isolated. Each role says why.
 */
function structureText(source: SurveySource, local: (symbol: string) => string, limit: number, listLevels = false): string[] {
  const { structure } = source;
  if (!structure.files) return [];
  const names = (files: readonly string[]) => files.map(local).join(", ");
  const of = (role: string) => Object.entries(structure.roles).filter(([, one]) => one.role === role)
    .sort(([a, x], [b, y]) => y.vfi - x.vfi || y.level - x.level || (a < b ? -1 : 1));
  const cp = structure.basis === "core-periphery";
  const core = structure.cycles[0];
  const basis = cp
    ? `core-periphery: the largest cycle holds ${core!.files.length} of ${structure.files} files`
    : `a hierarchy: no cycle holds 5% of the files, so roles split at the median reach and fan-in`;
  const out = [`STRUCTURE (${count(structure.files, "file")} · ${count(structure.edges, "edge")}; ${basis}; propagation cost ${percent(structure.propagation_cost)}${structure.left_out_name_only ? `; ${percent(structure.left_out_name_only)} of linked pairs are name-only, left out` : ""})`];
  // Reach and reached by count other files, as every screen of survey does: a file does not count itself.
  const above = (n: number) => cp ? `at least the core's ${count(n - 1, "other file")}` : `more than ${count(n - 1, "other file")} (the median)`;
  const below = (n: number) => cp ? `fewer than the core's ${n - 1}` : `no more than ${n - 1} (the median)`;
  const rows: string[][] = [];
  const control = of("control");
  if (control.length) {
    rows.push(["  control", count(control.length, "file"), `reach ${above(structure.split.vfo)}, reached by ${below(structure.split.vfi)}`]);
    const byLevel = new Map<number, string[]>();
    for (const [file, one] of control) byLevel.set(one.level, [...byLevel.get(one.level) ?? [], file]);
    const levels = [...byLevel].sort(([a], [b]) => b - a);
    // Levels as counts by default (how deep the control files stack); --limit lists each level's files.
    if (!listLevels) {
      rows.push([`    levels`, String(levels.length), `files per level, the deepest first: ${levels.slice(0, 8).map(([level, files]) => `${level}: ${files.length}`).join(", ")}${levels.length > 8 ? ", …" : ""}`]);
      rows.push(["", "", `List (each level with its files): ${surveyCommand(`--section structure --limit ${levels.length}`)}`]);
    } else {
      for (const [level, files] of levels.slice(0, limit)) rows.push([`    level ${level}`, count(files.length, "file"), "", ...files.sort().map(local)]);
      if (levels.length > limit) rows.push(["    …", "", `${levels.length - limit} more levels; every one: ${surveyCommand(`--section structure --limit ${levels.length}`)}`]);
    }
  }
  const coreFiles = of("core");
  if (coreFiles.length) {
    const first = coreFiles[0]![1];
    rows.push(["  core", count(coreFiles.length, "file"), cp
      ? `a cycle of ${core!.files.length}, each reaches ${first.vfo - 1} other files, reached by ${first.vfi - 1}:`
      : "reach and are reached by more than the median:", ...(cp ? core!.files : coreFiles.map(([file]) => file)).map(local)]);
  }
  const shared = of("shared");
  const hubsOf = (file: string) => source.hubs.filter((hub) => hub.file === file).slice(0, 2).map((hub) => `${hub.symbol.slice(hub.symbol.indexOf("::") + 2)} ${hub.certain}`).join(" · ");
  if (shared.length) {
    rows.push(["  shared", count(shared.length, "file"), `reached by ${above(structure.split.vfi)}, reach ${below(structure.split.vfo)}`]);
    for (const [file, one] of shared.slice(0, limit)) rows.push([`    ${local(file)}`, `reached by ${one.vfi - 1} (${percent((one.vfi - 1) / structure.files)})`, hubsOf(file)]);
    if (shared.length > limit) rows.push(["    …", "", `${shared.length - limit} more; every one: ${surveyCommand(`--section structure --limit ${shared.length}`)}`]);
  }
  // Three cells a row; the files a row names (a level's, the core's), each on its own line under it.
  // Two columns, then the third cell under them when the row would pass the width (a long sentence, a command).
  const table = columns(rows.map((row) => row.slice(0, 2)));
  const head = Math.max(...table.map((line) => line.length));
  rows.forEach((row, index) => {
    const third = row[2] ?? "";
    const line = third ? `${table[index]!.padEnd(head)}   ${third}` : table[index]!;
    out.push(...(!table[index]!.trim() ? [`        ${third}`] : line.trimEnd().length <= WIDTH || !third ? [line.trimEnd()] : [table[index]!.trimEnd(), `        ${third}`]));
    out.push(...row.slice(3).map((file) => `        ${file}`));
  });
  const costs = (source.containers ?? []).filter((one) => one.propagation_cost !== undefined);
  if (costs.length) rows.push(["  containers", count(costs.length, "container"), `propagation cost ${costs.slice(0, 4).map((one) => `${one.name} ${percent(one.propagation_cost!)}`).join(" · ")}${costs.length > 4 ? " · …" : ""}`]);
  const periphery = of("periphery").length;
  out.push(`  periphery ${count(periphery, "file")} · isolated ${count(structure.isolated.length, "file")} (no edge either way)${structure.cycles.length > (cp ? 1 : 0) ? ` · other cycles ${structure.cycles.slice(cp ? 1 : 0, (cp ? 1 : 0) + limit).map((cycle) => `[${cycle.files.length}: ${names(cycle.files)}]`).join(" ")}` : ""}`);
  const others = structure.cycles.length - (cp ? 1 : 0);
  if (others > limit) out.push(`  … ${others - limit} more cycles; every one: ${surveyCommand(`--section structure --limit ${others}`)}`);
  out.push("");
  return out;
}



/** A reason every slice listed has, said of them together: `are each called from 3 files outside it`, `have database calls`. */
function togetherWords(reason: string): string {
  if (reason === "no test reaches it") return "are reached by no test";
  const tests = /^(\d+) test files? reach(?:es)? it(.*)$/.exec(reason);
  if (tests) return `are each reached by ${tests[1]} test ${tests[1] === "1" ? "file" : "files"}${tests[2]}`;
  if (/^called /.test(reason)) return `are each ${reason}`;
  return /^behind /.test(reason) ? `are ${reason}` : `have ${reason}`;
}

/** `1st`, `2nd`, `16th`: a place in an order. */
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/**
 * SUGGESTED FIRST SLICES: the ranked slices in suggested order, each with one line of why and the slices that lie
 * inside it under it; the slices of one shared file or of the core counted in one line. The human and the agent choose.
 * `next`: the overview's form, which leaves out the slices PAL already maps whole.
 */
function slicesText(source: SurveySource, limit: number, next = false, listFiles = false, names = true): string[] {
  const areaOf = (slice: SurveySlice) => source.areas.areas.find((one) => one.id === slice.area);
  // As the next slice, one PAL already covers is no suggestion: it is adopted.
  const codeOf = (slice: SurveySlice) => {
    const paths = new Set(areaOf(slice)?.files.flatMap((dir) => dir.files.map((file) => `${dir.dir === "./" ? "" : dir.dir}${file}`)) ?? []);
    const rel = (file: string) => (source.path === "." ? file : file.startsWith(`${source.path}/`) ? file.slice(source.path.length + 1) : file);
    return source.files.filter((file) => paths.has(rel(file.file)) && file.definitions > 0 && !file.bootstrap);
  };
  const covered = (slice: SurveySlice) => { const code = codeOf(slice); return code.length > 0 && code.every((file) => file.pal); };
  // As the next slice, how much of it PAL already maps: the same suggestion after adoption is not the same slice.
  const adopting = source.files.some((file) => file.pal && !file.bootstrap);
  const mapped = (slice: SurveySlice) => { const code = codeOf(slice); return code.length && adopting ? `, PAL on ${code.filter((file) => file.pal).length} of its ${code.length} files with code` : ""; };
  const ranked = source.slices.filter((slice) => !slice.foundation);
  const tops = ranked.filter((slice) => !slice.inside);
  const foundation = source.slices.filter((slice) => slice.foundation);
  // Each ranked slice's place in the whole order, the same number in the overview and the lens.
  const place = new Map(tops.map((slice, index) => [slice.area, index + 1]));
  const groups = next ? tops.filter((slice) => !covered(slice)) : tops;
  if (!groups.length) return [];
  const shown = groups.slice(0, limit);
  const inside = (slice: SurveySlice) => ranked.filter((one) => one.inside === slice.area && (!next || !covered(one)));
  // The sensitive names of each slice, by name: the count alone sends the reader to the JSON.
  const sensitiveOf = (slice: SurveySlice) => {
    const area = areaOf(slice);
    const paths = new Set(area?.files.flatMap((dir) => dir.files.map((file) => `@${source.alias}/${dir.dir === "./" ? "" : dir.dir}${file}`)) ?? []);
    return source.signals.modules.filter((one) => paths.has(one.file)).flatMap((one) => one.sensitive);
  };
  const seen = new Set<string>();
  // A reason every slice shows tells them apart in nothing: it is said once, above them.
  const shared = shown.length > 1 ? shown[0]!.why.filter((reason) => shown.every((slice) => slice.why.includes(reason))) : [];
  // Where the slices with the most sensitive names stand: the adopt guide maps sign-in, roles and secrets first.
  const where = (slice: SurveySlice) => slice.inside ? `inside ${tops.find((one) => one.area === slice.inside)!.name}, ${ordinal(place.get(slice.inside)!)}` : ordinal(place.get(slice.area)!);
  const secret = [...ranked].filter((slice) => slice.sensitive > 0).sort((a, b) => b.sensitive - a.sensitive || ranked.indexOf(a) - ranked.indexOf(b)).slice(0, 3);
  const row = (slice: SurveySlice, lead: string, pad: string, said: readonly string[] = shared) => {
    // A name an earlier slice listed (a file two areas share) is not listed again.
    const sensitive = names ? sensitiveOf(slice).filter((name) => !seen.has(name)) : [];
    for (const name of sensitive) seen.add(name);
    // The files, by repository path (copied as it is), every one: a slice is checkable before it is chosen.
    const files = listFiles ? areaPaths(source, areaOf(slice)!) : [];
    // The file count with the name: "main" is an area of several files, not main.js alone.
    return [`${lead}${slice.name} (${count(slice.files, "file")}): ${slice.why.filter((reason) => !said.includes(reason)).join(", ") || "as above"}${mapped(slice)}`,
      // The count, and at most five of the names (the JSON holds every one).
      ...(sensitive.length ? [`${pad}${count(sensitive.length, "name")} with a sensitive word${sensitive.length > 5 ? ", the first five" : ""}: ${sensitive.slice(0, 5).join(", ")}`] : []),
      ...(files.length ? [`${pad}files: ${files.join(", ")}`] : [])];
  };
  const depth = source.test_reach.depth;
  const nested = ranked.length - tops.length;
  const rest = groups.length - shown.length;
  // The heading short; what the order is for, how it is made and what its numbers mean, a sentence each (G34).
  return ["SUGGESTED FIRST SLICES (a suggestion: you choose)",
    "  This lens is for adopting PAL, choosing what to map first; to find where something is, read the areas, the entries or a view.",
    "  It is not a statement of what matters most to the business.",
    `  Order: as the adopt guide maps first, the most names with a sensitive word (sign-in, roles, secrets); then by kinds of risk signal, small (at most ${ADOPTABLE_FILES} files) and tested first, refusals, and how many files call into it.`,
    `  Refusals are where the code refuses; "called from" counts the other files with a certain call into its code; test files reach it within ${depth} certain calls (+N by name: only a name matches).`,
    ...(nested ? ["  A slice whose files all lie in a larger one is listed under it (\"inside it\"), and the two are placed by the better."] : []),
    "  How (the adopt guide): pal-cli docs workflow/adopt",
    // Shared by the slices shown (not by every slice of the source): said with their number.
    // Of how many: the slices not yet mapped, and how many of the source's ranked slices PAL already maps (G31).
    ...(shared.length ? [`  ${shown.length === groups.length && groups.length === tops.length ? `All ${shown.length} ranked slices` : `The ${shown.length} slices listed here (of ${groups.length} ranked${groups.length < tops.length ? ` and not yet fully mapped; the other ${tops.length - groups.length} have a PAL file for each file with code` : ""})`} ${shared.map(togetherWords).join(" and ")}.`] : []),
    ...shown.flatMap((slice) => [...row(slice, `  ${place.get(slice.area)}. `, "       "), ...inside(slice).flatMap((one) => row(one, "       inside it: ", "         ", []))]),
    ...(rest > 0 ? [`  … ${rest} more ranked${next && groups.length < tops.length ? " and not yet fully mapped" : ""}; every one${next ? ", mapped or not" : ""}: ${surveyCommand(`--section slices --limit ${tops.length}`)}`] : []),
    ...(foundation.length ? [`  Not ranked: ${count(foundation.length, "slice")} of one shared file or of the core cycle, which the ranked ones call into; each as an area: ${surveyCommand(`--section areas --limit ${Math.max(source.areas.areas.length, source.areas.shared.length)}`)}`] : []),
    ""];
}

function modulesText(source: SurveySource, limit: number): string[] {
  const filesWidth = Math.max(...source.modules.map((module) => String(module.files).length));
  const symbolsWidth = Math.max(...source.modules.map((module) => String(module.symbols).length));
  const out = ["MODULES", ...columns(source.modules.slice(0, limit).map((module) => [
    source.path === "." ? module.path : module.path === "./" ? `${source.path}/` : `${source.path}/${module.path}`,
    `${String(module.files).padStart(filesWidth)} ${module.files === 1 ? "file " : "files"}`,
    `${String(module.symbols).padStart(symbolsWidth)} ${module.symbols === 1 ? "symbol " : "symbols"}`,
    `PAL ${module.covered_files}/${module.files}`,
  ]), "  ")];
  // Which files no PAL file covers yet: the "PAL 4/5" of the header, named.
  const uncovered = source.modules.flatMap((module) => module.uncovered ?? []).map((file) => repoOf(source, file));
  if (uncovered.length) out.push(`  no PAL file  ${uncovered.join(", ")}`);
  out.push("");
  return out;
}

/** A repository path for an `@alias/…` file, which every other command accepts. */
const repoOf = (source: SurveySource, file: string) => {
  const rel = file.startsWith(`@${source.alias}/`) ? file.slice(source.alias.length + 2) : file;
  return source.path === "." || !file.startsWith("@") ? rel : `${source.path}/${rel}`;
};
/** A symbol as `<repository path>::<name>`. */
const symbolOf = (source: SurveySource, item: { file: string; symbol: string }) => `${repoOf(source, item.file)}::${item.symbol.slice(item.symbol.indexOf("::") + 2)}`;
/**
 * Table rows whose last cell is a place: on the row when every row fits the width, else on the line under each row,
 * indented, so no row runs past the width and a place is never cut.
 */
/**
 * Where the rest of an area's route family is: the routes of the source under the path its routes share, how many the
 * area holds, and the areas that hold the others (`13 of the 21 /account routes; the other 8 are in account/token (5), …`).
 */
function familyElsewhere(source: SurveySource, area: Area): string[] {
  const all = source.entry_points ?? [];
  const own = area.entries.flatMap((one) => all.filter((entry) => entry.file === one.file && entry.line === one.line && entry.kind === "route" && entry.path?.startsWith("/")));
  if (!own.length) return [];
  const parts = own.map((entry) => entry.path!.split("/").filter(Boolean));
  const common: string[] = [];
  // Up to the first segment the framework calls a parameter (its `http.pathParameter`): the family is the literal part.
  const parameter = pathParameterOf(source.alias, own[0]!.framework);
  for (let at = 0; parts[0]?.[at] !== undefined && !parameter?.test(parts[0][at]!) && parts.every((one) => one[at] === parts[0]![at]); at++) common.push(parts[0]![at]!);
  if (!common.length) return [];
  const prefix = `/${common.join("/")}`;
  const family = all.filter((entry) => entry.kind === "route" && (entry.path === prefix || entry.path?.startsWith(`${prefix}/`)));
  const others = family.filter((entry) => !own.includes(entry));
  if (!others.length) return [];
  const holders = new Map<string, number>();
  for (const entry of others) {
    const name = areaOfEntry.get(`${entry.file}:${entry.line}`) ?? "no area";
    holders.set(name, (holders.get(name) ?? 0) + 1);
  }
  const named = [...holders].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([name, n]) => `${name} (${n})`);
  return [`  routes  ${own.length} of the ${family.length} ${prefix} routes; the other ${others.length} ${others.length === 1 ? "is" : "are"} in ${named.slice(0, 3).join(", ")}${named.length > 3 ? ", …" : ""}`];
}

/** An area's deciders shown before `--limit` asks for more. */
const DECIDERS_SHOWN = 6;
const withPlaces = (rows: readonly string[], places: readonly string[], indent = "      "): string[] => {
  // One layout for the whole table: every place on its row when all fit, else every place under its row.
  const width = Math.max(0, ...rows.map((row) => row.length));
  const fit = rows.every((row, index) => `${row.padEnd(width)}   ${places[index]}`.length <= WIDTH);
  return rows.flatMap((row, index) => (fit ? [`${row.padEnd(width)}   ${places[index]}`] : [row, `${indent}at ${places[index]}`]));
};
const rightAligned = (rows: string[][], numeric: readonly number[]) => {
  const widths = numeric.map((index) => Math.max(...rows.map((row) => row[index]!.length)));
  return rows.map((row) => row.map((cell, index) => (numeric.includes(index) ? cell.padStart(widths[numeric.indexOf(index)]!) : cell)));
};
/** The scope survey was given, so a printed command repeats it whole. */
let surveyAt = "";
/** By area id: the word a printed command names the area by (`account`, `'forms (views/forms_admin)'`, or its id). */
let areaWords = new Map<string, string>();
/** By entry (`file:line`), the name of the area that holds it, over every area (also when one area is asked for). */
let areaOfEntry = new Map<string, string>();
/** Per source: its test files scanned and its rules (marked in code, parent decisions marked nowhere). */
let surveyFacts = new Map<string, { testFiles: number; rules: number; marked: number; parents: number }>();
/** `pal-cli survey <the same scope> <rest>`. */
const surveyCommand = (rest: string) => `pal-cli survey${surveyAt ? ` ${surveyAt}` : ""} ${rest}`;
const more = (shown: number, total: number, section: string) => (total > shown ? [`  … ${total - shown} more; every one: ${surveyCommand(`--section ${section} --limit ${total}`)}`] : []);

/** A limit that leaves exactly one row out shows it: a "1 more" line costs the line it saves. */
const fit = (limit: number, total: number) => (total === limit + 1 ? total : limit);

/** Cut a cell to `width` characters, so a table stays inside a terminal. */
/** Text cut to a width at a word's end when one is near, never mid-word when it can help it. */
const cut = (text: string, width: number) => {
  if (text.length <= width) return text;
  const head = text.slice(0, width - 1);
  const space = head.lastIndexOf(" ");
  return `${space > width - 16 ? head.slice(0, space) : head}…`;
};

/** A `status` worklist kind in words, for the PAL line. */
const DIFFERS: Record<string, string> = {
  decl_missing: "declared in PAL, not in the code", module_missing: "PAL file whose code file is missing",
  signature_mismatch: "signature differs from PAL", members_mismatch: "member PAL names is missing", value_mismatch: "value differs from PAL",
  surface_exceeded: "public name PAL does not declare", intent_unplaced: "intent with no marker in the code", marker_stale: "marker naming no intent",
  proof_missing: "proof case with no proof test", anchor_orphaned: "anchor naming no PAL line", unresolved: "PAL reference that resolves to nothing",
  stage_pending: "stage still pending",
};

/** The source in a few lines: what it is, its tests, how far PAL covers it, the links survey stands on, what it cannot read. */
function overview(source: SurveySource, full: boolean): string[] {
  const { totals, markers } = source;
  const frameworks = source.frameworks?.length ? ` · ${source.frameworks.join(", ")}` : "";
  const out = [`source ${source.path === "." ? "./" : `${source.path}/`} · ${(source.languages ?? [source.language]).join(", ")}${frameworks}`];
  if (!full) return out;
  const empty = source.files.filter((file) => file.lines === 0).length;
  const bare = source.files.filter((file) => file.definitions === 0 && file.lines > 0).length;
  // Counted as the parts count them: certain links, the rest by name.
  const certainTests = new Set(source.files.flatMap((file) => file.tests));
  const tests = certainTests.size;
  const namedTests = new Set(source.files.flatMap((file) => file.tests_by_name).filter((test) => !certainTests.has(test))).size;
  const parts = [...(empty ? [`${empty} empty`] : []), ...(bare ? [`${bare} with no function or class`] : [])];
  out.push(`  code     ${count(totals.files, "file")}${parts.length ? ` (${parts.join(", ")})` : ""} · ${count(totals.symbols, "symbol")}`);
  const globs = source.tests ?? [];
  const facts = surveyFacts.get(source.alias);
  const scanned = facts?.testFiles;
  out.push(`  tests    ${globs.length ? `${scanned !== undefined ? `${count(scanned, "test file")} scanned (${globs.length > 2 ? `${globs.length} globs in pal.toml` : globs.join(", ")}): ` : ""}${tests === 1 ? "1 reaches" : tests ? `${tests} reach` : "none reaches"} the code ${reachWords(source.test_reach.depth)}${namedTests ? `, ${namedTests} more by name only` : ""}${scanned !== undefined && scanned - tests - namedTests > 0 ? `, ${scanned - tests - namedTests} reach none of it` : ""}${scanned === undefined ? ` (${globs.length > 2 ? `${globs.length} globs in pal.toml` : globs.join(", ")})` : ""}` : "none configured (tests = [] in pal.toml), so what is untested is unknown"}`);
  if (source.containers?.length) out.push(`  package  ${source.containers.map((one) => `${one.name} (${one.manifest})`).join(" · ")}`);
  if (source.not_scanned.files) {
    const kinds = [...source.not_scanned.by_extension.map((one) => `${one.extension || "(no extension)"} ${one.files}`), ...(source.not_scanned.assets.files ? [`assets ${source.not_scanned.assets.files}`] : [])];
    out.push(`  not read ${count(source.not_scanned.files, "file")}${kinds.length ? ` (${kinds.join(", ")})` : ""}: no ${source.templates ? "language or template engine" : "language"} plugin of this source reads ${source.not_scanned.files === 1 ? "it" : "them"}; the list: ${surveyCommand("--section not-scanned")}`);
  }
  if (source.templates?.files) {
    const t = source.templates;
    out.push(`  templates ${count(t.files, "template")} read by ${t.engines.join(", ")}: ${t.rendered} rendered from code, ${t.pulled} pulled in by another, ${t.neither.length} neither;${t.routes ? ` ${t.routes_rendering} of ${count(t.routes, "route")} render one within 4 certain calls` : ""}`,
      `    List (each template, its requests and what is not followed): ${surveyCommand("--section templates")}`);
  }
  // Few raises for much code: the code may refuse by returning a value (`return unauthorized()`), which counts once
  // those functions are named. A pointer, not a guess at which functions they are.
  const raised = source.files.reduce((total, file) => total + file.raises.length, 0);
  if (source.files.length >= 40 && raised * 10 < source.files.length) {
    out.push(`  refusals ${count(raised, "refusal")} for ${count(source.files.length, "file")}: if the code refuses by returning a value (return unauthorized()), name those functions in [survey] refusals so they count; how: pal-cli docs setup/config`);
  }
  if (!source.entry_points_unknown && source.entry_points?.length) {
    const kinds = (source.entry_kinds ?? []).map(({ kind, count: n }) => `${kind} ${n}`).join(" · ");
    // The config entries are counted, not listed (the entry-points lens lists the others): said, so the counts agree.
    const config = source.entry_points.filter((entry) => entry.kind === "config").length;
    out.push(`  entries  ${source.entry_points.length}${kinds ? ` (${kinds})` : ""}${config ? `; ${source.entry_points.length - config} listed by --section entry-points, the ${config} config ${config === 1 ? "entry" : "entries"} with --details` : ""}`);
    if (config) out.push(`    List (every entry, the config ones too): ${surveyCommand("--section entry-points --details")}`);
  }
  if (source.entry_points_unknown) {
    const { suggest } = source.entry_points_unknown;
    // Program mains and manifest entries are found without a framework: say they are not the whole set.
    const known = source.entry_points?.length ? `${count(source.entry_points.length, "entry", "entries")} from the code and its manifests; a framework's are unknown` : "unknown";
    out.push(`  entries  ${known}: ${source.frameworks?.length ? "the frameworks named did not load" : "no framework is named"}${suggest.length ? `; it looks like ${suggest.join(", ")}: add frameworks = ${JSON.stringify(suggest)} to its [[sources]] table` : source.frameworks?.length ? "" : " and no installed framework plugin recognises this source.\n           Read its route or handler files by their permission calls instead (context on a line shows what the code relies on).\n    List (the installed framework plugins): pal-cli plugin list --kind framework\n    How (to write a framework plugin): pal-cli docs plugins/framework"}`);
    // Without entries, what reaches code through a route (a test calling it by path) is not counted.
    if (suggest.length) out.push("           until then TESTS and callers leave out what reaches the code through its routes");
  }
  return out;
}

/**
 * ADOPTION: how much PAL maps yet, at most four lines, each with the command that lists it: the PAL files, the raises in
 * files with no PAL file, the intents and their proofs, and the suggested slices (their lens). Not where the code is:
 * after the parts, the entries and the lenses.
 */
function adoptionText(source: SurveySource): string[] {
  const { totals, markers } = source;
  const facts = surveyFacts.get(source.alias);
  const covered = source.files.filter((file) => file.pal && !file.bootstrap && file.definitions > 0).length;
  // A raise a rule governs from its caller (a helper checked where it is called) is mapped, PAL file or not.
  const open = (file: (typeof source.files)[number]) => file.raises.filter((one) => !one.rule).length;
  const left = source.files.filter((file) => !file.pal && file.definitions > 0 && !file.bootstrap);
  const allRaises = source.files.filter((file) => !file.bootstrap).reduce((sum, file) => sum + file.raises.length, 0);
  const leftRaises = left.reduce((sum, file) => sum + open(file), 0);
  const withCode = source.files.filter((file) => file.definitions > 0 && !file.bootstrap).length;
  const aside = source.files.some((file) => file.bootstrap && file.definitions > 0) ? " (the bootstrap aside)" : "";
  // A file with no function or class (a routes table) may still have a PAL file: say so, not "no PAL file yet".
  const bareCovered = source.files.filter((file) => file.pal && !file.bootstrap && file.definitions === 0).map((file) => file.file);
  const bareText = bareCovered.length ? `${count(bareCovered.length, "file")} with no function or class ${bareCovered.length === 1 ? "has" : "have"} one (${bareCovered.map((file) => repoOf(source, file)).join(", ")})` : "";
  const maps = covered + bareCovered.length;
  // The files with no PAL file, most raises first: where rules may be left to map once adoption has started.
  const ordered = [...left].sort((a, b) => open(b) - open(a) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const named = ordered.map((file) => open(file) ? `${repoOf(source, file.file)} (${open(file)} refusal${open(file) === 1 ? "" : "s"})` : repoOf(source, file.file));
  const most = covered && named.length ? `; no PAL file, most refusals first: ${named.slice(0, 2).join(", ")}${named.length > 2 ? `, … ${named.length - 2} more` : ""}` : "";
  const out = ["ADOPTION  (how much PAL maps yet: not where the code is)"];
  out.push(`  PAL      ${covered ? `maps ${maps} of ${count(totals.files, "code file")}; of the ${withCode} that define a function or class${aside}, ${covered} ${covered === 1 ? "has" : "have"} a PAL file${bareText ? `; ${bareText}` : ""}`
    : bareCovered.length ? `maps ${maps} of ${count(totals.files, "code file")}: no file that defines a function or class has a PAL file yet; ${bareText}` : `no PAL file yet${source.covered_only_bootstrap ? " (only the bootstrap)" : ""}`}${most}${covered ? `; by folder, each file named: ${surveyCommand("--section modules")}` : ""}`);
  if (leftRaises) out.push(`  refusals ${leftRaises} of ${count(allRaises, "refusal")} sit in files with no PAL file, where no intent is mapped yet; by folder: pal-cli survey --view coverage`);
  // Intents and markers, each count with what it counts; then what differs from the code, and what no test proves.
  const inCode = markers.intents + markers.anchors + markers.proofs;
  const listOf = (names: readonly string[]) => (names.length ? ` (${names.join(", ")})` : "");
  const differ = (source.pal_differs ?? []).map(({ kind, count: n, names }) => `${n} ${DIFFERS[kind] ?? kind.replace(/_/g, " ")}${listOf(names ?? [])}`);
  const unproven = source.unproven ?? [];
  const rules = facts?.rules ? `${count(facts.rules, "intent")} (${facts.marked} marked in code${facts.parents ? `, ${facts.parents} served by others` : ""})` : "no intent in PAL yet";
  const marked = inCode ? `; ${markers.intents} \`pal-intent:\` ${markers.intents === 1 ? "marker" : "markers"}, ${count(markers.anchors, "anchor")}, ${count(markers.proofs, "proof tag")} in tests` : "; no markers in the code";
  const gaps = [...(unproven.length ? [`${unproven.length} with no proof case (${unproven.slice(0, 3).map((slug) => `[${slug}]`).join(", ")}${unproven.length > 3 ? `, … ${unproven.length - 3} more` : ""})`] : []), ...(differ.length ? [`differs from the code: ${differ.join(" · ")}`] : [])];
  if (facts?.rules || inCode) out.push(`  intents  ${rules}${marked}${gaps.length ? `; ${gaps.join("; ")}` : ""}`,
    differ.length ? "    See (each; status also records the code baselines it has not seen before): pal-cli status" : "    List (each, with its proof cases): pal-cli verify . --details");
  const ranked = source.slices.filter((slice) => !slice.foundation && !slice.inside).length;
  if (source.slices.length > 1) out.push(`  slices   ${count(source.slices.length, "suggested slice")} to map first (${ranked} ranked, from the bottom up): pal-cli survey --section slices`);
  return [...out, ""];
}

/**
 * The overview's ADOPTION: two lines, what PAL maps (its files and intents) and the lens that holds the four facts.
 */
function adoptionBrief(source: SurveySource): string[] {
  const facts = surveyFacts.get(source.alias);
  const covered = source.files.filter((file) => file.pal && !file.bootstrap).length;
  const intents = facts?.rules ? `${count(facts.rules, "intent")} (${facts.marked} marked in code)` : "no intent yet";
  return [`ADOPTION  PAL maps ${covered} of ${count(source.totals.files, "code file")} and holds ${intents}; how much it maps, not where the code is`,
    `  See (PAL files, refusals left, intents and proofs, slices): ${surveyCommand("--section adoption")}`, ""];
}

/**
 * ENTRIES: the families of entries, by count: a file's routes under the path prefix they share, a file's other entries
 * by kind; each with what runs first as the framework plugin reports it (a guard's name; `(k of n)` when only some of
 * the family's entries run it). Up to `limit`, then the command for every one and for one family by its path.
 */
function entryFamiliesText(source: SurveySource, limit = 12): string[] {
  const entries = (source.entry_points ?? []).filter((entry) => entry.kind !== "config" && entry.kind !== "middleware");
  // A framework named that finds nothing is said; entries unknown (no framework) are said in the source's lines.
  if (!entries.length) return source.frameworks?.length && !source.entry_points_unknown
    ? [`ENTRIES  none: the framework plugins named (${source.frameworks.join(", ")}) find no route or other entry in this source`, ""] : [];
  const name = (symbol: string) => symbol.slice(symbol.indexOf("::") + 2);
  const families = new Map<string, typeof entries>();
  for (const entry of entries) {
    // A file's routes by their first path segment (a file serving `/forms` and `/admin/forms` is two families).
    const key = `${entry.file}\0${entry.kind === "route" && entry.path?.startsWith("/") ? `route\0${entry.path.split("/").filter(Boolean)[0] ?? ""}` : entry.kind}`;
    families.set(key, [...families.get(key) ?? [], entry]);
  }
  // The path segments every route of the family starts with; `/` when they share none.
  const prefix = (list: typeof entries) => {
    const parts = list.map((entry) => (entry.path ?? "").split("/").filter(Boolean));
    const common: string[] = [];
    for (let at = 0; parts[0]?.[at] !== undefined && parts.every((one) => one[at] === parts[0]![at]); at++) common.push(parts[0]![at]!);
    return `/${common.join("/")}`;
  };
  const rows = [...families].map(([key, list]) => {
    const kind = key.split("\0")[1]!;
    const guards = new Map<string, number>();
    for (const entry of list) for (const guard of new Set(entry.guards.map(name))) guards.set(guard, (guards.get(guard) ?? 0) + 1);
    const ranked = [...guards].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
    const first = ranked.slice(0, 2).map(([guard, n]) => (n === list.length ? guard : `${guard} (${n} of ${list.length})`));
    const runs = !ranked.length ? "none" : `${first.join(", ")}${ranked.length > 2 ? `, … ${ranked.length - 2} more` : ""}`;
    return { family: kind === "route" ? prefix(list) : `(${kind})`, file: repoOf(source, list[0]!.file), count: list.length, runs };
  }).sort((a, b) => b.count - a.count || (a.family < b.family ? -1 : a.family > b.family ? 1 : 0) || (a.file < b.file ? -1 : 1));
  const shown = rows.slice(0, limit);
  const middleware = (source.entry_points ?? []).filter((entry) => entry.kind === "middleware").length;
  const routes = entries.filter((entry) => entry.kind === "route").length;
  const firstRoute = shown.find((row) => row.family.startsWith("/") && row.family !== "/");
  // A row past the width: its RUNS FIRST cell on the line under it, so the columns stay columns.
  const table = columns(rightAligned([["FAMILY", "FILE", "ENTRIES", "RUNS FIRST"], ...shown.map((row) => [row.family, row.file, String(row.count), row.runs])], [2]), "  ")
    .flatMap((line, index) => {
      const runs = index ? shown[index - 1]!.runs : "";
      return [...line].length <= WIDTH || !runs ? [line] : [line.slice(0, line.lastIndexOf(runs)).trimEnd(), `      runs first: ${runs}`];
    });
  const config = (source.entry_points ?? []).filter((entry) => entry.kind === "config").length;
  const apart = [...(middleware ? [`${middleware} middleware ${middleware === 1 ? "entry runs" : "entries run"} around every request`] : []), ...(config ? [`${config} config ${config === 1 ? "entry is" : "entries are"} listed with --details`] : [])];
  // What runs around every request, by name and place: the first thing a request meets.
  const around = (source.entry_points ?? []).filter((entry) => entry.kind === "middleware").map((entry) => `${entry.label.replace(/^\S+ middleware /, "")} (${repoOf(source, entry.file)}:${entry.line})`);
  return [`ENTRIES  ${count(rows.length, "family", "families")} of ${count(entries.length, "entry", "entries")}${routes ? ` (${routes} routes)` : ""}, the most entries first${apart.length ? `; ${apart.join(", ")}` : ""}`,
    ...(around.length ? [`  ${around.join(" and ")} ${around.length === 1 ? "runs" : "run"} around every request, before any guard`] : []),
    "  key  family: a file's routes that share a first path segment, under the path they all start with; or a file's other entries by kind, in brackets",
    "       runs first: what the framework runs before the handler, as written; (k of n): only k of the family's n entries run it",
    ...table,
    ...(rows.length > shown.length ? [`  … ${rows.length - shown.length} more ${rows.length - shown.length === 1 ? "family" : "families"}; every entry, by file: ${surveyCommand(`--section entry-points --limit ${entries.length}`)}`] : []),
    ...(firstRoute ? [`  List (one family's entries, ${firstRoute.family} for example): ${surveyCommand(`--section entry-points ${shellWord(firstRoute.family)}`)}`] : []),
    ""];
}

/** The used columns of a table: a column whose rows are all `-` says nothing, so it is left out. */
function used(rows: string[][], optional: readonly number[]): string[][] {
  const drop = optional.filter((index) => rows.slice(1).every((row) => row[index]?.trim() === "-"));
  return rows.map((row) => row.filter((_, index) => !drop.includes(index)));
}

/** A table whose rows are grouped by file: the file once on its own line, its rows under it. */
function byFile(head: readonly string[], rows: readonly { file: string; cells: string[]; under?: string }[], numeric: readonly number[] = [], notes: ReadonlyMap<string, string> = new Map(),
  shared: ReadonlyMap<string, readonly string[]> = new Map()): string[] {
  const table = rightAligned([[...head], ...rows.map((row) => row.cells)], numeric);
  const lines = fittedColumns(table, numeric);
  const out = [...lines[0]!];
  rows.forEach((row, index) => {
    // A file's own line, what all its entries share under it (said once, not on every row).
    if (index === 0 || rows[index - 1]!.file !== row.file) out.push(`  ${row.file}${notes.has(row.file) ? `   ${notes.get(row.file)}` : ""}`, ...(shared.get(row.file) ?? []).map((line) => `    ${line}`));
    // A row past the width: its last cell on the line under it, by its column's name.
    const own = lines[index + 1]!;
    const line = own.at(-1)!;
    const last = row.cells.at(-1) ?? "";
    if ([...line].length > WIDTH && last && last !== "-") out.push(...own.slice(0, -1), line.slice(0, line.lastIndexOf(last)).trimEnd(), `        ${head.at(-1)!.toLowerCase()}: ${last}`);
    else out.push(...own);
    // A fact of the row that is no column: on the line under it.
    if (row.under) out.push(`        ${row.under}`);
  });
  return out;
}

/**
 * A table's lines, four in and two apart, that keep their columns within the width: when a text cell before number
 * columns (a long symbol) would push the row past it, that column is as wide as the others leave room for, and a longer
 * cell stands alone on its line with the row's other cells under it in their columns. Every form of a lens prints the
 * same columns, whatever its rows hold.
 */
function fittedColumns(table: readonly (readonly string[])[], numeric: readonly number[]): string[][] {
  const lines = columns(table, "    ", "  ").map((line) => [line]);
  const widths: number[] = [];
  for (const row of table) row.forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, [...cell].length)));
  const last = widths.length - 1;
  const wide = widths.map((width, index) => ({ width, index })).filter(({ index }) => index < last && !numeric.includes(index) && numeric.some((one) => one > index))
    .sort((a, b) => b.width - a.width)[0];
  if (!wide || lines.every(([line]) => [...line!].length <= WIDTH)) return lines;
  const room = WIDTH - 4 - widths.reduce((sum, width, index) => sum + (index === wide.index ? 0 : width), 0) - 2 * last;
  if (room < 24) return lines;
  const cap = Math.min(widths[wide.index]!, room);
  const capped = widths.map((width, index) => (index === wide.index ? cap : width));
  const row = (cells: readonly string[]) => `    ${cells.map((cell, index) => (index === cells.length - 1 ? cell : cell.padEnd(capped[index]!))).join("  ")}`.trimEnd();
  return table.map((cells) => ([...cells[wide.index]!].length <= cap ? [row(cells)]
    : [row(cells.slice(0, wide.index + 1)), row(cells.map((cell, index) => (index <= wide.index ? "" : cell)))]));
}

/** How many rows to show: up to `limit`, finishing the file the last one is in when that adds no more than `limit`. */
function upTo<T>(list: readonly T[], limit: number, fileOf: (item: T) => string): number {
  if (list.length <= limit) return list.length;
  let end = limit;
  while (end < list.length && end < limit + Math.ceil(limit / 2) && fileOf(list[end]!) === fileOf(list[end - 1]!)) end += 1;
  return end < list.length && fileOf(list[end]!) === fileOf(list[end - 1]!) ? limit : end;
}

/** The rows left out, by file, and how to see them. */
function rest<T>(list: readonly T[], shown: number, fileOf: (item: T) => string, section: string): string[] {
  if (list.length <= shown) return [];
  const files = new Map<string, number>();
  for (const item of list.slice(shown)) files.set(fileOf(item), (files.get(fileOf(item)) ?? 0) + 1);
  const [file, n] = [...files].sort(([, a], [, b]) => b - a)[0]!;
  return [`  … ${list.length - shown} more${files.size > 1 ? ` in ${files.size} files, most in ${file} (${n})` : ` in ${file}`}; every one: ${surveyCommand(`--section ${section} --limit ${list.length}`)}`];
}

/** ENTRY POINTS: by file, one row per entry, with its line, its handler and what the framework runs before it. */
function entryTableText(source: SurveySource, limit: number, every = false, details = false): string[] {
  // The config entries (a class the framework reads by name) are listed with --details; otherwise counted.
  const entries = (source.entry_points ?? []).filter((entry) => details || entry.kind !== "config")
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line);
  if (!entries.length) return [];
  const name = (symbol: string | null) => (symbol ? symbol.slice(symbol.indexOf("::") + 2) : "-");
  const kinds = (source.entry_kinds ?? []).filter(({ kind }) => details || kind !== "config").map(({ kind, count: n }) => `${kind} ${n}`).join(" · ");
  const depends = entries.some((entry) => entry.guards.length);
  const fileOf = (entry: (typeof entries)[number]) => repoOf(source, entry.file);
  // More entries than a screen holds: one row per file, so the file a task needs is not cut off; --section lists each.
  // The config entries are counted in the overview, not listed here: said, so the two counts agree.
  const configs = (source.entry_points ?? []).length - entries.length;
  const configNote = configs ? `; ${configs} config ${configs === 1 ? "entry" : "entries"} listed with --details` : "";
  if (!every && entries.length > limit + Math.ceil(limit / 2)) return entrySummary(entries, `${kinds}${configNote}`, fileOf, name);
  const shown = upTo(entries, limit, fileOf);
  // The kind is a column only when the rows shown have more than one; the header counts them all.
  const mixed = new Set(entries.slice(0, shown).map((entry) => entry.kind)).size > 1;
  // What every entry of a file runs first is said once, on the file's line; a row lists only what it adds.
  const common = new Map<string, string[]>();
  // Over every entry of the file, not only those shown, so "every entry" holds for the rows cut too. A middleware
  // runs around the requests: it has no "first" of its own.
  for (const entry of entries.filter((one) => one.kind !== "middleware")) {
    const guards = entry.guards.map(name);
    const known = common.get(fileOf(entry));
    common.set(fileOf(entry), known ? known.filter((guard) => guards.includes(guard)) : guards);
  }
  const several = (file: string) => entries.filter((entry) => fileOf(entry) === file && entry.kind !== "middleware").length > 1;
  // A file whose entries all go to one handler (subcommands dispatched by `main`) names it once.
  const handlers = new Map<string, Set<string>>();
  // The handler with its own line when it is defined elsewhere in the file (`main (:80)`): the entry line is its caller.
  const handlerOf = (entry: (typeof entries)[number]) => `${name(entry.handler)}${entry.handler_line ? ` (${fileOf(entry)}:${entry.handler_line})` : ""}`;
  for (const entry of entries) handlers.set(fileOf(entry), (handlers.get(fileOf(entry)) ?? new Set()).add(handlerOf(entry)));
  const oneHandler = (file: string) => several(file) && handlers.get(file)!.size === 1 ? [...handlers.get(file)!][0]! : null;
  const sharedHandler = [...handlers.keys()].every((file) => oneHandler(file) !== null);
  const notes = new Map([...handlers.keys()].flatMap((file) => {
    const guards = common.get(file) ?? [];
    const parts = [...(sharedHandler ? [`every entry is handled by ${oneHandler(file)}`] : []), ...(guards.length && several(file) ? [`every entry runs first: ${guards.join(", ")}`] : [])];
    return parts.length ? [[file, parts.join(" · ")] as const] : [];
  }));
  const extra = (entry: (typeof entries)[number]) => entry.guards.map(name).filter((guard) => !(common.get(fileOf(entry)) ?? []).includes(guard) || !several(fileOf(entry)));
  const column = depends && entries.slice(0, shown).some((entry) => extra(entry).length);
  // A label that ends in the handler's own name says it once (`http middleware protect_api_responses`).
  const label = (entry: (typeof entries)[number]) => {
    const own = name(entry.handler).split(".").at(-1)!;
    return entry.label.endsWith(` ${own}`) && entry.label.length > own.length + 1 ? entry.label.slice(0, -own.length - 1) : entry.label;
  };
  // What a whole family shares (a file's routes under one first path segment): the path sets that name every entry,
  // and the text file that names the most of them; said once under the file, each row says only what differs.
  const familyFacts = new Map<string, { sets: Set<string>; doc: string | null; lines: string[] }>();
  for (const file of new Set(entries.map(fileOf))) {
    const own = entries.filter((entry) => fileOf(entry) === file && entry.kind !== "middleware" && entry.kind !== "config");
    if (own.length < 2 || new Set(own.map((entry) => familyKey(entry, entry.path))).size > 1) continue;
    const setKey = (one: NonNullable<SurveyEntry["named_in"]>[number]) => `${one.file}:${one.line}\0${one.value}`;
    const sets = own.map((entry) => new Set((entry.named_in ?? []).map(setKey))).reduce((all, keys) => new Set([...all].filter((key) => keys.has(key))));
    const setWords = (own[0]!.named_in ?? []).filter((one) => sets.has(setKey(one))).map((one) => `${repoOf(source, one.file)}:${one.line} ${one.name} ("${one.value}")`);
    const docs = own.filter((entry) => entry.mentioned_in?.length && (entry.family_named?.named ?? 0) > 1).map((entry) => ({ file: entry.mentioned_in![0]!.file, named: entry.family_named!.named }));
    const doc = docs.sort((a, b) => b.named - a.named || (a.file < b.file ? -1 : 1))[0] ?? null;
    const lines = [...(setWords.length ? [`every entry is named in ${setWords.join(", ")}`] : []),
      ...(doc ? [`${repoOf(source, doc.file)} names ${doc.named} of these ${own.length} entries (each row: the line it names it on)`] : [])];
    if (lines.length) familyFacts.set(file, { sets, doc: doc?.file ?? null, lines });
  }
  const rows = entries.slice(0, shown).map((entry) => {
    const said = familyFacts.get(fileOf(entry));
    const under = linkWords(source, entry, said);
    return { file: fileOf(entry), cells: [String(entry.line), ...(mixed ? [entry.kind] : []), label(entry), ...(sharedHandler ? [] : [handlerOf(entry)]),
      ...(column ? [entry.kind === "middleware" ? "(around each request)" : extra(entry).length ? extra(entry).join(", ") : "-"] : [])], ...(under ? { under } : {}) };
  });
  const anyCommon = [...common].some(([file, guards]) => guards.length && several(file));
  const out = [`ENTRY POINTS  ${entries.length}  (${kinds}${configNote})`, ...byFile(["LINE", ...(mixed ? ["KIND"] : []), "ENTRY", ...(sharedHandler ? [] : ["HANDLER"]), ...(column ? [anyCommon ? "ALSO RUNS FIRST" : "RUNS FIRST"] : [])], rows, [0], notes,
    new Map([...familyFacts].map(([file, facts]) => [file, facts.lines])))];
  out.push(...rest(entries, shown, fileOf, "entry-points"));
  if (!every && entries.some((entry) => entry.raises?.length)) out.push(`  each entry's tests and the refusals it can reach: ${surveyCommand("--section entry-points")}`);
  // Asked for on its own: per entry, the test files that reach it and the raises it can reach (handler, guards and
  // what they call with certainty): where it refuses, which is where its rules are.
  if (every) {
    const refusing = entries.slice(0, shown).filter((entry) => entry.raises?.length || entry.tests?.length || entry.name_only_calls || entry.builtin_name_calls || entry.checks?.length);
    const listedFor = new Map<string, { label: string; handler: string | null }>();
    const kindAt = refusalKindOf(source);
    // The first entry whose raises were counted: the List step names it.
    let firstRaising: (typeof refusing)[number] | undefined;
    // Entries one handler serves with the same tests (subcommands of main): one row for all of them.
    const sameRow = (entry: (typeof refusing)[number]) => JSON.stringify([entry.handler, entry.tests ?? [], entry.raises ?? [], entry.name_only_calls ?? 0, entry.builtin_name_calls ?? 0]);
    if (refusing.length > 2 && new Set(refusing.map(sameRow)).size === 1) refusing.splice(1, refusing.length - 1, ...[]);
    const allOne = refusing.length === 1 && entries.slice(0, shown).length > 2 && entries.slice(0, shown).every((entry) => sameRow(entry) === sameRow(refusing[0]!));
    // A raise most entries reach (a role check every handler calls) is listed once, under COMMON, not per entry.
    const raiseKey = (one: { file: string; line: number }) => `${one.file}:${one.line}`;
    const reachedBy = new Map<string, number>();
    for (const entry of refusing) for (const key of new Set((entry.raises ?? []).map(raiseKey))) reachedBy.set(key, (reachedBy.get(key) ?? 0) + 1);
    // A raise four or more entries reach (an audit write, a role check): listed once, with how many reach it.
    const common = new Set([...reachedBy].filter(([, n]) => n >= 4).map(([key]) => key));
    // GUARDS is named only when it is printed below.
    const guardsShown = (source.guard_raises ?? []).some(({ guard }) => new Set(entries.slice(0, shown).flatMap((entry) => entry.guards)).has(guard));
    const apart = [...(guardsShown ? ["a guard's are counted once, under GUARDS"] : []), ...(common.size && details ? ["those most entries reach, under COMMON"] : [])];
    if (refusing.length) out.push("", `  BY ENTRY  tests that reach it · refusals it can reach within ${source.test_reach.depth} certain calls, ${details ? "each listed" : "counted (--details lists them)"}${apart.length ? ` (${apart.join("; ")})` : ""}`,
      // A test that builds the URL in a helper reaches the route by no path PAL reads: its tagged proofs still count. A
      // source with no framework that serves HTTP has no route: a test reaches an entry by a certain call only.
      ...(refusing.some((entry) => !entry.tests?.length) ? [servesHttp(source.alias)
        ? "            \"no test reaches it\": by its path or a certain call; a test building the URL in a helper, or requesting the route through an app of its own that mounts the router at another prefix, is not followed (context on an entry's line lists the proof tests of its intents)"
        : "            \"no test reaches it\": by a certain call (context on an entry's line lists the proof tests of its intents)"] : []));
    for (const entry of refusing) {
      // The handler's own call sites PAL does not follow, as calls counts them; `calls` lists each with what PAL knows.
      const unplaced = (entry.name_only_calls ?? 0) + (entry.builtin_name_calls ?? 0);
      const kinds = [...(entry.name_only_calls ? [`${count(entry.name_only_calls, "call")} by name only`] : []), ...(entry.builtin_name_calls ? [`${count(entry.builtin_name_calls, "call")} on a name built-in types also have`] : [])];
      // The entry, then each fact on its own line under it: its tests, the calls PAL did not follow, its raises.
      const calls = entry.handler && name(entry.handler) !== "(module)" ? `pal-cli calls ${fileOf(entry)}::${name(entry.handler)}` : null;
      out.push(`    ${allOne ? `every entry (${count(entries.slice(0, shown).length, "entry", "entries")}, handled by ${name(entry.handler)})` : `${fileOf(entry)}:${entry.line}  ${label(entry)}`}`,
        `        ${entry.tests?.length ? `tests: ${entry.tests.map((one) => repoOf(source, one)).join(", ")}` : `no test reaches it${nearWords(source, entry)}`}`,
        ...(unplaced ? [`        not followed: ${kinds.join(", ")}${calls ? `; each with what PAL knows: ${calls}` : ""}`] : []),
        // What runs first on what the handler takes (a body validator, by the framework plugin's kind): no guard.
        ...(entry.checks?.length ? [`        before the handler, on what it takes (no guard): ${checkCounts(entry.checks)}${details ? `: ${entry.checks.map((one) => `${name(one.symbol)} (${repoOf(source, one.file)}:${one.line})`).join(", ")}` : ""}`] : []));
      const all = entry.raises ?? [];
      // No raise found, with calls PAL could not follow: an empty list is not "refuses nothing".
      if (!all.length && unplaced) out.push(`        no refusal found in what PAL follows; the ${count(unplaced, "call")} not followed may reach some`);
      // By default its raises as counts (in its handler, further down); --details lists them as below.
      if (!details) {
        if (!all.length) continue;
        const own = all.filter((one) => entry.handler !== null && one.in === name(entry.handler) && one.file === entry.file).length;
        out.push(`        refuses: ${[...(own ? [`${own} in its handler`] : []), ...(all.length > own ? [`${all.length - own} within ${source.test_reach.depth} certain calls`] : [])].join(", ")}`);
        firstRaising ??= entry;
        continue;
      }
      const raised = all.filter((one) => !common.has(raiseKey(one)));
      // Entries that reach the same raises (one handler serving subcommands, two routes saving one record): listed once.
      const signature = JSON.stringify(raised.map(raiseKey));
      const first = raised.length ? listedFor.get(signature) : undefined;
      if (first) { out.push(`        the same refusals as ${first.label}${first.handler === entry.handler ? " (same handler)" : ""}`); continue; }
      if (raised.length) listedFor.set(signature, { label: label(entry), handler: entry.handler });
      out.push(...columns(raised.map((one) => [`      ${repoOf(source, one.file)}:${one.line}`, refusalIn(kindAt, one.file, one), cutCode(one.text, 70)]), "  "));
    }
    if (!details && firstRaising) out.push(`    List (each refusal of one entry, ${label(firstRaising)} for example): pal-cli survey ${firstRaising.path?.startsWith("/") ? `--section entry-points ${shellWord(entryRoute(firstRaising))}` : `${fileOf(firstRaising)} --section entry-points`} --details`);
    if (common.size && details) {
      const rows = refusing.flatMap((entry) => entry.raises ?? []).filter((one, index, list) => common.has(raiseKey(one)) && list.findIndex((other) => raiseKey(other) === raiseKey(one)) === index);
      out.push(`  COMMON  refusals four or more of these entries reach (${count(common.size, "refusal")}; the number is how many entries)`);
      out.push(...columns(rows.map((one) => [`      ${repoOf(source, one.file)}:${one.line}`, refusalIn(kindAt, one.file, one), cutCode(one.text, 64), String(reachedBy.get(raiseKey(one)))]), "  "));
    }
    // The guards the shown entries run first, each once with the raises it can reach.
    const guards = new Set(entries.slice(0, shown).flatMap((entry) => entry.guards));
    const guardRows = (source.guard_raises ?? []).filter(({ guard }) => guards.has(guard));
    if (guardRows.length) out.push(`  GUARDS  the refusals each RUNS FIRST dependency can reach`);
    if (!details) for (const { guard, raises: reached } of guardRows) out.push(`    ${name(guard)}  refuses: ${count(reached.length, "refusal")} within ${source.test_reach.depth} certain calls`);
    for (const { guard, raises: reached } of details ? guardRows : []) {
      // A guard that calls another listed guard reaches its raises too: named, not repeated.
      const keys = new Set(reached.map(raiseKey));
      const within = guardRows.filter((other) => other.guard !== guard && other.raises.length && other.raises.length < reached.length && other.raises.every((one) => keys.has(raiseKey(one))));
      const theirs = new Set(within.flatMap((other) => other.raises.map(raiseKey)));
      const raises = reached.filter((one) => !theirs.has(raiseKey(one)));
      out.push(`    ${name(guard)}${within.length ? `  (and what ${within.map((other) => name(other.guard)).join(", ")} can reach, listed under ${within.length === 1 ? "it" : "them"})` : ""}`);
      out.push(...columns(raises.map((one) => [`      ${repoOf(source, one.file)}:${one.line}`, refusalIn(kindAt, one.file, one), cutCode(one.text, 70)]), "  "));
    }
  }
  for (const warning of (source.entry_warnings ?? []).slice(0, 3)) out.push(`  warning framework/${warning.framework}${warning.line ? ` ${repoOf(source, warning.file)}:${warning.line}` : ""}: ${warning.message}`);
  out.push("");
  return out;
}

/** The routes nothing of the source requests by a literal path, from the links PAL holds (tests apart), in place order. */
const unrequested = (source: SurveySource) => (source.entry_points ?? []).filter((entry) => entry.requested && !entry.requested.certain && !entry.requested.candidate && !entry.requested.bridge);

/** The routes no link of the source requests but a declared bridge reaches: not "not requested", said with the bridge. */
const bridgedOnly = (source: SurveySource) => (source.entry_points ?? []).filter((entry) => entry.requested && !entry.requested.certain && !entry.requested.candidate && entry.requested.bridge);

/** The first bridge link into a route, in the words every row says it with. */
const bridgedWords = (source: SurveySource, bridge: NonNullable<NonNullable<SurveyEntry["requested"]>["bridge"]>): string =>
  `${bridge.links === 1 ? "by 1 bridge link" : `by ${bridge.links} bridge links, the first`} at ${bridge.file}:${bridge.line}, by bridge ${bridge.name} (${bridge.declared})`;

/** Checks by kind, counted: `2 validators of the request body` (a kind's first word takes an `s` for more than one). */
const checkCounts = (checks: readonly { kind: string }[]): string => {
  const kinds = new Map<string, number>();
  for (const one of checks) kinds.set(one.kind, (kinds.get(one.kind) ?? 0) + 1);
  return [...kinds].map(([kind, n]) => kindCount(n, kind)).join(", ");
};

/** For an entry no test reaches: the tests that call what its handler calls (`; tests reach what it calls: x.py (12 tests)`). */
const nearWords = (source: SurveySource, entry: SurveyEntry): string => {
  const near = entry.nearest_tests ?? [];
  return near.length ? `; tests reach what it calls: ${near.slice(0, 2).map((one) => `${repoOf(source, one.file)} (${count(one.tests, "test")})`).join(", ")}${near.length > 2 ? `, … ${near.length - 2} more` : ""}` : "";
};

/** An entry as a route word names it (`POST /account/token`), else its place: what --section entry-points takes. */
const entryRoute = (entry: SurveyEntry): string => (entry.path?.startsWith("/") ? `${entry.method ? `${entry.method.toUpperCase()} ` : ""}${entry.path}` : `${entry.file}:${entry.line}`);

/**
 * What links an entry beyond its code, on the line under its row: the templates its handler renders (within 4 certain
 * calls), the literal path sets in code that hold its path, and the text files that name it. Hard links only.
 */
function linkWords(source: SurveySource, entry: SurveyEntry, shared?: { sets: ReadonlySet<string>; doc: string | null }): string | null {
  const parts: string[] = [];
  const renders = entry.renders ?? [];
  if (renders.length) {
    const first = renders[0]!;
    const via = first.via.length ? ` via ${first.via.at(-1)!.split(".").at(-1)}` : "";
    parts.push(`renders ${repoOf(source, first.template)} (${repoOf(source, first.file)}:${first.line}${via})${renders.length > 1 ? ` and ${renders.length - 1} more` : ""}`);
  }
  // Path sets, each by its whole place: `named in app/m.py:73 A ("/x/"), app/m.py:121 B ("/x/")`.
  // A set every entry of the family is named in is said once, under the file.
  const sets = (entry.named_in ?? []).filter((one) => !shared?.sets.has(`${one.file}:${one.line}\0${one.value}`)).map((one) => `${repoOf(source, one.file)}:${one.line} ${one.name} ("${one.value}")`);
  if (sets.length) parts.push(`named in ${sets.slice(0, 2).join(", ")}${sets.length > 2 ? `, … ${sets.length - 2} more` : ""}`);
  if (entry.mentioned_in?.length) {
    // One file, the one naming the most of its family's entries, and a count of the rest.
    const first = entry.mentioned_in[0]!;
    const family = entry.family_named && entry.family_named.of > 1 && !shared ? ` (it names ${entry.family_named.named} of its family's ${entry.family_named.of} entries)` : "";
    const files = entry.mentioned_files ?? 1;
    parts.push(`mentioned in ${repoOf(source, first.file)}:${first.line}${family}${files > 1 ? `; ${count(entry.mentions ?? 1, "line")} in ${count(files, "text file")} in all` : ""}`);
  }
  // A route nothing of this source requests (no template, redirect or code; tests apart), from the links PAL holds.
  if (entry.requested && !entry.requested.certain && !entry.requested.candidate) {
    parts.push(entry.requested.bridge ? `requested only ${bridgedWords(source, entry.requested.bridge)}` : "nothing of this source requests it by a literal path (no template, redirect or code; tests apart)");
  }
  return parts.length ? parts.join(" · ") : null;
}

/** ENTRY POINTS by file: how many of each kind, the paths' first two segments, and what every entry runs first. */
function entrySummary<T extends { kind: string; path?: string; guards: readonly string[] }>(entries: readonly T[], kinds: string, fileOf: (entry: T) => string, name: (symbol: string | null) => string): string[] {
  const files = new Map<string, T[]>();
  for (const entry of entries) files.set(fileOf(entry), [...files.get(fileOf(entry)) ?? [], entry]);
  const rows = [...files].map(([file, list]) => {
    const counts = new Map<string, number>();
    for (const entry of list) counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
    // Paths by their first two segments; many under one first segment (`/admin/r0` … `/admin/r29`) are that segment.
    let paths = [...new Set(list.flatMap((entry) => (entry.path ? [entry.path.split("/").slice(0, 3).join("/")] : [])))];
    const heads = [...new Set(paths.map((path) => path.split("/").slice(0, 2).join("/")))];
    if (paths.length > 4 && heads.length === 1) paths = [`${heads[0]}/…`];
    const shown = paths.slice(0, 2).join(", ");
    const first = list.map((entry) => entry.guards.map(name)).reduce((all, guards) => all.filter((guard) => guards.includes(guard)));
    return [file, [...counts].map(([kind, n]) => `${kind} ${n}`).join(" · "), paths.length ? `${shown}${paths.length > 2 ? `, +${paths.length - 2}` : ""}` : "-", first.length ? first.join(", ") : "-"];
  });
  const table = used([["FILE", "ENTRIES", "PATHS", "ALL RUN FIRST"], ...rows], [2, 3]);
  return [`ENTRY POINTS  ${entries.length}  (${kinds}) in ${count(files.size, "file")}`, ...columns(table, "  "),
    `  each entry with its line, handler, tests and the refusals it can reach (a directory or file path narrows it): ${surveyCommand("--section entry-points")}`, ""];
}

/** FILES: one row per file, the most used first. Every number is a count you can check with refs. */
/**
 * One block of test functions under a file: how many and in how many test files, the count per test file, then the
 * first few as every command prints a test (path:line, its name under it), and the command that lists them all. On the
 * file screen (`every` infinite) the first `fileTests` (5, or --limit); in the files lens `every` or 3.
 */
function testFunctionLines(source: SurveySource, units: readonly string[], label: string, what: string, every: number, whole: string): string[] {
  if (!units.length) return [];
  const byTest = new Map<string, string[]>();
  for (const unit of units) {
    const test = repoOf(source, unit.slice(0, unit.indexOf("::")));
    byTest.set(test, [...byTest.get(test) ?? [], unit.slice(unit.indexOf("::") + 2)]);
  }
  const shown = every === Infinity ? fileTests : Math.max(every, 3);
  const out = [`      ${label} (${count(units.length, "test function")} in ${count(byTest.size, "test file")}, each ${what}):`];
  if (units.length > shown) out.push(...packed("        per test file: ", [...byTest].map(([test, names]) => `${test} (${names.length})`), "          "));
  const first = [...byTest].flatMap(([test, names]) => names.map((name) => [test, name] as const)).slice(0, shown);
  if (units.length > shown) out.push(`        the first ${first.length}:`);
  // A test as every command prints it: path:line, its name two columns in on the next line.
  const lead = units.length > shown ? "          " : "        ";
  out.push(...first.flatMap(([test, name]) => [`${lead}${test}:${testLineOf(test, name) ?? 1}`, `${lead}  ${name}`]));
  if (units.length > shown) out.push(`        List (all ${units.length}): ${every === Infinity ? `${whole.replace(/^every one: /, "")} --limit ${Math.max(units.length, 1)}` : whole.replace(/^every one: /, "")}`);
  return out;
}

/**
 * The FILE table's lines, each row's own, within the width and losing nothing. A row too wide wraps its last column
 * (EFFECT CALLS, a list) under that column's start, between whole names; when that column starts too late (less than
 * 24 columns of room), it leaves the table, and each row says it (and the columns after it) on the line under it.
 */
function fittedFileRows(rows: readonly (readonly string[])[], from: number): string[][] {
  const lines = columns(rows, "  ");
  if (from < 0 || lines.every((line) => [...line].length <= WIDTH)) return lines.map((line) => [line]);
  const head = rows[0]!;
  // Where the last column starts: two in, each column before it as wide as its widest cell, three apart.
  const start = 2 + head.slice(0, -1).reduce((sum, _, index) => sum + Math.max(...rows.map((row) => (row[index] ?? "").length)) + 3, 0);
  const room = WIDTH - start;
  const items = (cell: string) => cell.split(", ");
  // At least 24 columns of room, as a fitted lens column keeps: a narrower list would run down the page a name a line.
  if (from === head.length - 1 && room >= 24 && rows.every((row) => items(row[from] ?? "").every((item) => item.length + 1 <= room)) && head[from]!.length <= room) {
    return lines.map((line, index) => {
      if ([...line].length <= WIDTH) return [line];
      const list = items(rows[index]![from]!);
      const out: string[] = [];
      let current = "";
      list.forEach((item, at) => {
        const piece = `${item}${at < list.length - 1 ? "," : ""}`;
        if (current && current.length + 1 + piece.length > room) {
          out.push(current);
          current = piece;
        } else current = current ? `${current} ${piece}` : piece;
      });
      out.push(current);
      return [`${line.slice(0, start)}${out[0]}`, ...out.slice(1).map((one) => `${" ".repeat(start)}${one}`)];
    });
  }
  const kept = columns(rows.map((row) => row.slice(0, from)), "  ");
  return kept.map((line, index) => (index === 0 ? [line]
    // Its heading as the table and the line above it say it (EFFECT CALLS: …): one label, one case.
    : [line, `      ${head.slice(from).map((name, at) => `${name}: ${rows[index]![from + at]}`).join("; ")}`]));
}

function filesText(source: SurveySource, shownLimit: number, detail = false, every = 0, withRaises = true, table = true): string[] {
  const list = source.files.filter((file) => file.lines > 0)
    .sort((a, b) => b.used_by.length - a.used_by.length || b.lines - a.lines || (a.file < b.file ? -1 : 1));
  if (!list.length) return [];
  const limit = fit(shownLimit, list.length);
  // Every library by name, its first call line and how many more: a long list is cut by library, never mid-name.
  const calls = effectCalls;
  // Intents and anchors said apart: "9 markers" hid 3 anchors among 6 intents.
  const pal = (file: (typeof list)[number]) => {
    // Distinct intents: a rule marked at four places is one intent.
    const intents = file.markers.distinct_intents ?? file.markers.intents;
    const marks = [...(intents ? [count(intents, "intent")] : []), ...(file.markers.anchors ? [count(file.markers.anchors, "anchor")] : [])];
    return `${file.bootstrap ? "bootstrap" : file.pal ? "yes" : "-"}${marks.length ? ` (${marks.join(", ")})` : ""}`;
  };
  const tested = (source.tests ?? []).length > 0;
  // Asked for with --churn: the commits that touched each file in the window, last.
  const churned = source.signals.sources.churn !== null;
  const churnOf = new Map(source.signals.modules.map((one) => [repoOf(source, one.file), one.churn ?? 0]));
  const rows = used(rightAligned([["FILE", "LINES", "USED BY", ...(tested ? ["TESTS"] : []), "REFUSALS", "PAL", "EFFECT CALLS", ...(churned ? [`COMMITS (${CHURN_DAYS}d)`] : [])],
    ...list.slice(0, limit).map((file) => [repoOf(source, file.file), String(file.lines), String(file.used_by.length),
      // Tests that reach it only by a name match are said apart: "0" alone reads as untested.
      ...(tested ? [`${file.tests.length}${file.tests_by_name.length ? ` (+${file.tests_by_name.length} by name)` : ""}`] : []), file.raises.length ? String(file.raises.length) : "-", pal(file), calls(file) || "-",
      ...(churned ? [String(churnOf.get(repoOf(source, file.file)) ?? 0)] : [])])], [...(tested ? [1, 2, 3, 4] : [1, 2, 3]), ...(churned ? [tested ? 7 : 6] : [])]),
    tested ? [4, 5, 6] : [3, 4, 5]);
  const lines = fittedFileRows(rows, rows[0]!.indexOf("EFFECT CALLS"));
  const out = [`FILES  ${list.length}  (the code files that are not empty; most used first; every count is of certain links; TESTS is static reach, not coverage)`,
    ...(rows[0]?.includes("EFFECT CALLS") && every !== Infinity ? ["  EFFECT CALLS: libraries it calls that act outside the program (a database, the network)", `    each call's line, in a file's own view, ${repoOf(source, list[0]!.file)} for example: pal-cli survey ${repoOf(source, list[0]!.file)}`] : []), ...(table ? lines[0]! : [])];
  const kindAt = refusalKindOf(source);
  // Asked for on its own, each file names the files that use it and the tests that reach it.
  list.slice(0, limit).forEach((file, index) => {
    if (table) out.push(...lines[index + 1]!);
    if (!detail) return;
    // The file view lists every one; the files section a few, and the file view that lists them all.
    const listed = every === Infinity ? Infinity : Math.max(every, 3);
    const whole = `every one: pal-cli survey ${shellWord(repoOf(source, file.file))}`;
    const names = (all: readonly string[]) => `${all.slice(0, listed).map((one) => repoOf(source, one)).join(", ")}${all.length > listed ? `, … ${all.length - listed} more; ${whole}` : ""}`;
    if (file.used_by.length) out.push(`      used by  ${names(file.used_by)}`);
    // A test list the file above has too is said as such: a dozen files reached by the same tests repeat nothing.
    const previous = index > 0 ? list[index - 1]! : null;
    if (file.tests.length) out.push(`      tests    ${previous && previous.tests.join() === file.tests.join() ? "the same as the file above" : names(file.tests)}`);
    // Tests that reach it only by a name match, said apart: a raise's tests may be among them.
    if (file.tests_by_name.length) out.push(`      by name  (a call that matches by name only, not counting a name built-in types also have) ${names(file.tests_by_name)}`);
    // The test functions that call it directly, by test file: where a pal-proof: tag for its rules may go. Those that
    // only request one of its routes by path are a link of their own kind, said apart.
    out.push(...testFunctionLines(source, file.test_functions ?? [], "called by test", "calling its code directly", every, whole),
      ...testFunctionLines(source, file.test_requests ?? [], "requested by test", "calling none of its code but requesting a route it handles or guards, by the route's path, which runs that code", every, whole));
    // The environment variables it reads by name: configuration that only the run decides.
    if (file.environment?.length) out.push(`      environment (variables it reads by name): ${file.environment.map((one) => `${one.name} at ${repoOf(source, file.file)}:${one.line}`).join(", ")}`);
    // Each raise with its line and the function it is in: where a rule is refused.
    if (!withRaises) return;
    const raised = Math.max(every, 6);
    const raises = columns(file.raises.slice(0, raised).map((one, index) => [index ? "          " : "  refusals", String(one.line).padStart(4), refusalIn(kindAt, file.file, one), cutCode(one.text, 70)]), "    ", "  ");
    out.push(...raises);
    if (file.raises.length > raised) out.push(`                  … ${file.raises.length - raised} more refusals; every one: ${surveyCommand(`--limit ${file.raises.length}`)}`);
  });
  out.push(...more(Math.min(limit, list.length), list.length, "files"));
  // Each cycle by its size and its shortest loop as written, not its files joined by an arrow (they are no path).
  for (const cycle of source.structure.cycles.slice(0, 3)) {
    const local = cycle.local_imports ?? [];
    out.push(`  cycle  ${cycle.files.length} files reach each other; its shortest loop: ${(cycle.loop ?? []).map((step) => loopLine(step, (file) => repoOf(source, file))).join(", ")}${local.length ? `  (${local.slice(0, 2).map((one) => `${repoOf(source, one.file)}:${one.line}`).join(", ")} ${local.length === 1 ? "imports" : "import"} inside a function)` : ""}`);
  }
  if (source.structure.cycles.length) out.push(`         List (every cycle's files): ${structureCommand(source)}`);
  out.push("");
  return out;
}

/**
 * A refusal's kind in a row's words (`returns an error value`), by its file and line, only where its source refuses in
 * more than one way: one kind needs no word. Every row that names a refusal says it the same way: `in · kind`.
 */
function refusalKindOf(source: SurveySource): (file: string, line: number) => string | null {
  if ((source.refusal_kinds ?? []).length < 2) return () => null;
  const kinds = new Map<string, RefusalKind>();
  for (const file of source.files) for (const one of file.refusals ?? []) kinds.set(`${file.file}:${one.line}`, one.kind);
  for (const entry of source.entry_points ?? []) for (const one of entry.refusals ?? []) kinds.set(`${one.file}:${one.line}`, one.kind);
  for (const guard of source.guard_raises ?? []) for (const one of guard.refusals) kinds.set(`${one.file}:${one.line}`, one.kind);
  return (file, line) => {
    const kind = kinds.get(`${file}:${line}`);
    return kind ? REFUSAL_KIND_WORDS[kind] : null;
  };
}

/** A refusal's routine in a row, with its kind when its source refuses in more than one way. */
const refusalIn = (kindAt: (file: string, line: number) => string | null, file: string, one: { line: number; in: string | null }): string => {
  const kind = kindAt(file, one.line);
  return `${one.in ?? "(top level)"}${kind ? ` · ${kind}` : ""}`;
};

/**
 * REFUSALS: every refusal in scope, one block each, by file: its line and function, the rule whose marker governs
 * it, its statement whole (the first line of a statement written over several), the entry points that reach it and
 * the tests that hold it. Nothing in a block is cut.
 */
function refusalsText(source: SurveySource, limit: number): string[] {
  const all = source.files.flatMap((file) => file.raises.map((one) => ({ file: repoOf(source, file.file), at: file.file, ...one })));
  if (!all.length) return [];
  // Its kind on each row only where the source refuses in more than one way: one kind needs no word.
  const kindAt = refusalKindOf(source);
  const kindOf = (one: (typeof all)[number]) => (kindAt(one.at, one.line) ? ` · ${kindAt(one.at, one.line)}` : "");
  const kinds = new Map(source.files.flatMap((file) => (file.refusals ?? []).map((one) => [`${repoOf(source, file.file)}:${one.line}`, one.kind] as const)));
  // With tests configured every block says which tests hold it, "none" for none found: a part left out would read as
  // not looked for. Test files hold its message or class; "its code" ones just its number.
  const tested = (source.tests ?? []).length > 0;
  const entered = all.some((one) => one.entries?.length);
  const names = (list: readonly string[]) => list.map((test) => repoOf(source, test));
  // A refusal of another kind than a raise names no class: a test holds it by the language's refusal assertion alone.
  const classless = (one: (typeof all)[number]) => (kinds.get(`${one.file}:${one.line}`) ?? "raise") !== "raise";
  const asserted = all.some((one) => classless(one) && one.tests_with_class?.length);
  const tests = (one: (typeof all)[number]) => {
    const held = classless(one) ? "that it refuses" : "its class";
    const parts = [...names(one.tests_with_text ?? []), ...names(one.tests_with_class ?? []).map((test) => `${test} (${held}, not its message)`), ...names(one.tests_with_code ?? []).map((test) => `${test} (its code, not its message)`)];
    return parts.length ? parts.join(", ") : "none";
  };
  // Which raises a rule already governs, once adoption has started: the rest are where rules are left to map.
  const ruled = all.some((one) => one.rule);
  const ruleOf = (one: (typeof all)[number]) => (one.rule
    ? `intent [${one.rule}]${one.rule_at ? ` (${one.rule_at})` : ""}${one.also_rules?.length ? `, also ${one.also_rules.map((slug) => `[${slug}]`).join(", ")}` : ""}`
    : "no intent");
  // Without entries, a test that requests a route reaches none of its handlers: a "none" there says nothing.
  const unknown = source.entry_points_unknown ? " (entries unknown, so route tests are not counted)" : "";
  // The key names only the marks these rows use.
  const usedAt = new Set(all.map((one) => one.rule_at).filter(Boolean));
  const key = [...(ruled ? ["intent [slug]: the intent whose marker governs it", ...(usedAt.has("caller") ? ["  (caller): its function is called inside the intent's marked lines"] : []),
    ...(usedAt.has("route") ? ["  (route): a route the intent marks names its function to run first"] : [])] : []),
    ...(entered ? [`entries reaching it: the entries whose handler or guards reach this refusal within ${source.test_reach.depth} certain calls (an entry's guards run first)`] : []),
    ...(tested ? [`tests holding it: a test that holds its message, or a class named by one refusal${unknown}`, "  (its class, not its message), (its code, not its message): a test that holds only a class", "  or a number other refusals share",
      ...(asserted ? ["  (that it refuses, not its message): a test that only asserts the code refused here"] : [])] : [])];
  const shown = all.slice(0, limit);
  // One file (the file view): its blocks under the heading; several: each file's blocks under its path.
  const single = new Set(shown.map((one) => one.file)).size === 1 && source.files.length === 1;
  const pad = single ? "  " : "    ";
  const out = [`REFUSALS  ${all.length}`, ...key.map((line, index) => `  ${index ? "     " : "key  "}${line}`)];
  shown.forEach((one, index) => {
    if (!single && (index === 0 || shown[index - 1]!.file !== one.file)) out.push(`  ${one.file}`);
    // Each raise by its whole place (path:line), copied as it is.
    const at = `${one.file}:${one.line}`;
    // What belongs to the raise sits four columns in under its place (a whole path is wide).
    const under = `${pad}    `;
    out.push(`${pad}${at}  in ${one.in ?? "the file's top level"}${kindOf(one)}${ruled ? ` · ${ruleOf(one)}` : ""}`);
    out.push(`${VERBATIM}${under}${one.text}`);
    // Every entry point, a line holding as many whole ones as fit: a label (`PUT /api/x`) is never split.
    if (entered) out.push(...packed(`${under}entries reaching it${one.entries?.length ? ` (${one.entries.length})` : ""}: `, one.entries?.length ? one.entries : ["none"], `${under}  `));
    if (one.every_request?.length) out.push(`${under}${entered ? "and " : ""}every request, through ${one.every_request.map((every) => `${every.label} (${every.place})`).join(", ")}`);
    if (tested) out.push(`${under}tests holding it: ${tests(one)}`);
  });
  // Tests reach the files, yet none holds a raise: say why "none" can still be wrong, once.
  const reached = source.files.some((file) => file.raises.length && file.tests.length);
  const noneHeld = tested && reached && all.every((one) => tests(one) === "none");
  return [...out, ...more(Math.min(limit, all.length), all.length, "refusals"),
    ...(noneHeld ? ["  none held, though tests reach these files: a test may assert only a status code many refusals share, or call a URL built at run time; read the tests"] : []), ""];
}

/** `items` after `head`, comma-separated, as many whole items a line as fit the width; later lines start with `pad`. */
function packed(head: string, items: readonly string[], pad: string): string[] {
  const out: string[] = [];
  let line = head;
  items.forEach((item, index) => {
    const piece = `${item}${index < items.length - 1 ? "," : ""}`;
    const open = line === head || line === pad;
    if (!open && line.length + 1 + piece.length > WIDTH) {
      out.push(line);
      line = `${pad}${piece}`;
    } else line = open ? `${line}${piece}` : `${line} ${piece}`;
  });
  out.push(line);
  return out;
}

/** A symbol's name in its file: `AuthStore._connect`. */
const nameIn = (symbol: string) => symbol.slice(symbol.indexOf("::") + 2);

/** Rows grouped by file in the order each file first appears, so a ranked list keeps its rank between files. */
function grouped<T>(list: readonly T[], fileOf: (item: T) => string): T[] {
  const order = new Map<string, number>();
  list.forEach((item, index) => { if (!order.has(fileOf(item))) order.set(fileOf(item), index); });
  return [...list].sort((a, b) => order.get(fileOf(a))! - order.get(fileOf(b))!);
}

/** HUBS: the most called symbols, by how many files their callers are in, under their file. */
function mostCalledText(source: SurveySource, shownLimit: number, by: HubOrder = "callers", refusing = false): string[] {
  const all = source.hubs.filter((hub) => hub.certain >= 2);
  // --refusing: only the hubs that decide something (a raise in their own body, an intent marked over them).
  const called = refusing ? all.filter((hub) => hub.raises || hub.intents) : all;
  if (!called.length) return refusing && all.length ? [`HUBS  none of ${all.length} refuses or holds an intent`, `  See (all of them): ${surveyCommand(`--section hubs${by === "entries" ? " --by entries" : ""}`)}`, ""] : [];
  const limit = fit(shownLimit, called.length);
  const byCallers = (a: (typeof called)[number], b: (typeof called)[number]) => b.files - a.files || b.certain - a.certain || (a.symbol < b.symbol ? -1 : 1);
  const sorted = [...called].sort(by === "entries" ? (a, b) => (b.entries ?? 0) - (a.entries ?? 0) || byCallers(a, b) : byCallers);
  const fileOf = (hub: (typeof sorted)[number]) => repoOf(source, hub.file);
  const framed = !!source.frameworks?.length && !source.entry_points_unknown;
  // A hub by its symbol id, path::name, which `refs` takes as it is; then how far it is felt and what it decides.
  // What it decides, under its row: its own raises, the intents marked over it.
  // By entries: a routine not public reached only through one public routine of its file (its helper) is listed under
  // that routine when that routine is a hub on the list, not as a row of its own.
  // A helper of several public routines of its file (all its callers in that file) goes under the first of them listed.
  const listedIds = new Set(sorted.map((hub) => hub.symbol));
  const order = new Map(sorted.map((hub, index) => [hub.symbol, index]));
  const homeOf = (hub: (typeof sorted)[number]) => hub.via && listedIds.has(hub.via) ? hub.via
    : (hub.via_any ?? []).filter((one) => listedIds.has(one)).sort((a, b) => order.get(a)! - order.get(b)!)[0] ?? null;
  const folded = by === "entries" ? sorted.filter((hub) => homeOf(hub)) : [];
  const rowsOf = sorted.filter((hub) => !folded.includes(hub));
  const helpers = (hub: (typeof sorted)[number]) => folded.filter((one) => homeOf(one) === hub.symbol);
  const every = (hub: (typeof sorted)[number]) => (hub.every_request?.length ? `and every request, through ${hub.every_request.map((one) => `${one.label} (${one.place})`).join(", ")}` : "");
  const decides = (hub: (typeof sorted)[number]) => [...(hub.raises ? [`refuses: ${count(hub.raises, "refusal")} in its own body`] : []), ...(hub.intents ? [`holds ${count(hub.intents, "intent")}`] : []),
    ...(every(hub) ? [every(hub)] : []),
    ...(helpers(hub).filter((one) => !one.via_any).length ? [`its helpers, reached only through it: ${helpers(hub).filter((one) => !one.via_any).map((one) => `${nameIn(one.symbol)} (${one.range[0]})`).join(", ")}`] : []),
    ...(helpers(hub).filter((one) => one.via_any).length ? [`helpers it shares with other public routines of its file: ${helpers(hub).filter((one) => one.via_any).map((one) => `${nameIn(one.symbol)} (${one.range[0]}, ${one.entries ?? 0} entries, ${one.via_any!.length} routines)`).join(", ")}`] : [])].join(" · ");
  const rows = grouped(rowsOf.slice(0, limit), fileOf).map((hub) => ({ file: fileOf(hub), cells: [String(hub.range[0]), `${fileOf(hub)}::${nameIn(hub.symbol)}`, String(hub.certain), String(hub.files),
    ...(framed ? [String(hub.entries ?? 0)] : [])], ...(decides(hub) ? { under: decides(hub) } : {}) }));
  const other = by === "entries" ? "--by callers" : "--by entries";
  return [`HUBS  ${called.length}  (code with two or more certain callers${refusing ? " that refuses or holds intents" : ""}, ${by === "entries" ? "the most entries reaching it first, then the most caller files" : "the most caller files first"}; tests not counted)`,
    ...(folded.length ? [`  ${count(folded.length, "helper")} not public, reached only through public routines of its file, ${folded.length === 1 ? "is" : "are"} named under the first of them on the list`] : []),
    "  key  CALLERS: the routines and classes of the code that call it with certainty; FROM FILES: the files they are in",
    ...(framed ? ["       ENTRIES: the entries that reach it within 5 calls (its handler or guards, then calls), the number its impact view prints"] : []),
    "       under a row: what it decides, the refusals in its own body and the intents marked over it; a row with no such line has neither",
    ...(source.hubs.some((hub) => hub.every_request?.length) ? ["       and every request, through …: middleware the framework runs around every request reaches it too; ENTRIES leaves it out"] : []),
    ...byFile(["LINE", "SYMBOL", "CALLERS", "FROM FILES", ...(framed ? ["ENTRIES"] : [])], rows, framed ? [0, 2, 3, 4] : [0, 2, 3]), ...more(Math.min(limit, rowsOf.length), rowsOf.length, "hubs"),
    ...(!refusing && framed ? [`  List (only the hubs that refuse or hold intents): ${surveyCommand(`--section hubs${by === "entries" ? " --by entries" : ""} --refusing`)}`] : []),
    ...(framed ? [`  See (the same hubs, ${other === "--by entries" ? "the most entries reaching them first" : "the most caller files first"}): ${surveyCommand(`--section hubs ${other}`)}`] : []), ""];
}

/** UNTESTED: files with code that no test file imports or calls certainly. Static reach, not coverage. */
function untestedList(source: SurveySource, shownLimit: number): string[] {
  if (!(source.tests ?? []).length) return [];
  const byName = source.files.filter((file) => file.definitions > 0 && !file.tests.length && file.tests_by_name.length).map((file) => repoOf(source, file.file));
  const none = source.untested.map((file) => repoOf(source, file));
  const all = [...none.map((file) => [`  ${file}`, ""]), ...byName.map((file) => [`  ${file}`, "only a name matches"])];
  if (!all.length) return [];
  const limit = fit(shownLimit, all.length);
  const depth = source.test_reach.depth;
  const out = [`UNTESTED  ${all.length}  (files no test reaches ${reachWords(depth)}; --depth 1 to 5 sets how many)`];
  out.push(...columns(all.slice(0, limit)), ...more(Math.min(limit, all.length), all.length, "untested"));
  out.push("");
  return out;
}

/** UNREFERENCED: no reference, entry or dynamic site reaches them. Candidates to check, never "dead". */
function unreferencedList(source: SurveySource, shownLimit: number): string[] {
  if (!source.unreferenced.length) return [];
  const limit = fit(shownLimit, source.unreferenced.length);
  const fileOf = (item: (typeof source.unreferenced)[number]) => repoOf(source, item.file);
  // Each symbol in its one spelling, path::name, as HUBS and every command name a symbol.
  const rows = grouped(source.unreferenced.slice(0, limit), fileOf).map((item) => ({ file: fileOf(item), cells: [String(item.range[0]), `${fileOf(item)}::${nameIn(item.symbol)}`] }));
  return [`UNREFERENCED  ${source.unreferenced.length}  (no caller found, not even by name; a registry or runtime may still call it)`, ...byFile(["LINE", "SYMBOL"], rows, [0]),
    ...more(Math.min(limit, source.unreferenced.length), source.unreferenced.length, "unreferenced"), ""];
}

/** TEST ONLY: routines only tests call, by file: each with its line, then the tests that call them. */
function testOnlyText(source: SurveySource, shownLimit: number): string[] {
  const all = source.test_only ?? [];
  if (!all.length) return [];
  const files = [...new Set(all.map((item) => repoOf(source, item.file)))];
  const limit = fit(shownLimit, files.length);
  const out = [`TEST ONLY  ${all.length} in ${count(files.length, "file")}  (functions and methods no product code refers to, not even by name, that no entry runs and a test calls with certainty)`];
  for (const file of files.slice(0, limit)) {
    const rows = all.filter((item) => repoOf(source, item.file) === file);
    const tests = [...new Set(rows.flatMap((item) => item.test_files))];
    out.push(`  ${file}  ${rows.map((item) => `${nameIn(item.symbol)} (${item.range[0]})`).join(", ")}`,
      `    called by ${count(rows.reduce((sum, item) => sum + item.tests, 0), "test")} in ${tests.slice(0, 2).map((one) => repoOf(source, one)).join(", ")}${tests.length > 2 ? `, … ${tests.length - 2} more` : ""}`);
  }
  out.push(...more(Math.min(limit, files.length), files.length, "test-only"));
  const first = all[0]!;
  out.push(`  See (who calls one, ${nameIn(first.symbol)} for example): pal-cli refs ${repoOf(source, first.file)}::${nameIn(first.symbol)} --up`, "");
  return out;
}

/** NOT FOLLOWED: a site may reach them in a way the scan cannot follow, with that site. */
function notFollowedList(source: SurveySource, shownLimit: number): string[] {
  if (!source.not_followed.length) return [];
  const limit = fit(shownLimit, source.not_followed.length);
  const why = { data: "data it is read through", base: "an outside base class" } as const;
  // A site on the symbol's own definition is a method the language calls by name; a site that names the definition
  // registers it (a decorator); any other dynamic site names it in a string.
  const reason = (item: (typeof source.not_followed)[number]) => (item.language ? "the language" : item.reason === "dynamic"
    ? (item.registered ? "what decorates it" : "a string") : why[item.reason]);
  const fileOf = (item: (typeof source.not_followed)[number]) => repoOf(source, item.file);
  const rows = grouped(source.not_followed.slice(0, limit), fileOf).map((item) => ({ file: fileOf(item), cells: [String(item.range[0]), `${fileOf(item)}::${nameIn(item.symbol)}`, reason(item),
    item.reason === "base" ? item.site.text.replace(/^a method of a class based on /, "").replace(/, outside the source$/, "")
      : `${item.site.file !== item.file ? `${repoOf(source, item.site.file)}:${item.site.line}: ` : item.site.line !== item.range[0] ? `line ${item.site.line}: ` : ""}${cutCode(item.site.text, 40)}`] }));
  return [`NOT FOLLOWED  ${source.not_followed.length}  (no reference PAL can follow; SITE is what may call it)`, ...byFile(["LINE", "SYMBOL", "MAY BE CALLED BY", "SITE"], rows, [0]), ...more(Math.min(limit, source.not_followed.length), source.not_followed.length, "not-followed"), ""];
}

/** Section names as words, for the one line that lists the sections with nothing in them. */
const WORDS: Record<SurveySection, string> = {
  "entry-points": "entry points", files: "files", hubs: "hubs", untested: "untested", unreferenced: "unreferenced", "not-followed": "not followed",
  refusals: "refusals", "not-scanned": "not scanned", templates: "templates", containers: "containers", owners: "owners", areas: "areas", structure: "structure", slices: "slices", modules: "modules",
  "test-only": "test only", adoption: "adoption",
};

/**
 * One screen per source: its overview, then the default sections with something in them. The sections with
 * nothing in them share one line; a section PAL cannot know (no framework, no tests) is said once, in the overview.
 */
export function surveyText(sources: readonly SurveySource[], options: SurveyTextOptions = {}): string {
  const out: string[] = [];
  // The overview's ADOPTION lines, printed last.
  const adoption: string[] = [];
  for (const whole of sources) {
    // A lens on one file reads the file's slice of its source, as the file view does.
    const source = options.file && options.section ? fileSlice(whole, options.file) : whole;
    // Every path in the text is a repository path, which every other command accepts.
    const local = (symbol: string) => repoOf(source, symbol);
    const limit = (section: SurveySection) => options.limit ?? SHOWN[section];
    const text: Record<SurveySection, () => string[]> = {
      files: () => filesText(source, limit("files"), options.section === "files", options.limit ?? 0),
      containers: () => containersText(source, local, limit("containers")),
      owners: () => ownersText(source, local),
      "not-scanned": () => notScannedText(source, limit("not-scanned")),
      templates: () => templatesText(source, limit("templates")),
      areas: () => (options.area ? source.areas.areas.flatMap((area, index) => areaText(source, area, options.limit ?? 5, index === 0 && source === sources[0], options.limit !== undefined)) : areasText(source, limit("areas"), options.limit !== undefined, options.shared === true)),
      // --details: every entry, the config ones too, each with its raises listed.
      "entry-points": () => entryTableText(source, options.details && options.limit === undefined ? Number.MAX_SAFE_INTEGER : limit("entry-points"), options.section === "entry-points" || options.limit !== undefined, options.details === true),
      structure: () => structureText(source, local, limit("structure"), options.limit !== undefined),
      hubs: () => mostCalledText(source, limit("hubs"), options.by, options.refusing === true),
      untested: () => untestedList(source, limit("untested")),
      unreferenced: () => unreferencedList(source, limit("unreferenced")),
      "not-followed": () => notFollowedList(source, limit("not-followed")),
      slices: () => slicesText(source, limit("slices"), false, options.section === "slices"),
      modules: () => modulesText(source, limit("modules")),
      refusals: () => refusalsText(source, limit("refusals")),
      "test-only": () => testOnlyText(source, limit("test-only")),
      adoption: () => adoptionText(source),
    };
    // A part or a file is read after the map: its source's name is enough above it.
    out.push(...overview(source, !options.section && !options.part && !options.file), "");
    const unknown = (section: SurveySection) => (section === "entry-points" && source.entry_points_unknown ? `ENTRY POINTS  unknown: ${source.frameworks?.length ? "the frameworks named did not load" : "no framework named for this source"}${source.entry_points_unknown.suggest.length ? `; it looks like ${source.entry_points_unknown.suggest.join(", ")}` : ""}` : null)
      ?? (section === "untested" && !(source.tests ?? []).length ? "UNTESTED  unknown: no tests configured (tests = [] in pal.toml)" : null);
    if (options.section) {
      const lines = text[options.section]();
      out.push(...(lines.length ? lines : [unknown(options.section) ?? EMPTY[options.section], ""]));
      continue;
    }
    if (options.file) { out.push(...fileText(source, options.file)); continue; }
    if (options.part) { out.push(...partText(source, options.part, options.limit ?? 30)); continue; }
    // The map. A source no larger than a first slice lists its entries and files; a larger one its parts.
    // Where things are first: the parts, then the families of entries; what PAL maps yet after the lenses. The
    // suggested slices are their lens's (named in ADOPTION).
    if (small(source)) {
      out.push(...text["entry-points"](), ...filesText(source, options.limit ?? source.files.length));
    } else out.push(...partsText(source), ...entryFamiliesText(source));
    out.push(...lensesText(source));
    // What PAL maps yet is about adopting, not about the code: the overview's last block.
    adoption.push(...adoptionBrief(source));
  }
  // A lens ends where the walk goes on: the map, a file, the next screen of the lens.
  if (options.section) {
    // The example is the lens's own first file row; more rows only when the lens left some out.
    const paths = new Set(sources.flatMap((one) => one.files.map((file) => repoOf(one, file.file))));
    // Else a file named in the lens's rows (a slice's files), else the most used file.
    const named = out.flatMap((line) => line.match(/[^\s,:()]+/g) ?? []).find((token) => paths.has(token));
    const example = sources[0]?.files.filter((one) => one.definitions > 0).sort((a, b) => b.used_by.length - a.used_by.length)[0];
    const row = out.map((line) => /^\s*([^\s:]+)/.exec(line)?.[1] ?? "").find((token) => paths.has(token)) ?? named;
    const first = row ?? (example ? repoOf(sources[0]!, example.file) : null);
    // More rows only when the lens left some out and gave no command for them itself.
    const cut = out.some((line) => /^\s*… \d+ more/.test(line)) && !out.some((line) => /pal-cli survey [^\n]*--limit \d+/.test(line));
    out.push(`NEXT  Open (back to the overview): pal-cli survey${sources.length === 1 ? ` @${sources[0]!.alias}` : ""}`,
      ...(first ? [`      Open (a file, ${first} for example${row ? ", the first file listed" : ", the most used file"}): pal-cli survey ${first}`] : []),
      ...(cut ? [`      List (more rows, 50 for example): ${surveyCommand(`--section ${options.section} --limit 50`)}`] : []));
  }
  if (!options.section) {
    // The workspace's declared bridges, once, after its sources (the overview's alone; empty without the file).
    if (!options.part && !options.file && options.bridges?.length) out.push(...options.bridges);
    out.push(...nextLines(sources, options));
    // What survey leaves to the agent comes first on the map, so the rows below are read for what they are; the
    // views of what it maps come last.
    if (!options.part && !options.file) {
      out.push("", ...viewsBlock(), ...(adoption.length ? ["", ...adoption.slice(0, adoption.at(-1) === "" ? -1 : undefined)] : []));
      out.unshift("LEFT TO YOU  survey reads the code and runs nothing; these are yours:",
        `             ${sources.length > 1 ? "linking the sources (each is mapped alone) · " : ""}your task's words · guard clauses inside a handler · code a registry or a string calls`,
        "             How (survey reads the code): pal-cli docs survey", "");
    }
  }
  // A heading's explanation is said for the first source only: the next sources' tables read the same.
  const explained = new Set<string>();
  // So is a caveat every source would repeat word for word.
  const caveats = [
    { text: " and no installed framework plugin recognises this source.\n           Read its route or handler files by their permission calls instead (context on a line shows what the code relies on).\n    List (the installed framework plugins): pal-cli plugin list --kind framework\n    How (to write a framework plugin): pal-cli docs plugins/framework", then: " and no installed framework plugin recognises it either (as above)." },
    { text: " (entries unknown, so what a framework calls is not counted here)", then: "" },
  ];
  const said = new Set<string>();
  const lines = out.map((raw) => {
    let line = raw;
    for (const caveat of caveats) if (line.includes(caveat.text)) {
      if (said.has(caveat.text)) line = line.replace(caveat.text, caveat.then);
      else said.add(caveat.text);
    }
    const heading = /^(FILES|HUBS|UNREFERENCED|NOT FOLLOWED|UNTESTED|PARTS|REFUSALS) {2}(\d+) {2}\(.*\)$/.exec(line);
    const slices = /^(SUGGESTED (?:FIRST|NEXT) SLICES(?:, before adoption)?) \(.*\)$/.exec(line);
    const key = heading?.[1] ?? (slices ? "SLICES" : null);
    if (!key) return line;
    if (!explained.has(key)) { explained.add(key); return line; }
    return heading ? `${heading[1]}  ${heading[2]}` : slices![1]!;
  });
  return `${lines.join("\n")}\n`;
}

/** The valid value a mistyped one is nearest to (`kore` → core, `refusal` → refusals), as a hint. */
function nearest(value: string, valid: readonly string[]): string {
  // A short word is near only one edit away: `nope` is not `core`.
  const near = [...valid].filter((one) => one.startsWith(value) || value.startsWith(one) || editDistance(one, value) <= (value.length <= 4 ? 1 : 2));
  return near.length ? ` Did you mean ${near[0]}?` : "";
}
