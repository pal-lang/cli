import { editDistance } from "../model/edit-distance.js";
export { editDistance };
import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { CodeSymbol, Marker, Range } from "../language/contract.js";
import { joined } from "../language/markers.js";
import { definitionKinds, memberKinds } from "../language/scope.js";
import { type Diagnostic, fileDiagnostic } from "../model/codes.js";
import type { Intent, Item, Pos, ProofCase } from "../parser/ast.js";
import { SLOT_KEYS, type SlotKey, sameNames, slotsText } from "../parser/slots.js";
import type { CatalogFile } from "./catalog.js";
import { type DeclarationNode, isDeclarationNode, type MappedDeclaration } from "./declarations.js";
import { inheritedIntents, type Level, moduleIntents } from "./inheritance.js";
import type { Mapping, MappingIndex, PalFileContext } from "./mapping.js";
import type { ResolvedReference } from "./resolve.js";
import { PAL_ROOT, type WorkspaceFile } from "./workspace.js";

/** Without test results, an intent is `stated` or `placed`. */
export type IntentState = "stated" | "placed";

/** Lines `start` to `end` of a real file. */
export interface GovernedSpan {
  /** Repository-relative. */
  file: string;
  start: number;
  end: number;
  /** `marker`: an enforcement point's span; `derived`: what the intent's attachment governs in PAL. */
  from: "marker" | "derived";
}

export interface EnforcementPoint {
  /** Repository-relative. */
  file: string;
  marker: Marker;
}

export interface TaggedTest {
  /** The test file, repository-relative. */
  file: string;
  /** The test unit or group the tag attaches to. */
  test: string;
  /** The tag's line. */
  line: number;
}

export interface MappedIntent {
  slug: string;
  intent: Intent;
  /** The PAL file, repository-relative. */
  file: string;
  /** The declaration whose block holds it, or the PAL file id at file level. */
  block: string;
  state: IntentState;
  points: EnforcementPoint[];
  /** Enforcement points' spans, then the spans its attachment derives, by file and line. */
  spans: GovernedSpan[];
  /** Written cases in PAL's order, then agent cases in the order of their first tag. */
  cases: { name: string; written: boolean; tests: TaggedTest[] }[];
  /** The marker an enforcement point carries, after `pal-intent: `, with the owner or target it needs where it most likely goes. */
  marker: string;
  /** Where its marker goes, when its attachment says: the code of its stages, or the symbol it governs. */
  candidate: CandidateSpan | null;
  /** The rules it exists because of (its `^^` line), as written; empty when it names none. */
  reasons: string[];
  /** The rules that name it as their reason, in file then written order. A stated rule with any is satisfied by them. */
  under: string[];
}

export interface CandidateSpan {
  /** Repository-relative. */
  file: string;
  /** The enclosing symbol's id; `null` for top-level code. */
  in: string | null;
  /** `null` for a file's top-level code. */
  range: [number, number] | null;
  /** The stages, as PAL writes them, when the marker's span must hold their code. */
  stages: string[];
}

/** Where PAL writes the intent a marker or tag belongs to. */
export interface IntentLocation {
  file: string;
  line: number;
  /** The declaration id, or the PAL file id at file level. */
  decl: string;
}

/** A marker or proof tag that disagrees with PAL (`E404`): what `marker_stale` names. */
export interface StaleMarker {
  slug: string;
  /** For a proof tag, the case it names. */
  case: string | null;
  pal: IntentLocation;
  /** The real file, repository-relative. */
  file: string;
  line: number;
  /** The marker's innermost enclosing symbol; `null` in top-level code. */
  in: string | null;
  /** Where the marker's position or owner puts the intent and where PAL declares it, when they differ. */
  moved?: string;
  /** The marker as written and as PAL needs it, each without its comment token. */
  written: string;
  expected: string;
  /** When the marker's position disagrees: the stages its span must hold, as PAL writes them; empty otherwise. */
  stages: string[];
}

/** A written case without a proof test, or a `:prove` intent short of agent cases (`E501`): what `proof_missing` names. */
export interface MissingProof {
  slug: string;
  pal: IntentLocation;
  /** The written case; `null` when agent cases are missing. */
  case: ProofCase | null;
  /** How many more agent cases are needed; 0 for a written case. */
  needed: number;
  /** The `tests` globs of the sources whose tests may prove it. */
  tests: string[];
}

export interface IntentMapping {
  /** Every intent of every PAL file, in file then written order. */
  intents: MappedIntent[];
  stale: StaleMarker[];
  missing: MissingProof[];
}

/** One governing intent of a location: `level` is the step that gives it. */
export interface GoverningIntent {
  slug: string;
  level: Level | "module" | "declaration" | "span";
  /** The PAL file, repository-relative. */
  file: string;
  state: IntentState;
}

/** What an intent governs in PAL. */
type Home =
  | { kind: "module" }
  | { kind: "declaration"; id: string }
  /** A stage line or a flow statement: every input and stage key of it. */
  | { kind: "stages"; keys: string[] }
  /** A statement without a flow, or a statement-level `...`. */
  | { kind: "statement"; item: Item; index: number }
  | { kind: "target"; target: string };

interface Declared {
  intent: Intent;
  context: PalFileContext;
  block: string;
  /** The declaration whose block holds it; `null` at file level. */
  owner: MappedDeclaration | null;
  /** The items of that block. */
  items: readonly Item[];
  home: Home;
}

/** Where a marker puts its intent, by its owner or by the placement rules for ownerless markers. */
type Place =
  /** `pal` is `null` for a file no PAL file covers. */
  | { kind: "module"; pal: string | null }
  | { kind: "declaration"; id: string }
  /** `owner` is the block (declaration or PAL file id) whose stages the span holds whole. */
  | { kind: "stages"; owner: string; keys: string[] };

interface Site {
  key: string;
  owner: string;
  file: string;
  text: string;
  ranges: Range[];
}

const FUNCTION_KINDS = new Set(["function", "method"]);
const BLOCK_FORMS = new Set<DeclarationNode["type"]>(["routine", "class", "data", "enum", "protocol"]);

/**
 * Connects PAL's intents to the code's markers: places
 * each intent through markers of its slug inside its scope, compares every
 * marker and proof tag with PAL, and gives each intent its governed spans
 *. Codes `E201`, `E401`–`E405`, `E501`–`E503` and `E505`.
 */
export function mapIntents(
  index: MappingIndex,
  contexts: readonly PalFileContext[],
  declarations: readonly MappedDeclaration[],
  references: readonly ResolvedReference[],
  diagnostics: Diagnostic[],
): IntentMapping {
  return new IntentMapper(index, contexts, declarations, references, diagnostics).run();
}

