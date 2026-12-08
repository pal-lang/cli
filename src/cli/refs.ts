import { shellWord } from "./reporting.js";
import { repoLocations, WIDTH } from "./render.js";
import type { Mapping } from "../engine/mapping.js";
import { codeFile, repoFile, symbolId } from "../engine/ids.js";
import { parameterUses } from "../engine/parameters.js";
import { isWholeClass, type RefDirection, type RefFile, type RefFilter, refSide, refWalk } from "../engine/ref-graph.js";
import { typedUses } from "../engine/typed-uses.js";
import { resolveRefSymbol, type Target, targetKey } from "../engine/targets.js";
import { resolveBatch } from "./batch.js";
import { incomingEvidence } from "./incoming-refs.js";
import { type CommandOptions, loadMapping, targetText } from "./load.js";
import { type CommandResult, count, stopped } from "./output.js";
import { entryPoints, type EntryPoint, httpOf } from "../engine/entry-points.js";
import { bridgeLinksInto, hasTemplates, linksInto } from "../engine/templates.js";
import { askedWords, bridgedSiteRows, bridgeStep, conditionWords, intoWords } from "./template-context.js";

export interface RefOptions {
  mode?: "v" | "h";
  /** How many direct users or dependencies to list; `Infinity` for `all`. */
  up?: number;
  down?: number;
  direction?: RefDirection;
  limit?: number;
  /** Only the users and dependencies in code files, or only those in test files. */
  only?: RefFilter;
  /** List the places that name it as a type. */
  typed?: boolean;
  /** Certain links only, listed and walked. */
  certain?: boolean;
  /**
   * The name-only matches on a name built-in types also have (`headers.get`), counted otherwise; with h on a class
   * taken whole, its name-only matches walked too (by default its walk is certain only).
   */
  withNameOnly?: boolean;
  /** Every site of every row (else a row with more than 6 shows its first 3). */
  details?: boolean;
}

/** The flags of a refs run, in the order the title prints them; `all` for no limit. */
function flagWords(options: RefOptions): string[] {
  return [...(options.up !== undefined ? ["--up", written(options.up)] : []), ...(options.down !== undefined ? ["--down", written(options.down)] : []),
    ...(options.direction ? [`--${options.direction}`] : []), ...(options.limit !== undefined ? ["--limit", written(options.limit)] : []),
    ...(options.only ? [`--${options.only}`] : []), ...(options.typed ? ["--typed"] : []), ...(options.certain ? ["--certain"] : []),
    ...(options.withNameOnly ? ["--with-name-only"] : []), ...(options.details ? ["--details"] : [])];
}

/** A count as typed on the command line: `all` for no limit. */
const written = (value: number): string => (value === Infinity ? "all" : String(value));
/** The kinds a typed use can name: a class or another type. */
const TYPES = new Set(["class", "interface", "enum", "type"]);

