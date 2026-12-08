import { type Diagnostic, inMode } from "../model/codes.js";
import type { IntentState, MappedIntent } from "./intents.js";
import type { Mapping } from "./mapping.js";

/** An intent as `verify` lists it. */
export interface CheckedIntent {
  slug: string;
  prove: boolean;
  state: IntentState;
  /** `covered/total` proof cases with a proof test, for proven intents; `null` otherwise. */
  coverage: string | null;
}

export interface CheckResult {
  ok: boolean;
  complete: boolean;
  intents: CheckedIntent[];
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

/** The mapping's diagnostics as a mode reports them, split into errors and warnings. */
export function modeDiagnostics(diagnostics: readonly Diagnostic[], complete: boolean): { errors: Diagnostic[]; warnings: Diagnostic[] } {
  const reported = diagnostics.flatMap((item) => inMode(item, complete) ?? []);
  return { errors: reported.filter((item) => item.code.startsWith("E")), warnings: reported.filter((item) => item.code.startsWith("W")) };
}

/** `pal-cli verify`: the codes of the mode, and every intent with its state and proof coverage. */
export function checkMapping(mapping: Mapping, complete: boolean): CheckResult {
  const { errors, warnings } = modeDiagnostics(mapping.diagnostics, complete);
  const seen = new Set<string>();
  const intents = mapping.intents.intents.flatMap((intent) => {
    if (seen.has(intent.slug)) return [];
    seen.add(intent.slug);
    return [{ slug: intent.slug, prove: intent.intent.prove, state: intent.state, coverage: coverage(intent) }];
  });
  return { ok: errors.length === 0, complete, intents, errors, warnings };
}

/** For a proven intent (`:prove`, or a written case): cases with a proof test over the cases it needs, its `{m,…}` lower bound, its written cases, or the cases it has. */
export function coverage(intent: MappedIntent): string | null {
  if (!intent.intent.prove && intent.intent.cases.length === 0) return null;
  const total = Math.max(intent.intent.count?.min ?? 1, intent.intent.cases.length, intent.cases.length);
  return `${intent.cases.filter((item) => item.tests.length > 0).length}/${total}`;
}
