import { randomUUID } from "node:crypto";

export interface Locator {
  source: string | null;
  file: string;
  owner: string;
  slot: string;
  left: string | null;
  right: string | null;
  fingerprint: string | null;
  line: number;
  column: number;
}

export type Kind = "intent" | "flow" | "omission";
export type Role = "enforcement" | "proof" | "stage-site" | "boundary";
export type Contract = Record<string, string | number | boolean | null>;
export interface Site {
  role: Role;
  label?: string;
  locator: Locator;
  facts: Contract;
}

export interface Candidate {
  kind: Kind;
  label: string;
  pal: Locator;
  contract: Contract;
  sites: Site[];
  /** Where an intent's enforcement marker belongs in code, when its attachment says. */
  home?: { file: string; lines: [number, number] | null } | null;
}

export interface Edge {
  id: string;
  role: Role;
  locator: Locator;
  previous: Locator | null;
}

export interface Observation {
  id: string;
  kind: Kind;
  pal: Locator;
  contract: Contract;
  edges: Edge[];
}

export interface Association {
  before: Observation;
  current?: Candidate;
  removed: boolean;
  edges: { before: Edge; current?: Site; candidates: Site[]; moved: boolean }[];
}

const equal = (a: string | null, b: string | null) => a !== null && a === b;
const sameOwner = (a: Locator, b: Locator) => a.file === b.file && a.owner === b.owner;
const sameSlot = (a: Locator, b: Locator) => sameOwner(a, b) && a.slot === b.slot;
const sameGap = (a: Locator, b: Locator) => equal(a.left, b.left) && equal(a.right, b.right);

export function locatorRank(a: Locator, b: Locator): number {
  if (a.source !== b.source) return 0;
  if (sameOwner(a, b)) {
    if (a.slot === b.slot) return 4;
    if (equal(a.fingerprint, b.fingerprint) || sameGap(a, b)) return 3;
  }
  return equal(a.fingerprint, b.fingerprint) ? 1 : 0;
}

/**
 * Apply a rank only when both endpoints identify one another uniquely. `near`, when given, names for each `a` every
 * `b` its rank can put above 0 (more may be named): only those are ranked, so the work grows with the pairs that can
 * match, not with every pair. The answer is the same as ranking every pair.
 */
export function match<A, B>(before: readonly A[], current: readonly B[], rank: (a: A, b: B) => number, near?: (a: A) => Iterable<B>): Map<A, B> {
  const remaining = new Set(current);
  const unmatched = new Set(before);
  const found = new Map<A, B>();
  const order = new Map<B, number>();
  if (near) current.forEach((b, index) => { if (!order.has(b)) order.set(b, index); });
  // The pool of each `a`, in the order of `current`, as the remaining set iterates it.
  const pools = near ? new Map<A, B[]>(before.map((a) => [a, [...new Set(near(a))].filter((b) => order.has(b)).sort((x, y) => order.get(x)! - order.get(y)!)])) : null;
  for (const level of [4, 3, 2, 1]) {
    const claims = new Map<B, A[]>();
    const choices = new Map<A, B[]>();
    for (const a of unmatched) {
      const ranked = (pools ? pools.get(a)!.filter((b) => remaining.has(b)) : [...remaining]).map((b) => ({ b, rank: rank(a, b) }));
      if (ranked.reduce((max, item) => Math.max(max, item.rank), 0) !== level) continue;
      const best = ranked.filter((item) => item.rank === level).map(({ b }) => b);
      choices.set(a, best);
      for (const b of best) claims.set(b, [...(claims.get(b) ?? []), a]);
    }
    for (const [a, best] of choices) {
      unmatched.delete(a);
      const [b] = best;
      if (best.length !== 1 || claims.get(b!)?.length !== 1) continue;
      remaining.delete(b!);
      found.set(a, b!);
    }
  }
  return found;
}

export function agrees(contract: Contract, facts: Contract): boolean {
  return Object.entries(facts).every(([key, value]) => contract[key] === value);
}