export async function refs(target: string | readonly string[], options: CommandOptions & RefOptions): Promise<CommandResult> {
  const mode = options.mode ?? "v";
  if (mode === "v" ? options.direction !== undefined || options.limit !== undefined : options.up !== undefined || options.down !== undefined) {
    return stopped("refs", ["Vertical refs takes up/down counts. Horizontal refs takes a direction and a limit."]);
  }
  for (const [flag, value, max] of [["--up", options.up, 30], ["--down", options.down, 30], ["--limit", options.limit, 100]] as const) {
    if (value === Infinity) continue;
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > max)) return stopped("refs", [`${flag}: expected a whole number from 0 to ${max}, or all.`]);
  }
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("refs", [], loaded.errors);
  const { mapping } = loaded;
  const inputs = typeof target === "string" ? [target] : target;
  if (!inputs.length) return stopped("refs", ["Give at least one symbol."]);
  const resolved = resolveBatch<Extract<Target, { kind: "symbol" }>>(inputs, (input) => {
    // A caller refs lists that is no symbol (`app/x.py#entry:395:1`): say what it is and where to read it.
    const origin = /^(.+?)#(entry|test|module|event|binding):(\d+)(?::\d+)?$/.exec(input);
    if (origin) return { problem: `${ORIGIN_WORDS[origin[2]!]}, not a symbol: nothing in the code calls it, so it has no callers to list.\n  Open (its place): pal-cli context ${shellWord(`${origin[1]}:${origin[3]}`)}` };
    const at = input.lastIndexOf("::");
    return resolveRefSymbol(mapping, at < 0 ? input : targetText(input.slice(0, at), options) + input.slice(at));
  }, targetKey);
  if ("problem" in resolved) return stopped("refs", [resolved.problem]);
  const results = [];
  for (const found of resolved) results.push(await refsOf(mapping, found, mode, options));
  return { command: "refs", base: null, fields: inputs.length === 1 ? results[0]!.fields : { results: results.map(({ fields }) => fields) },
    // The title first, as every command's (G15): what was asked about.
    text: `refs: ${[...(mode === "h" ? ["h"] : []), ...inputs, ...flagWords(options)].join(" ")}\n\n${results.map(({ text }) => text).join("\n")}`, errors: [], warnings: [], stderr: [], exitCode: 0 };
}