class IntentMapper {
  readonly #index: MappingIndex;
  readonly #contexts: readonly PalFileContext[];
  readonly #references: readonly ResolvedReference[];
  readonly #diagnostics: Diagnostic[];
  readonly #byNode = new Map<DeclarationNode, MappedDeclaration>();
  readonly #declared: Declared[] = [];
  readonly #bySlug = new Map<string, Declared>();
  readonly #sites = new Map<string, Site>();
  readonly #points = new Map<Declared, EnforcementPoint[]>();
  readonly #tests = new Map<Declared, Map<string, TaggedTest[]>>();
  readonly #stale: StaleMarker[] = [];
  /** By slug, the slot keys at least one of its intent markers writes. */
  readonly #slotWriters = new Map<string, Set<SlotKey>>();
  /** `<slug> <key>` already reported as stated by no marker: once per intent, at its first marker. */
  readonly #slotUnstated = new Set<string>();

  constructor(index: MappingIndex, contexts: readonly PalFileContext[], declarations: readonly MappedDeclaration[], references: readonly ResolvedReference[], diagnostics: Diagnostic[]) {
    this.#index = index;
    this.#contexts = contexts;
    this.#references = references;
    this.#diagnostics = diagnostics;
    for (const declaration of declarations) this.#byNode.set(declaration.node, declaration);
  }

  run(): IntentMapping {
    for (const context of this.#contexts) this.#collect(context, context.file.parse.file.items, context.id, null);
    for (const declared of this.#declared) {
      const first = this.#bySlug.get(declared.intent.slug);
      if (!first) this.#bySlug.set(declared.intent.slug, declared);
      else this.#report("E201", declared.context.file.path, declared.intent.pos, `\`${declared.intent.slug}\` is already the slug of the intent at \`${first.context.file.path}:${first.intent.pos.line}\`; give one of them another slug.`);
    }
    this.#collectSites();
    const under = this.#reasons();

    for (const file of this.#index.catalog.values()) {
      for (const marker of file.scan.markers) {
        if (marker.kind !== "intent") continue;
        for (const key of SLOT_KEYS) {
          if (marker[key] === undefined) continue;
          const keys = this.#slotWriters.get(marker.name) ?? new Set<SlotKey>();
          keys.add(key);
          this.#slotWriters.set(marker.name, keys);
        }
      }
    }
    const unknown = new Map<string, { file: CatalogFile; marker: Marker }[]>();
    for (const file of this.#index.catalog.values()) {
      for (const marker of file.scan.markers) {
        if (marker.kind === "intent") this.#place(file, marker, unknown);
        else if (marker.kind === "proof") this.#tag(file, marker);
      }
    }
    for (const [slug, markers] of unknown) this.#disagreeing(slug, markers);

    const missing: MissingProof[] = [];
    const intents = this.#declared.map((declared) => {
      const points = this.#points.get(declared) ?? [];
      const state: IntentState = points.length > 0 ? "placed" : "stated";
      // A decision other rules exist because of is enforced through them: it needs no marker and no test of its own.
      const reasonFor = under.get(declared.intent.slug) ?? [];
      const satisfied = state === "stated" && reasonFor.length > 0;
      if (state === "stated" && !satisfied && this.#bySlug.get(declared.intent.slug) === declared) {
        this.#report("E401", declared.context.file.path, declared.intent.pos, `\`[${declared.intent.slug}]\` has no \`pal-intent: ${declared.intent.slug}\` marker in its scope (intent_unplaced).`);
      }
      const cases = this.#cases(declared, satisfied ? [] : missing, !satisfied);
      const mapped: MappedIntent = {
        slug: declared.intent.slug,
        intent: declared.intent,
        file: declared.context.file.path,
        block: declared.block,
        state,
        points,
        spans: this.#spans(declared, points),
        cases,
        marker: this.#suggested(declared),
        candidate: this.#candidate(declared),
        reasons: (declared.intent.reasons ?? []).map(({ slug }) => slug),
        under: reasonFor,
      };
      return mapped;
    });
    return { intents, stale: this.#stale, missing };
  }

  // PAL's intents.