function candidateRank(before: Observation, current: Candidate): number {
  if (before.kind !== current.kind || before.pal.source !== current.pal.source) return 0;
  const rank = locatorRank(before.pal, current.pal);
  if (rank || !sameOwner(before.pal, current.pal) || before.contract.attachment !== current.contract.attachment) return rank;
  const preservedField = Object.entries(before.contract).some(([field, value]) =>
    (field === "wording" || field === "target" || field.startsWith("proof:")) &&
    typeof value === "string" && value.length > 0 && value === current.contract[field]);
  return preservedField ? 2 : 0;
}

/**
 * The observation history would hold for an intent renamed in PAL only, rebuilt from the code marker it left behind.
 * An unplaced intent pairs with the one marker of an unknown slug inside its code home with identical wording, and with
 * that slug's proof tags for its cases. Saved content alone decides the pairing, so a checkout without history agrees.
 */
export function priorFromMarkers(before: readonly Observation[], candidates: readonly Candidate[], sites: readonly Site[]): Observation[] {
  const slugs = new Set(candidates.filter(({ kind }) => kind === "intent").map(({ label }) => label));
  const remembered = (site: Site) => before.some(({ edges }) => edges.some(({ role, locator }) => role === site.role && locatorRank(locator, site.locator) > 0));
  const orphans = sites.filter((site) => site.role === "enforcement" && typeof site.facts.slug === "string" &&
    !slugs.has(site.facts.slug) && !remembered(site));
  const pairs = new Map<Candidate, Site[]>();
  const claims = new Map<Site, Candidate[]>();
  for (const candidate of candidates) {
    const home = candidate.home;
    if (candidate.kind !== "intent" || !home || candidate.sites.some(({ role }) => role === "enforcement") ||
      before.some((observation) => candidateRank(observation, candidate) > 0)) continue;
    const found = orphans.filter(({ locator, facts }) => locator.file === home.file &&
      (!home.lines || home.lines[0] <= locator.line && locator.line <= home.lines[1]) &&
      typeof facts.wording === "string" && facts.wording === candidate.contract.wording);
    pairs.set(candidate, found);
    for (const site of found) claims.set(site, [...(claims.get(site) ?? []), candidate]);
  }
  return [...pairs].flatMap(([candidate, found]) => {
    const [site] = found;
    if (found.length !== 1 || claims.get(site!)?.length !== 1) return [];
    const slug = site!.facts.slug as string;
    const proofs = sites.filter((item) => item.role === "proof" && item.facts.slug === slug && !remembered(item) &&
      Object.hasOwn(candidate.contract, `proof:${item.locator.slot}`));
    return [{
      id: randomUUID(), kind: "intent" as const, pal: { ...candidate.pal, slot: slug }, contract: { ...candidate.contract, slug },
      edges: [site!, ...proofs].map(({ role, locator }) => ({ id: randomUUID(), role, locator, previous: null })),
    }];
  });
}

/**
 * The items whose locator `locatorRank` can rank above 0 against a locator: the same owner or the same fingerprint, in
 * the same source and group (a kind or a role).
 */
function nearLocators<T>(items: readonly T[], locatorOf: (item: T) => Locator, groupOf: (item: T) => string): (at: Locator, group: string) => T[] {
  const index = new Map<string, T[]>();
  const keys = (at: Locator, group: string) => [JSON.stringify(["owner", group, at.source, at.file, at.owner]),
    ...(at.fingerprint === null ? [] : [JSON.stringify(["print", group, at.source, at.fingerprint])])];
  for (const item of items) for (const key of keys(locatorOf(item), groupOf(item))) {
    let list = index.get(key);
    if (!list) index.set(key, list = []);
    list.push(item);
  }
  return (at, group) => keys(at, group).flatMap((key) => index.get(key) ?? []);
}

