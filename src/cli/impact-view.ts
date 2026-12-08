import type { IntentImpact } from "../engine/impact-view.js";
import { placeLines, placeSplits, type Split } from "../workflows/test-place.js";
import { count, REPRESENTATIVE } from "./output.js";
import { shellWord } from "./reporting.js";

/** What the caller knows that the impact rows do not: each test's `path:line  name`, and an intent with no proof case. */
export interface ImpactText {
  /** A proof test as every command prints it (docs workflow/reading); without it, `file::name`. */
  place?: (file: string, test: string) => string;
  /** True for an intent that has no proof case: no test can confirm it, and the block says so. */
  unproven?: (slug: string) => boolean;
}

/**
 * Per intent: what it reaches and through which calls, then the proof tests that confirm it still holds, each as a
 * test is printed everywhere, and the one command that runs them.
 */
export function impactLines(groups: readonly IntentImpact[], text: ImpactText = {}): string[] {
  return groups.flatMap(({ slug, helpers, proof_tests }) => {
    const changed = helpers.every(({ accept_id }) => accept_id);
    const lines = [`  [${slug}] reaches ${count(helpers.length, changed ? "changed helper" : "helper")}${helpers.length === 1 ? " through these calls" : ", each through the calls on its line"}:`];
    for (const { code, path } of helpers) {
      const chain = [...path.map(({ caller, file, line }) => `${caller} (${file}:${line})`), code.symbol ?? code.file];
      lines.push(`    ${chain.join(" -> ")}`);
    }
    if (proof_tests.length) {
      lines.push(`    Confirm [${slug}] still holds by running its proof ${proof_tests.length === 1 ? "test" : "tests"}:`);
      const places = proof_tests.map(({ file, test }) => text.place ? text.place(file, test) : `${file}::${test}`);
      const split = Math.max(0, ...places.map((place) => placeSplits("      ", place))) as Split;
      for (const place of places) lines.push(...placeLines("      ", place, "", 0, split));
      lines.push(`    Run: pal-cli verify ${shellWord(`!${slug}`)} --run`);
    } else lines.push(text.unproven?.(slug) ? `    No proof test: [${slug}] has no proof case ${REPRESENTATIVE}.` : `    No proof test tagged to [${slug}] yet.`);
    return lines;
  });
}
