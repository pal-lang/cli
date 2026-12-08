import type { Mapping } from "../engine/mapping.js";
import { count } from "./output.js";
import { matchesGlob } from "../config/files.js";

/** Workspace scan totals, independent of the diagnostic target and filters. */
export function scanCoverage(mapping: Mapping) {
  const sources = (mapping.workspace.config?.sources ?? []).map(({ alias, path, language }) => ({
    alias, path, language, code_files: 0, test_files: 0,
  }));
  const byAlias = new Map(sources.map((source) => [source.alias, source]));
  let codeFiles = 0;
  let testFiles = 0;
  // Files a language plugin names as test support (fixtures, a tests folder's __init__.py) are neither code nor
  // tests, as survey counts them: one number for "code files" in every command.
  const support = new Map((mapping.workspace.config?.sources ?? []).map(({ alias }) =>
    [alias, (mapping.workspace.sourceAdapters.get(alias)?.all ?? []).flatMap((adapter) => adapter.testSupport ?? [])] as const));
  for (const file of mapping.catalog.values()) {
    const source = byAlias.get(file.source)!;
    if (!file.test && (support.get(file.source) ?? []).some((glob) => matchesGlob(file.path, glob))) continue;
    if (file.test) {
      source.test_files++;
      testFiles++;
    } else {
      source.code_files++;
      codeFiles++;
    }
  }
  const empty = sources.filter((source) => source.code_files === 0);
  const mapped = mappedFiles(mapping);
  // How much of the scanned code PAL maps, which is what a clean verdict speaks for; then the test files scanned.
  const lines = codeFiles ? [mappedLine(mapped, codeFiles, sources.length), `${count(testFiles, "test file")} scanned`]
    : [`Workspace scan: ${count(sources.length, "registered source")} · 0 code files · ${count(testFiles, "test file")}.`];
  if (sources.length === 0) {
    lines.push("No code scanned: no source is registered yet. How to register one: pal-cli init --help");
  } else if (empty.length) {
    lines.push(`No code scanned in ${empty.map(({ alias }) => `@${alias}`).join(", ")}. Check source paths and exclusions; the extensions a language reads:`,
      ...[...new Set(empty.map(({ language }) => language))].map((language) => `  pal-cli plugin show lang ${language}`));
  }
  return { fields: { sources, code_files: codeFiles, test_files: testFiles, mapped_files: mapped }, lines, missing: sources.length === 0 || empty.length > 0 };
}

/** Code files with a PAL file, the bootstrap aside: what the verdicts above cover; with `alias`, that source's only. */
export function mappedFiles(mapping: Mapping, alias?: string): number {
  const bootstraps = new Set((mapping.workspace.config?.sources ?? []).flatMap(({ bootstrap }) => bootstrap ? [bootstrap] : []));
  return [...mapping.catalog.values()].filter((file) => !file.test && (alias === undefined || file.source === alias) && !bootstraps.has(file.path) && mapping.index.coveringPal.has(file.path)).length;
}

/** "PAL maps 5 of 104 code files": a clean verdict speaks for those only. */
export function mappedLine(mapped: number, codeFiles: number, sources = 1): string {
  // Survey counts per source and only files that define a function or class: say what this one counts.
  return `PAL maps ${mapped} of ${count(codeFiles, "code file")}${sources > 1 ? ` across ${sources} sources` : ""}: its checks speak only for those, the rest is yours to read; an overview of every code file, by part: pal-cli survey`;
}