export function reconcile(history: Observation[], candidates: Candidate[], sites: Site[]) {
  const before = [...history, ...priorFromMarkers(history, candidates, sites)];
  const nearCandidates = nearLocators(candidates, ({ pal }) => pal, ({ kind }) => kind);
  const owners = match(before, candidates, candidateRank, ({ pal, kind }) => nearCandidates(pal, kind));
  const placed = new Map(candidates.flatMap((candidate) => candidate.sites.map((site) => [site, candidate] as const)));
  const active = before.flatMap((observation) => owners.has(observation) ? observation.edges.map((edge) => ({ edge, owner: owners.get(observation)! })) : []);
  const nearSites = nearLocators(sites, ({ locator }) => locator, ({ role }) => role);
  const endpoints = match(active, sites, ({ edge, owner }, site) => edge.role === site.role &&
    (!placed.has(site) || placed.get(site) === owner) &&
    (!placed.has(site) ? sameOwner(edge.locator, site.locator) : true) ? locatorRank(edge.locator, site.locator) : 0,
  ({ edge }) => nearSites(edge.locator, edge.role));
  const retained = new Set(endpoints.values());
  const replacements = match(active.filter((item) => !endpoints.has(item)), sites.filter((site) => !retained.has(site)), ({ edge, owner }, site) =>
    edge.role === site.role && owner.sites.includes(site) && agrees(owner.contract, site.facts) &&
    (site.role === "enforcement" || equal(edge.locator.fingerprint, site.locator.fingerprint)) ? 1 : 0,
  ({ owner }) => owner.sites);
  const activeOf = new Map<Edge, (typeof active)[number]>();
  for (const item of active) if (!activeOf.has(item.edge)) activeOf.set(item.edge, item);
  const associations: Association[] = before.map((observation) => {
    const current = owners.get(observation);
    const alternatives = current ? [current] : candidates.filter((candidate) => candidateRank(observation, candidate) > 0);
    return {
      before: observation, ...(current ? { current } : {}),
      removed: !current && alternatives.length === 0 &&
        !observation.edges.some((edge) => sites.some((site) => site.role === edge.role &&
          (locatorRank(edge.locator, site.locator) > 0 ||
            (observation.kind === "intent" && site.facts.slug === observation.contract.slug)))),
      edges: observation.edges.map((edge) => {
        const key = activeOf.get(edge);
        const replacement = key && replacements.get(key);
        const site = key && (endpoints.get(key) ?? replacement);
        const moved = Boolean(site && current && current.contract.aligned !== false && agrees(current.contract, site.facts) && (replacement || !sameOwner(edge.locator, site.locator) || edge.previous));
        return { before: edge, ...(site ? { current: site } : {}), candidates: alternatives.flatMap((candidate) => candidate.sites.filter((item) => item.role === edge.role)), moved };
      }),
    };
  });
  const updated = associations.map(({ before: observation, edges, current }) => ({
    ...observation,
    edges: [
      ...edges.map(({ before: edge, current: site, moved }) => site && moved && !sameSlot(edge.locator, site.locator)
        ? {
          ...edge,
          locator: site.locator,
          previous: edge.previous && sameSlot(edge.previous, site.locator) ? null : edge.previous ?? edge.locator,
        } : edge),
      ...(current?.sites.filter((site) => !edges.some((edge) => edge.current === site) &&
        !edges.some((edge) => !edge.current && edge.before.role === site.role) && agrees(current.contract, site.facts))
        .map(({ role, locator }) => ({ id: randomUUID(), role, locator, previous: null })) ?? []),
    ],
  }));
  const observed = new Set(owners.values());
  for (const item of candidates) {
    if (observed.has(item) || before.some((old) => candidateRank(old, item) > 0) ||
      !item.sites.length || item.contract.aligned === false || item.sites.some((site) => !agrees(item.contract, site.facts))) continue;
    updated.push({ id: randomUUID(), kind: item.kind, pal: item.pal, contract: item.contract,
      edges: item.sites.map(({ role, locator }) => ({ id: randomUUID(), role, locator, previous: null })) });
  }
  return { associations, observations: updated };
}
