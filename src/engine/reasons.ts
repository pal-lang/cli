/**
 * Reasons: a rule may name, on its `^^` line, the decisions it exists because of. PAL never infers one; it only
 * follows the links written, up (the chain above a rule) and down (the rules under a decision).
 */
import type { Mapping } from "./mapping.js";
import type { MappedIntent } from "./intents.js";

/** One rule in a chain of reasons; `of` is the rule that names it, `depth` 1 for a rule's own reasons. */
export interface ReasonLink {
  slug: string;
  text: string;
  /** The PAL file and line that state it. */
  file: string;
  line: number;
  of: string;
  depth: number;
}

/** A link above a rule, with how many rules sit under that reason (the rule asked about among them). */
export interface ReasonAbove extends ReasonLink {
  under: number;
}

function bySlug(mapping: Mapping): Map<string, MappedIntent> {
  const out = new Map<string, MappedIntent>();
  for (const intent of mapping.intents.intents) if (!out.has(intent.slug)) out.set(intent.slug, intent);
  return out;
}

/** Every rule above `slug` through the written reasons, nearest first, each once. */
export function reasonsAbove(mapping: Mapping, slug: string): ReasonLink[] {
  return walk(mapping, slug, (intent) => intent.reasons);
}

/** The chain above `slug`, each link with the count of rules under it: the rules a change of that reason asks about. */
export function reasonsAboveCounted(mapping: Mapping, slug: string): ReasonAbove[] {
  return reasonsAbove(mapping, slug).map((link) => ({ ...link, under: rulesUnder(mapping, link.slug).length }));
}

/** Every rule under `slug`: the rules that name it as their reason, then theirs, nearest first, each once. */
export function rulesUnder(mapping: Mapping, slug: string): ReasonLink[] {
  return walk(mapping, slug, (intent) => intent.under);
}

function walk(mapping: Mapping, slug: string, next: (intent: MappedIntent) => readonly string[]): ReasonLink[] {
  const rules = bySlug(mapping);
  const seen = new Set([slug]);
  const out: ReasonLink[] = [];
  let level = [slug];
  for (let depth = 1; level.length; depth++) {
    const following: string[] = [];
    for (const from of level) {
      for (const linked of next(rules.get(from)!)) {
        const rule = rules.get(linked);
        if (!rule || seen.has(linked)) continue;
        seen.add(linked);
        out.push({ slug: linked, text: rule.intent.text, file: rule.file, line: rule.intent.pos.line, of: from, depth });
        following.push(linked);
      }
    }
    level = following;
  }
  return out;
}