  #collect(context: PalFileContext, items: readonly Item[], block: string, owner: MappedDeclaration | null): void {
    const flowOf = new Map<Item, number>();
    let flows = 0;
    for (const item of items) if (item.type === "statement" && item.expression?.type === "flow") flowOf.set(item, flows++);
    const add = (intent: Intent, home: Home) => this.#declared.push({ intent, context, block, owner, items, home });
    for (const item of items) {
      if (item.type === "intent") {
        const attachment = item.attachment;
        if (attachment.kind === "owner") add(item, owner ? { kind: "declaration", id: owner.id } : { kind: "module" });
        else if (attachment.kind === "target") add(item, { kind: "target", target: item.target?.text ?? attachment.target });
        else if (attachment.kind === "item") {
          const next = items[attachment.index];
          const declaration = next && isDeclarationNode(next) ? this.#byNode.get(next) : undefined;
          const flow = next ? flowOf.get(next) : undefined;
          if (declaration) add(item, { kind: "declaration", id: declaration.id });
          else if (next && flow !== undefined) add(item, { kind: "stages", keys: flowKeys(block, flow, next) });
          else if (next) add(item, { kind: "statement", item: next, index: attachment.index });
        }
      }
      if (item.type === "statement" && item.expression?.type === "flow") {
        const flow = flowOf.get(item)!;
        for (const intent of item.expression.intents) {
          if (intent.attachment.kind !== "stage_line") continue;
          const keys: string[] = [];
          for (let stage = intent.attachment.first; stage <= intent.attachment.last; stage += 1) keys.push(`${block}@${flow}.${stage + 1}`);
          add(intent, { kind: "stages", keys });
        }
      }
      if (isDeclarationNode(item) && "body" in item && item.body) {
        const declaration = this.#byNode.get(item);
        if (declaration) this.#collect(context, item.body, declaration.id, declaration);
      }
    }
  }

  /** Every implemented input and stage: the code of its call, or its anchor's parts. */
  #collectSites(): void {
    for (const reference of this.#references) {
      const site = stageSite(this.#index, reference);
      if (site) this.#sites.set(reference.key, { key: reference.key, owner: reference.owner, file: site.file, text: reference.text, ranges: site.ranges });
    }
  }

  // Markers.

  #place(file: CatalogFile, marker: Marker, unknown: Map<string, { file: CatalogFile; marker: Marker }[]>): void {
    const declared = this.#bySlug.get(marker.name);
    if (!declared) {
      unknown.set(marker.name, [...(unknown.get(marker.name) ?? []), { file, marker }]);
      // A marker that carries its rule's text and names no slug near a known one is a new rule: capture writes it.
      this.#report("E402", file.path, { line: marker.line, col: 1 }, isNewRuleMarker(marker, this.#bySlug.keys())
        ? `PAL has no intent \`[${marker.name}]\` yet: a new intent; capture writes it into PAL: pal-cli capture ${file.path}`
        : `PAL has no intent \`[${marker.name}]\`. Renaming it? Write the new slug in this marker. How (RENAME): pal-cli docs writing/intents`);
      return;
    }
    if (!this.#inScope(declared, file)) {
      this.#report("E403", file.path, { line: marker.line, col: 1 }, `\`[${marker.name}]\` is declared in \`${declared.context.file.path}\`, whose scope ${scopeText(declared.context)} does not include \`${file.path}\`.`);
      return;
    }
    this.#points.set(declared, [...(this.#points.get(declared) ?? []), { file: file.path, marker }]);

    const intent = declared.intent;
    const problems: string[] = [];
    const text = joined(intent.text);
    if (marker.text === null) problems.push("it carries no text: the text starts on the pal-intent: line itself, and only goes on below it");
    else if (marker.text !== text) problems.push("its text differs from PAL's");
    // A marker may leave out the :prove suffix: PAL holds it. One it writes must match.
    if (bracket(marker) && bracket(marker) !== bracket(intent)) problems.push(`it writes \`${marker.name}${bracket(marker)}\` where PAL writes \`${intent.slug}${bracket(intent)}\``);
    const target = intent.target?.text ?? null;
    if (marker.target !== target) problems.push(target ? `PAL directs it at \`${target}\`` : "PAL does not direct it at a target");
    // The slots: one a marker writes equals PAL's as a set; one PAL writes is stated by at least one marker.
    const shown = new Set<SlotKey>();
    for (const key of SLOT_KEYS) {
      const pal = intent[key].map(({ name }) => name);
      const written = marker[key];
      if (written !== undefined) {
        shown.add(key);
        if (!sameNames(written, pal, key === "entities")) problems.push(`its ${key} differ from PAL's`);
      } else if (pal.length && !this.#slotWriters.get(marker.name)?.has(key) && !this.#slotUnstated.has(`${marker.name} ${key}`)) {
        this.#slotUnstated.add(`${marker.name} ${key}`);
        shown.add(key);
        problems.push(`no marker states its ${key}`);
      }
    }

    let place: Place | { problem: string } = marker.owner !== null ? this.#owner(marker.owner, file) : this.#rules(file, marker, marker.target !== null);
    let byOwner = marker.owner !== null;
    if ("problem" in place) {
      this.#report("E405", file.path, { line: marker.line, col: 1 }, place.problem);
      place = this.#rules(file, marker, marker.target !== null);
      byOwner = false;
    } else if (marker.target !== null) {
      const problem = this.#targetProblem(place, marker.target);
      if (problem) this.#report("E405", file.path, { line: marker.line, col: 1 }, problem);
    }
    const agrees = this.#agrees(declared, place);
    const moved = agrees ? null : `its ${byOwner ? `owner \`@${marker.owner}\`` : "position"} puts the intent ${this.#placeText(place)}; PAL declares it ${this.#homeText(declared)}`;
    if (moved) problems.push(moved);
    if (problems.length === 0) return;

    const owner = agrees ? marker.owner : this.#ownerFor(declared, file, marker);
    const stages = agrees || declared.home.kind !== "stages" ? [] : this.#stageTexts(declared.home.keys);
    const expected = `pal-intent: ${markerText(intent, owner, shown)}`;
    const written = `pal-intent: ${writtenMarker(marker)}`;
    this.#stale.push({ slug: intent.slug, case: null, pal: this.#location(declared), file: file.path, line: marker.line, in: marker.in, ...(moved ? { moved } : {}), written, expected, stages });
    const code = stages.map((stage) => `\`${stage}\``).join(", ");
    // Only the place differs: rewriting the same text fixes nothing, so say to move the marker or the PAL line.
    const fix = expected === written
      ? `Keep its text and move it${code ? ` so that its span holds exactly the code of ${code}` : " to where PAL declares the intent"}, or move the intent in PAL to where this marker puts it (pal-cli docs writing/markers)`
      : `Write \`${expected}\`${code ? `, its span holding exactly the code of ${code}` : ""}`;
    this.#report("E404", file.path, { line: marker.line, col: 1 }, `\`pal-intent: ${marker.name}\`: ${problems.join("; ")}. ${fix} (marker_stale).`);
  }

  /** Markers of a slug PAL lacks must still agree among themselves. */
  #disagreeing(slug: string, markers: readonly { file: CatalogFile; marker: Marker }[]): void {
    const [first, ...rest] = markers;
    if (!first) return;
    const key = (marker: Marker) => JSON.stringify([marker.text, marker.prove, marker.count, marker.owner, marker.target]);
    for (const { file, marker } of rest) {
      if (key(marker) === key(first.marker) && slotsAgree(marker, first.marker)) continue;
      this.#report("E404", file.path, { line: marker.line, col: 1 }, `The markers of \`${slug}\` disagree: \`pal-intent: ${writtenMarker(marker)}\` differs from \`pal-intent: ${writtenMarker(first.marker)}\` at \`${first.file.path}:${first.marker.line}\`.${marker.owner !== first.marker.owner ? " Every marker of one intent writes the same owner: @package when its files share a folder, @source when they do not (pal-cli docs writing/markers)." : ""}`);
    }
  }

  /** The scope of placement. */
  #inScope(declared: Declared, file: CatalogFile): boolean {
    const context = declared.context;
    switch (context.file.role) {
      case "workspace":
        return true;
      case "source":
        return file.source === context.source?.alias;
      case "package": {
        if (!context.source || file.source !== context.source.alias) return false;
        const dir = posix.dirname(context.file.path.slice(context.source.pal.length + 1));
        return file.path.startsWith(`${realPath(context.source, dir)}/`);
      }
      case "module":
        return context.file.covers === file.path;
    }
  }

  #owner(owner: string, file: CatalogFile): Place | { problem: string } {
    const named = namedOwner(this.#index, owner, file);
    if ("problem" in named || named.kind === "module") return named;
    const covering = this.#index.coveringPal.get(file.path) ?? null;
    return { kind: "declaration", id: named.declaration?.id ?? `${covering?.id ?? file.path}::${owner}` };
  }

  /** Where a marker without an owner puts its intent; a directed marker's goes in a block, never on a stage line. */
  #rules(file: CatalogFile, marker: Marker, directed: boolean): Place {
    const covering = this.#index.coveringPal.get(file.path) ?? null;
    const symbols = file.scan.symbols;
    const module: Place = { kind: "module", pal: covering?.file.path ?? null };
    if (marker.rule === "module") return module;
    const span = marker.span;
    if (marker.rule === "next" && span) {
      const whole = symbols
        .filter((symbol) => definitionKinds(this.#index.adapterFor(file.path)).has(symbol.kind) && symbol.range.start.line >= span.start.line && lastLine(symbol.range) === lastLine(span))
        .sort((a, b) => a.range.start.line - b.range.start.line)[0];
      if (whole) return this.#symbolPlace(file, whole, covering);
    }
    const fn = enclosingSymbol(symbols, marker.line, FUNCTION_KINDS);
    const block = fn ? this.#index.bySymbol.get(`${file.path}#${fn.id}`)?.id : covering?.id;
    if (!directed && block && span) {
      const held = [...this.#sites.values()].filter((site) => site.owner === block && site.file === file.path && site.ranges.every((range) => within(range, span)));
      if (held.length > 0) return { kind: "stages", owner: block, keys: held.map((site) => site.key) };
    }
    if (fn) return this.#symbolPlace(file, fn, covering);
    const cls = enclosingSymbol(symbols, marker.line, memberKinds(this.#index.adapterFor(file.path)));
    return cls ? this.#symbolPlace(file, cls, covering) : module;
  }

  #symbolPlace(file: CatalogFile, symbol: CodeSymbol, covering: PalFileContext | null): Place {
    const declaration = this.#index.bySymbol.get(`${file.path}#${symbol.id}`);
    return { kind: "declaration", id: declaration?.id ?? `${covering?.id ?? file.path}::${symbol.id}` };
  }

  /** A target must be a flow input, stage or parameter of the block PAL writes. */
  #targetProblem(place: Place, target: string): string | null {
    let items: readonly Item[] | null = null;
    let params: string[] = [];
    let name = "";
    if (place.kind === "declaration") {
      const declaration = this.#index.declarations.get(place.id);
      if (!declaration || !("body" in declaration.node)) return null;
      items = declaration.node.body ?? [];
      params = declaration.node.type === "routine" ? declaration.node.params.flatMap((param) => (param.type === "param" ? [param.name] : [])) : [];
      name = declaration.qualifiedName;
    } else if (place.kind === "module" && place.pal !== null) {
      const context = this.#contexts.find((candidate) => candidate.file.path === place.pal);
      if (!context) return null;
      items = context.file.parse.file.items;
      name = `the top-level code of ${context.file.path}`;
    }
    if (items === null) return null;
    const names = new Set(params);
    for (const item of items) {
      if (item.type !== "statement" || item.expression?.type !== "flow") continue;
      for (const stage of [item.expression.input, ...item.expression.stages]) if (stage.type === "ref") names.add(stage.text);
    }
    return names.has(target) ? null : `\`-> ${target}\` is no flow input, stage or parameter of \`${name}\`.`;
  }

  #agrees(declared: Declared, place: Place): boolean {
    const home = declared.home;
    const inBlock = () =>
      declared.owner ? place.kind === "declaration" && place.id === declared.block : place.kind === "module" && place.pal === declared.context.file.path;
    const allStages = (owner: string) => place.kind === "stages" && place.owner === owner && place.keys.length === [...this.#sites.values()].filter((site) => site.owner === owner).length;
    switch (home.kind) {
      case "module":
        return (place.kind === "module" && place.pal === declared.context.file.path) || allStages(declared.context.id);
      case "declaration":
        return place.kind === "declaration" ? place.id === home.id : allStages(home.id);
      case "stages": {
        const implemented = home.keys.filter((key) => this.#sites.has(key));
        if (implemented.length === 0) return inBlock();
        return place.kind === "stages" && place.owner === declared.block && sameSet(place.keys, implemented);
      }
      case "statement":
      case "target":
        return inBlock();
    }
  }

  /** The owner a marker in `file` must write for PAL's place of the intent; `null` when none can say it. */
  #ownerFor(declared: Declared, file: CatalogFile, marker: Marker): string | null {
    if (this.#agrees(declared, this.#rules(file, { ...marker, owner: null }, declared.home.kind === "target"))) return null;
    const context = declared.context;
    const atModule = declared.home.kind === "module" || ((declared.home.kind === "target" || declared.home.kind === "statement") && declared.owner === null);
    if (atModule) return this.#mapOwner(context, file);
    const id = declared.home.kind === "declaration" ? declared.home.id : declared.home.kind === "target" ? declared.block : null;
    const declaration = id ? this.#index.declarations.get(id) : undefined;
    if (!declaration || this.#index.coveringPal.get(file.path)?.file.path !== context.file.path) return null;
    return declaration.qualifiedName;
  }

  /** The owner keyword for a module-level intent of `context`, seen from `file`; `null` for a module the file is not covered by. */
  #mapOwner(context: PalFileContext, file: CatalogFile | null): string | null {
    switch (context.file.role) {
      case "workspace":
        return "workspace";
      case "source":
        return "source";
      case "package": {
        const dir = posix.dirname(context.file.path.slice(context.source!.pal.length + 1));
        const source = context.source!;
        const own = file ? posix.dirname(source.path === "." ? file.path : file.path.slice(source.path.length + 1)) : null;
        return own === dir ? "package" : `package:${dir}`;
      }
      case "module":
        return file === null || context.file.covers === file.path ? "module" : null;
    }
  }

  // Proof tags.

  #tag(file: CatalogFile, marker: Marker): void {
    const at = { line: marker.line, col: 1 };
    if (!file.test) {
      this.#report("E503", file.path, at, `\`${file.path}\` matches no \`tests\` glob of \`@${file.source}\`; proof tags go above tests.`);
      return;
    }
    for (const named of marker.cases) {
      const id = `${named.slug}/${named.case}`;
      const declared = this.#bySlug.get(named.slug);
      if (!declared) {
        // A renamed intent keeps its case names: name the slug the tag most likely means.
        const renamed = this.#declared.filter(({ intent }) => intent.cases.some((item) => item.name === named.case));
        const hint = renamed.length === 1 ? ` If the intent was renamed, write \`pal-proof: ${renamed[0]!.intent.slug}/${named.case}\`.` : "";
        this.#report("E502", file.path, at, `\`pal-proof: ${id}\`: PAL has no intent \`[${named.slug}]\`.${hint}`);
        continue;
      }
      const intent = declared.intent;
      if (!intent.prove && intent.cases.length === 0) {
        this.#report("E502", file.path, at, `\`pal-proof: ${id}\`: \`[${named.slug}]\` is a plain intent, with no \`:prove\` and no written case. Add the case under it in PAL (pal-cli capture ${file.path} proposes it from this tag); the human agrees to it.`);
        continue;
      }
      if (!this.#governsTests(declared, file)) {
        this.#report("E505", file.path, at, `\`pal-proof: ${id}\`: \`[${named.slug}]\` is declared in \`${declared.context.file.path}\` and governs only the tests of \`@${declared.context.source?.alias}\`.`);
        continue;
      }
      const written = intent.cases.find((candidate) => candidate.name === named.case);
      if (written) {
        const text = joined(written.text);
        if (marker.text !== text) {
          const expected = `pal-proof: ${id} ${text}`;
          const written_ = `pal-proof: ${marker.cases.map((item) => `${item.slug}/${item.case}`).join(", ")}${marker.text !== null ? ` ${marker.text}` : ""}`;
          this.#stale.push({ slug: named.slug, case: named.case, pal: { file: declared.context.file.path, line: written.pos.line, decl: declared.block }, file: file.path, line: marker.line, in: marker.in, written: written_, expected, stages: [] });
          const problem = marker.text === null ? "carries no text" : "carries a text that differs from PAL's";
          this.#report("E404", file.path, at, `\`pal-proof: ${id}\` ${problem}. Write \`${expected}\` (marker_stale).`);
        }
      } else if (marker.text !== null) {
        // A near spelling of a written case is most likely a typo, not a new case to capture.
        const near = intent.cases.find((candidate) => editDistance(candidate.name, named.case) <= 2);
        this.#report("E502", file.path, at, near
          ? `\`pal-proof: ${id}\`: \`[${named.slug}]\` has no written case \`${named.case}\`. Did you mean \`${named.slug}/${near.name}\`? Fix the tag; capture would add \`${named.case}\` as a new case.`
          : `\`pal-proof: ${id}\`: \`[${named.slug}]\` has no written case \`${named.case}\`. If it is a new case, preview it with \`pal-cli capture ${file.path}\`.`);
        continue;
      } else if (!intent.prove) {
        this.#report("E502", file.path, at, `\`pal-proof: ${id}\`: \`[${named.slug}]\` has no case \`${named.case}\`, and without \`:prove\` it takes no agent cases.`);
        continue;
      }
      if (marker.test === null) continue;
      const tests = this.#tests.get(declared) ?? new Map<string, TaggedTest[]>();
      tests.set(named.case, [...(tests.get(named.case) ?? []), { file: file.path, test: marker.test, line: marker.line }]);
      this.#tests.set(declared, tests);
    }
  }

  /** Which tests may prove a case. */
  #governsTests(declared: Declared, file: CatalogFile): boolean {
    return declared.context.file.role === "workspace" || declared.context.source?.alias === file.source;
  }

  /**
   * Checks each rule's reasons (`E209`: a slug no rule has, the rule's own, or a cycle) and gives, per slug, the
   * rules that name it as their reason.
   */
  #reasons(): Map<string, string[]> {
    const under = new Map<string, string[]>();
    const firsts = this.#declared.filter((declared) => this.#bySlug.get(declared.intent.slug) === declared);
    for (const declared of firsts) {
      for (const reason of declared.intent.reasons ?? []) {
        const own = reason.slug === declared.intent.slug;
        if (own || !this.#bySlug.has(reason.slug)) {
          this.#report("E209", declared.context.file.path, reason.pos, own
            ? `\`[${reason.slug}]\` serves itself.`
            : `\`${reason.slug}\` is the slug of no intent. Write that as its own intent \`!! [${reason.slug}]\`, or correct the slug.`);
          continue;
        }
        const list = under.get(reason.slug) ?? [];
        list.push(declared.intent.slug);
        under.set(reason.slug, list);
      }
    }
    // A cycle is said once, at its first rule in file order.
    const inCycle = new Set<string>();
    for (const declared of firsts) {
      if (inCycle.has(declared.intent.slug)) continue;
      const cycle = this.#cycle(declared.intent.slug, [declared.intent.slug]);
      if (cycle) {
        for (const slug of cycle) inCycle.add(slug);
        const first = (declared.intent.reasons ?? []).find(({ slug }) => slug === cycle[1]) ?? declared.intent;
        this.#report("E209", declared.context.file.path, first.pos, `What it serves leads back to it: ${cycle.map((slug) => `[${slug}]`).join(" -> ")}.`);
      }
    }
    return under;
  }

  /** A path of reasons from the last slug of `path` back to its first; `null` when there is none. */
  #cycle(start: string, path: string[]): string[] | null {
    const reasons = this.#bySlug.get(path.at(-1)!)?.intent.reasons ?? [];
    for (const { slug } of reasons) {
      if (slug === start && path.length > 1) return [...path, slug];
      if (path.includes(slug) || !this.#bySlug.has(slug)) continue;
      const found = this.#cycle(start, [...path, slug]);
      if (found) return found;
    }
    return null;
  }

  #cases(declared: Declared, missing: MissingProof[], report = true): MappedIntent["cases"] {
    const intent = declared.intent;
    const tagged = this.#tests.get(declared) ?? new Map<string, TaggedTest[]>();
    const cases: MappedIntent["cases"] = intent.cases.map((item) => ({ name: item.name, written: true, tests: tagged.get(item.name) ?? [] }));
    for (const [name, tests] of tagged) if (!intent.cases.some((item) => item.name === name)) cases.push({ name, written: false, tests });
    if (this.#bySlug.get(intent.slug) !== declared) return cases;

    const globs = this.#testGlobs(declared);
    const where = globs.length > 0 ? globs.map((glob) => `\`${glob}\``).join(" or ") : "a test file";
    for (const item of intent.cases) {
      if ((tagged.get(item.name) ?? []).length > 0) continue;
      missing.push({ slug: intent.slug, pal: { file: declared.context.file.path, line: item.pos.line, decl: declared.block }, case: item, needed: 0, tests: globs });
      if (report) this.#report("E501", declared.context.file.path, item.pos, `\`${intent.slug}/${item.name}\` has no proof test in ${where} (proof_missing).`);
    }
    if (intent.prove) {
      const required = Math.max(intent.count?.min ?? 1, intent.cases.length);
      const agents = cases.filter((item) => !item.written).length;
      const needed = required - intent.cases.length - agents;
      if (needed > 0) {
        missing.push({ slug: intent.slug, pal: this.#location(declared), case: null, needed, tests: globs });
        if (report) this.#report("E501", declared.context.file.path, intent.pos, `\`[${intent.slug}]\` has ${intent.cases.length + agents} of the ${required} unique cases it requires (proof_missing).`);
      }
    }
    return cases;
  }

  #testGlobs(declared: Declared): string[] {
    const sources = declared.context.file.role === "workspace" ? [...this.#index.sources.values()] : declared.context.source ? [declared.context.source] : [];
    return sources.flatMap((source) => source.tests);
  }

  // Spans.

  #spans(declared: Declared, points: readonly EnforcementPoint[]): GovernedSpan[] {
    const spans: GovernedSpan[] = points.flatMap(({ file, marker }) => (marker.span ? [{ file, start: marker.span.start.line, end: lastLine(marker.span), from: "marker" as const }] : []));
    const derived = (file: string, ranges: readonly Range[]) => {
      if (ranges.length === 0) return;
      spans.push({ file, start: Math.min(...ranges.map((range) => range.start.line)), end: Math.max(...ranges.map(lastLine)), from: "derived" });
    };
    const home = declared.home;
    switch (home.kind) {
      case "declaration": {
        const declaration = this.#index.declarations.get(home.id);
        if (!declaration?.symbol || (declaration.node.type !== "routine" && declaration.node.type !== "class")) break;
        const symbol = this.#index.symbol(declaration.symbol)?.symbol;
        if (!symbol) break;
        // A class rule marked inside its methods governs those methods, not every method of the class: its
        // stages, governed code and review stay with the code that enforces it. Unmarked, it governs the class.
        const marked = declaration.node.type === "class" ? spans.flatMap((span) => {
          const methods = this.#index.catalog.get(span.file)?.scan.symbols ?? [];
          const method = span.file === declaration.symbol!.file ? enclosingSymbol(methods, span.start, FUNCTION_KINDS) : null;
          return method && within(method.range, symbol.range) ? [method.range] : [];
        }) : [];
        if (marked.length) for (const range of marked) derived(declaration.symbol.file, [range]);
        else derived(declaration.symbol.file, [symbol.range]);
        break;
      }
      case "stages": {
        const sites = home.keys.flatMap((key) => this.#sites.get(key) ?? []);
        if (sites.length > 0) derived(sites[0]!.file, sites.flatMap((site) => site.ranges));
        break;
      }
      case "target":
        for (const reference of this.#references) {
          if (reference.owner !== declared.block || reference.role !== "stage" || reference.text !== home.target) continue;
          const site = this.#sites.get(reference.key);
          if (!site) continue;
          if (reference.kind === "anchored") derived(site.file, site.ranges);
          else for (const range of site.ranges) derived(site.file, [range]);
        }
        break;
      case "statement": {
        if (home.item.type !== "omission") break;
        const statements = declared.items.flatMap((item, index) => (item.type === "intent" ? [] : [index]));
        const at = statements.indexOf(home.index);
        const before = at > 0 ? this.#statementSites(declared, statements[at - 1]!) : [];
        const after = at >= 0 && at + 1 < statements.length ? this.#statementSites(declared, statements[at + 1]!) : [];
        if (before.length === 0 || after.length === 0 || before[0]!.file !== after[0]!.file) break;
        const start = Math.max(...before.flatMap((site) => site.ranges.map(lastLine))) + 1;
        const end = Math.min(...after.flatMap((site) => site.ranges.map((range) => range.start.line))) - 1;
        if (end >= start) spans.push({ file: before[0]!.file, start, end, from: "derived" });
        break;
      }
      case "module":
        break;
    }
    return spans.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start || a.end - b.end));
  }

  /** The implemented sites of the statement at `index` of the intent's block; empty when one of its stages is pending. */
  #statementSites(declared: Declared, index: number): Site[] {
    const item = declared.items[index];
    if (item?.type !== "statement" || item.expression?.type !== "flow") return [];
    let flow = 0;
    for (const other of declared.items.slice(0, index)) if (other.type === "statement" && other.expression?.type === "flow") flow += 1;
    const keys = flowKeys(declared.block, flow, item);
    const pending = this.#references.some((reference) => keys.includes(reference.key) && reference.implementation?.state === "pending");
    return pending ? [] : keys.flatMap((key) => this.#sites.get(key) ?? []);
  }

  // Suggestions.

  /** The marker for an unplaced intent, with the owner it needs where its marker most likely goes: inside the code it governs. */
  #suggested(declared: Declared): string {
    const home = declared.home;
    let owner: string | null = null;
    if (home.kind === "module" || (home.kind === "statement" && declared.owner === null)) owner = this.#mapOwner(declared.context, null);
    else if (home.kind === "declaration") {
      const declaration = this.#index.declarations.get(home.id);
      if (declaration && declaration.node.type !== "routine") owner = declaration.qualifiedName;
    }
    return markerText(declared.intent, owner, new Set(SLOT_KEYS));
  }

  #candidate(declared: Declared): CandidateSpan | null {
    const home = declared.home;
    const keys = home.kind === "stages" ? home.keys : home.kind === "target" ? this.#references.filter((reference) => reference.owner === declared.block && reference.role === "stage" && reference.text === home.target).map((reference) => reference.key) : [];
    const sites = keys.flatMap((key) => this.#sites.get(key) ?? []);
    if (sites.length > 0) {
      const ranges = sites.flatMap((site) => site.ranges);
      const owner = this.#index.declarations.get(declared.block);
      return {
        file: sites[0]!.file,
        in: owner?.symbol?.id ?? null,
        range: [Math.min(...ranges.map((range) => range.start.line)), Math.max(...ranges.map(lastLine))],
        stages: home.kind === "stages" ? this.#stageTexts(home.keys) : [],
      };
    }
    const id = home.kind === "declaration" ? home.id : declared.owner?.id;
    const declaration = id ? this.#index.declarations.get(id) : undefined;
    if (declaration?.symbol) {
      const symbol = this.#index.symbol(declaration.symbol)?.symbol;
      return { file: declaration.symbol.file, in: declaration.symbol.id, range: symbol ? [symbol.range.start.line, lastLine(symbol.range)] : null, stages: [] };
    }
    const covered = declared.context.covered;
    return covered && declared.owner === null && declared.context.file.role === "module" ? { file: covered.path, in: null, range: null, stages: [] } : null;
  }

  // Text.

  #stageTexts(keys: readonly string[]): string[] {
    return keys.flatMap((key) => this.#references.find((reference) => reference.key === key)?.text ?? []);
  }

  #placeText(place: Place): string {
    if (place.kind === "module") return place.pal ? `at module level of \`${place.pal}\`` : "at module level of a PAL file that does not exist";
    if (place.kind === "declaration") return `on \`${this.#index.declarations.get(place.id)?.qualifiedName ?? place.id.split("::").slice(1).join("::")}\``;
    return `on the stage line of ${this.#stageTexts(place.keys).map((stage) => `\`${stage}\``).join(", ")}`;
  }

  #homeText(declared: Declared): string {
    const home = declared.home;
    const file = declared.context.file.path;
    const block = declared.owner ? `\`${declared.owner.qualifiedName}\`` : `the top level of \`${file}\``;
    switch (home.kind) {
      case "module":
        return `at module level of \`${file}\``;
      case "declaration":
        return `on \`${this.#index.declarations.get(home.id)?.qualifiedName ?? home.id}\``;
      case "stages":
        return `on the stage line of ${this.#stageTexts(home.keys).map((stage) => `\`${stage}\``).join(", ")} in ${block}`;
      case "statement":
        return `on a statement of ${block}`;
      case "target":
        return `in ${block}, directed at \`${home.target}\``;
    }
  }

  #location(declared: Declared): IntentLocation {
    return { file: declared.context.file.path, line: declared.intent.pos.line, decl: declared.block };
  }

  #report(code: Parameters<typeof fileDiagnostic>[0], file: string, at: Pos, detail: string): void {
    this.#diagnostics.push(fileDiagnostic(code, file, at.line, at.col, detail));
  }
}