async function refsOf(mapping: Mapping, found: Extract<Target, { kind: "symbol" }>, mode: "v" | "h", options: RefOptions) {
  const seed = { file: found.path, id: found.symbol.id };
  const symbol = {
    id: symbolId(mapping, found.path, found.symbol.id),
    file: codeFile(mapping, found.path),
    range: [found.symbol.range.start.line, found.symbol.range.end.line],
  };
  // The symbol and where it is, on one row; a row past the width puts the place on the next line, two in.
  const head = `${symbol.id}   ${symbol.file}:${symbol.range.join("-")}`;
  const lines = head.length <= WIDTH ? [head] : [symbol.id, `  ${symbol.file}:${symbol.range.join("-")}`];
  const fields: Record<string, unknown> = { symbol, mode };
  // What the rows' words mean, once (the real definitions: engine/refs.ts SiteRef).
  lines.push("", "Key: certain: the code as written says which symbol it is; name-only: only the name matches,",
    "       so it may be another member of that name; a site: one place it is used, path:line:col",
    "       (context takes that place too)");
  // A class with methods is taken whole: the users of its name and of its methods, what its methods use.
  const whole = isWholeClass(mapping, seed);
  // The command for this symbol with some options changed; the one that printed this output is never a step (G18).
  const command = (changed: Partial<RefOptions>) => {
    const words = flagWords({ ...options, ...changed });
    return `pal-cli refs ${mode === "h" ? "h " : ""}${shellWord(symbol.id)}${words.length ? ` ${words.join(" ")}` : ""}`;
  };
  const self = command({});
  const step = (text: string) => (text === self || text.endsWith(` ${self}`) ? null : text);
  // Certain only: asked for, or a class's horizontal walk, which follows certain links as its counts do.
  const certainOnly = options.certain === true || (mode === "h" && whole && !options.withNameOnly);
  // A row with many sites shows its first few; one step per block lists every one.
  let cut = false;
  const rows = (files: readonly RefFile[], noun?: readonly [string, string]) => {
    const printed = siteRows(files, noun, options.details === true);
    cut ||= printed.cut;
    return printed.lines;
  };
  const everySite = () => {
    if (!cut) return [];
    cut = false;
    const shown = step(`  List (every site): ${command({ details: true })}`);
    return shown ? [shown] : [];
  };
  // The places that name it as a type: never counted as users, named beside them and listed with --typed.
  const typed = TYPES.has(found.symbol.kind) ? typedUses(mapping, seed) : [];
  if (mode === "h") {
    const walk = refWalk(mapping, seed, options.direction ?? "down", options.limit ?? 10, { ...(options.only ? { only: options.only } : {}), ...(whole ? { whole } : {}), ...(certainOnly ? { certainOnly } : {}),
      ...(options.withNameOnly ? {} : { hideBuiltin: true }) });
    Object.assign(fields, walk);
    // All of them: the same walk with no limit (never the command that printed this, G18).
    const all = step(command({ limit: Infinity }));
    lines.push("", heading(walk.direction, walk.total, walk.truncated, `, horizontal${whole ? walk.direction === "up" ? ", the class and its methods" : ", through its methods" : ""}`, undefined, all ?? "", options.only, 0, 0, options.certain ? walk.name_only_hidden ?? 0 : 0));
    if (certainOnly && walk.name_only_hidden) {
      // A class's walk is certain only unless asked: said, counted, and the command that includes them.
      if (!options.certain) lines.push(`  (the walk follows certain links only, as the class's counts do: ${count(walk.name_only_hidden, "name-only match", "name-only matches")} left out)`);
      const withThem = step(`  List (with the name-only matches): ${command(options.certain ? { certain: false } : { withNameOnly: true })}`);
      if (withThem) lines.push(withThem);
    }
    if (walk.builtin_hidden) {
      lines.push(`  (${count(walk.builtin_hidden, "name-only match", "name-only matches")} on a name built-in types also have not walked: the object may be a built-in one)`);
      const withThem = step(`  List (with them): ${command({ withNameOnly: true })}`);
      if (withThem) lines.push(withThem);
    }
    for (const { level, files } of walk.levels) lines.push(`  Level ${level}`, ...rows(files));
    lines.push(...everySite());
  } else {
    for (const direction of ["up", "down"] as const) {
      const limit = options[direction] ?? (options.typed ? 0 : 5);
      if (limit === 0) continue;
      const side = { ...(options.only ? { only: options.only } : {}), ...(whole ? { whole } : {}), ...(certainOnly ? { certainOnly } : {}) };
      // A default limit that would leave out exactly one row shows it, as survey does.
      // A name-only match on a name built-in types also have (`headers.get`) is left out and counted, unless asked for.
      const hide = !options.withNameOnly;
      const first = refSide(mapping, seed, direction, limit, hide, side);
      const listed = options[direction] === undefined && first.total === limit + 1 ? refSide(mapping, seed, direction, limit + 1, hide, side) : first;
      fields[whole ? (direction === "up" ? "class_up" : "class_down") : direction] = listed;
      // The class's own name, as refs has always given it under `up` and `down`.
      if (whole) fields[direction] = refSide(mapping, seed, direction, limit, hide, options.only ? { only: options.only } : {});
      const label = whole ? direction === "up" ? ", the class and its methods" : ", through its methods" : "";
      const typedNote = direction === "up" && typed.length && !options.typed ? typed.length : 0;
      lines.push("", heading(direction, listed.total, listed.truncated, label, listed, step(command({ [direction]: Infinity })) ?? "", options.only, listed.not_shown, typedNote, listed.name_only_hidden ?? 0, listed.builtin_hidden_sites ?? 0));
      // --certain: the name-only ones, counted on the line above, are one command away.
      if (listed.name_only_hidden) {
        const withThem = step(`  List (with the name-only ones): ${command({ certain: false })}`);
        if (withThem) lines.push(withThem);
      }
      lines.push(...rows(listed.files, direction === "up" ? ["user", "users"] : ["dependency", "dependencies"]), ...everySite());
      const side_ = listed;
      if (side_.builtin_hidden_sites) {
        const users = direction === "up" ? ["user", "users"] as const : ["dependency", "dependencies"] as const;
        const whole = side_.builtin_hidden ? ` (${count(side_.builtin_hidden, `${users[0]} has`, `${users[1]} have`)} no other)` : "";
        lines.push(`  ${count(side_.builtin_hidden_sites, "name-only site", "name-only sites")} on a name built-in types also have left out${whole}: the object may be a built-in one`);
        const withThem = step(`  List (with them): ${command({ withNameOnly: true })}`);
        if (withThem) lines.push(withThem);
      }
      if (side_.omitted_files?.length) {
        const product = side_.omitted_files.filter((one) => !one.test);
        const tests = side_.omitted_files.filter((one) => one.test);
        const list = (some: typeof product) => `${some.slice(0, 6).map(({ file, symbols }) => `${file} ${symbols}`).join(" · ")}${some.length > 6 ? ` · … ${some.length - 6} more files` : ""}`;
        // Each part says what it holds: code files, then test files, each file with how many it leaves out.
        const parts = [...(product.length ? [`in code files: ${list(product)}`] : []), ...(tests.length ? [`in test files: ${list(tests)}`] : [])];
        lines.push(`  omitted, by file (how many symbols each): ${parts.join("; ")}`);
      }
    }
    if (options.typed) lines.push(...typedRows(mapping, typed, symbol.id, fields));
    lines.push(...optionalArguments(mapping, found, fields));
    // An entry's handler is also requested by path: templates' forms, links and fetches, redirects and paths handed to
    // templates that name its entry's path, apart from the code that calls it.
    if ((options.up ?? (options.typed ? 0 : 5)) > 0) lines.push(...requestedBy(mapping, seed, fields, options.up ?? 5));
    const limit = Math.min(1000, options.up ?? (options.typed ? 0 : 5));
    const evidence = limit > 0 ? await incomingEvidence(mapping, found, limit) : null;
    if (evidence) {
      fields.analyzer = evidence;
      lines.push("", `UP (analyzer ${evidence.analyzer}, advisory)`);
      if (evidence.outcome === "unavailable") lines.push(`  unavailable · ${evidence.reason}`);
      else if (evidence.total === 0) lines.push("  no references returned");
      else {
        for (const site of evidence.sites) lines.push(`  ${site.file}:${site.line}:${site.col}`);
        if (evidence.total > evidence.sites.length) lines.push(`  ${evidence.total - evidence.sites.length} more sites`, `  List: pal-cli refs ${shellWord(symbol.id)} --up ${Math.min(30, evidence.total)}`);
      }
    }
  }
  // The next step for what the lists hold (G13): the first caller's place, and its own callers.
  type Listed = { files?: { symbols?: { id: string; origin?: { kind: string }; sites?: { file: string; line: number }[] }[] }[] };
  // A class taken whole: the first of the rows listed (its name's and its methods' users).
  const firstUp = ((fields.class_up ?? fields.up) as Listed | undefined)?.files?.[0]?.symbols?.[0];
  const site = firstUp?.sites?.[0];
  // A caller that is no symbol (a framework entry, a test, top-level code, a template): nothing in the code calls it,
  // so it has no callers to list, and its id is no target refs takes (G27).
  // With users in code: the view of what a change to it reaches, up to the entries (once, after the steps above).
  const upSide = (fields.class_up ?? fields.up) as { files?: { file: string }[]; only?: string; not_shown?: number } | undefined;
  const inCode = upSide?.files?.some(({ file }) => !mapping.catalog.get(repoFile(mapping, file))?.test) || (upSide?.only === "tests" && (upSide.not_shown ?? 0) > 0);
  const impact = mode === "v" && inCode ? [`  See (what a change to it reaches, up to the entries): pal-cli survey --view impact ${shellWord(symbol.id)}`] : [];
  if (firstUp && site) lines.push("", "Next step", `  Open (the first caller): pal-cli context ${repoFile(mapping, site.file)}:${site.line}`,
    ...(firstUp.origin ? [`  The first caller is ${ORIGIN_WORDS[firstUp.origin.kind] ?? "not a symbol"}: nothing in the code calls it, so it has no callers of its own to list.`]
      : [`  See (its callers): pal-cli refs ${shellWord(firstUp.id)} --up`]), ...impact);
  // No caller listed but its own calls are: the first call's place, and the refs of what it calls.
  const firstDown = ((fields.class_down ?? fields.down) as Listed | undefined)?.files?.[0]?.symbols?.[0];
  const downSite = firstDown?.sites?.[0];
  if (!(firstUp && site) && mode === "v" && firstDown && downSite) lines.push("", "Next step", `  Open (its first call): pal-cli context ${repoFile(mapping, downSite.file)}:${downSite.line}`,
    `  See (the refs of what it calls): pal-cli refs ${shellWord(firstDown.id)}`);
  // Horizontal: the first symbol of the nearest level, and the walk on from it.
  const firstLevel = (fields as { levels?: { files?: { symbols?: { id: string; origin?: { kind: string }; sites?: { file: string; line: number }[] }[] }[] }[]; direction?: RefDirection }).levels?.[0]?.files?.[0]?.symbols?.[0];
  const levelSite = firstLevel?.sites?.[0];
  if (mode === "h" && firstLevel && levelSite) lines.push("", "Next step", `  Open (the first one listed): pal-cli context ${repoFile(mapping, levelSite.file)}:${levelSite.line}`,
    ...(firstLevel.origin ? [`  The first one listed is ${ORIGIN_WORDS[firstLevel.origin.kind] ?? "not a symbol"}: it has no refs of its own to list.`]
      : [`  See (its own refs): pal-cli refs ${shellWord(firstLevel.id)}`]));
  return { fields, text: `${lines.join("\n")}\n` };
}

