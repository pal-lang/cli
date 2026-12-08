import type { CodeLocation, DependencyImpact, WorkItem } from "./worklist.js";

export interface IntentImpact {
  slug: string;
  pal: DependencyImpact["pal"];
  helpers: { code: CodeLocation; path: DependencyImpact["path"]; accept_id?: string }[];
  proof_tests: DependencyImpact["proof_tests"];
}

export function impactsByIntent(items: readonly WorkItem[]): IntentImpact[] {
  const groups = new Map<string, IntentImpact>();
  const tests = new Map<string, Set<string>>();
  for (const item of items) {
    if (!item.code) continue;
    for (const impact of item.impacts ?? []) {
      let group = groups.get(impact.slug);
      if (!group) {
        group = { slug: impact.slug, pal: impact.pal, helpers: [], proof_tests: [] };
        groups.set(impact.slug, group);
        tests.set(impact.slug, new Set());
      }
      group.helpers.push({ code: item.code, path: impact.path, accept_id: impact.accept_id });
      const seen = tests.get(impact.slug)!;
      for (const proof of impact.proof_tests) {
        const key = JSON.stringify([proof.file, proof.test]);
        if (seen.has(key)) continue;
        seen.add(key);
        group.proof_tests.push(proof);
      }
    }
  }
  const ranked = [...groups.values()];
  for (const { helpers } of ranked) helpers.sort((a, b) => a.path.length - b.path.length);
  return ranked.sort((a, b) => a.helpers[0]!.path.length - b.helpers[0]!.path.length ||
    a.slug.localeCompare(b.slug, "en"));
}