/** What an `@<owner>` names: a PAL file's module level, or a declaration of the covering PAL file, a function or class of the marker's file, or both. */
export type NamedOwner =
  /** `pal` is `null` for `@module` when no PAL file covers the marker's file. */
  | { kind: "module"; pal: string | null }
  | { kind: "declaration"; declaration: MappedDeclaration | null; symbol: CodeSymbol | null };

/** What `@<owner>` names for a marker in `file`, or why nothing PAL can hold. */
export function namedOwner(index: MappingIndex, owner: string, file: CatalogFile): NamedOwner | { problem: string } {
  const source = index.sources.get(file.source)!;
  const covering = index.coveringPal.get(file.path) ?? null;
  if (owner === "workspace") return { kind: "module", pal: index.mapIn(PAL_ROOT) };
  if (owner === "source") return { kind: "module", pal: index.mapIn(source.pal) };
  if (owner === "module") return { kind: "module", pal: covering?.file.path ?? null };
  if (owner === "package" || owner.startsWith("package:")) {
    const inside = source.path === "." || file.path.startsWith(`${source.path}/`);
    const dir = inside ? posix.dirname(source.path === "." ? file.path : file.path.slice(source.path.length + 1)) : null;
    const named = owner === "package" ? dir : owner.slice("package:".length);
    if (dir === null || dir === "." || named === null) return { problem: `\`@${owner}\` names no package map: \`${file.path}\` is not inside a directory of \`@${source.alias}\`; write \`@source\` for its source root map.` };
    if (named !== dir && !dir.startsWith(`${named}/`)) return { problem: `\`@${owner}\` names no package map around \`${file.path}\`: \`${named}\` is not its directory or an outer one in \`@${source.alias}\`.` };
    return { kind: "module", pal: index.mapIn(`${source.pal}/${named}`) };
  }
  const found = covering ? index.declarations.get(`${covering.id}::${owner}`) : undefined;
  const declaration = found && BLOCK_FORMS.has(found.node.type) ? found : null;
  const symbol = file.scan.symbols.find((candidate) => candidate.id === owner && definitionKinds(index.adapterFor(file.path)).has(candidate.kind)) ?? null;
  if (declaration || symbol) return { kind: "declaration", declaration, symbol };
  const where = covering ? `\`${covering.file.path}\`` : "the PAL file that would cover it";
  return { problem: `\`@${owner}\` names no declaration of ${where} and no function or class of \`${file.path}\`.` };
}

