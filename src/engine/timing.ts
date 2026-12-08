/**
 * Per-run phase timing and work counters. With `PAL_TIMING=1` in the environment, a command prints one line per
 * phase to stderr when it exits: `pal-timing <phase> <ms> ms` and, where the phase counts work, the count. The
 * counters are also how the tests say what a warm run must not do (a second run parses 0 files), by counting
 * rather than by timing.
 */
import { performance } from "node:perf_hooks";

/** The phases a command's time is split into; `start` is what is left: Node, module loading and option parsing. */
export const PHASES = ["start", "walk", "read cache", "parse", "graph", "rules", "render"] as const;
export type Phase = (typeof PHASES)[number];

const spent = new Map<Phase, number>();
const counted = new Map<string, number>();
const open: Phase[] = [];
let started = 0;

/** Runs `work` as part of `phase`; time spent in a nested phase counts for the nested one only. */
export function timed<T>(phase: Phase, work: () => T): T {
  begin(phase);
  try {
    return work();
  } finally {
    end();
  }
}

/** Starts `phase` until `end()`, for work that is not one function call (a command's action). */
export function begin(phase: Phase): void {
  const now = performance.now();
  const outer = open.at(-1);
  if (outer !== undefined) spent.set(outer, (spent.get(outer) ?? 0) + now - started);
  open.push(phase);
  started = now;
}

/** Ends the phase `begin` started. */
export function end(): void {
  const now = performance.now();
  const phase = open.pop();
  if (phase !== undefined) spent.set(phase, (spent.get(phase) ?? 0) + now - started);
  started = now;
}

/** Adds `n` to a work counter (`files scanned`, `graphs built`, ...). */
export function count(name: string, n = 1): void {
  counted.set(name, (counted.get(name) ?? 0) + n);
}

/** The counters so far, for tests and the timing lines. */
export function counters(): ReadonlyMap<string, number> {
  return counted;
}

/** Which counter a phase line shows. */
const PHASE_COUNTERS: Partial<Record<Phase, string[]>> = {
  walk: ["files listed"],
  "read cache": ["scans read", "derived facts read"],
  parse: ["files scanned", "files parsed for queries"],
  graph: ["graphs built", "entry point sets built", "site files resolved", "derived facts computed"],
  rules: ["source files read", "tree passes"],
};

/** The lines `PAL_TIMING=1` prints: one per phase, in milliseconds since the process started. */
export function timingLines(total = performance.now()): string[] {
  const measured = [...spent.values()].reduce((sum, ms) => sum + ms, 0);
  return PHASES.map((phase) => {
    const ms = phase === "start" ? Math.max(0, total - measured) : spent.get(phase) ?? 0;
    const counts = (PHASE_COUNTERS[phase] ?? []).map((name) => `${counted.get(name) ?? 0} ${name}`);
    return `pal-timing ${phase} ${Math.round(ms)} ms${counts.length ? ` (${counts.join(", ")})` : ""}`;
  });
}

if (process.env.PAL_TIMING === "1") {
  process.once("exit", () => process.stderr.write(`${timingLines().join("\n")}\n`));
}