/** What a caller that is no symbol is, by its origin's kind: the reason it has no callers of its own. */
const ORIGIN_WORDS: Record<string, string> = {
  entry: "a framework entry point (the framework calls it)", test: "a test (the test runner calls it)",
  module: "top-level code (it runs when its file is loaded)", event: "a template event (the template calls it)",
  binding: "a component binding (the template calls it)",
};

function heading(direction: RefDirection, total: number, truncated: number, label = "", split?: { certain: number; name_only: number; builtin_name?: number }, all = "",
  only?: RefFilter, notShown = 0, typed = 0, nameOnlyHidden = 0, builtinHidden = 0): string {
  // Certain and name-only neighbours are counted apart: a method named `get` gathers every `.get(…)` by name.
  const builtin = split?.builtin_name ? ` (${split.builtin_name} of them on a name built-in types also have, so the object may be a built-in one: listed last)` : "";
  const kinds = split && split.name_only ? ` · ${split.certain} certain, ${split.name_only} name-only${builtin}` : "";
  // The command for all of them on its own line under the heading, two in, labelled as every instruction is.
  // What is counted: the symbols (users above, dependencies below), not the sites each file row counts.
  const horizontal = label.startsWith(", horizontal");
  const noun = horizontal ? (total === 1 ? "symbol" : "symbols") : direction === "up" ? (total === 1 ? "user" : "users") : (total === 1 ? "dependency" : "dependencies");
  const where = only === "code" ? " in code" : only === "tests" ? " in tests" : "";
  // What the filter leaves out and the typed uses, counted beside the users, never in them.
  const other = notShown ? ` · ${notShown} in ${only === "code" ? "tests" : "code"} not shown` : "";
  const types = `${nameOnlyHidden ? ` · ${nameOnlyHidden} name-only not shown` : ""}${typed ? ` · ${typed} typed ${typed === 1 ? "use" : "uses"}: --typed` : ""}`;
  // Nothing found: what was looked for, never "0 of 0".
  if (total === 0) {
    // Only matches on a name built-in types also have, left out: said, never "nothing names it".
    const looked = builtinHidden ? `no ${direction === "up" ? "users" : "dependencies"} found${where} but name-only matches on a name built-in types also have, left out below`
      : direction === "up" ? `no users found${where}: no call, passed name or entry names it` : `no dependencies found${where}: it calls or names no code of this source`;
    return `${direction.toUpperCase()}${label} (${looked}${other}${types})`;
  }
  return `${direction.toUpperCase()}${label} (${total - truncated} of ${total} ${noun}${where}${kinds}${other}${types})${truncated ? ` · ${truncated} omitted${all ? `\n  List (all of them): ${all}` : ""}` : ""}`;
}