/**
 * The governing intents of a line of real code: inherited, then the
 * covering PAL file's module-level intents, then those of the declarations
 * around the line, outermost first, then every intent whose governed span
 * holds the line. Each once, at its first step.
 */
export function governingIntents(mapping: Mapping, file: string, line: number): GoverningIntent[] {
  const states = new Map(mapping.intents.intents.map((intent) => [intent.slug, intent]));
  const found: GoverningIntent[] = [];
  const add = (slug: string, level: GoverningIntent["level"], from: string) => {
    if (found.some((item) => item.slug === slug)) return;
    found.push({ slug, level, file: from, state: states.get(slug)?.state ?? "stated" });
  };

  const catalogued = mapping.catalog.get(file);
  const covering = mapping.workspace.files.find((candidate) => candidate.covers === file) ?? null;
  const source = mapping.workspace.config?.sources.find((candidate) => candidate.alias === catalogued?.source) ?? null;
  const inside = source !== null && (source.path === "." || file.startsWith(`${source.path}/`));
  const within = source === null ? null : source.path === "." ? file : inside ? file.slice(source.path.length + 1) : posix.basename(file);
  const pal = covering ?? (source && within !== null ? { path: `${source.pal}/${within}`, source: source.alias } : null);
  if (pal) {
    const inherited = covering ? covering.inherited : inheritedIntents(pal, mapping.workspace.files, mapping.workspace.config?.sources ?? []);
    for (const item of inherited) add(item.intent.slug, item.level, item.from);
  }
  if (covering) {
    const chain = catalogued ? enclosingDeclarations(mapping, catalogued, line) : [];
    for (const item of declaredIntents(covering, chain, mapping.declarations)) add(item.intent.slug, item.level, covering.path);
  }
  for (const intent of mapping.intents.intents) {
    if (intent.spans.some((span) => span.file === file && span.start <= line && line <= span.end)) add(intent.slug, "span", intent.file);
  }
  return found;
}

