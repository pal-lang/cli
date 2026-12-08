/**
 * STRUCTURE: the source's file graph with cycles collapsed, ordered by level (Lakos), and each file's role from
 * what it reaches and what reaches it (Baldwin and MacCormack's core-periphery method). Generic: the graph alone.
 *
 * An edge A → B means A has a certain reference or a resolved import into B. Name-only matches are left out,
 * and their share is reported. Every value is a count; the only fixed number is `CORE_SHARE`.
 */

/**
 * The largest cycle is a core when it holds at least this share of the source's files (and 2 or more):
 * MacCormack, Baldwin and Rusnak's published practice for calling a system core-periphery. Otherwise the
 * source is a hierarchy and roles split at the median fan-in and fan-out.
 */
export const CORE_SHARE = 0.05;

export type Role = "core" | "shared" | "control" | "periphery";

export interface FileRole {
  role: Role;
  level: number;
  /** Files that reach this one, itself included (visibility fan-in). */
  vfi: number;
  /** Files this one reaches, itself included (visibility fan-out). */
  vfo: number;
}

export interface SurveyStructure {
  /** `core-periphery` when the largest cycle is a core; `median` when the source is a hierarchy. */
  basis: "core-periphery" | "median";
  /** The values the roles split at: the core's fan-in and fan-out, or the medians. */
  split: { vfi: number; vfo: number };
  /** Files in the graph (product files of the scope). */
  files: number;
  edges: number;
  /** Sum of fan-out over files², the share of file pairs one reaches the other: how far a change can travel. */
  propagation_cost: number;
  /** File pairs linked only by a name-only match, over all linked pairs: left out of the graph. */
  left_out_name_only: number;
  /** Cycles of two or more files, largest first. */
  /** `local_imports`: imports in the cycle written inside a function, which run when it is called, not on load. */
  /**
   * `loop`: the cycle's shortest loop, as written: each step the file, the line and kind of the fact that links it to
   * the next. Of equally short loops, the one starting at the first file by path and taking the first by path at each step.
   */
  cycles: { files: string[]; local_imports?: { file: string; line: number }[]; loop?: LoopStep[] }[];
  /** Files by level: 0 depends on nothing in the source; each other is one more than the highest it depends on. */
  levels: { level: number; files: string[] }[];
  /** Per file with an edge: its role, level and reach. */
  roles: Record<string, FileRole>;
  /** Files with no edge either way: counted apart, with no role. */
  isolated: string[];
}

export interface StructureInputs {
  /** Every file of the graph, by its displayed name. */
  files: readonly string[];
  /** Certain edges: from → to, each a file of `files`. Self-edges are ignored. */
  edges: ReadonlyMap<string, ReadonlySet<string>>;
  /** Pairs linked only by name-only matches, from → to. */
  nameOnly: ReadonlyMap<string, ReadonlySet<string>>;
}

