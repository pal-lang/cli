/**
 * `pal-cli fmt [<path>…] [--check]`. Without paths it formats every
 * PAL file under the root's `pal/` directory, the glossary files by their own layout.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { readSlotOrder } from "../engine/glossary.js";
import { isGlossaryPath } from "../engine/workspace.js";
import { formatGlossary } from "../parser/glossary.js";
import type { Diagnostic } from "../model/codes.js";
import { format } from "../parser/format.js";

export type FmtStatus = "unchanged" | "formatted" | "unformatted" | "invalid" | "refused";

export interface FmtFile {
  /** Relative to the root. */
  file: string;
  status: FmtStatus;
  /** With --check: the first lines (up to 5 runs) that formatting would change. */
  lines?: number[];
  /** Formatted: how many lines formatting changed (the more of those it removed or added). */
  changed?: number;
}

export interface FmtReport {
  files: FmtFile[];
  errors: Diagnostic[];
  /** Messages for files `fmt` refused to write, and paths that do not exist. */
  problems: string[];
  exitCode: 0 | 1 | 2;
}

export function fmt(paths: string[], options: { root: string; cwd: string; check: boolean }): FmtReport {
  const report: FmtReport = { files: [], errors: [], problems: [], exitCode: 0 };
  const targets = paths.length ? paths.map((path) => resolve(options.cwd, path)) : [join(options.root, "pal")];
  // Slots are laid out in the glossary's order and spelling: categories, then entities.
  const order = readSlotOrder(options.root);

  for (const target of targets) {
    if (!existsSync(target)) {
      if (paths.length) report.problems.push(`${relative(options.root, target) || "."}: no such file or directory`);
      continue;
    }
    for (const path of palFiles(target)) {
      const file = relative(options.root, path);
      const source = readFileSync(path, "utf8");
      const kind = isGlossaryPath(file.split(sep).join("/"));
      const result = kind === null ? format(source, order) : formatGlossary(source, kind);
      if (!result.ok && result.reason === "diagnostics") {
        report.files.push({ file, status: "invalid" });
        report.errors.push(...result.diagnostics.map((item) => ({ ...item, file })));
      } else if (!result.ok) {
        report.files.push({ file, status: "refused" });
        report.problems.push(`${file}: ${result.message}`);
      } else if (!result.changed) {
        report.files.push({ file, status: "unchanged" });
      } else {
        const { lines, changed } = changedLines(source.split("\n"), result.text.split("\n"));
        if (options.check) {
          // Name the lines fmt would change, so the fix is visible without writing.
          report.files.push({ file, status: "unformatted", lines });
        } else {
          writeFileSync(path, result.text);
          report.files.push({ file, status: "formatted", changed });
        }
      }
    }
  }

  if (report.errors.length || report.problems.length) report.exitCode = 2;
  else if (report.files.some((item) => item.status === "unformatted")) report.exitCode = 1;
  return report;
}

/**
 * The lines formatting changes, by a common-subsequence diff (a wrap that adds lines does not shift the rest): the
 * first line of each of the first five runs, in the file as it is now, and how many lines change in all.
 */
function changedLines(before: readonly string[], after: readonly string[]): { lines: number[]; changed: number } {
  const n = before.length, m = after.length;
  const common = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    common[i]![j] = before[i] === after[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  }
  const lines: number[] = [];
  for (let i = 0, j = 0; (i < n || j < m) && lines.length < 5;) {
    if (i < n && j < m && before[i] === after[j]) { i++; j++; continue; }
    lines.push(Math.min(i + 1, n));
    while ((i < n || j < m) && !(i < n && j < m && before[i] === after[j])) {
      if (j >= m || (i < n && common[i + 1]![j]! >= common[i]![j + 1]!)) i++; else j++;
    }
  }
  return { lines, changed: Math.max(n, m) - common[0]![0]! };
}

function palFiles(target: string): string[] {
  if (!statSync(target).isDirectory()) return [target];
  return readdirSync(target, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".pal"))
    .map((entry) => join(target, entry))
    .filter((path) => statSync(path).isFile())
    .sort();
}