/**
 * Steps 4 and 5 of for a PAL file and the declarations around a
 * location, outermost first: its module-level intents, then each
 * declaration's intents, those written above it and those leading its block.
 */
export function declaredIntents(file: WorkspaceFile, chain: readonly MappedDeclaration[], declarations: readonly MappedDeclaration[]): { intent: Intent; level: "module" | "declaration" }[] {
  const found: { intent: Intent; level: "module" | "declaration" }[] = moduleIntents(file).map((intent) => ({ intent, level: "module" }));
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  for (const declaration of chain) {
    const parent = declaration.parent ? byId.get(declaration.parent) : undefined;
    const siblings = parent ? blockItems(parent) : file.parse.file.items;
    const index = siblings.indexOf(declaration.node);
    for (const item of siblings) if (item.type === "intent" && item.attachment.kind === "item" && item.attachment.index === index) found.push({ intent: item, level: "declaration" });
    for (const item of blockItems(declaration)) if (item.type === "intent" && item.attachment.kind === "owner") found.push({ intent: item, level: "declaration" });
  }
  return found;
}

/** The mapped declarations of the symbols around a line, outermost first. */
/** The declarations mapped to the symbols around a line, outermost first. */
export function enclosingDeclarations(mapping: Mapping, file: CatalogFile, line: number): MappedDeclaration[] {
  const bySymbol = new Map(mapping.declarations.flatMap((declaration) => (declaration.symbol?.file === file.path ? [[declaration.symbol.id, declaration] as const] : [])));
  const symbols = file.scan.symbols.filter((symbol) => symbol.range.start.line <= line && line <= lastLine(symbol.range) && bySymbol.has(symbol.id));
  return symbols.sort((a, b) => a.range.start.line - b.range.start.line || lastLine(b.range) - lastLine(a.range)).map((symbol) => bySymbol.get(symbol.id)!);
}