/** The places that name the symbol as a type, by file and by the symbol each is in (`--typed`). */
function typedRows(mapping: Mapping, typed: ReturnType<typeof typedUses>, id: string, fields: Record<string, unknown>): string[] {
  const byFile = new Map<string, Map<string, { file: string; line: number; col: number }[]>>();
  for (const use of typed) {
    const file = codeFile(mapping, use.file);
    const inside = byFile.get(file) ?? new Map();
    byFile.set(file, inside);
    const owner = use.in === null ? "(top level)" : symbolId(mapping, use.file, use.in);
    inside.set(owner, [...inside.get(owner) ?? [], { file, line: use.line, col: use.col }]);
  }
  const files = [...byFile].map(([file, inside]) => ({ file, count: [...inside.values()].reduce((n, sites) => n + sites.length, 0),
    symbols: [...inside].map(([owner, sites]) => ({ id: owner, sites: sites.map((site) => ({ ...site, kind: "typed" as const })) })) }));
  fields.typed = { total: typed.length, files };
  if (!typed.length) return ["", `TYPED USES (none: no annotation or caught exception names ${id.slice(id.lastIndexOf("::") + 2)} as a type)`];
  return ["", `TYPED USES (${count(typed.length, "place")} name it as a type, in ${count(files.length, "file")})`,
    ...files.flatMap(({ file, count: places, symbols }) => [`  ${file} (${count(places, "place")})`,
      ...symbols.map(({ id: owner, sites }) => {
        const how = `typed · ${sites.map((site) => `${site.file}:${site.line}:${site.col}`).join(", ")}`;
        return 4 + repoLocations(owner).length + 3 > WIDTH ? `    ${owner}\n      · ${how}` : `    ${owner} · ${how}`;
      })])];
}

