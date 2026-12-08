/** Prepare the saved marker-derived PAL used by capture. */
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { LoadOptions } from "../plugins/lang.js";
import { draftPal, type DraftedFile, type SkipReason } from "../engine/draft.js";
import { buildMapping } from "../engine/mapping.js";
import { lastLine } from "../engine/intents.js";
import { missedRefusalLine, missedRefusals } from "../engine/marker-misses.js";
import { WorkingScans } from "../engine/scans.js";
import { loadWorkspace } from "../engine/workspace.js";
import { type Code, type Diagnostic, fileDiagnostic } from "../model/codes.js";
import { exitCodeOf, type ExitCode } from "./output.js";
import { useSourcePaths } from "./render.js";

export interface DraftReport {
  noteCount?: number;
  files: { pal: string; created: boolean; pal_diff: string }[];
  skipped: { slug: string; marker: { file: string; line: number }; reason: SkipReason; detail: string }[];
  errors: Diagnostic[];
  /** Paths that do not exist or are outside the root. */
  problems: string[];
  /** Rules whose proof tags sit in test files outside the captured scope: the test file to add, by slug. */
  taggedElsewhere?: Record<string, string>;
  /** Proof tags (file:line) on tests whose title is built at run time. */
  dynamicTitles?: string[];
  /** Rules written @source or @workspace whose markers all sit in one file or folder, with the owner that fits. */
  narrowerOwners?: string[];
  /** Markers just above a refusal they do not govern, one line each with the fix. */
  missedRefusals?: string[];
  /** What the marker of each rule this capture writes covers, one line each. */
  spans?: string[];
  /** Rules of the captured files' PAL that no marker names any more, one line each with the fix. */
  markerless?: string[];
  /** New rules written into a PAL file whose other rules name their reasons (`^^`): a fact, never a proposed link. */
  reasonsBeside?: string[];
  exitCode: ExitCode;
}