function blockItems(declaration: MappedDeclaration): readonly Item[] {
  return "body" in declaration.node && declaration.node.body ? declaration.node.body : [];
}

/** The input and stage keys of the `flow`-th flow of a block. */
function flowKeys(block: string, flow: number, statement: Item): string[] {
  if (statement.type !== "statement" || statement.expression?.type !== "flow") return [];
  return [statement.expression.input, ...statement.expression.stages].map((_, position) => `${block}@${flow}.${position}`);
}

/** `:prove` and its count as PAL normalises them; empty without `:prove`. */
export function bracket(item: { prove: boolean; count: Intent["count"] }): string {
  if (!item.prove) return "";
  const count = item.count;
  if (count === null) return ":prove";
  if (count.max === count.min) return `:prove{${count.min}}`;
  return `:prove{${count.min},${count.max ?? ""}}`;
}

/**
 * An intent marker after `pal-intent: `: the slug with `:prove` and its count, the owner, the target, PAL's slots of
 * the keys given, and the text.
 */
function markerText(intent: Intent, owner: string | null, keys: ReadonlySet<SlotKey>): string {
  const names = (key: SlotKey) => (keys.has(key) ? intent[key].map(({ name }) => name) : []);
  return [`${intent.slug}${bracket(intent)}`, owner && `@${owner}`, intent.target && `-> ${intent.target.text}`, slotsText(names("categories"), names("entities")), joined(intent.text)].filter(Boolean).join(" ");
}