/** A row past this many sites shows its first `SITES_SHOWN`; `--details` shows every one (JSON always does). */
const SITES_MAX = 6;
const SITES_SHOWN = 3;

function siteRows(files: readonly RefFile[], noun: readonly [string, string] = ["symbol", "symbols"], details = false): { lines: string[]; cut: boolean } {
  let cut = false;
  const lines = files.flatMap(({ file, count: sitesCount, symbols }) => [
    `  ${file} (${count(symbols.length, noun[0]!, noun[1])}, ${count(sitesCount, "site")})`,
    ...symbols.map((symbol) => {
      // A long list of sites: the first few and how many more (the block's List step prints every one).
      const many = !details && symbol.sites.length > SITES_MAX;
      cut ||= many;
      const sites = [...(many ? symbol.sites.slice(0, SITES_SHOWN) : symbol.sites).map((site) => `${site.file}:${site.line}:${site.col}`),
        ...(many ? [`… ${symbol.sites.length - SITES_SHOWN} more sites`] : [])];
      const label = symbol.origin ? `${{ event: "template event", binding: "component binding", test: "test", module: "module", entry: "framework" }[symbol.origin.kind]} ${symbol.origin.label}` : symbol.id;
      // A user with certain and name-only sites is certain, as the heading counts it; its name-only sites are said apart.
      const byName = symbol.match === "certain" ? symbol.sites.filter((site) => site.match === "name").length : 0;
      const how = `${symbol.match === "certain" ? `certain${byName ? ` (${byName} of its ${symbol.sites.length} sites name-only)` : ""}` : symbol.sites.every((site) => site.builtin) ? "name-only, built-in name" : "name-only"} · ${sites.join(", ")}`;
      // A name too long for its row: alone on its line at its own place under the file (the one unbreakable token
      // there, past the width if it must be), what it is and where two columns in under it.
      return 4 + repoLocations(label).length + 3 > WIDTH ? `    ${label}\n      · ${how}` : `    ${label} · ${how}`;
    }),
  ]);
  return { lines, cut };
}

/**
 * Per parameter with a default: which certain calls pass it (by position, or by name as the lang plugin's
 * `argumentPrefix` marks it) and which leave it out, so a check that only runs when it is given is seen per caller.
 */
