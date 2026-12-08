/**
 * The codebase view: what a workspace is made of and what uses what, on PAL's own grouping (each source, survey's
 * parts, folders, files, symbols), one level per command. Every count is survey's (the summary a whole-source survey
 * keeps) or the reference graph's certain calls; states come from the review report and the pinned notes.
 */
import { definitionsIn } from "./code.js";
import { posix } from "node:path";
import type { Mapping } from "../engine/mapping.js";
import { certainCallees, certainCallers } from "../engine/ref-graph.js";
import { PART_ORDER, surveySummary, type SummaryFile, type SurveyPart, type SurveySummary } from "../engine/survey.js";
import { testsReaching } from "../engine/test-reach.js";
import { typedUses } from "../engine/typed-uses.js";
import { enclosingSymbol } from "../engine/intents.js";
import type { CodeSymbol } from "../language/contract.js";
import { fileNotes, itemPlace, openItems, openItemSentences, type ReviewFacts, shell } from "./facts.js";
import { cycleLines, NONE_WORDS, PART_IS, PART_RANK, PART_WORDS, RANK_BY } from "../cli/survey-words.js";
import { type Around, diagramCut, edgeOrder, type NextStep, type Picture, pictureColumn, plural, type View, type ViewEdge, type ViewGroup, type ViewNode, type ViewNote, VIEW_SCHEMA, viewCategories } from "./model.js";

export type Role = SurveyPart["role"];
type PartName = Role | "none";

export interface CodebaseOptions {
  /** `--part`: one structural part of each source (or of the source the target names). */
  part?: Role;
  review: ReviewFacts;
}

const QUESTION = {
  workspace: "codebase: what this workspace is made of and which part uses which",
  part: "codebase: one part, its folders and files, and what uses what inside it and across",
  folder: "codebase: one folder, its files, and what uses what inside it and across",
  file: "codebase: one file, its definitions, and what calls what inside it and across",
  symbol: "codebase: one definition, its certain callers and callees, and what names its type",
} as const;

const PARTS_WORDS = `(parts are survey's: control (${PART_WORDS.control}), core (${PART_WORDS.core}), shared (${PART_WORDS.shared}), periphery (${PART_WORDS.periphery}); none: ${NONE_WORDS}. A ${PART_IS.replace(/^part: /, "part is ")}.)`;
const USE_LIMIT = "A use is a certain link between two files, as survey counts it: an import, or a call or read PAL resolves to one definition. A call PAL matches by name only is not counted.";
const CALL_LIMIT = "A call is a certain call, as refs counts it: one PAL resolves to one definition. A call matched by name only, and a call from a test, is not drawn.";

const CALLABLE: ReadonlySet<string> = new Set(["function", "method"]);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The command that prints the codebase view of a target. */
const viewCommand = (target: string | null) => `pal-cli survey --view codebase${target ? ` ${target}` : ""}`;

/** The codebase view of a target, or why the target names nothing it can draw. */
export function codebaseView(mapping: Mapping, target: string | null, options: CodebaseOptions): View | { problem: string } {
  return new Levels(mapping, options.review).view(target, options.part);
}

/**
 * The codebase view of a target and every level below it, as the HTML page holds them: the workspace, each part, each
 * folder, each file with its definitions (a definition's own level is left to its command: its neighbours across files
 * are the reference graph's, and every definition's would not fit one page). The first is the target's.
 */
export function codebaseLevels(mapping: Mapping, target: string | null, options: CodebaseOptions): View[] | { problem: string } {
  const levels = new Levels(mapping, options.review);
  const first = levels.view(target, options.part);
  if ("problem" in first) return first;
  const out = new Map<string, View>([[first.command, first]]);
  const add = (view: View | { problem: string }) => { if (!("problem" in view) && !out.has(view.command)) out.set(view.command, view); };
  const sourcePaths = new Set((mapping.workspace.config?.sources ?? []).map((source) => source.path.replace(/\/+$/, "")));
  const folders = (view: View) => view.groups.filter((group) => group.kind === "folder" && group.open).map((group) => group.label.replace(/\/$/, ""));
  const filesOf = (view: View) => view.nodes.filter((node) => node.kind === "file" && node.open.startsWith(viewCommand(null)));
  if (first.level === "workspace") for (const node of first.nodes.filter((one) => one.kind === "part")) {
    const match = / --part (\w+)$/.exec(node.open);
    if (match && node.open.startsWith(viewCommand(null))) add(levels.view(node.open.slice(viewCommand(null).length + 1, -match[0].length) || null, match[1] as Role));
  }
  if (first.level === "workspace" || first.level === "part" || first.level === "folder") {
    // Each folder the levels group files by, and the folders above them up to their source; below a folder target only.
    const dirs = new Set<string>();
    for (const view of [...out.values()]) for (const dir of folders(view)) for (let one = dir; one !== "." && !sourcePaths.has(one); one = posix.dirname(one)) dirs.add(one);
    const under = first.level === "folder" ? (dir: string) => dir.startsWith(`${first.target}/`) : () => true;
    for (const dir of [...dirs].sort()) if (under(dir)) add(levels.view(dir));
    const files = new Set<string>();
    for (const view of [...out.values()]) for (const node of filesOf(view)) if (first.level !== "folder" || node.label.startsWith(`${first.target}/`)) files.add(node.label);
    // A file in no part (no code of its own: no definition, no import) that sits in its source's own folder is in no part's or folder's
    // level, so the levels above would leave it out (app/__init__.py): the workspace holds every file of its sources.
    if (first.level === "workspace") for (const node of first.nodes.filter((one) => one.kind === "source")) for (const file of levels.filesOf(node.id.slice("source:".length))) files.add(file);
    for (const file of [...files].sort()) add(levels.view(file));
  }
  return [...out.values()];
}

