/**
 * The coverage view: where the map ends. By survey's parts and by folder, from survey's own facts (the summary a
 * whole-source survey keeps): code files with and without a PAL file, raises an intent governs and not, entries with
 * an intent in reach and not, intents marked there with and without a proof case. Counts add up to bare survey's.
 */
import { hasTemplates, templateFacts } from "../engine/templates.js";
import { httpOf } from "../engine/entry-points.js";
import { posix } from "node:path";
import type { SymbolRef } from "../engine/declarations.js";
import { impactSpans, reliedOn } from "../engine/dependency-impact.js";
import type { Mapping } from "../engine/mapping.js";
import { PART_ORDER, surveySummary, type SummaryFile, type SurveySummary } from "../engine/survey.js";
import { shell } from "./facts.js";
import { workspaceEntries } from "./flow.js";
import { type Around, type NextStep, type Picture, pictureColumn, plural, type View, type ViewGroup, type ViewNode, VIEW_SCHEMA } from "./model.js";

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** How many folders, by raises no intent governs, are named as a rank. */
const RANKED = 5;

interface Counts { files: number; palFiles: number; coded: number; raises: number; governed: number; noPalRaises: number; entries: number; inReach: number; intents: number; proven: number }
const zero = (): Counts => ({ files: 0, palFiles: 0, coded: 0, raises: 0, governed: 0, noPalRaises: 0, entries: 0, inReach: 0, intents: 0, proven: 0 });

