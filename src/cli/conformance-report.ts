/** Conformance projection used by verify's detailed and paged views. */
import { checkMapping } from "../engine/check.js";
import { diagnosticTouches, resolveTarget, targetKey } from "../engine/targets.js";
import type { Mapping } from "../engine/mapping.js";
import type { Diagnostic } from "../model/codes.js";
import { resolveBatch } from "./batch.js";
import { scanCoverage } from "./coverage.js";
import { type CommandOptions, targetText } from "./load.js";
import { type CommandResult, count, diagnosticLine, stopped } from "./output.js";
import { detailView, diagnosticGroups, reportCommand, reportLines, reportNavigation, navigationLines, reportProblem, type ReportOptions } from "./reporting.js";

export type ConformanceReportOptions = ReportOptions & { complete: boolean; requireCode?: boolean; target?: string | readonly string[] | undefined; code?: string | undefined };

export function conformanceReport(mapping: Mapping, options: CommandOptions & ConformanceReportOptions): CommandResult {
  const problem = reportProblem(options);
  if (problem) return stopped("verify", [problem]);
  const coverage = scanCoverage(mapping);
  const missingCode = options.requireCode === true && coverage.missing;
  const inputs = typeof options.target === "string" ? [options.target] : options.target;
  if (inputs?.length === 0) return stopped("verify", ["Give at least one target or omit the scope."]);
  const targets = inputs ? resolveBatch(inputs, (input) => resolveTarget(mapping, targetText(input, options)), targetKey) : null;
  if (targets && "problem" in targets) return stopped("verify", [inputs!.length === 1 && inputs![0]!.trim() ? targets.problem.slice(inputs![0]!.length + 2) : targets.problem]);
  const batch = (inputs?.length ?? 0) > 1;
  const target = batch ? null : targets?.[0] ?? null;
  const result = checkMapping(mapping, options.complete);
  const inScope = (item: Diagnostic) => targets === null || targets.some((target) => diagnosticTouches(mapping, target, item));
  result.errors = result.errors.filter(inScope);
  result.warnings = result.warnings.filter(inScope);
  result.ok = result.errors.length === 0 && !missingCode;
  const totals = { errors: result.errors.length, warnings: result.warnings.length };
  const matches = (item: Diagnostic) => options.code === undefined || item.code === options.code || /^E[01]/.test(item.code);
  result.errors = result.errors.filter(matches);
  result.warnings = result.warnings.filter(matches);
  const requested = batch ? inputs! : inputs?.[0] ?? ".";
  const scope = { ...(typeof requested === "string" ? { target: requested } : { targets: requested }), code: options.code ?? null };
  const detail = batch ? targets!.every((target) => detailView(target, options)) : detailView(target, options);
  const command = reportCommand("verify", options, batch ? inputs : undefined);
  const errors = detail ? [] : diagnosticGroups(mapping, result.errors, target, options, command);
  const warningGroups = detail ? [] : diagnosticGroups(mapping, result.warnings, target, options, command);
  const navigation = detail ? null : reportNavigation([...errors, ...warningGroups], command, batch ? inputs : inputs?.[0]);
  const verification = result.complete && result.ok && !coverage.missing ? "PAL conformance and proof tags checked. Run tests separately and review their assertions." : null;
  const basicHint = !result.complete && result.ok ? "Basic validation passed. After implementing, run verify for complete conformance." : null;
  const fields = { view: detail ? "detail" : "summary", scope, ok: result.ok, complete: result.complete,
    totals, matching: { errors: result.errors.length, warnings: result.warnings.length }, coverage: coverage.fields,
    ...(missingCode ? { problems: ["--require-code needs at least one scanned code file per registered source."] } : {}),
    ...(verification ? { verification } : {}),
    ...(detail ? { intents: result.intents } : { navigation }) };
  const summary = `verify${result.complete ? "" : " --design"}: ${result.ok ? "ok" : "failed"} · ${count(totals.errors, "error")} · ${count(totals.warnings, "warning")} · scope ${typeof requested === "string" ? requested : requested.join(", ")}${scope.code ? ` · showing ${scope.code}` : ""}`;
  return {
    command: "verify",
    base: null,
    fields,
    ...(detail ? {} : { jsonErrors: errors, jsonWarnings: warningGroups }),
    errors: result.errors,
    warnings: result.warnings,
    text: `${[summary, ...(verification ? [verification] : []), ...(basicHint ? [basicHint] : []), ...coverage.lines, ...(fields.problems ?? []), ...(detail ? [...result.errors, ...result.warnings].map(diagnosticLine) : reportLines([...errors, ...warningGroups])), ...(navigation ? navigationLines(navigation) : [])].join("\n")}\n`,
    stderr: [],
    exitCode: result.ok ? 0 : 1,
  };
}