/** One builder and one summary per source for every level a run makes. */
class Levels {
  readonly #mapping: Mapping;
  readonly #builder: Builder;
  readonly #summaries = new Map<string, SurveySummary>();

  constructor(mapping: Mapping, review: ReviewFacts) {
    this.#mapping = mapping;
    this.#builder = new Builder(mapping, review);
  }

  /** Every product file of a source, as its summary lists them. */
  filesOf(alias: string): string[] {
    if (!this.#summaries.has(alias)) this.#summaries.set(alias, surveySummary(this.#mapping, alias)!);
    return this.#summaries.get(alias)!.files.map((file) => file.file);
  }

  view(target: string | null, part?: Role): View | { problem: string } {
  const mapping = this.#mapping;
  const options = { part };
  const sources = [...mapping.workspace.config?.sources ?? []].sort((a, b) => byText(a.alias, b.alias));
  const summaryOf = (alias: string) => {
    if (!this.#summaries.has(alias)) this.#summaries.set(alias, surveySummary(mapping, alias)!);
    return this.#summaries.get(alias)!;
  };
  const builder = this.#builder;
  // A source by its alias (@app) or its path (src): its parts; `.` is every source.
  const sourceNamed = (text: string) => sources.find((source) => text === `@${source.alias}` || text === `@${source.alias}/` || text.replace(/\/+$/, "") === source.path);
  if (target === null || target === "." || sourceNamed(target)) {
    const chosen = target === null || target === "." ? sources : [sourceNamed(target)!];
    if (options.part) {
      const holding = chosen.filter((source) => summaryOf(source.alias).parts.some((part) => part.role === options.part));
      if (!holding.length) {
        const others = chosen.flatMap((source) => summaryOf(source.alias).parts.map((part) => part.role));
        return { problem: `no source here has the part ${options.part}${others.length ? ` (the parts: ${[...new Set(others)].join(", ")})` : ""}.` };
      }
      return builder.part(holding.map((source) => summaryOf(source.alias)), options.part, target);
    }
    return builder.workspace(chosen.map((source) => summaryOf(source.alias)), target);
  }
  if (options.part) return { problem: "--part takes a source (its path or @alias) or no target: a folder, file or symbol is in one part already." };
  // A symbol: path::name.
  const symbolAt = target.indexOf("::");
  if (symbolAt > 0) {
    const path = target.slice(0, symbolAt);
    const id = target.slice(symbolAt + 2);
    const file = mapping.catalog.get(path);
    const symbol = file?.scan.symbols.find((one) => one.id === id);
    if (!file || file.test) return { problem: `${path} is no product file of a source: give a definition as path::name, a file or a folder.` };
    if (!symbol) return { problem: `${path} defines no ${id}: give a definition as path::name, as refs and context print it.` };
    return builder.symbol(summaryOf(file.source), path, symbol);
  }
  // A place (path:line) is the definition around it, else its file.
  const place = /^(.*):(\d+)$/.exec(target);
  if (place && mapping.catalog.has(place[1]!)) {
    const file = mapping.catalog.get(place[1]!)!;
    if (file.test) return { problem: `${place[1]} is a test file: the codebase view draws product code; who a test calls: pal-cli calls on its test.` };
    const symbol = enclosingSymbol(file.scan.symbols, Number(place[2]), definitionsIn(mapping, place[1]!));
    return symbol ? builder.symbol(summaryOf(file.source), place[1]!, symbol) : builder.file(summaryOf(file.source), place[1]!);
  }
  const path = target.replace(/\/+$/, "");
  const file = mapping.catalog.get(path);
  if (file) {
    if (file.test) return { problem: `${path} is a test file: the codebase view draws product code.` };
    return builder.file(summaryOf(file.source), path);
  }
  const under = [...mapping.catalog.values()].filter((one) => !one.test && one.path.startsWith(`${path}/`));
  if (!under.length) return { problem: `no product file of a source is at or under ${path}. Every source and its parts: pal-cli survey --view codebase` };
  const aliases = [...new Set(under.map((one) => one.source))].sort();
  return builder.folder(aliases.map(summaryOf), path);
  }
}

class Builder {
  readonly #mapping: Mapping;
  readonly #review: ReviewFacts;
  readonly #open = new Map<string, { line: number; endLine: number }[]>();
  readonly #notes = new Map<string, ViewNote[]>();

  constructor(mapping: Mapping, review: ReviewFacts) {
    this.#mapping = mapping;
    this.#review = review;
    for (const item of openItems(review)) {
      const place = itemPlace(item);
      if (!place) continue;
      this.#open.set(place.path, [...this.#open.get(place.path) ?? [], { line: place.line, endLine: place.endLine ?? place.line }]);
    }
  }

  /** The open items of the review report whose code place is in a file, or in its lines `from` to `to`. */
  openIn(path: string, from = 1, to = Infinity): number {
    return (this.#open.get(path) ?? []).filter(({ line }) => line >= from && line <= to).length;
  }

  notesOf(path: string): ViewNote[] {
    if (!this.#notes.has(path)) this.#notes.set(path, fileNotes(this.#mapping, path));
    return this.#notes.get(path)!;
  }

  /** The states every code node may carry: its open items, then its pinned security and vulnerability notes. */
  #codeStates(open: number, notes: readonly ViewNote[]): string[] {
    const security = notes.filter((note) => viewCategories(note).includes("security")).length;
    const vulnerability = notes.filter((note) => viewCategories(note).includes("vulnerability")).length;
    return [...(open ? [plural(open, "open item")] : []), ...(security ? [plural(security, "security note")] : []),
      ...(vulnerability ? [plural(vulnerability, "vulnerability note")] : [])];
  }

  /** The part of a file in its source: its structural role, or none. */
  #partOf(summary: SurveySummary, path: string): PartName {
    return summary.roles[path] ?? "none";
  }

  #partNode(summary: SurveySummary, role: PartName): ViewNode {
    const files = role === "none" ? summary.files.filter((file) => !summary.roles[file.file]) : summary.files.filter((file) => summary.roles[file.file] === role);
    const part = role === "none" ? null : summary.parts.find((one) => one.role === role) ?? null;
    const coded = files.filter((file) => file.definitions > 0 && !file.bootstrap);
    const covered = coded.filter((file) => file.pal).length;
    const notes = files.flatMap((file) => this.notesOf(file.file));
    const open = files.reduce((sum, file) => sum + this.openIn(file.file), 0);
    const cycle = role === "core" && summary.basis === "core-periphery" ? summary.cycles[0] : undefined;
    const tests = part?.tests ?? 0;
    const states = [...(coded.length && !covered ? ["no PAL file"] : []), ...(cycle ? [`in a cycle of ${cycle.length} files`] : []),
      ...(summary.tested && coded.length && part && !tests ? ["no test reaches it"] : []), ...this.#codeStates(open, notes)];
    const sourceArg = summary.path === "." ? "." : summary.path;
    return {
      id: partId(summary, role), kind: "part", label: role, words: null, place: null, group: sourceGroup(summary), states, notes,
      facts: { files: files.length, lines: files.reduce((sum, file) => sum + file.lines, 0), entries: part?.entries ?? files.reduce((sum, file) => sum + file.entries, 0),
        raises: files.reduce((sum, file) => sum + file.raises, 0), tests, palFiles: covered, codeFiles: coded.length, openItems: open },
      open: role === "none" ? `pal-cli survey ${shell(sourceArg)}` : viewCommand(`${shell(sourceArg)} --part ${role}`),
    };
  }

  #fileNode(summary: SurveySummary, row: SummaryFile, group: string | null): ViewNode {
    const cycle = summary.cycles.find((one) => one.includes(row.file));
    const notes = this.notesOf(row.file);
    const open = this.openIn(row.file);
    const coded = row.definitions > 0 && !row.bootstrap;
    const states = [...(coded && !row.pal ? ["no PAL file"] : []), ...(cycle ? [`in a cycle of ${cycle.length} files`] : []),
      ...(summary.tested && coded && !row.tests ? ["no test reaches it"] : []), ...this.#codeStates(open, notes)];
    return {
      id: fileId(row.file), kind: "file", label: row.file, words: null, place: null, group, states, notes,
      facts: { lines: row.lines, definitions: row.definitions, raises: row.raises, entries: row.entries, tests: row.tests, usedBy: row.used_by.length, uses: row.uses.length,
        calledFrom: row.called_from, callsInto: row.calls_into, openItems: open },
      open: viewCommand(shell(row.file)),
    };
  }

  #sourceNode(summary: SurveySummary): ViewNode {
    const coded = summary.files.filter((file) => file.definitions > 0 && !file.bootstrap);
    const maps = summary.files.filter((file) => file.pal && !file.bootstrap).length;
    return {
      id: `source:${summary.alias}`, kind: "source", label: `${summary.path === "." ? "./" : `${summary.path}/`} · ${(summary.languages ?? [summary.language]).join(", ")}${summary.frameworks.length ? ` · ${summary.frameworks.join(", ")}` : ""}`,
      words: null, place: null, group: sourceGroup(summary), states: [], notes: [],
      facts: { files: summary.totals.files, symbols: summary.totals.symbols, palMaps: maps, codeFiles: coded.length, entries: summary.entries },
      open: viewCommand(shell(summary.path === "." ? `@${summary.alias}` : summary.path)),
    };
  }

  /** A folder's group, with the command of its own level when it is below its source's folder. */
  #folderGroup(summary: SurveySummary, dir: string): ViewGroup {
    const own = dir !== "." && dir !== summary.path;
    return { id: folderGroup(dir), kind: "folder", label: `${dir}/`, parent: sourceGroup(summary), ...(own ? { open: viewCommand(shell(dir)) } : {}) };
  }

