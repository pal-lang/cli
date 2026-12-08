import { anchorAcceptId, intentAcceptId, palAcceptId, stageAcceptId } from "./acceptance.js";
import type { Source } from "../config/config.js";
import type { CodeSymbol } from "../language/contract.js";
import { joined } from "../language/markers.js";
import type { Code } from "../model/codes.js";
import type { Expression, Item, StageKind } from "../parser/ast.js";
import type { Finding, OrphanedAnchor } from "./conformance.js";
import { dependencyImpacts, type ImpactHop } from "./dependency-impact.js";
import { isRequired, type MappedDeclaration, type SymbolRef } from "./declarations.js";
import { moduleId, signatureOf, symbolId } from "./ids.js";
import { type CandidateSpan, declaredIntents, type IntentState, type MappedIntent, type MissingProof, type StaleMarker } from "./intents.js";
import { type Mapping, palFileId } from "./mapping.js";
import type { RefSide } from "./ref-graph.js";
import { isConstructor } from "./refs.js";
import type { PendingReason, ResolvedReference } from "./resolve.js";
import { fingerprints, type IntentPrint, type StagePrint } from "./tripwire.js";
import { unitDiff, units, type UnitLine } from "./units.js";
import { isMapPath, isWorkspaceMap, type WorkspaceFile } from "./workspace.js";

export type ImplementKind =
  | "stage_pending"
  | "unresolved"
  | "decl_missing"
  | "module_missing"
  | "signature_mismatch"
  | "members_mismatch"
  | "value_mismatch"
  | "surface_exceeded"
  | "intent_unplaced"
  | "marker_stale"
  | "proof_missing";

export type ReviewKind = "span_changed" | "anchor_orphaned" | "dependency_impact";

export interface PalLocation {
  /** The PAL file, repository-relative. */
  file: string;
  /** `null` for a declaration the working tree no longer has. */
  line: number | null;
  /** The declaration id, or the PAL file id for its top-level lines. */
  decl: string;
}

export interface CodeLocation {
  /** `@backend/checkout/service.py`. */
  file: string;
  /** `@backend/checkout/service::CheckoutService.submit_order`; the module for top-level code; `null` when no symbol applies. */
  symbol: string | null;
  /** First and last line; `null` when no symbol applies. */
  range: [number, number] | null;
}

export interface StageTarget {
  id: string;
  range: [number, number];
  /** The name and parameters as the code writes them. */
  signature: string;
}

export interface StageInfo {
  /** As written, with its kind mark. */
  text: string;
  kind: StageKind;
  /** The position in its flow; the input is 0. */
  index: number;
  /** The neighbours as written: a stage, the input, a literal, or `...`; `null` at the ends. */
  after: string | null;
  before: string | null;
  /** The symbol it maps to; `null` for an anchor or when it does not map. */
  target: StageTarget | null;
}

export interface DependencyImpact {
  slug: string;
  pal: PalLocation;
  path: ImpactHop[];
  proof_tests: { file: string; test: string }[];
  accept_id: string;
}

/** A worklist item as `status` prints it; the field names are the JSON's. */
export interface WorkItem {
  /** Direct users of the affected symbol in a detailed status report. */
  refs?: RefSide;
  impacts?: DependencyImpact[];
  kind: ImplementKind | ReviewKind;
  /** For `stage_pending`. */
  reason?: PendingReason;
  /** The matching code; `span_changed` has none. */
  code_ref?: Code;
  pal?: PalLocation;
  /** The unit that holds the PAL location, when it differs from the base mapping. */
  pal_diff?: string;
  /** Stable identifier for a comparison finding. */
  accept_id?: string;
  code?: CodeLocation;
  stage?: StageInfo;
  /** For intent and proof items. */
  intent?: { slug: string; prove: boolean; state: IntentState };
  /** For proof items about one case: `id` is `<slug>/<case>`; `written` is false for agent cases. */
  proof_case?: { id: string; text: string; written: boolean };
  /** For `span_changed` on a proven intent: its proof tests, the test file repository-relative. */
  proof_tests?: { file: string; test: string }[];
  /** Slugs, each once: inherited, module-level, those of the enclosing declarations, then those whose governed span holds the first line of `code`. */
  governing_intents: string[];
  action: string;
}

/** A unit whose text differs from the base mapping: a declaration's own lines or a PAL file's top-level lines. */
export interface PalChange {
  pal: PalLocation;
  pal_diff: string;
  accept_id: string;
}

export interface Worklist {
  /** State-based: where real code does not honour PAL now. */
  implement: WorkItem[];
  /** Change-based: what changed since the base mapping. */
  review: WorkItem[];
  impact_limited?: number;
  /** The changed symbols whose dependency search stopped at its limit, by id. */
  impact_limited_at?: string[];
  pal_changes: PalChange[];
}

