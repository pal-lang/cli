import type { Mapping } from "../engine/mapping.js";
import { resolveTarget, targetKey } from "../engine/targets.js";
import { resolveBatch } from "./batch.js";
import { type CommandOptions, targetText } from "./load.js";

export function auditTargets(mapping: Mapping, base: Mapping | null, inputs: readonly string[], options: CommandOptions) {
  return resolveBatch(inputs, (input) => {
    const text = targetText(input, options);
    const current = resolveTarget(mapping, text);
    return "problem" in current && !current.ambiguous && base ? resolveTarget(base, text) : current;
  }, targetKey);
}