  /** The source groups, one per summary. */
  #sourceGroups(summaries: readonly SurveySummary[]): ViewGroup[] {
    return summaries.map((summary) => ({ id: sourceGroup(summary), kind: "source", label: summary.path === "." ? "./" : `${summary.path}/`, parent: null }));
  }

  /** Summed file-to-file uses between the parts of a source: `[from part, to part, count]`. */
  #partUses(summary: SurveySummary, keep: (from: string, to: string) => boolean = () => true): Map<string, number> {
    const counts = new Map<string, number>();
    for (const row of summary.files) for (const used of row.uses) {
      if (!keep(row.file, used)) continue;
      const key = `${this.#partOf(summary, row.file)}\0${this.#partOf(summary, used)}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  workspace(summaries: readonly SurveySummary[], target: string | null): View {
    const nodes: ViewNode[] = [];
    const edges: ViewEdge[] = [];
    const next: NextStep[] = [];
    for (const summary of summaries) {
      nodes.push(this.#sourceNode(summary));
      const roles: PartName[] = [...PART_ORDER.filter((role) => summary.parts.some((part) => part.role === role)),
        ...(summary.files.some((file) => !summary.roles[file.file]) ? ["none" as const] : [])];
      for (const role of roles) nodes.push(this.#partNode(summary, role));
      for (const [key, count] of this.#partUses(summary)) {
        const [from, to] = key.split("\0") as [PartName, PartName];
        edges.push({ from: partId(summary, from), to: partId(summary, to), kind: "uses", states: [], reason: null, count, place: null });
      }
      for (const role of roles) if (role !== "none") next.push({ label: "Open", what: "a part", command: viewCommand(`${shell(summary.path === "." ? "." : summary.path)} --part ${role}`) });
    }
    const files = summaries.flatMap((summary) => summary.files);
    const inFiles = files.reduce((sum, file) => sum + this.openIn(file.file), 0);
    const notes = files.flatMap((file) => this.notesOf(file.file));
    // The parts in survey's order, top to bottom: control, core, shared, periphery, then the files in no part.
    const placed = new Set<string>();
    const has = (id: string) => nodes.some((node) => node.id === id);
    const picture: Picture = { centre: null, columns: [pictureColumn("centre", "the parts, in survey's order", [...PART_ORDER, "none" as const].flatMap((role) => summaries.map((summary) => partId(summary, role))), has, placed)]
      .filter((one) => one.nodes.length) };
    const view = this.#view("workspace", target, target === null ? null : shell(target), QUESTION.workspace, [PARTS_WORDS, ...openItemSentences(this.#review, inFiles), notesSentence(notes)],
      this.#sourceGroups(summaries), nodes, edges, [USE_LIMIT], next, picture);
    return this.#cut(view, (node) => node.kind !== "source", null);
  }

  part(summaries: readonly SurveySummary[], role: Role, target: string | null): View {
    const sentences: string[] = [];
    const nodes: ViewNode[] = [];
    const edges: ViewEdge[] = [];
    const groups: ViewGroup[] = this.#sourceGroups(summaries);
    const next: NextStep[] = [];
    for (const summary of summaries) {
      const part = summary.parts.find((one) => one.role === role)!;
      const own = new Set(part.files);
      // Survey's rank: the folders by their best-ranked file, the files by rank inside each, as the part screen orders them.
      const rank = new Map(part.files.map((file, index) => [file, index]));
      const ranked = summary.files.filter((file) => own.has(file.file)).sort((a, b) => rank.get(a.file)! - rank.get(b.file)!);
      const folders = [...new Set(ranked.map((row) => folderOf(row.file)))];
      const rows = folders.flatMap((dir) => ranked.filter((row) => folderOf(row.file) === dir));
      const centre = this.#partNode(summary, role);
      nodes.push(centre);
      for (const dir of folders) groups.push(this.#folderGroup(summary, dir));
      for (const row of rows) nodes.push(this.#fileNode(summary, row, folderGroup(folderOf(row.file))));
      for (const row of rows) for (const used of row.uses) if (own.has(used)) edges.push(useEdge(row.file, used));
      // One summed edge each way between this part and each other part.
      const across = this.#partUses(summary, (from, to) => own.has(from) !== own.has(to));
      for (const [key, count] of across) {
        const [from, to] = key.split("\0") as [PartName, PartName];
        edges.push({ from: partId(summary, from), to: partId(summary, to), kind: "uses", states: [], reason: null, count, place: null });
      }
      const others = new Set([...across.keys()].flatMap((key) => key.split("\0")));
      for (const other of [...PART_ORDER, "none" as const]) if (other !== role && others.has(other)) nodes.push(this.#partNode(summary, other));
      const first = rows[0];
      if (first) next.push({ label: "Open", what: `a file, ${first.file} for example`, command: viewCommand(shell(first.file)) });
      // Its cycles, said once, as the part screen says them: their shared reach, why, and each shortest loop.
      summary.cycles.forEach((cycle, index) => {
        if (!own.has(cycle[0]!)) return;
        const at = summary.cycleReach[index]!;
        sentences.push(...cycleLines({ size: cycle.length, reach: at.reach, reachedBy: at.reached_by, loop: summary.loops[index] ?? [] }, cycle.length === part.files.length,
          RANK_BY[role], (file) => file).map((line) => (line.startsWith(" ") ? line : `${line[0]!.toUpperCase()}${line.slice(1)}`)));
      });
      // A folder below the source's own (the source's path opens every part).
      const folder = [...new Set(rows.map((row) => folderOf(row.file)))].sort().find((dir) => dir !== summary.path && dir !== ".");
      if (folder) next.push({ label: "Open", what: `a folder, ${folder}/ for example`, command: viewCommand(shell(folder)) });
      next.push({ label: "List", what: "the part as survey ranks it", command: `pal-cli survey ${shell(summary.path === "." ? "." : summary.path)} --part ${role}` });
    }
    next.push({ label: "Open", what: "back to every part", command: viewCommand(null) });
    const centres = summaries.map((summary) => partId(summary, role));
    const picture = groupPicture(nodes, edges, groups, centres, { left: "parts that use it", right: "parts it uses" });
    const view = this.#view("part", target === null ? `--part ${role}` : `${target} --part ${role}`, target === null ? `--part ${role}` : `${shell(target)} --part ${role}`, QUESTION.part,
      [PARTS_WORDS, `The files go by survey's rank: ${PART_RANK[role]}, inside folders that follow their best file.`, ...sentences],
      groups, nodes, edges, [USE_LIMIT], next, picture);
    const largest = [...new Set(nodes.filter((node) => node.kind === "file").map((node) => folderOf(node.label)))]
      .map((dir) => ({ dir, files: nodes.filter((node) => node.kind === "file" && folderOf(node.label) === dir).length }))
      .sort((a, b) => b.files - a.files || byText(a.dir, b.dir))[0];
    return this.#cut(view, () => true, largest ? viewCommand(`${shell(largest.dir)} --format mermaid`) : null);
  }

  folder(summaries: readonly SurveySummary[], dir: string): View {
    const nodes: ViewNode[] = [];
    const edges: ViewEdge[] = [];
    const groups: ViewGroup[] = this.#sourceGroups(summaries);
    const next: NextStep[] = [];
    const inside = (path: string) => path.startsWith(`${dir}/`);
    const centreId = `folder:${dir}`;
    let lines = 0, raises = 0, entries = 0, coded = 0, covered = 0, open = 0;
    const notes: ViewNote[] = [];
    for (const summary of summaries) {
      const rows = summary.files.filter((file) => inside(file.file)).sort((a, b) => byText(a.file, b.file));
      for (const sub of [...new Set(rows.map((row) => folderOf(row.file)))].sort()) groups.push(this.#folderGroup(summary, sub));
      for (const row of rows) {
        const node = this.#fileNode(summary, row, folderGroup(folderOf(row.file)));
        nodes.push(node);
        lines += row.lines; raises += row.raises; entries += row.entries; open += node.facts.openItems!;
        if (row.definitions > 0 && !row.bootstrap) { coded += 1; if (row.pal) covered += 1; }
        notes.push(...node.notes);
      }
      for (const row of rows) for (const used of row.uses) if (inside(used)) edges.push(useEdge(row.file, used));
      // Uses across the folder's edge, summed per part of the file outside it.
      const across = new Map<string, number>();
      for (const row of summary.files) for (const used of row.uses) {
        if (inside(row.file) === inside(used)) continue;
        const key = inside(row.file) ? `${centreId}\0${partId(summary, this.#partOf(summary, used))}` : `${partId(summary, this.#partOf(summary, row.file))}\0${centreId}`;
        across.set(key, (across.get(key) ?? 0) + 1);
      }
      for (const [key, count] of across) {
        const [from, to] = key.split("\0") as [string, string];
        edges.push({ from, to, kind: "uses", states: [], reason: null, count, place: null });
      }
      const parts = new Set([...across.keys()].flatMap((key) => key.split("\0")).filter((id) => id !== centreId));
      for (const role of [...PART_ORDER, "none" as const]) if (parts.has(partId(summary, role))) nodes.push(this.#partNode(summary, role));
    }
    const states = [...(coded && !covered ? ["no PAL file"] : []), ...this.#codeStates(open, notes)];
    nodes.unshift({ id: centreId, kind: "folder", label: `${dir}/`, words: null, place: null, group: null, states, notes: [],
      facts: { files: nodes.filter((node) => node.kind === "file").length, lines, entries, raises, palFiles: covered, codeFiles: coded, openItems: open }, open: viewCommand(shell(dir)) });
    const files = nodes.filter((node) => node.kind === "file");
    if (files[0]) next.push({ label: "Open", what: `a file, ${files[0].label} for example`, command: files[0].open });
    const parent = posix.dirname(dir);
    if (parent !== "." && !summaries.some((summary) => summary.path === parent)) next.push({ label: "Open", what: "the folder above", command: viewCommand(shell(parent)) });
    next.push({ label: "Open", what: "back to every part", command: viewCommand(null) });
    const picture = groupPicture(nodes, edges, groups, [centreId], { left: "parts whose files use it", right: "parts its files use" });
    const view = this.#view("folder", dir, shell(dir), QUESTION.folder, [], groups, nodes, edges, [USE_LIMIT], next, picture);
    const sub = [...new Set(files.map((node) => folderOf(node.label)))].map((one) => ({ one, files: files.filter((node) => folderOf(node.label) === one).length }))
      .sort((a, b) => b.files - a.files || byText(a.one, b.one))[0];
    return this.#cut(view, () => true, sub && sub.one !== dir ? viewCommand(`${shell(sub.one)} --format mermaid`) : files[0] ? viewCommand(`${shell(files[0].label)} --format mermaid`) : null);
  }

  file(summary: SurveySummary, path: string): View {
    const row = summary.files.find((file) => file.file === path);
    const nodes: ViewNode[] = [];
    const edges: ViewEdge[] = [];
    const group = `g:${path}`;
    const groups: ViewGroup[] = [...this.#sourceGroups([summary]), { id: group, kind: "file", label: path, parent: sourceGroup(summary), open: viewCommand(shell(path)) }];
    const centre = row ? this.#fileNode(summary, row, sourceGroup(summary)) : this.#bareFile(summary, path);
    nodes.push(centre);
    const scan = this.#mapping.catalog.get(path)!.scan;
    const kinds = definitionsIn(this.#mapping, path);
    const definitions = scan.symbols.filter((symbol) => kinds.has(symbol.kind)).sort((a, b) => a.range.start.line - b.range.start.line || byText(a.id, b.id));
    const owner = (line: number) => enclosingSymbol(definitions, line, kinds)?.id ?? null;
    const across = new Map<string, number>();
    for (const symbol of definitions) {
      nodes.push(this.#symbolNode(summary, path, symbol, group, owner));
      for (const { callee, sites } of certainCallees(this.#mapping, { file: path, id: symbol.id })) {
        if (callee.file === path) {
          if (callee.id !== symbol.id && definitions.some((one) => one.id === callee.id)) edges.push(callEdge(symbolId(path, symbol.id), symbolId(path, callee.id), sites.length, `${path}:${sites[0]!.line}`));
        } else across.set(`${fileId(path)}\0${fileId(callee.file)}`, (across.get(`${fileId(path)}\0${fileId(callee.file)}`) ?? 0) + 1);
      }
      for (const { caller } of certainCallers(this.#mapping, { file: path, id: symbol.id })) {
        if (caller.file !== path) across.set(`${fileId(caller.file)}\0${fileId(path)}`, (across.get(`${fileId(caller.file)}\0${fileId(path)}`) ?? 0) + 1);
      }
    }
    for (const [key, count] of across) {
      const [from, to] = key.split("\0") as [string, string];
      edges.push({ from, to, kind: "calls", states: [], reason: null, count, place: null });
    }
    const others = [...new Set([...across.keys()].flatMap((key) => key.split("\0")))].filter((id) => id !== fileId(path)).sort();
    for (const id of others) {
      const other = id.slice("file:".length);
      const otherSummary = this.#summaryHolding(summary, other);
      const otherRow = otherSummary?.files.find((file) => file.file === other);
      nodes.push(otherRow ? this.#fileNode(otherSummary!, otherRow, null) : this.#bareFile(summary, other));
    }
    const next: NextStep[] = [];
    const first = definitions[0];
    if (first) next.push({ label: "Open", what: `a definition, ${first.id} for example`, command: viewCommand(shell(`${path}::${first.id}`)) });
    next.push({ label: "See", what: "what governs it", command: `pal-cli context ${shell(path)}` });
    const dir = folderOf(path);
    if (dir !== "." && summary.path !== dir) next.push({ label: "Open", what: "its folder", command: viewCommand(shell(dir)) });
    const role = summary.roles[path];
    if (role) next.push({ label: "Open", what: "its part", command: viewCommand(`${shell(summary.path === "." ? "." : summary.path)} --part ${role}`) });
    const placed = new Set<string>([fileId(path)]);
    const has = (id: string) => nodes.some((node) => node.id === id);
    const picture: Picture = { centre: fileId(path), columns: [
      pictureColumn("left", "files that call it", edges.filter((edge) => edge.to === fileId(path)).map((edge) => edge.from), has, placed),
      { side: "centre" as const, heading: "the file", nodes: [fileId(path)] },
      pictureColumn("right", "files it calls", edges.filter((edge) => edge.from === fileId(path)).map((edge) => edge.to), has, placed),
      pictureColumn("below", "its definitions, by line", definitions.map((symbol) => symbolId(path, symbol.id)), has, placed),
    ].filter((one) => one.nodes.length) };
    const view = this.#view("file", path, shell(path), QUESTION.file, [], groups, nodes, edges, [CALL_LIMIT], next, picture);
    return this.#cut(view, () => true, first ? viewCommand(`${shell(`${path}::${first.id}`)} --format mermaid`) : null);
  }

  symbol(summary: SurveySummary, path: string, symbol: CodeSymbol): View {
    const nodes = new Map<string, ViewNode>();
    const edges: ViewEdge[] = [];
    const groups: ViewGroup[] = this.#sourceGroups([summary]);
    const fileGroup = (file: string) => {
      if (!groups.some((group) => group.id === `g:${file}`)) groups.push({ id: `g:${file}`, kind: "file", label: file, parent: sourceGroup(summary) });
      return `g:${file}`;
    };
    const definitionsOf = (file: string) => (this.#mapping.catalog.get(file)?.scan.symbols ?? []).filter((one) => definitionsIn(this.#mapping, file).has(one.kind));
    const ownerIn = (file: string) => (line: number) => enclosingSymbol(definitionsOf(file), line, definitionsIn(this.#mapping, file))?.id ?? null;
    const add = (file: string, code: CodeSymbol) => {
      const id = symbolId(file, code.id);
      if (!nodes.has(id)) nodes.set(id, this.#symbolNode(summary, file, code, fileGroup(file), ownerIn(file)));
      return id;
    };
    const centre = add(path, symbol);
    const codeOf = (file: string, id: string) => this.#mapping.catalog.get(file)?.scan.symbols.find((one) => one.id === id);
    for (const { caller, sites } of certainCallers(this.#mapping, { file: path, id: symbol.id })) {
      const code = codeOf(caller.file, caller.id);
      if (code) edges.push(callEdge(add(caller.file, code), centre, sites.length, `${caller.file}:${sites[0]!.line}`));
    }
    for (const { callee, sites } of certainCallees(this.#mapping, { file: path, id: symbol.id })) {
      const code = codeOf(callee.file, callee.id);
      if (code) edges.push(callEdge(centre, add(callee.file, code), sites.length, `${path}:${sites[0]!.line}`));
    }
    // What names it as a type, by the definition the use sits in (or its file's top level).
    const typed = new Map<string, { count: number; place: string }>();
    for (const use of typedUses(this.#mapping, { file: path, id: symbol.id })) {
      if (this.#mapping.catalog.get(use.file)?.test) continue;
      const code = use.in ? codeOf(use.file, use.in) : undefined;
      const from = code ? add(use.file, code) : this.#topLevel(nodes, use.file, fileGroup(use.file));
      if (from === centre) continue;
      const known = typed.get(from);
      typed.set(from, { count: (known?.count ?? 0) + 1, place: known?.place ?? `${use.file}:${use.line}` });
    }
    for (const [from, { count, place }] of typed) edges.push({ from, to: centre, kind: "typed", states: [], reason: null, count, place });
    const list = [...nodes.values()];
    const next: NextStep[] = [];
    const caller = edges.find((edge) => edge.to === centre && edge.kind === "calls");
    const callerNode = caller ? nodes.get(caller.from) : undefined;
    if (callerNode) next.push({ label: "Open", what: `a caller, ${callerNode.label} for example`, command: callerNode.open });
    next.push({ label: "See", what: "every caller line by line, name-only matches too", command: `pal-cli refs ${shell(`${path}::${symbol.id}`)} --up` });
    next.push({ label: "Open", what: "its file", command: viewCommand(shell(path)) });
    const placed = new Set<string>([centre]);
    const has = (id: string) => nodes.has(id);
    const picture: Picture = { centre, columns: [
      pictureColumn("left", "its callers", edges.filter((edge) => edge.kind === "calls" && edge.to === centre).map((edge) => edge.from), has, placed),
      pictureColumn("left", "what names it as a type", edges.filter((edge) => edge.kind === "typed").map((edge) => edge.from), has, placed),
      { side: "centre" as const, heading: "the definition", nodes: [centre] },
      pictureColumn("right", "what it calls", edges.filter((edge) => edge.kind === "calls" && edge.from === centre).map((edge) => edge.to), has, placed),
    ].filter((one) => one.nodes.length) };
    const view = this.#view("symbol", `${path}::${symbol.id}`, shell(`${path}::${symbol.id}`), QUESTION.symbol, [], groups, list, edges, [CALL_LIMIT], next, picture);
    return this.#cut(view, () => true, `pal-cli refs ${shell(`${path}::${symbol.id}`)} --up`);
  }

  /** A file's top-level code as a node, for a use outside every definition. */
  #topLevel(nodes: Map<string, ViewNode>, file: string, group: string): string {
    const id = `symbol:${file}::(top level)`;
    if (!nodes.has(id)) {
      nodes.set(id, { id, kind: "symbol", label: `${file} (top level)`, words: null, place: `${file}:1`, group, states: [], notes: [], facts: {},
        open: viewCommand(shell(file)) });
    }
    return id;
  }

  #symbolNode(summary: SurveySummary, file: string, code: CodeSymbol, group: string, owner: (line: number) => string | null): ViewNode {
    const ref = { file, id: code.id };
    const callers = [...certainCallers(this.#mapping, ref)].length;
    const callees = [...certainCallees(this.#mapping, ref)].length;
    const end = code.range.end.line;
    // A note or an item belongs to the innermost definition around it.
    const notes = this.notesOf(file).filter((note) => owner(Number(note.place.slice(note.place.lastIndexOf(":") + 1))) === code.id);
    const open = (this.#open.get(file) ?? []).filter(({ line }) => line >= code.range.start.line && line <= end && owner(line) === code.id).length;
    const tests = CALLABLE.has(code.kind) ? testsReaching(this.#mapping, [ref]).files.length : null;
    const states = [...(summary.tested && tests === 0 ? ["no test reaches it"] : []), ...this.#codeStates(open, notes)];
    return {
      id: symbolId(file, code.id), kind: "symbol", label: code.id, words: null, place: `${file}:${code.range.start.line}`, group, states, notes,
      facts: { callers, callees, ...(tests !== null ? { tests } : {}), openItems: open },
      open: viewCommand(shell(`${file}::${code.id}`)),
    };
  }

  /** A product file survey's summary does not hold (an empty file, another source's): its own counts. */
  #bareFile(summary: SurveySummary, path: string): ViewNode {
    const notes = this.notesOf(path);
    const open = this.openIn(path);
    return { id: fileId(path), kind: "file", label: path, words: null, place: null, group: null, states: this.#codeStates(open, notes), notes,
      facts: { openItems: open }, open: viewCommand(shell(path)) };
  }

  #summaryHolding(summary: SurveySummary, path: string): SurveySummary | null {
    if (summary.files.some((file) => file.file === path)) return summary;
    const alias = this.#mapping.catalog.get(path)?.source;
    return alias ? surveySummary(this.#mapping, alias) : null;
  }

  /** `args`: what follows `--view codebase` in the command that prints the view. */
  #view(level: View["level"], target: string | null, args: string | null, question: string, summary: string[], groups: ViewGroup[], nodes: ViewNode[], edges: ViewEdge[], limits: string[], next: NextStep[], picture: Picture): View {
    const command = viewCommand(args);
    return {
      schema: VIEW_SCHEMA, name: "codebase", title: `codebase: ${target ?? "the whole workspace"}`, target, level, question, command,
      summary: summary.filter(Boolean), legend: LEGEND, groups, nodes, edges: [...edges].sort(edgeOrder), limits, omitted: [], next, picture, around: AROUND,
    };
  }

  /** The diagram's cut, recorded with the command that shows the rest. */
  #cut(view: View, drawn: (node: ViewNode) => boolean, narrower: string | null): View {
    const cut = diagramCut(view, drawn);
    const omitted: View["omitted"] = [];
    const kind = view.level === "workspace" ? "parts" : view.level === "file" || view.level === "symbol" ? "nodes" : "files";
    if (cut.cutNodes && narrower) omitted.push({ format: "mermaid", shown: cut.nodes.length, of: cut.nodes.length + cut.cutNodes, what: kind, by: "uses", command: narrower });
    if (cut.cutEdges && narrower) omitted.push({ format: "mermaid", shown: cut.edges.length, of: cut.edges.length + cut.cutEdges, what: "links", by: "count", command: narrower });
    return { ...view, omitted };
  }
}

const LEGEND: View["legend"] = [
  { state: "N open items", colour: "red", meaning: "the review report has open items in its code" },
  { state: "N security notes", colour: "yellow", meaning: "a note filed in category security or vulnerability is pinned in its code" },
  { state: "no PAL file", colour: "dim", meaning: "no PAL file covers its code yet" },
];

/** Any other node's picture: what uses or calls it on the left, what it uses or calls on the right. */
const AROUND: Around = { left: { heading: "what uses or calls it", end: "to" }, right: { heading: "what it uses or calls", end: "from" } };

/**
 * A part's or a folder's picture: the group in the centre, the parts linked to it on either side (one that is both
 * stands on the left), and below it one column per folder of its files, in path order.
 */
function groupPicture(nodes: readonly ViewNode[], edges: readonly ViewEdge[], groups: readonly ViewGroup[], centres: readonly string[], headings: { left: string; right: string }): Picture {
  const placed = new Set<string>(centres);
  const has = (id: string) => nodes.some((node) => node.id === id);
  const inner = (id: string) => id.startsWith("file:");
  const users = edges.filter((edge) => centres.includes(edge.to) && !inner(edge.from)).map((edge) => edge.from);
  const both = users.some((id) => !centres.includes(id) && edges.some((edge) => centres.includes(edge.from) && edge.to === id));
  const columns = [
    pictureColumn("left", `${headings.left}${both ? ", or both ways" : ""}`, users, has, placed),
    { side: "centre" as const, heading: centres.length === 1 ? "this one" : "these", nodes: [...centres] },
    pictureColumn("right", headings.right, edges.filter((edge) => centres.includes(edge.from) && !inner(edge.to)).map((edge) => edge.to), has, placed),
    ...groups.filter((group) => group.kind === "folder").map((group) => ({ ...pictureColumn("below", group.label, nodes.filter((node) => node.kind === "file" && node.group === group.id).map((node) => node.id), has, placed), group: group.id })),
  ];
  return { centre: centres[0] ?? null, columns: columns.filter((one) => one.nodes.length) };
}


const sourceGroup = (summary: SurveySummary) => `g:${summary.alias}`;
const folderGroup = (dir: string) => `g:${dir}/`;
const partId = (summary: SurveySummary, role: PartName) => `part:${summary.alias}/${role}`;
const fileId = (path: string) => `file:${path}`;
const symbolId = (path: string, id: string) => `symbol:${path}::${id}`;
const folderOf = (path: string) => posix.dirname(path);
const useEdge = (from: string, to: string): ViewEdge => ({ from: fileId(from), to: fileId(to), kind: "uses", states: [], reason: null, count: 1, place: null });
const callEdge = (from: string, to: string, count: number, place: string): ViewEdge => ({ from, to, kind: "calls", states: [], reason: null, count, place });

/** The pinned notes of these files, by kind: doubts, then those filed in category security and vulnerability. */
function notesSentence(notes: readonly ViewNote[]): string {
  const security = notes.filter((note) => viewCategories(note).includes("security")).length;
  const vulnerability = notes.filter((note) => viewCategories(note).includes("vulnerability")).length;
  const doubts = notes.filter((note) => note.category === null).length;
  return `Pinned in these files: ${plural(notes.length, "note")}: ${plural(doubts, "doubt")}, ${security} in category security, ${vulnerability} in category vulnerability.`;
}