/**
 * The worklist of a mapping against its base mapping. Without a
 * base (`null`), the base is empty: every unit is a PAL change and every
 * review item shows.
 */
export function implementationWorklist(mapping: Mapping): WorkItem[] {
  return new Builder(mapping, null, new Map()).implement();
}

export function buildWorklist(mapping: Mapping, base: Mapping | null = null): Worklist {
  const changes = palChanges(mapping, base);
  const builder = new Builder(mapping, base, new Map(changes.map(({ pal, pal_diff }) => [pal.decl, pal_diff])));
  const impact = builder.impacts();
  return {
    implement: builder.implement(),
    review: [...builder.review(), ...impact.items],
    ...(impact.limited ? { impact_limited: impact.limited, impact_limited_at: impact.limitedAt } : {}),
    pal_changes: changes,
  };
}

export function dependencyReviewAction(impacts: readonly DependencyImpact[]): string {
  const review = "Inspect the call path and confirm each affected intent still holds.";
  return impacts.some(({ proof_tests }) => proof_tests.length)
    ? `${review} Run the listed proof tests.`
    : review;
}

/** One display row per changed symbol, after filtering independent acceptance records. */
export function groupImpactReview(items: readonly WorkItem[]): WorkItem[] {
  const stages = new Map<string, WorkItem>();
  const groups = new Map<string, WorkItem>();
  const shown = items.filter((item) => item.kind !== "dependency_impact");
  const identity = (code: CodeLocation) => JSON.stringify([code.file, code.symbol]);
  for (const item of shown) {
    if (item.kind !== "span_changed" || !item.stage?.target || !item.code) continue;
    stages.set(identity(item.code), item);
  }
  for (const item of items) {
    if (item.kind !== "dependency_impact" || !item.code || !item.impacts) continue;
    const id = identity(item.code);
    const stage = stages.get(id);
    let group = groups.get(id);
    if (!group) {
      group = { ...(stage ?? item), impacts: [] };
      groups.set(id, group);
      if (stage) shown[shown.indexOf(stage)] = group;
      else shown.push(group);
    }
    group.impacts!.push(...item.impacts);
    if (!stage && group.impacts!.length > 1) delete group.accept_id;
  }
  for (const group of groups.values()) {
    if (group.kind === "dependency_impact") group.action = dependencyReviewAction(group.impacts!);
  }
  return shown;
}

/** Current normal PAL units, also used when inheritance drops entries now equal to the base. */
export function palUnits(mapping: Mapping | null): Map<string, { pal: PalLocation; lines: UnitLine[] }> {
  const found = new Map<string, { pal: PalLocation; lines: UnitLine[] }>();
  for (const file of mapping?.workspace.files ?? []) for (const unit of units(file.parse)) {
    const decl = unitId(mapping!, file, unit.name);
    found.set(palAcceptId(decl), { pal: { file: file.path, line: unit.line, decl }, lines: unit.lines });
  }
  return found;
}

function palChanges(mapping: Mapping, base: Mapping | null): PalChange[] {
  const before = palUnits(base);
  const now = palUnits(mapping);
  const changes: PalChange[] = [];
  for (const id of new Set([...now.keys(), ...before.keys()])) {
    const current = now.get(id);
    const previous = before.get(id);
    const lines = current?.lines ?? [];
    const diff = unitDiff(previous?.lines ?? [], lines);
    if (!diff) continue;
    const pal = current?.pal ?? { ...previous!.pal, line: null };
    changes.push({ pal, pal_diff: diff, accept_id: id });
  }
  return changes;
}

function unitId(mapping: Mapping, file: WorkspaceFile, name: string): string {
  const source = mapping.workspace.config?.sources.find((candidate) => candidate.alias === file.source) ?? null;
  const id = palFileId(file, source);
  return name ? `${id}::${name}` : id;
}

const BLOCKS = new Set<MappedDeclaration["node"]["type"]>(["routine", "class", "data", "enum", "protocol"]);

class Builder {
  #current: ReturnType<typeof fingerprints> | undefined;
  readonly #mapping: Mapping;

  /** Whether a code symbol is a constructor, by its language plugin's `constructors`, so a hint says where it is declared. */
  #isConstructor(ref: { file: string; id: string }): boolean {
    const symbol = this.#mapping.catalog.get(ref.file)?.scan.symbols.find(({ id }) => id === ref.id);
    return symbol !== undefined && isConstructor(this.#mapping.index, ref.file, symbol);
  }

