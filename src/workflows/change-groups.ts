import { contentHash } from "../engine/acceptance.js";
import { intentBindings } from "../engine/binding-intents.js";
import { flowBindings } from "../engine/binding-flows.js";
import { omissionBindings } from "../engine/binding-omissions.js";
import { agrees, type Locator } from "../engine/bindings.js";
import type { Mapping } from "../engine/mapping.js";
import { workspaceFingerprint } from "../engine/workspace-fingerprint.js";
import { observeBindings } from "./binding-state.js";

export interface Place { path: string; line: number; column: number; endLine?: number; endColumn?: number }
export interface ChangeChild {
  id: string;
  kind: string;
  title: string;
  current: Place | null;
  previous: Place | null;
  informational: boolean;
  selectionId: string | null;
  select?: string | null;
  ref: string | null;
  /** What the row asks of the agent, when longer than its title. */
  reason?: string;
}
const cases = {
  "mismatch": "Contract drift · binding matched",
  "detached-mismatch": "Contract drift · binding drift",
  "detached-unknown": "Contract unresolved · binding drift",
  "reconnected": "Contract matches · binding reconnected",
  "aligned": "Contract matches · binding matched",
  "removed": "Contract and mapped locations removed",
} as const;

export interface ChangeGroup {
  case?: keyof typeof cases;
  id: string;
  kind: "intent" | "flow" | "omission" | "related";
  title: string;
  current: { pal: Place | null; code: Place | null };
  previous: { pal: Place | null; code: Place | null };
  changes: { field: string; before: unknown; after: unknown }[];
  candidates: Place[];
  wording: "none" | "inspect" | "assessed" | "needs-human-review";
  next: string;
  children: ChangeChild[];
}

const place = (loc?: Locator): Place | null => loc ? { path: loc.file, line: loc.line, column: loc.column } : null;

export function savedFingerprint(root: string): string | undefined {
  try { return workspaceFingerprint(root); }
  catch { return undefined; }
}

export function mappedChanges(
  mapping: Mapping, edited: ReadonlySet<string> = new Set(), assessed: ReadonlySet<string> = new Set(),
) {
  if (mapping.diagnostics.some(({ code }) => /^E[01]/.test(code))) return { changes: [] };
  const intent = intentBindings(mapping);
  const others = [...flowBindings(mapping), ...omissionBindings(mapping)];
  const associations = observeBindings([...intent.candidates, ...others], [...intent.sites, ...others.flatMap(({ sites }) => sites)]);
  const changes = associations.flatMap(({ before, current, edges, removed }): { group: ChangeGroup; owner: string; slugs: string[]; evidenceKeys: string[]; transition: string | null; renamed: [string, string] | null }[] => {
      const semanticLocation = (loc: Locator) => [loc.source, loc.file, loc.owner, loc.slot];
      const canonicalContract = (contract: typeof before.contract) => Object.entries(contract).sort(([a], [b]) => a.localeCompare(b));
      edges.sort((a, b) => {
        const left = a.current?.locator ?? a.before.locator;
        const right = b.current?.locator ?? b.before.locator;
        return left.file.localeCompare(right.file) || left.line - right.line || left.column - right.column ||
          a.before.role.localeCompare(b.before.role) || left.slot.localeCompare(right.slot);
      });
      const changes = current ? [...new Set([...Object.keys(before.contract), ...Object.keys(current.contract)])].sort().filter((key) => before.contract[key] !== current.contract[key])
        .map((field) => ({ field, before: before.contract[field], after: current.contract[field] })) : [];
      const missing = !current || edges.some((edge) => !edge.current);
      const moved = (current && JSON.stringify(semanticLocation(before.pal)) !== JSON.stringify(semanticLocation(current.pal))) ||
        edges.some(({ before: edge, current: site }) => site &&
          JSON.stringify(semanticLocation(edge.previous ?? edge.locator)) !== JSON.stringify(semanticLocation(site.locator)));
      const survivingMismatch = current && edges.some((edge) => edge.current && !agrees(current.contract, edge.current.facts));
      const mismatch = survivingMismatch || current?.contract.aligned === false;

      const slug = typeof before.contract.slug === "string" ? before.contract.slug : undefined;
      const nextSlug = current?.kind === "intent" ? current.label : slug;
      const evidenceKeys = [...edited].filter((key) => current &&
        (current.kind === "intent" && key === `intent:${current.label}` ||
          current.kind === "flow" && key.startsWith(`stage:${current.pal.slot}.`)));
      const id = contentHash([before.kind, semanticLocation(before.pal), before.pal.fingerprint]);
      const reverted = !changes.length && !missing && !moved && !mismatch && assessed.has(id);
      if (!reverted && !changes.length && !missing && !moved && !mismatch && !evidenceKeys.length) return [];
      const name = before.kind === "intent" ? `Intent [${nextSlug}]` : `${before.kind === "flow" ? "Flow" : "Omission"} in ${before.pal.owner.split("::").at(-1) || before.pal.file}`;
      const kind = before.kind === "intent" ? "enforcement" : before.kind === "flow" ? "stage site" : "boundary";
      const suffix = removed ? "removed" : missing ? `previous ${kind} missing` : mismatch ? "contract mismatch" :
        moved ? before.kind === "omission" ? "boundaries recovered" : `${kind} moved` : reverted ? "reverted after assessment" : "edited, markers aligned";
      const markerSlug = edges.find(({ current: site }) => site?.role === "enforcement" &&
        typeof site.facts.slug === "string" && site.facts.slug !== nextSlug)?.current?.facts.slug;
      const slugMismatch = !!nextSlug && typeof markerSlug === "string" && mismatch;
      const title = slugMismatch ? `Intent slug mismatch · PAL [${nextSlug}] → code marker [${markerSlug}]` : `${name} · ${suffix}`;
      const group: ChangeGroup = {
        id,
        kind: before.kind, title, changes,
        case: removed ? "removed" : missing ? survivingMismatch ? "detached-mismatch" : "detached-unknown" :
          mismatch ? "mismatch" : moved ? "reconnected" : "aligned",
        current: { pal: place(current?.pal), code: place(edges.find((edge) => edge.current)?.current?.locator) },
        previous: { pal: place(before.pal), code: place(edges.find((edge) => edge.moved || !edge.current)?.before.previous ??
          edges.find((edge) => edge.moved || !edge.current)?.before.locator) },
        candidates: edges.filter((edge) => !edge.current).flatMap((edge) => edge.candidates.map((site) => place(site.locator)!)),
        wording: "none",
        next: removed ? "Assess the deliberate removal." : missing && before.kind === "flow"
          ? "A stage of this flow lost the call it was bound to (--details: Previous location and candidates). If the flow still reads the code right, close it with review resolve (preserved); if not, fix the PAL flow or recapture the routine." :
          missing ? "Inspect the last known location and current candidates." :
          slugMismatch ? "PAL found the existing enforcement marker under a different slug." :
          mismatch && before.kind === "intent" ? "PAL found the enforcement marker or proof tag, and it differs from the current intent." :
          mismatch ? "Compare the PAL declaration with the linked code." :
          moved ? "Inspect the previous and current locations." : "Does the code still do what the intent says?",
        children: edges.map(({ before: edge, current: site }) => ({
          id: contentHash([before.pal.file, before.pal.owner, before.pal.slot, edge.role, edge.locator.file, edge.locator.owner, edge.locator.slot]),
          kind: edge.role === "enforcement" ? "marker" : edge.role === "stage-site" ? "stage" : edge.role,
          title: site ? site.facts.slug !== undefined && site.facts.slug !== nextSlug ? `still uses ${site.label ?? site.facts.slug}` : site.label ?? (site.locator.owner || site.locator.slot) : "Previous location",
          current: place(site?.locator), previous: place(edge.previous ?? edge.locator), informational: false, selectionId: null, ref: null,
        })),
      };
      const transition = removed ? contentHash([group.id, "removed", canonicalContract(before.contract),
        edges.map(({ before: edge }) => JSON.stringify([edge.role, semanticLocation(edge.locator), edge.locator.fingerprint])).sort()]) : current && !missing && !mismatch && (changes.length || moved || reverted) ? contentHash([
        group.id, semanticLocation(current.pal), canonicalContract(before.contract), canonicalContract(current.contract),
        edges.map(({ before: edge, current: site, candidates }) => JSON.stringify([
          edge.role, semanticLocation(edge.previous ?? edge.locator),
          site ? [semanticLocation(site.locator), site.locator.fingerprint, canonicalContract(site.facts)] : null,
          candidates.map(({ locator }) => JSON.stringify(semanticLocation(locator))).sort(),
        ])).sort(),
      ]) : null;
      const renamed: [string, string] | null = current && slug && nextSlug && slug !== nextSlug
        ? [JSON.stringify(semanticLocation(before.pal)), JSON.stringify(semanticLocation(current.pal))]
        : null;
      return [{ group, renamed, owner: current?.pal.owner ?? before.pal.owner, evidenceKeys, transition,
        slugs: [...new Set([slug, nextSlug].filter((item): item is string => !!item))] }];
    });
  return { changes };
}