function writtenMarker(marker: Marker): string {
  return [`${marker.name}${bracket(marker)}`, marker.owner && `@${marker.owner}`, marker.target && `-> ${marker.target}`, slotsText(marker.categories ?? [], marker.entities ?? []), marker.text].filter(Boolean).join(" ");
}

/** Two markers of one slug agree on their slots: each key either is not written by one of them, or names the same set. */
export function slotsAgree(a: Pick<Marker, SlotKey>, b: Pick<Marker, SlotKey>): boolean {
  return SLOT_KEYS.every((key) => a[key] === undefined || b[key] === undefined || sameNames(a[key]!, b[key]!, key === "entities"));
}

function scopeText(context: PalFileContext): string {
  const source = context.source;
  switch (context.file.role) {
    case "workspace":
      return "(every source)";
    case "source":
      return `(the files of \`@${source?.alias}\`)`;
    case "package":
      return `(the files under \`${realPath(source!, posix.dirname(context.file.path.slice(source!.pal.length + 1)))}/\`)`;
    case "module":
      return context.file.covers ? `(\`${context.file.covers}\`)` : "(no file: it covers none)";
  }
}

function realPath(source: Pick<Source, "path">, within: string): string {
  return source.path === "." ? within : `${source.path}/${within}`;
}

/** The code of an implemented input or stage: its anchor's spans, or its call site; `null` unless it is implemented. */
export function stageSite(index: MappingIndex, reference: ResolvedReference): { file: string; ranges: Range[] } | null {
  if (reference.implementation?.state !== "implemented") return null;
  const at = reference.implementation.at;
  const file = index.catalog.get(at.file);
  if (!file) return null;
  const anchor = reference.kind === "anchored" ? reference.targets.find((target) => target.kind === "anchor") : undefined;
  if (anchor && anchor.kind === "anchor") {
    return { file: at.file, ranges: file.scan.markers.filter((marker) => marker.kind === "anchor" && marker.name === anchor.name && marker.span !== null).map((marker) => marker.span!) };
  }
  const site = file.scan.referenceSites.find((candidate) => candidate.end.line === at.line && candidate.end.col === at.col);
  return { file: at.file, ranges: [site ? { start: site.position, end: site.end } : { start: { line: at.line, col: at.col }, end: { line: at.line, col: at.col } }] };
}

export function enclosingSymbol(symbols: readonly CodeSymbol[], line: number, kinds: ReadonlySet<string>): CodeSymbol | null {
  let best: CodeSymbol | null = null;
  for (const symbol of symbols) {
    if (!kinds.has(symbol.kind) || symbol.range.start.line > line || lastLine(symbol.range) < line) continue;
    if (best === null || symbol.range.start.line >= best.range.start.line) best = symbol;
  }
  return best;
}

export function within(range: Range, span: Range): boolean {
  return range.start.line >= span.start.line && lastLine(range) <= lastLine(span);
}

export function lastLine(range: Range): number {
  return range.end.col === 1 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/**
 * An intent marker for a rule PAL does not have yet: it carries the rule's text (what capture writes) and its slug
 * is not a near spelling of a known one (a rename or a typo, which E402's rename hint covers).
 */
export function isNewRuleMarker(marker: Pick<Marker, "name" | "text">, known: Iterable<string>): boolean {
  if (!marker.text) return false;
  for (const slug of known) {
    if (slug.startsWith(marker.name) || marker.name.startsWith(slug) || editDistance(slug, marker.name) <= 2) return false;
  }
  return true;
}

