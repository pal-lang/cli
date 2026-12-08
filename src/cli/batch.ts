/** Resolve the whole batch before projecting output or taking action. */
export function resolveBatch<T extends object>(
  inputs: readonly string[],
  resolve: (input: string) => T | { problem: string },
  key: (target: T) => string,
): T[] | { problem: string } {
  const targets = new Map<string, T>();
  for (const input of inputs) {
    if (!input.trim()) return { problem: "An empty operand is not a target." };
    const target = resolve(input);
    if ("problem" in target) return { problem: `${input}: ${target.problem}` };
    targets.set(key(target), target);
  }
  return [...targets.values()];
}