export function changeLines(groups: ChangeGroup[], details: boolean, childDetail?: (child: ChangeChild) => string[]): string[] {
  if (!groups.length) return [];
  const where = (location: Place) => `${location.path}:${location.line}`;
  const buckets = new Map<string, ChangeGroup[]>();
  for (const group of groups) {
    const heading = group.case ? cases[group.case] : "Related changes";
    const bucket = buckets.get(heading);
    if (bucket) bucket.push(group);
    else buckets.set(heading, [group]);
  }
  return ["", `Changes · ${groups.length} starting point${groups.length === 1 ? "" : "s"}`,
    ...[...buckets].flatMap(([heading, bucket]) => [
      `  ${heading}`,
      ...bucket.flatMap((group) => {
        const anchor = group.current.pal ?? group.previous.pal ?? group.current.code ?? group.previous.code;
        return [
          `    ${group.title}${anchor ? ` · ${where(anchor)}` : ""}`,
          ...(details ? [
            ...(group.current.code ? [`      Current code: ${where(group.current.code)}`] : []),
            ...(group.previous.code ? [`      Previous code: ${where(group.previous.code)}`] : []),
            ...group.changes.map(({ field, before, after }) => `      Changed ${field}: ${String(before)} → ${String(after)}`),
            ...group.candidates.map((candidate) => `      Candidate: ${where(candidate)}`),
          ] : []),
          ...group.children.filter(({ kind }) => details || kind === "implementation" || kind === "diagnostic").flatMap((child) => {
            const { kind, title, current, previous, selectionId, select } = child;
            return [
              `      ${kind[0]!.toUpperCase() + kind.slice(1)} · ${!details && kind === "diagnostic" ? title.split(" · ")[0] : title}${current ? ` · ${where(current)}` : previous ? ` · Previous: ${where(previous)}` : ""}${details && selectionId ? ` · Select: ${select ?? selectionId}` : ""}`,
              ...(details && childDetail ? childDetail(child) : []),
            ];
          }),
          `      Next: ${group.next}`,
        ];
      }),
    ]),
  ];
}