function optionalArguments(mapping: Mapping, found: Extract<Target, { kind: "symbol" }>, fields: Record<string, unknown>): string[] {
  const used = parameterUses(mapping, { file: found.path, id: found.symbol.id });
  if (!used || !used.calls.length) return [];
  const rows = used.rows;
  fields.optional_arguments = rows;
  const list = (where: string[]) => `${where.slice(0, 4).join(", ")}${where.length > 4 ? `, … ${where.length - 4} more` : ""}`;
  return ["", `OPTIONAL PARAMETERS  which certain calls from code pass each (tests not counted)`,
    ...rows.map((row) => `  ${row.name}  ${[row.passed.length ? `passed at ${list(row.passed)}` : "passed by none", row.missing.length ? `left out at ${list(row.missing)}` : "", row.maybe.length ? `maybe through a spread at ${list(row.maybe)}` : ""].filter(Boolean).join(" · ")}`)];
}

/** REQUESTED BY: what names the path of the entries a routine handles, as written, each with its place. */
function requestedBy(mapping: Mapping, seed: { file: string; id: string }, fields: Record<string, unknown>, limit: number): string[] {
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries.filter((entry) => entry.handler?.file === seed.file && entry.handler.id === seed.id); } catch { entries = []; }
  const certain = entries.flatMap((entry) => linksInto(mapping, entry).map((link) => ({ entry, link })));
  // The bridge links a declared bridge matches to its entries: listed after the certain links, never counted as one.
  const bridged = entries.flatMap((entry) => bridgeLinksInto(mapping, entry).map((link) => ({ entry, link })));
  const links = [...certain, ...bridged];
  if (!entries.length || (!links.length && !hasTemplates(mapping))) return [];
  fields["requested_by"] = links.map(({ entry, link }) => ({ entry: entry.label, ...link }));
  if (!links.length) return ["", `REQUESTED BY none: no template's form, link or fetch, no redirect and no path handed to a template names ${entries.map((entry) => entry.label).join(", ")} alone`];
  const shown = limit === Infinity ? links : links.slice(0, Math.max(limit, 1));
  // An entry of a source that serves no HTTP is reached by bridge links alone, said in a bridge's words.
  const http = entries.some((entry) => httpOf(mapping, entry.source).length);
  const out = ["", !bridged.length ? `REQUESTED BY (${shown.length} of ${links.length}: what names its entry's path as written, apart from the code that calls it)`
    : http ? `REQUESTED BY (${shown.length} of ${links.length}: ${count(certain.length, "certain link")} and ${count(bridged.length, "bridge link")}; what names its entry's path as written or a declared bridge matches to it, apart from the code that calls it)`
    : `BRIDGE LINKS (${shown.length} of ${links.length}: the sites a declared bridge matches to its entry alone, apart from the code that calls it)`];
  for (const entry of entries) {
    const mine = shown.filter((one) => one.entry === entry);
    if (!mine.length) continue;
    out.push(`  ${entry.label}   ${entry.file}:${entry.range.start.line}`);
    for (const { link } of mine) {
      if (link.bridge) {
        out.push(...bridgedSiteRows(link, "    ", "      ", http), `      ${intoWords(mapping, link)}`);
        continue;
      }
      const where = link.template ?? link.file;
      out.push(`    ${where}:${link.line}  ${askedWords(link)}${link.template ? "" : link.kind === "redirect" ? `  (a redirect in ${link.in ?? "top-level code"})` : `  (handed to ${link.via ?? "a template"} in ${link.in ?? "top-level code"})`}`);
      const condition = conditionWords(where, link);
      if (condition) out.push(`      ${condition}`);
    }
  }
  if (shown.length < links.length) out.push(`  List (every one): pal-cli refs ${shellWord(`${seed.file}::${seed.id}`)} --up all`);
  const first = shown.find(({ link }) => link.template && !link.bridge)?.link.template;
  if (first) out.push(`  Open (the template, with each request's entry): pal-cli context ${first}`);
  if (shown.some(({ link }) => link.bridge)) out.push(bridgeStep("  "));
  return out;
}