export async function prepareDraft(paths: readonly string[], options: { root: string; cwd: string } & LoadOptions): Promise<{
  root: string; scope: string[]; files: DraftedFile[]; report: DraftReport; computed: boolean;
  /** A test runner is configured for some source: the next step after apply runs the proof tests. */
  runner?: boolean;
}> {
  const report: DraftReport = { files: [], skipped: [], errors: [], problems: [], exitCode: 0 };
  const selected: string[] = [];
  const root = existsSync(options.root) ? realpathSync(options.root) : options.root;
  for (const path of paths) {
    const absolute = resolve(options.cwd, path);
    if (!existsSync(absolute)) {
      report.problems.push(`${path}: no such file or directory`);
      continue;
    }
    const inRoot = relative(root, realpathSync(absolute));
    if (inRoot.startsWith("..") || isAbsolute(inRoot)) report.problems.push(`${path}: outside the repository root \`${options.root}\``);
    else selected.push(inRoot === "" ? "." : inRoot.split(sep).join("/"));
  }
  if (report.problems.length) return { root, scope: selected, files: [], computed: false, report: { ...report, exitCode: 2 } };

  const workspace = await loadWorkspace(options.root, options);
  useSourcePaths(workspace.config?.sources ?? [], options.root);
  const configuration = workspace.diagnostics.filter((item) => /^E0\d\d$/.test(item.code));
  if (workspace.config === null || configuration.length) return { root, scope: selected, files: [], computed: false, report: { ...report, errors: configuration, exitCode: 2 } };

  const scans = new WorkingScans(options.root);
  const mapping = buildMapping(workspace, scans);
  scans.save(mapping.catalog.keys());
  const result = draftPal(mapping, selected);
  if (result.noteCount) report.noteCount = result.noteCount;
  // The marker problems of the captured files (a region closed in another block): what status reports next,
  // said before the apply, since the PAL drafted from such a marker governs less than it says.
  const inScope = (path: string) => selected.some((one) => one === "." || path === one || path.startsWith(`${one}/`));
  const markerProblems = [...mapping.catalog.values()].filter((file) => inScope(file.path)).flatMap((file) =>
    file.scan.problems.filter(({ code }) => /^E60\d$/.test(code)).map((found) => fileDiagnostic(found.code as Code, file.path, found.line, found.col, found.message)));
  report.errors = [...result.diagnostics, ...markerProblems.filter((one) => !result.diagnostics.some((other) => other.file === one.file && other.line === one.line && other.code === one.code))];
  report.skipped = result.skipped.map(({ slug, marker, reason, detail }) => ({ slug, marker, reason, detail }));
  report.files = result.files.map(({ pal, created, pal_diff }) => ({ pal, created, pal_diff }));
  // A rule captured from code whose proof tags sit in a test the scope left out: name that test, not "no proof case".
  const tagged: Record<string, string> = {};
  for (const file of mapping.catalog.values()) {
    if (!file.test || inScope(file.path)) continue;
    for (const marker of file.scan.markers) if (marker.kind === "proof") for (const entry of marker.cases) tagged[entry.slug] ??= file.path;
  }
  if (Object.keys(tagged).length) report.taggedElsewhere = tagged;
  // Proof tags on tests whose title is built at run time: no runner selects them, so say it before the cases become
  // wording the human agrees.
  const dynamic = [...mapping.catalog.values()].filter((file) => file.test && inScope(file.path)).flatMap((file) =>
    file.scan.markers.filter((marker) => marker.kind === "proof" && marker.test !== null && file.scan.testUnits.some((unit) => unit.id === marker.test && unit.dynamicTitle))
      .map((marker) => `${file.path}:${marker.line}`));
  if (dynamic.length) report.dynamicTitles = dynamic;
  // A rule declared for the whole source though every marker of it sits in one file or one folder: it lands in
  // the source's root PAL file and every file inherits it. Name the narrower owner that keeps it where it belongs.
  const wide = new Map<string, Set<string>>();
  for (const file of mapping.catalog.values()) {
    if (file.test) continue;
    for (const marker of file.scan.markers) if (marker.kind === "intent" && marker.owner !== null && /^(source|workspace)\b/.test(marker.owner)) {
      wide.set(marker.name, (wide.get(marker.name) ?? new Set()).add(file.path));
    }
  }
  const narrower = [...wide].filter(([, files]) => [...files].some(inScope)).flatMap(([slug, files]) => {
    const folders = new Set([...files].map((path) => path.slice(0, Math.max(0, path.lastIndexOf("/")))));
    return files.size === 1 ? [`[${slug}] is marked in one file (${[...files][0]}): @module, or no owner inside one routine, keeps it in that file's PAL`]
      : folders.size === 1 ? [`[${slug}] is marked only in ${[...folders][0] || "."}/: @package keeps it in that folder's PAL`] : [];
  });
  if (narrower.length) report.narrowerOwners = narrower;
  // A marker that ends just above a refusal no marker governs: the rule reads as not refusing there.
  const missed = missedRefusals(mapping, selected).map(missedRefusalLine);
  if (missed.length) report.missedRefusals = missed;
  // What each rule this capture writes covers: the span is a fact the agent otherwise learns from a later notice.
  // An intent PAL holds already, whose marker writes slots beside PAL's own words, only gains its slots: it is not new.
  const words = (text: string) => text.replace(/\s+/g, " ").trim();
  const inPal = new Map(mapping.intents.intents.map(({ slug, intent }) => [slug, words(intent.text)]));
  const slotsOnly = (marker: { name: string; text: string | null; categories?: readonly string[] | undefined; entities?: readonly string[] | undefined }) =>
    (marker.categories !== undefined || marker.entities !== undefined) && inPal.get(marker.name) === words(marker.text ?? "");
  const fresh = new Set(result.files.flatMap(({ pal_diff }) => [...pal_diff.matchAll(/^\+\s*!!\s*\[([\w-]+)\]/gm)].map((match) => match[1]!)));
  const spans = [...mapping.catalog.values()].filter((file) => !file.test && selected.some((one) => one === "." || file.path === one || file.path.startsWith(`${one}/`)))
    .flatMap((file) => file.scan.markers.filter((marker) => marker.kind === "intent" && marker.span && fresh.has(marker.name) && !slotsOnly(marker)).map((marker) => {
      const [start, end] = [marker.span!.start.line, lastLine(marker.span!)];
      return `[${marker.name}] ${file.path}:${start === end ? start : `${start}-${end}`} (${end - start + 1} line${end === start ? "" : "s"})`;
    }));
  if (spans.length) report.spans = spans;
  const markerless = (result.markerless ?? []).map(({ slug, pal, line }) =>
    `[${slug}] has no marker left in the code: if the task removed the intent, delete its line at ${pal}:${line}; if not, put its marker back (pal-intent: ${slug} ...).`);
  if (markerless.length) report.markerless = markerless;
  // A new rule beside rules that name their reasons: say so once, with how to write one. PAL proposes no link.
  const beside = result.files.flatMap(({ pal, pal_diff }) => {
    const added = [...pal_diff.matchAll(/^\+\s*!!\s*(?:\S+\s+)?\[([a-z][a-z0-9_]*)/gm)].map((match) => match[1]!)
      .filter((slug) => !mapping.intents.intents.some((one) => one.slug === slug));
    const named = mapping.intents.intents.filter((one) => one.file === pal && one.reasons.length);
    if (!added.length || !named.length) return [];
    const list = named.slice(0, 3).map((one) => `[${one.slug}] ^^ [${one.reasons.join(", ")}]`).join(", ");
    return [`${added.map((slug) => `[${slug}]`).join(", ")} ${added.length === 1 ? "is a new intent" : "are new intents"} in ${pal}, where ${list}: to say ${added.length === 1 ? "it serves" : "one serves"} an intent already in PAL, write ^^ [that_slug] under its !! line after apply (pal-cli docs writing/intents).`];
  });
  if (beside.length) report.reasonsBeside = beside;
  // One PAL file that cannot be drafted (E102) does not hold back the others: it is reported, they are applied.
  report.exitCode = exitCodeOf(result.diagnostics.filter((item) => !(item.code === "E102" && /Drafting would write PAL that does not parse/.test(item.message))));
  return { root, scope: [...new Set(selected)].sort(), files: result.files, computed: true, report,
    runner: Object.keys(workspace.config.testRunners ?? {}).length > 0 };
}

export function writeDraftFile(root: string, file: DraftedFile): void {
  const path = join(root, file.pal);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, file.after);
}
