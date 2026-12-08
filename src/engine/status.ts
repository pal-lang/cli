import type { Diagnostic } from "../model/codes.js";
import { modeDiagnostics } from "./check.js";
import type { Mapping } from "./mapping.js";
import { changeTouches, diagnosticTouches, type ReviewTarget, type Target, touches } from "./targets.js";
import { buildWorklist, groupImpactReview, type PalChange, type WorkItem, type Worklist } from "./worklist.js";

/** `pal-cli status`: the worklist, with the codes reported while implementation may be pending. */
export interface StatusResult {
  summary: { implement: number; review: number; errors: number; warnings: number };
  implement: WorkItem[];
  review: WorkItem[];
  impact_limited?: number;
  impact_limited_at?: string[];
  pal_changes: PalChange[];
  errors: Diagnostic[];
  warnings: Diagnostic[];
  /** A scoped status: the errors of the rest of the workspace, which the scope's own result leaves out (counted on one line). */
  elsewhere?: Diagnostic[];
}

/** The worklist against the base mapping (`null`: the empty base), filtered by the target when one is given. */
export function statusOf(mapping: Mapping, base: Mapping | null, target: Target | readonly ReviewTarget[] | null = null, worklist: Worklist = buildWorklist(mapping, base)): StatusResult {
  const targets = target === null ? null : "kind" in target ? [target] : target;
  const inScope = (matches: (target: ReviewTarget) => boolean) => targets === null || targets.some(matches);
  const keep = (item: WorkItem) => inScope((target) => target.kind === "accept" ? target.id === item.accept_id : touches(mapping, target, item));
  const implement = worklist.implement.filter(keep);
  const review = groupImpactReview(worklist.review.filter(keep));
  const pal_changes = worklist.pal_changes.filter((change) => inScope((target) => target.kind === "accept" ? target.id === change.accept_id :
    changeTouches(mapping, target, change) || (base !== null && changeTouches(base, target, change))));
  const reported = modeDiagnostics(mapping.diagnostics, false);
  const errors = reported.errors.filter((item) => inScope((target) => target.kind === "accept" ? !item.file || /^E[01]/.test(item.code) : diagnosticTouches(mapping, target, item)));
  const warnings = reported.warnings.filter((item) => inScope((target) => target.kind === "accept" ? !item.file || /^E[01]/.test(item.code) : diagnosticTouches(mapping, target, item)));
  const elsewhere = targets === null || targets.some((target) => target.kind === "accept") ? [] : reported.errors.filter((item) => !errors.includes(item));
  return { summary: { implement: implement.length, review: review.length, errors: errors.length, warnings: warnings.length }, implement, review, ...(worklist.impact_limited ? { impact_limited: worklist.impact_limited, ...(worklist.impact_limited_at?.length ? { impact_limited_at: worklist.impact_limited_at } : {}) } : {}), pal_changes, errors, warnings, ...(elsewhere.length ? { elsewhere } : {}) };
}