/** One step of a loop: `file` links to `to` at `line`, by an `import`, a certain `call`, or another certain `use`. */
export interface LoopStep {
  file: string;
  line: number;
  kind: "import" | "call" | "use";
  to: string;
  /** An import written inside a function: it runs when the function is called, not when the file loads. */
  inside?: true;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The shortest loop through `start` over the edges among `members`: its files in order, `start` first, each linked to
 * the next and the last back to `start`; `null` when none. Breadth first with each file's targets by path, so of
 * equally short loops it is the one that takes the first file by path at each step.
 */
export function shortestLoop(start: string, members: ReadonlySet<string>, edges: ReadonlyMap<string, ReadonlySet<string>>): string[] | null {
  const parent = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  for (let at = 0; at < queue.length; at++) {
    const node = queue[at]!;
    const targets = [...edges.get(node) ?? []].filter((one) => members.has(one)).sort(byText);
    if (targets.includes(start)) {
      const loop: string[] = [];
      for (let one: string | null = node; one !== null; one = parent.get(one)!) loop.push(one);
      return loop.reverse();
    }
    for (const to of targets) if (!parent.has(to)) { parent.set(to, node); queue.push(to); }
  }
  return null;
}

/** Strongly connected components, iteratively (no recursion, so long chains do not overflow), in reverse topological order. */
export function components(n: number, out: readonly (readonly number[])[]): number[][] {
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const stack: number[] = [];
  const result: number[][] = [];
  let next = 0;
  for (let root = 0; root < n; root++) {
    if (index[root] !== -1) continue;
    const work: { node: number; edge: number }[] = [{ node: root, edge: 0 }];
    index[root] = low[root] = next++;
    stack.push(root);
    onStack[root] = 1;
    while (work.length) {
      const frame = work[work.length - 1]!;
      const edges = out[frame.node]!;
      if (frame.edge < edges.length) {
        const to = edges[frame.edge++]!;
        if (index[to] === -1) {
          index[to] = low[to] = next++;
          stack.push(to);
          onStack[to] = 1;
          work.push({ node: to, edge: 0 });
        } else if (onStack[to]) low[frame.node] = Math.min(low[frame.node]!, index[to]!);
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1]!.node;
        low[parent] = Math.min(low[parent]!, low[frame.node]!);
      }
      if (low[frame.node] === index[frame.node]) {
        const component: number[] = [];
        let member: number;
        do {
          member = stack.pop()!;
          onStack[member] = 0;
          component.push(member);
        } while (member !== frame.node);
        result.push(component);
      }
    }
  }
  return result;
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export function surveyStructure({ files, edges, nameOnly }: StructureInputs): SurveyStructure {
  const names = [...new Set(files)].sort(byText);
  const at = new Map(names.map((name, i) => [name, i]));
  const n = names.length;
  const out: number[][] = names.map(() => []);
  const linked = new Uint8Array(n);
  let edgeCount = 0;
  const pairs = new Set<string>();
  for (const [from, targets] of edges) {
    const a = at.get(from);
    if (a === undefined) continue;
    for (const to of targets) {
      const b = at.get(to);
      if (b === undefined || b === a || out[a]!.includes(b)) continue;
      out[a]!.push(b);
      linked[a] = linked[b] = 1;
      edgeCount += 1;
      pairs.add(`${a}:${b}`);
    }
  }
  let nameOnlyPairs = 0;
  for (const [from, targets] of nameOnly) {
    const a = at.get(from);
    if (a === undefined) continue;
    for (const to of targets) {
      const b = at.get(to);
      if (b !== undefined && b !== a && !pairs.has(`${a}:${b}`)) {
        pairs.add(`${a}:${b}`);
        nameOnlyPairs += 1;
      }
    }
  }

  // Cycles collapsed: Tarjan gives components in reverse topological order, so a component's dependencies come first.
  const groups = components(n, out);
  const groupOf = new Int32Array(n);
  groups.forEach((members, g) => { for (const member of members) groupOf[member] = g; });
  const deps: Set<number>[] = groups.map(() => new Set());
  for (let a = 0; a < n; a++) for (const b of out[a]!) if (groupOf[a] !== groupOf[b]) deps[groupOf[a]!]!.add(groupOf[b]!);
  const level = new Int32Array(groups.length);
  groups.forEach((_, g) => { level[g] = deps[g]!.size ? Math.max(...[...deps[g]!].map((d) => level[d]!)) + 1 : 0; });

  // Reach over the condensed graph, with bitsets: forward in Tarjan order, backward in reverse.
  const words = (groups.length + 31) >>> 5;
  const forward = groups.map(() => new Uint32Array(words));
  const backward = groups.map(() => new Uint32Array(words));
  const users: number[][] = groups.map(() => []);
  for (let g = 0; g < groups.length; g++) for (const d of deps[g]!) users[d]!.push(g);
  for (let g = 0; g < groups.length; g++) {
    const bits = forward[g]!;
    bits[g >>> 5]! |= 1 << (g & 31);
    for (const d of deps[g]!) { const other = forward[d]!; for (let w = 0; w < words; w++) bits[w]! |= other[w]!; }
  }
  for (let g = groups.length - 1; g >= 0; g--) {
    const bits = backward[g]!;
    bits[g >>> 5]! |= 1 << (g & 31);
    for (const u of users[g]!) { const other = backward[u]!; for (let w = 0; w < words; w++) bits[w]! |= other[w]!; }
  }
  const files_in = (bits: Uint32Array) => {
    let total = 0;
    for (let w = 0; w < words; w++) for (let word = bits[w]!; word; word &= word - 1) total += groups[(w << 5) + (31 - Math.clz32(word & -word))]!.length;
    return total;
  };
  const vfo = groups.map((_, g) => files_in(forward[g]!));
  const vfi = groups.map((_, g) => files_in(backward[g]!));
  let reachSum = 0;
  for (let a = 0; a < n; a++) reachSum += vfo[groupOf[a]!]!;

  const cycles = groups.filter((members) => members.length > 1)
    .map((members) => members.map((i) => names[i]!).sort(byText))
    .sort((a, b) => b.length - a.length || byText(a[0]!, b[0]!));
  const largest = groups.reduce((best, members, g) => (members.length > (best < 0 ? 0 : groups[best]!.length) ? g : best), -1);
  const corePeriphery = largest >= 0 && groups[largest]!.length >= 2 && groups[largest]!.length >= n * CORE_SHARE;
  const withEdges = [...Array(n).keys()].filter((i) => linked[i]);
  const split = corePeriphery
    ? { vfi: vfi[largest]!, vfo: vfo[largest]! }
    : { vfi: median(withEdges.map((i) => vfi[groupOf[i]!]!)), vfo: median(withEdges.map((i) => vfo[groupOf[i]!]!)) };
  // Core-periphery: at or above the core's values is high. Median: above the median is high, so a hierarchy whose
  // median file reaches only itself does not call every file high.
  const high = (value: number, at: number) => (corePeriphery ? value >= at : value > at);
  const roles: Record<string, FileRole> = {};
  const isolated: string[] = [];
  for (let i = 0; i < n; i++) {
    const g = groupOf[i]!;
    if (!linked[i]) { isolated.push(names[i]!); continue; }
    const fanIn = high(vfi[g]!, split.vfi), fanOut = high(vfo[g]!, split.vfo);
    const role: Role = corePeriphery && g === largest ? "core" : fanIn && fanOut ? "core" : fanIn ? "shared" : fanOut ? "control" : "periphery";
    roles[names[i]!] = { role, level: level[g]!, vfi: vfi[g]!, vfo: vfo[g]! };
  }
  const byLevel = new Map<number, string[]>();
  for (const [name, role] of Object.entries(roles)) byLevel.set(role.level, [...byLevel.get(role.level) ?? [], name]);
  return {
    basis: corePeriphery ? "core-periphery" : "median",
    split,
    files: n,
    edges: edgeCount,
    propagation_cost: n ? reachSum / (n * n) : 0,
    left_out_name_only: edgeCount + nameOnlyPairs ? nameOnlyPairs / (edgeCount + nameOnlyPairs) : 0,
    cycles: cycles.map((members) => ({ files: members })),
    levels: [...byLevel].sort(([a], [b]) => a - b).map(([value, members]) => ({ level: value, files: members.sort(byText) })),
    roles,
    isolated,
  };
}