export function coverageView(mapping: Mapping, target: string | null): View | { problem: string } {
  const path = target === null || target === "." ? null : target.replace(/\/+$/, "");
  const inScope = (file: string) => path === null || file === path || file.startsWith(`${path}/`);
  const sources = [...mapping.workspace.config?.sources ?? []].sort((a, b) => byText(a.alias, b.alias));
  const summaries = sources.map((source) => surveySummary(mapping, source.alias)).filter((one): one is SurveySummary => !!one);
  const rows = summaries.flatMap((summary) => summary.files.filter((file) => inScope(file.file)).map((file) => ({ summary, file })));
  if (!rows.length) return { problem: `no product file of a source is at or under ${path}.\n  See (where the map ends for the whole workspace): pal-cli survey --view coverage` };

  // Each entry: an intent in reach when one is marked in its handler or a guard, or in code its handler calls within
  // 3 calls (context's RELIES ON walk).
  const marked = new Map<string, { start: number; end: number }[]>();
  for (const intent of mapping.intents.intents) for (const span of impactSpans(intent.spans)) marked.set(span.file, [...marked.get(span.file) ?? [], span]);
  const markedIn = (ref: SymbolRef) => {
    const code = mapping.catalog.get(ref.file)?.scan.symbols.find((one) => one.id === ref.id);
    return !!code && (marked.get(ref.file) ?? []).some((span) => span.start <= code.range.end.line && code.range.start.line <= span.end);
  };
  const reach = new Map<string, boolean>();
  const inReach = (ref: SymbolRef) => {
    const key = `${ref.file}#${ref.id}`;
    if (!reach.has(key)) reach.set(key, markedIn(ref) || reliedOn(mapping, ref).length > 0);
    return reach.get(key)!;
  };
  const entries = workspaceEntries(mapping).filter((entry) => inScope(entry.file));
  const entryRows = entries.map((entry) => ({ file: entry.file, reached: (entry.handler ? inReach(entry.handler) : false) || entry.guards.some(markedIn) }));

  // Each intent counts in each folder and part it is marked in; one marked nowhere (served by others) in none.
  const intentFiles = mapping.intents.intents.map((intent) => ({ files: [...new Set(intent.points.map((point) => point.file))].filter(inScope), proven: intent.cases.length > 0 || !!intent.intent.prove }));
  const partOf = (summary: SurveySummary, file: string) => summary.roles[file] ?? "none";
  const groupsOf = (summary: SurveySummary, file: string) => [`part:${summary.alias}/${partOf(summary, file)}`, `folder:${posix.dirname(file)}`];
  const counts = new Map<string, Counts>();
  const at = (id: string) => counts.get(id) ?? counts.set(id, zero()).get(id)!;
  const all = zero();
  const fileGroups = new Map<string, string[]>();
  const tally = (ids: readonly string[], add: (one: Counts) => void) => { for (const id of ids) add(at(id)); add(all); };
  for (const { summary, file } of rows) {
    const ids = groupsOf(summary, file.file);
    fileGroups.set(file.file, ids);
    const coded = file.definitions > 0 && !file.bootstrap;
    tally(ids, (one) => {
      one.files += 1;
      if (file.pal && !file.bootstrap) one.palFiles += 1;
      if (coded) one.coded += 1;
      if (!file.bootstrap) { one.raises += file.raises; one.governed += governedOf(file); }
      if (!file.pal && coded) one.noPalRaises += file.raises - governedOf(file);
    });
  }
  for (const row of entryRows) tally(fileGroups.get(row.file) ?? [], (one) => { one.entries += 1; if (row.reached) one.inReach += 1; });
  for (const intent of intentFiles) {
    const ids = [...new Set(intent.files.flatMap((file) => fileGroups.get(file) ?? []))];
    for (const id of ids) { at(id).intents += 1; if (intent.proven) at(id).proven += 1; }
    if (intent.files.length) { all.intents += 1; if (intent.proven) all.proven += 1; }
  }

  const nodes: ViewNode[] = [];
  const groups: ViewGroup[] = summaries.map((summary) => ({ id: `g:${summary.alias}`, kind: "source" as const, label: summary.path === "." ? "./" : `${summary.path}/`, parent: null }));
  const factsOf = (one: Counts) => ({ files: one.files, palFiles: one.palFiles, codeFiles: one.coded, raises: one.raises, governed: one.governed, raisesInFilesWithNoPal: one.noPalRaises,
    entries: one.entries, inReach: one.inReach, intents: one.intents, proven: one.proven });
  for (const summary of summaries) {
    for (const role of [...PART_ORDER, "none" as const]) {
      const id = `part:${summary.alias}/${role}`;
      const one = counts.get(id);
      if (!one) continue;
      nodes.push({ id, kind: "part", label: role, words: null, place: null, group: `g:${summary.alias}`, states: one.coded && !one.palFiles ? ["no PAL file"] : [], notes: [], facts: factsOf(one),
        open: role === "none" ? `pal-cli survey ${shell(summary.path === "." ? "." : summary.path)}` : `pal-cli survey --view codebase ${shell(summary.path === "." ? "." : summary.path)} --part ${role}` });
    }
  }
  const folders = [...counts.keys()].filter((id) => id.startsWith("folder:")).map((id) => ({ id, dir: id.slice("folder:".length), one: counts.get(id)! }))
    .sort((a, b) => (b.one.raises - b.one.governed) - (a.one.raises - a.one.governed) || byText(a.dir, b.dir));
  const ranked = folders.filter(({ one }) => one.raises - one.governed > 0).slice(0, RANKED).map(({ id }) => id);
  const sourceOf = (dir: string) => summaries.find((summary) => summary.path === "." || dir === summary.path || dir.startsWith(`${summary.path}/`)) ?? summaries[0]!;
  for (const { id, dir, one } of folders) {
    const rank = ranked.indexOf(id);
    nodes.push({ id, kind: "folder", label: `${dir}/`, words: null, place: null, group: `g:${sourceOf(dir).alias}`,
      states: [...(one.coded && !one.palFiles ? ["no PAL file"] : []), ...(rank >= 0 ? [`rank ${rank + 1} of ${ranked.length} by refusals no intent governs`] : [])], notes: [], facts: factsOf(one),
      open: `pal-cli survey ${shell(dir)} --section refusals` });
  }
  const unmarked = mapping.intents.intents.filter((intent) => !intent.points.length).length;
  const scope = path ? ` under ${path}` : "";
  const summary = [
    "(PAL: files with a PAL file of all code files; GOVERNED: refusals an intent governs of all refusals; IN REACH: entries with an intent in reach of all entries; PROVEN: intents with a proof case of those marked there)",
    `PAL maps ${all.palFiles} of ${plural(all.files, "code file")}${scope}; ${all.noPalRaises} of ${plural(all.raises, "refusal")} sit in files with no PAL file, with no intent governing them.`,
    // The templates a template engine reads are read too: in the totals of files read, not in the rows (no PAL file covers one).
    ...(() => {
      if (!hasTemplates(mapping)) return [];
      const read = templateFacts(mapping).templates.filter((one) => inScope(one.path));
      const engines = [...new Set(read.map((one) => one.engine))];
      return read.length ? [`Files read${scope}: ${plural(all.files, "code file")} and ${plural(read.length, "template")} (tpl-engine ${engines.join(", ")}); a template holds no PAL file or refusal, so the rows count code files: pal-cli survey --section templates`] : [];
    })(),
    `${all.governed} of ${plural(all.raises, "refusal")} have an intent governing them (its marker, a marked caller, or a marked ${httpOf(mapping, null).length ? "route" : "entry"} that runs it first).`,
    `${all.inReach} of ${plural(all.entries, "entry", "entries")} have an intent in reach: marked in the handler or a guard, or in code the handler calls within 3 calls.`,
    `${all.intents} intents are marked here, ${all.intents - all.proven} with no proof case${path ? "" : `; ${unmarked} served by others are marked nowhere and counted in no row`}.`,
  ];
  // One line each; the longer words are in the views topic (More, under LIMITS).
  const limits = [
    "A refusal is governed when an intent covers it; a returned error response is not counted.",
    "An intent counts in each part and folder it is marked in: the intents rows need not add up.",
  ];
  const top = folders.find(({ id }) => ranked.includes(id));
  const next: NextStep[] = [
    ...(top ? [{ label: "See" as const, what: `the files of one folder, most refusals first, ${top.dir}/ for example`, command: `pal-cli survey ${shell(top.dir)} --section refusals` }] : []),
    { label: "List", what: "every code file with no PAL file, most refusals first", command: "pal-cli survey --section modules" },
  ];
  const placed = new Set<string>();
  const has = (id: string) => nodes.some((node) => node.id === id);
  const picture: Picture = { centre: null, columns: [
    pictureColumn("left", "the parts, in survey's order", nodes.filter((node) => node.kind === "part").map((node) => node.id), has, placed),
    pictureColumn("right", "the folders, most refusals no intent governs first", folders.map(({ id }) => id), has, placed),
  ].filter((one) => one.nodes.length) };
  const view: View = {
    schema: VIEW_SCHEMA, name: "coverage", title: `coverage: ${path ?? "the whole workspace"}`, target: path, level: "coverage",
    question: "coverage: where the map ends, by part and by folder", command: `pal-cli survey --view coverage${path ? ` ${shell(path)}` : ""}`,
    summary, legend: LEGEND, groups, nodes, edges: [], limits,
    omitted: [{ format: "mermaid", shown: 0, of: nodes.length, what: "parts and folders (counts, which a table shows)", by: "no diagram for this view", command: `pal-cli survey --view coverage${path ? ` ${shell(path)}` : ""}` }],
    next, picture, around: AROUND,
  };
  return view;
}

/** The raises of a file an intent governs, as survey counts them. */
const governedOf = (file: SummaryFile) => file.governed ?? 0;

const LEGEND: View["legend"] = [
  { state: "no PAL file", colour: "dim", meaning: "none of its code files has a PAL file yet" },
  { state: "rank N of N by refusals no intent governs", colour: "yellow", meaning: "among the folders with the most refusals no intent governs (a rank, not a judgement)" },
];

const AROUND: Around = { left: { heading: "what holds it", end: "to" }, right: { heading: "what it holds", end: "from" } };