  /** Whether a code symbol is a class, so a hint names the right declaration. */
  #isClass(ref: { file: string; id: string }): boolean {
    return this.#mapping.catalog.get(ref.file)?.scan.symbols.find(({ id }) => id === ref.id)?.kind === "class";
  }
  readonly #base: Mapping | null;
  readonly #diffs: ReadonlyMap<string, string>;
  readonly #sources: ReadonlyMap<string, Source>;
  readonly #declarations: ReadonlyMap<string, MappedDeclaration>;
  /** PAL files by path and by id. */
  readonly #files = new Map<string, WorkspaceFile>();
  readonly #fileIds = new Map<string, string>();
  /** Real files by the `@alias/…` form items name them in. */
  readonly #repoPaths = new Map<string, string>();

  constructor(mapping: Mapping, base: Mapping | null, diffs: ReadonlyMap<string, string>) {
    this.#mapping = mapping;
    this.#base = base;
    this.#diffs = diffs;
    this.#sources = new Map((mapping.workspace.config?.sources ?? []).map((source) => [source.alias, source]));
    this.#declarations = new Map(mapping.declarations.map((declaration) => [declaration.id, declaration]));
    for (const file of mapping.workspace.files) {
      const id = palFileId(file, file.source ? (this.#sources.get(file.source) ?? null) : null);
      this.#files.set(file.path, file);
      this.#files.set(id, file);
      this.#fileIds.set(file.path, id);
    }
  }

  implement(): WorkItem[] {
    const items: { item: WorkItem; col: number }[] = [];
    const add = (item: WorkItem, col = 1) => items.push({ item, col });

    for (const file of this.#mapping.workspace.files) {
      if (file.expected === null) continue;
      add(
        this.#item(file.path, 1, this.#fileIds.get(file.path)!, {
          kind: "module_missing",
          code_ref: "E203",
          action: `Create ${file.expected}, or move the PAL file to the mirrored path of the real file.`,
        }),
      );
    }

    for (const reference of this.#mapping.references) {
      if (reference.implementation?.state === "pending") add(this.#stagePending(reference, reference.implementation.reason), reference.pos.col);
      else if (reference.fix !== null) add(this.#unresolved(reference), reference.pos.col);
    }

    for (const declaration of this.#mapping.declarations) {
      const covered = this.#covered(declaration.file);
      if (declaration.symbol !== null || declaration.holds || covered === null || !isRequired(declaration.node)) continue;
      add(
        this.#item(declaration.file, declaration.node.pos.line, declaration.id, {
          kind: "decl_missing",
          code_ref: "E204",
          code: { file: this.#codeFile(covered), symbol: null, range: null },
          action: `Implement ${declaration.qualifiedName} in ${covered}, or, if you renamed it in code, rename its routine line in PAL to match (a rename is a fix).${this.#namedAt(declaration)}`,
        }),
        declaration.node.pos.col,
      );
    }

    for (const finding of this.#mapping.findings) add(this.#finding(finding), finding.pos.col);

    const seen = new Set<string>();
    for (const intent of this.#mapping.intents.intents) {
      if (seen.has(intent.slug)) continue;
      seen.add(intent.slug);
      if (intent.state === "stated" && intent.under.length === 0) add(this.#unplaced(intent), intent.intent.pos.col);
    }
    for (const stale of this.#mapping.intents.stale) add(this.#stale(stale));
    for (const missing of this.#mapping.intents.missing) add(this.#missing(missing), missing.case?.pos.col ?? 1);

    return items
      .sort((a, b) => compareLocations(a.item.pal, b.item.pal) || a.col - b.col)
      .map(({ item }) => item);
  }

  review(): WorkItem[] {
    const before = new Set((this.#base?.orphanedAnchors ?? []).map((anchor) => anchorAcceptId(anchor.file, anchor.in, anchor.name)));
    const orphaned = this.#mapping.orphanedAnchors.filter((anchor) => !before.has(anchorAcceptId(anchor.file, anchor.in, anchor.name))).map((anchor) => this.#orphaned(anchor));
    return [...new Map([...this.#changed(), ...orphaned].map((item) => [item.accept_id!, item])).values()];
  }

  impacts(): { items: WorkItem[]; limited: number; limitedAt: string[] } {
    if (!this.#base) return { items: [], limited: 0, limitedAt: [] };
    const { seeds, limited, limitedAt = [] } = dependencyImpacts(this.#mapping, this.#base, (this.#current ??= fingerprints(this.#mapping)).intents);
    const items = seeds.flatMap(({ symbol, evidence }) => evidence.map(({ intent, path }): WorkItem => {
      const id = `impact:${JSON.stringify([symbol.file, symbol.id, intent.slug])}`;
      const pal = { file: intent.file, line: intent.intent.pos.line, decl: intent.block };
      const proof_tests = unique(intent.cases.flatMap(({ tests }) => tests.map(({ file, test }) => ({ file, test }))));
      const impacts = [{ slug: intent.slug, pal, path, proof_tests, accept_id: id }];
      return {
        kind: "dependency_impact", accept_id: id, pal, code: this.#code(symbol),
        governing_intents: [], impacts, action: dependencyReviewAction(impacts),
      };
    }));
    return { items, limited, limitedAt: limitedAt.map(({ file, id }) => symbolId(this.#mapping, file, id)) };
  }

  /**
   * Review: one `span_changed` per intent or stage whose governed
   * code hashes differently from the base mapping, in PAL order. Without a
   * base, all current governed content is new and can be reviewed.
   */
  #changed(): WorkItem[] {
    const now = this.#current ??= fingerprints(this.#mapping);
    const then = this.#base ? fingerprints(this.#base) : { intents: new Map<string, IntentPrint>(), stages: new Map<string, StagePrint>() };
    const items: { item: WorkItem; col: number }[] = [];
    for (const [slug, print] of now.intents) {
      if (print.spans.length === 0 || then.intents.get(slug)?.hash === print.hash) continue;
      items.push({ item: this.#intentChanged(print, then.intents.get(slug)), col: print.intent.intent.pos.col });
    }
    for (const [key, print] of now.stages) {
      if (then.stages.get(key)?.hash === print.hash) continue;
      items.push({ item: this.#stageChanged(key, print, then.stages.get(key)), col: print.reference.pos.col });
    }
    return items.sort((a, b) => compareLocations(a.item.pal, b.item.pal) || a.col - b.col).map(({ item }) => item);
  }

  #intentChanged(print: IntentPrint, before: IntentPrint | undefined): WorkItem {
    const { intent } = print;
    const seen = new Set((before?.spans ?? []).map((span) => `${span.file}:${span.hash}`));
    const fresh = print.spans.filter((candidate) => !seen.has(`${candidate.file}:${candidate.hash}`));
    const span = fresh.find((candidate) => candidate.from === "marker") ?? fresh[0] ?? print.spans[0]!;
    const proven = intent.intent.prove || intent.intent.cases.length > 0;
    const tests = proven ? unique(intent.cases.flatMap((item) => item.tests.map((test) => ({ file: test.file, test: test.test })))) : [];
    const run = tests.length > 0 ? `; run proof tests: ${tests.map((test) => `${test.file}::${test.test}`).join(", ")}` : "";
    return this.#item(intent.file, intent.intent.pos.line, intent.block, {
      kind: "span_changed",
      accept_id: intentAcceptId(intent.slug),
      code: this.#rangeCode(span.file, span.start, span.end),
      intent: this.#intentInfo(intent.slug),
      ...(tests.length > 0 ? { proof_tests: tests } : {}),
      action: `Confirm [${intent.slug}] still holds${run}.`,
    });
  }

  #stageChanged(key: string, print: StagePrint, before: StagePrint | undefined): WorkItem {
    const seen = new Set((before?.ranges ?? []).map((range) => `${range.file}:${range.hash}`));
    const range = print.ranges.find((candidate) => !seen.has(`${candidate.file}:${candidate.hash}`)) ?? print.ranges[0]!;
    const { reference } = print;
    return this.#item(reference.file, reference.pos.line, reference.owner, {
      kind: "span_changed",
      accept_id: stageAcceptId(key),
      code: print.symbol ? this.#code(print.symbol) : this.#rangeCode(range.file, range.start, range.end),
      stage: this.#stage(reference),
      action: `Confirm ${stageName(reference.text)} still does what its name in PAL says.`,
    });
  }

  // Items.

  #stagePending(reference: ResolvedReference, reason: PendingReason): WorkItem {
    const name = display(reference);
    const where = this.#function(reference.owner);
    const { previous, next } = this.#neighbours(reference);
    const place = [previous && `after ${previous}`, next && `before ${next}`].filter(Boolean).join(" and ");
    const anchored = reference.kind === "anchored";
    const action = reason === "anchor_elsewhere" ? this.#anchorElsewhere(reference, name, where, place) : {
      missing: anchored
        ? `Add pal-anchor: ${name} inside ${where} around the code that performs it${place ? `, ${place}` : ""}.`
        : `Call ${name} inside ${where}${place ? ` ${place}` : ""}.`,
      out_of_order: `Move ${anchored ? `pal-anchor: ${name}` : `the call to ${name}`} in ${where} to ${place || "after the stages written before it"}.`,
    }[reason];
    const code_ref = ({ missing: "E301", out_of_order: "E302", anchor_elsewhere: "E303" } as const)[reason];
    return this.#stageItem(reference, { kind: "stage_pending", reason, code_ref, action });
  }

  #anchorElsewhere(reference: ResolvedReference, name: string, where: string, place: string): string {
    const anchor = reference.targets.find((target) => target.kind === "anchor");
    const parts = anchor && this.#mapping.catalog.get(anchor.file)?.scan.markers
      .filter((marker) => marker.kind === "anchor" && marker.name === anchor.name && marker.span);
    const owners = parts?.length ? [...new Set(parts.map((marker) => marker.in))] : anchor ? [anchor.in] : [];
    const locations = series(owners.map((owner) => owner ?? "the top-level code"));
    const existing = locations ? `pal-anchor: ${name} already marks code in ${locations}.` : `pal-anchor: ${name} is outside ${where}.`;
    return `${existing} If ${where} already calls a shared helper for this step, use that callable as the PAL stage. Otherwise, use a distinct anchor for its inline region${place ? ` (${place})` : ""} and update the PAL stage.`;
  }

  /** Other PAL lines that name a declaration (a flow stage `::render_todos_csv`): a rename renames them too. */
  #namedAt(declaration: { id: string; qualifiedName: string }): string {
    const name = declaration.qualifiedName.split(".").at(-1)!;
    const sites = this.#mapping.references.filter((reference) => reference.targets.some((target) => target.kind === "declaration" && target.id === declaration.id) ||
      (reference.targets.length === 0 && reference.text.replace(/^[:&]+/, "").split(/::|\./).at(-1) === name))
      .map((reference) => `${reference.file}:${reference.pos.line} (${reference.text})`);
    const unique = [...new Set(sites)];
    return unique.length ? ` PAL also names it at ${unique.join(", ")}: rename those with it.` : "";
  }

  #unresolved(reference: ResolvedReference): WorkItem {
    const hint = reference.hint ? `, or write ${reference.hint} in PAL, which resolves` : "";
    return this.#stageItem(reference, { kind: "unresolved", code_ref: "E202", action: `${reference.fix}${hint}.` });
  }

  #stageItem(reference: ResolvedReference, fields: Pick<WorkItem, "kind" | "code_ref" | "action"> & { reason?: PendingReason }): WorkItem {
    const code = this.#ownerCode(reference.owner);
    return this.#item(reference.file, reference.pos.line, reference.owner, {
      ...fields,
      ...(code ? { code } : {}),
      stage: this.#stage(reference),
    });
  }

  #finding(finding: Finding): WorkItem {
    const owner = this.#declarations.get(finding.owner);
    const name = owner?.qualifiedName ?? finding.owner;
    const code = finding.symbol ? this.#code(finding.symbol) : undefined;
    const base = { code_ref: finding.code, ...(code ? { code } : {}) };
    switch (finding.kind) {
      case "signature_mismatch": {
        const parts = [finding.parameters && `Change ${name} parameters to ${finding.parameters}`, finding.async && (finding.parameters ? "make it async" : `Make ${name} async`)].filter(Boolean);
        return this.#item(finding.file, finding.pos.line, finding.owner, { ...base, kind: "signature_mismatch", action: `${parts.join(" and ")}, or, if the code is right, change the PAL routine line to match it (a fix: review lists the signature change).` });
      }
      case "members_mismatch":
        return this.#item(finding.file, finding.pos.line, finding.owner, { ...base, kind: "members_mismatch", action: `Add ${finding.member} to ${finding.symbol?.id ?? name}.` });
      case "value_mismatch":
        return this.#item(finding.file, finding.pos.line, finding.owner, { ...base, kind: "value_mismatch", action: `Change ${name} in ${finding.symbol?.file} to ${finding.literal}.` });
      case "surface_exceeded":
        return this.#item(finding.file, finding.pos.line, finding.owner, {
          ...base,
          kind: "surface_exceeded",
          code: this.#code(finding.extra),
          action: `Make ${finding.extra.id} private, or write it in its PAL file as a declaration (e.g. ${this.#isClass(finding.extra) ? "class" : "routine"} ${finding.extra.id.split(".").at(-1)}${this.#isClass(finding.extra) ? "" : "(...)"}; capture adds only marked code), or ... in its block; declaring it needs no approval (it is the map), but new behavior the product decides (a new endpoint, a bulk delete) is an intent to propose to the human${this.#isConstructor(finding.extra) ? ` (routine ${finding.extra.id.split(".").at(-1)}(...) under its class)` : ""}; a declared class also needs its public members, or ... in its block (pal-cli docs writing/declarations).`,
        });
    }
  }

  #unplaced(intent: MappedIntent): WorkItem {
    const candidate = intent.candidate;
    const over = candidate && candidate.stages.length > 0 ? `, over the code of ${series(candidate.stages.map(stageName))}` : "";
    return this.#item(intent.file, intent.intent.pos.line, intent.block, {
      kind: "intent_unplaced",
      code_ref: "E401",
      ...(candidate ? { code: this.#candidateCode(candidate) } : {}),
      intent: this.#intentInfo(intent.slug),
      action: this.#unplacedAction(intent, over),
    });
  }

  /**
   * What clears an intent with no marker that nothing serves, by where it is written: a story (the workspace map) is
   * broken down, never marked; an intent in another map is broken down or marked; a decision in a module file is marked.
   */
  #unplacedAction(intent: MappedIntent, over: string): string {
    const place = `place pal-intent: ${intent.marker} above the code that enforces it${over}`;
    const down = `Break it down: write the intents that serve it, each with ^^ [${intent.slug}] under it`;
    if (isWorkspaceMap(intent.file)) return `${down} (pal-cli docs workflow/storyboard).`;
    if (isMapPath(intent.file)) return `${down}; or ${place}.`;
    return `P${place.slice(1)}.`;
  }

  #stale(stale: StaleMarker): WorkItem {
    const file = this.#codeFile(stale.file);
    const over = stale.stages.length > 0 ? `, with its span over the code of ${series(stale.stages.map(stageName))}` : "";
    const written = stale.case === null ? null : this.#intent(stale.slug)?.intent.cases.find((item) => item.name === stale.case);
    return this.#item(stale.pal.file, stale.pal.line, stale.pal.decl, {
      kind: "marker_stale",
      code_ref: "E404",
      code: { file, symbol: stale.in ? `${moduleId(this.#mapping, file)}::${stale.in}` : moduleId(this.#mapping, file), range: [stale.line, stale.line] },
      intent: this.#intentInfo(stale.slug),
      ...(written ? { proof_case: { id: `${stale.slug}/${written.name}`, text: joined(written.text) ?? "", written: true } } : {}),
      action: `Update ${stale.written} at ${file}:${stale.line} to ${stale.expected}${over}.`,
    });
  }

  /** Where a proof tag names this intent with an unwritten case (E502), most often a typo of the missing case. */
  #misspelled(slug: string): string | null {
    const found = this.#mapping.diagnostics.find(({ code, message }) => code === "E502" && message.includes(`\`[${slug}]\` has no written case`));
    return found ? `${found.file}:${found.line}` : null;
  }

  #missing(missing: MissingProof): WorkItem {
    const where = missing.tests.length > 0 ? missing.tests.join(" or ") : "a test file";
    const written = missing.case;
    // A renamed intent: its tests still carry the old slug (E502), so the case has a test already.
    const retagged = written ? this.#oldSlugTags(written.name) : [];
    const expected = written ? `pal-proof: ${missing.slug}/${written.name} ${joined(written.text)}` : "";
    const action = retagged.length
      ? `${retagged.map(({ path, line, id }) => `${path}:${line} tags pal-proof: ${id}`).join("; ")}, a slug PAL does not have (E502: renamed or misspelled); this case belongs to [${missing.slug}]. ` +
        `Change the tag to ${expected} and check that the test still asserts the case. Do not write a new test.`
      : written && this.#misspelled(missing.slug)
      ? `A test tags [${missing.slug}] with a case PAL does not write (E502 at ${this.#misspelled(missing.slug)}): fix that tag to ${expected} rather than writing a new test.`
      : written
      ? `Write a test in ${where} tagged ${expected}, asserting it.`
      : `Add ${missing.needed} more ${missing.needed === 1 ? "case" : "cases"} to ${missing.slug}: tag each test pal-proof: ${missing.slug}/<a name for the behaviour>, without text.`;
    const first = retagged[0];
    return this.#item(missing.pal.file, missing.pal.line, missing.pal.decl, {
      kind: "proof_missing",
      code_ref: "E501",
      ...(first ? { code: { file: first.file, symbol: null, range: [first.line, first.line] } } : {}),
      intent: this.#intentInfo(missing.slug),
      ...(written ? { proof_case: { id: `${missing.slug}/${written.name}`, text: joined(written.text) ?? "", written: true } } : {}),
      action,
    });
  }

  /** Proof tags in tests that name this case under a slug PAL does not have: the slug of a renamed intent. */
  #oldSlugTags(name: string): { file: string; path: string; line: number; id: string }[] {
    const found: { file: string; path: string; line: number; id: string }[] = [];
    for (const file of this.#mapping.catalog.values()) {
      if (!file.test) continue;
      for (const marker of file.scan.markers) {
        if (marker.kind !== "proof") continue;
        for (const entry of marker.cases) {
          if (entry.case === name && !this.#intent(entry.slug)) found.push({ file: this.#codeFile(file.path), path: file.path, line: marker.line, id: `${entry.slug}/${entry.case}` });
        }
      }
    }
    return found;
  }

  #intent(slug: string): MappedIntent | undefined {
    return this.#mapping.intents.intents.find((intent) => intent.slug === slug);
  }

  #intentInfo(slug: string): NonNullable<WorkItem["intent"]> {
    const intent = this.#intent(slug);
    return { slug, prove: intent?.intent.prove ?? false, state: intent?.state ?? "stated" };
  }

  /** Lines of a real file, in the innermost symbol that holds them, else in the module. */
  #rangeCode(path: string, start: number, end: number): CodeLocation {
    const file = this.#codeFile(path);
    let best: CodeSymbol | undefined;
    for (const symbol of this.#mapping.catalog.get(path)?.scan.symbols ?? []) {
      if (symbol.range.start.line > start || symbol.range.end.line < end) continue;
      if (!best || symbol.range.start.line >= best.range.start.line) best = symbol;
    }
    return { file, symbol: best ? `${moduleId(this.#mapping, file)}::${best.id}` : moduleId(this.#mapping, file), range: [start, end] };
  }

  #candidateCode(candidate: CandidateSpan): CodeLocation {
    const file = this.#codeFile(candidate.file);
    return { file, symbol: candidate.in ? `${moduleId(this.#mapping, file)}::${candidate.in}` : moduleId(this.#mapping, file), range: candidate.range };
  }

  #orphaned(anchor: OrphanedAnchor): WorkItem {
    const file = this.#codeFile(anchor.file);
    const id = anchorAcceptId(anchor.file, anchor.in, anchor.name);
    const fields: Omit<WorkItem, "governing_intents"> = {
      kind: "anchor_orphaned",
      code_ref: "W601",
      accept_id: id,
      code: { file, symbol: anchor.in ? `${moduleId(this.#mapping, file)}::${anchor.in}` : moduleId(this.#mapping, file), range: [anchor.line, anchor.end] },
      action: `Remove pal-anchor: ${anchor.name}, or reference it in PAL as &${anchor.name}.`,
    };
    const pal = this.#mapping.workspace.files.find((candidate) => candidate.covers === anchor.file);
    if (!pal) return { ...fields, governing_intents: [] };
    const declaration = anchor.in ? this.#mapping.declarations.find((candidate) => candidate.symbol?.file === anchor.file && candidate.symbol.id === anchor.in) : undefined;
    return this.#item(pal.path, declaration?.node.pos.line ?? 1, declaration?.id ?? this.#fileIds.get(pal.path)!, fields);
  }

  /** An item at a PAL location, with the location's governing intents and its unit's `pal_diff`. */
  #item(file: string, line: number, decl: string, fields: Omit<WorkItem, "pal" | "governing_intents">): WorkItem {
    const diff = this.#diffs.get(this.#unit(decl));
    const { kind, reason, code_ref, ...rest } = fields;
    const range = rest.code?.range;
    const at = range ? { file: this.#repoPaths.get(rest.code!.file) ?? rest.code!.file, line: range[0] } : null;
    return {
      kind,
      ...(reason ? { reason } : {}),
      ...(code_ref ? { code_ref } : {}),
      pal: { file, line, decl },
      ...(diff ? { pal_diff: diff } : {}),
      ...rest,
      governing_intents: this.#governing(file, decl, at),
    };
  }

  // Locations.

  /** The unit that holds a declaration: itself when it has a block, else its nearest block ancestor, else its PAL file. */
  #unit(decl: string): string {
    for (let declaration = this.#declarations.get(decl); declaration; declaration = declaration.parent ? this.#declarations.get(declaration.parent) : undefined) {
      if (BLOCKS.has(declaration.node.type)) return declaration.id;
    }
    const declaration = this.#declarations.get(decl);
    return declaration ? this.#fileIds.get(declaration.file)! : decl;
  }

  /** Governing intents: inherited, module-level, each enclosing declaration's intents, outermost first, then those whose governed span holds `at`. */
  #governing(path: string, decl: string, at: { file: string; line: number } | null): string[] {
    const file = this.#files.get(path);
    if (!file) return [];
    const chain: MappedDeclaration[] = [];
    for (let declaration = this.#declarations.get(decl); declaration; declaration = declaration.parent ? this.#declarations.get(declaration.parent) : undefined) chain.unshift(declaration);
    const slugs = [...file.inherited.map(({ intent }) => intent.slug), ...declaredIntents(file, chain, this.#mapping.declarations).map(({ intent }) => intent.slug)];
    if (at) {
      for (const intent of this.#mapping.intents.intents) {
        if (intent.spans.some((span) => span.file === at.file && span.start <= at.line && at.line <= span.end)) slugs.push(intent.slug);
      }
    }
    return [...new Set(slugs)];
  }

  /** The routine a stage's owner maps to, or the top-level code of the covered file. */
  #function(owner: string): string {
    const declaration = this.#declarations.get(owner);
    if (declaration) return declaration.qualifiedName;
    const file = this.#files.get(owner);
    return `the top-level code of ${file?.covers ?? file?.expected ?? owner}`;
  }

  #ownerCode(owner: string): CodeLocation | undefined {
    const declaration = this.#declarations.get(owner);
    if (declaration) return declaration.symbol ? this.#code(declaration.symbol) : undefined;
    const covered = this.#files.get(owner)?.covers;
    if (!covered) return undefined;
    const file = this.#codeFile(covered);
    return { file, symbol: moduleId(this.#mapping, file), range: null };
  }

  #code(ref: SymbolRef): CodeLocation {
    const symbol = this.#symbol(ref);
    const file = this.#codeFile(ref.file);
    return { file, symbol: `${moduleId(this.#mapping, file)}::${ref.id}`, range: symbol ? [symbol.range.start.line, symbol.range.end.line] : null };
  }

  #symbol(ref: SymbolRef): CodeSymbol | undefined {
    return this.#mapping.catalog.get(ref.file)?.scan.symbols.find((symbol) => symbol.id === ref.id);
  }

  /** A real file by its source: `@backend/checkout/service.py`. */
  #codeFile(path: string): string {
    const alias = this.#mapping.catalog.get(path)?.source;
    const source = alias ? this.#sources.get(alias) : [...this.#sources.values()].find((candidate) => candidate.path === "." || path.startsWith(`${candidate.path}/`));
    // A test file of a source sits outside its path (backend/tests for backend/app): its repository path, not a cut one.
    if (!source || (source.path !== "." && !path.startsWith(`${source.path}/`))) return path;
    const file = `@${source.alias}/${source.path === "." ? path : path.slice(source.path.length + 1)}`;
    this.#repoPaths.set(file, path);
    return file;
  }

  #covered(palFile: string): string | null {
    const covers = this.#files.get(palFile)?.covers ?? null;
    return covers && this.#mapping.catalog.has(covers) ? covers : null;
  }

  // Stages.

  #stage(reference: ResolvedReference): StageInfo {
    const [flow, index] = reference.key.slice(reference.key.lastIndexOf("@") + 1).split(".").map(Number) as [number, number];
    const positions = this.#flow(reference.owner, flow);
    const text = (position: number) => {
      const item = positions[position];
      if (!item) return null;
      return item.type === "ref" ? item.text : item.type === "literal" ? item.value : "...";
    };
    const mapped = reference.targets.flatMap((target): SymbolRef[] =>
      target.kind === "declaration" && target.symbol ? [target.symbol] : target.kind === "symbol" ? [{ file: target.file, id: target.id }] : [],
    )[0];
    const symbol = mapped && this.#symbol(mapped);
    const target = mapped && symbol ? { id: this.#code(mapped).symbol!, range: [symbol.range.start.line, symbol.range.end.line] as [number, number], signature: signatureOf(symbol) } : null;
    return { text: reference.text, kind: reference.kind!, index, after: index > 0 ? text(index - 1) : null, before: text(index + 1), target };
  }

  /** The input and stages of the owner's `flow`-th flow, as the resolver counts flows in a block. */
  #flow(owner: string, flow: number): Exclude<Expression, { type: "flow" }>[] {
    const declaration = this.#declarations.get(owner);
    const items = declaration ? body(declaration) : (this.#files.get(owner)?.parse.file.items ?? []);
    const flows = items.flatMap((item) => (item.type === "statement" && item.expression?.type === "flow" ? [item.expression] : []));
    const found = flows[flow];
    return found ? [found.input, ...found.stages] : [];
  }

  /** The nearest call stages of the same owner before and after, across its statements. */
  #neighbours(reference: ResolvedReference): { previous: string | null; next: string | null } {
    const calls = this.#mapping.references.filter((other) => other.owner === reference.owner && other.call && (other.role === "input" || other.role === "stage"));
    const at = calls.indexOf(reference);
    const previous = calls[at - 1];
    const next = calls[at + 1];
    return { previous: previous ? display(previous) : null, next: next ? display(next) : null };
  }
}

function body(declaration: MappedDeclaration): readonly Item[] {
  return "body" in declaration.node && declaration.node.body ? declaration.node.body : [];
}

/** A stage's name in an action: an anchor's name, a shared stage without its leading `::`, others as written. */
function display(reference: ResolvedReference): string {
  return reference.text.replace(/^(?:&|::)/, "");
}

/** `a`, `a and b`, `a, b and c`. */
function series(names: readonly string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

/** A stage as PAL writes it, named in an action: an anchor as `pal-anchor: <name>`, a shared stage without its leading `::`. */
function stageName(text: string): string {
  return text.startsWith("&") ? `pal-anchor: ${text.slice(1)}` : text.replace(/^::/, "");
}

/** Tests in order, each once. */
function unique(tests: readonly { file: string; test: string }[]): { file: string; test: string }[] {
  const seen = new Set<string>();
  return tests.filter((test) => {
    const key = `${test.file}::${test.test}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function compareLocations(a: PalLocation | undefined, b: PalLocation | undefined): number {
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  return a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0);
}
