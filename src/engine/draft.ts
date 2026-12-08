import { namesOf } from "../language/names.js";
import { definitionKinds, memberKinds, selfTypes } from "../language/scope.js";
import { ownerElsewhere } from "./scope.js";
import { posix } from "node:path";
import type { CodeSymbol, Marker, Position, Range } from "../language/contract.js";
import { argumentValue } from "../language/literals.js";
import { joined } from "../language/markers.js";
import { type Code, type Diagnostic, fileDiagnostic } from "../model/codes.js";
import type { Declaration, Intent, Item, ParseResult, ProofCase } from "../parser/ast.js";
import { format } from "../parser/format.js";
import { inGlossaryOrder, SLOT_KEYS, type SlotKey, sameNames, slotsText } from "../parser/slots.js";
import { slotOrder } from "./glossary.js";
import { FORBIDDEN_WORDS } from "../parser/parser.js";
import { KEYWORDS } from "../parser/lexer.js";
import { callSites } from "./calls.js";
import type { CatalogFile } from "./catalog.js";
import type { MappedDeclaration } from "./declarations.js";
import { bracket, enclosingSymbol, lastLine, type MappedIntent, namedOwner, slotsAgree, within } from "./intents.js";
import type { Mapping, MappingIndex } from "./mapping.js";
import { type SiteRef, siteRefs } from "./refs.js";
import { unitDiff } from "./units.js";
import { isWorkspaceMap, type WorkspaceFile } from "./workspace.js";

/** Why an intent was not drafted. */
export type SkipReason = "existing_flow" | "markers_disagree" | "cannot_place";

export interface DraftedFile {
  /** Repository-relative. */
  pal: string;
  created: boolean;
  /** The file's text before drafting; empty when it is created. */
  before: string;
  after: string;
  /** A unified diff without context or file headers. */
  pal_diff: string;
}

export interface SkippedIntent {
  slug: string;
  /** The marker the reason is about. */
  marker: { file: string; line: number };
  reason: SkipReason;
  /** The reason in a sentence, for the agent to act on. */
  detail: string;
}

export interface Draft {
  /** Each PAL file drafting changes, by path. */
  files: DraftedFile[];
  skipped: SkippedIntent[];
  /** `E404` and `E405` for markers that disagree or cannot be placed, and the syntax codes of a PAL file drafting could not change. */
  diagnostics: Diagnostic[];
  noteCount?: number;
  /** Rules in the PAL files of the drafted code that no marker names anywhere: removed from the code, or never marked. */
  markerless?: { slug: string; pal: string; line: number }[];
}

/** One input, stage or `...` of a drafted flow. */
interface Stage {
  /** As PAL writes it, without arguments: `&create_user`, `::verify_email`, `...`, or the input parameter. */
  text: string;
  kind: "stage" | "omission" | "value";
  /** The code it stands for: its calls, or its anchor's parts. */
  ranges: Range[];
  /** The function's parameters it uses. */
  uses: string[];
  args: string[];
  /** Where conformance reads it: a call where it completes, an anchor where its first part starts. */
  at: Position;
}

interface DraftFlow {
  returns: boolean;
  /** The input, then the stages. */
  chain: Stage[];
  /** The stage lines intents govern, by chain index. */
  runs: { first: number; last: number; intents: Drafted[] }[];
}

/** An intent as drafting writes it. */
interface Drafted {
  slug: string;
  /** `:prove` and its count; empty without. */
  bracket: string;
  target: string | null;
  /** The names of its `{categories: …}` slot, in the glossary's order; empty when no marker writes one. */
  categories: string[];
  /** The names of its `{entities: …}` slot, in the glossary's order and spelling; empty when no marker writes one. */
  entities: string[];
  text: string;
  cases: { name: string; text: string }[];
  first: { file: string; line: number };
}

/** A function, class, enum or interface that becomes a PAL declaration. */
interface Unit {
  model: Model;
  symbol: CodeSymbol;
  keyword: "routine" | "class" | "enum" | "protocol";
  children: Unit[];
  intents: Drafted[];
}

/** What drafting reads from one real file. */
interface Model {
  file: CatalogFile;
  /** The PAL file it mirrors to; `null` outside its source's `path`. */
  pal: string | null;
  units: Map<string, Unit>;
  /** Whether its top-level code is drafted. */
  top: boolean;
  flows: Map<string | null, DraftFlow | null>;
}

/** What drafting writes into one PAL file. */
interface Target {
  pal: string;
  intents: Drafted[];
  units: Unit[];
  /** The covered file's top-level code, when drafted. */
  top: Model | null;
}

/** Where a marker puts its intent. */
type Place =
  | { kind: "module"; pal: string; model: Model | null }
  | { kind: "unit"; unit: Unit }
  /** A PAL declaration no code symbol of the marker's file maps to. */
  | { kind: "declaration"; declaration: MappedDeclaration }
  | { kind: "line"; model: Model; within: string | null; first: number; last: number };

interface Located {
  model: Model;
  marker: Marker;
}

const FUNCTIONS = new Set(["function", "method"]);
const NONE: SiteRef = { kind: "none" };

/**
 * The PAL that the markers and the code of the files under `paths` determine
 *, drafted into the PAL files the configuration mirrors them to.
 * `paths` are repository-relative files or directories, `.` for all. Existing
 * PAL keeps every decision: drafting only adds, and aligns texts and counts.
 */
export function draftPal(mapping: Mapping, paths: readonly string[]): Draft {
  return new Drafter(mapping).run(paths);
}

class Drafter {
  readonly #mapping: Mapping;
  readonly #index: MappingIndex;
  readonly #models = new Map<string, Model>();
  readonly #targets = new Map<string, Target>();
  readonly #drafted = new Map<string, Drafted>();
  /** The PAL file each drafted intent is written in. */
  readonly #homes = new Map<Drafted, string>();
  readonly #declared = new Map<MappedDeclaration, Drafted[]>();
  /** An intent PAL writes whose head capture rewrites: its bracket, its slots (as written after it) and its text. */
  readonly #aligned = new Map<MappedIntent, { text: string; bracket: string; slots: string }>();
  readonly #addedCases = new Map<MappedIntent, { name: string; text: string }[]>();
  readonly #alignedCases = new Map<ProofCase, string>();
  readonly #skipped: SkippedIntent[] = [];
  readonly #diagnostics: Diagnostic[] = [];

  constructor(mapping: Mapping) {
    this.#mapping = mapping;
    this.#index = mapping.index;
  }

  run(paths: readonly string[]): Draft {
    const selected = [...this.#index.catalog.values()]
      .filter((file) => paths.some((path) => path === "." || file.path === path || file.path.startsWith(`${path}/`)))
      .sort((a, b) => compareText(a.path, b.path));
    const code = selected.filter((file) => !file.test);
    for (const file of code) {
      const model = this.#model(file);
      if (!model.pal) continue;
      for (const unit of model.units.values()) this.#addUnit(unit);
      if (model.top) this.#target(model.pal).top = model;
    }

    const slugs: string[] = [];
    for (const file of code) for (const marker of file.scan.markers) if (marker.kind === "intent" && !slugs.includes(marker.name)) slugs.push(marker.name);
    for (const slug of slugs) this.#intent(slug);
    this.#cases(selected.filter((file) => file.test));
    const noteCount = selected.reduce((total, file) => total + (file.scan.notes?.length ?? 0), 0);
    // A rule whose last marker is gone (the task replaced it): said once here, not left to a later status.
    const pals = new Set(code.map((file) => this.#model(file).pal).filter((pal): pal is string => pal !== null));
    const markerless = this.#mapping.intents.intents.filter((intent) => intent.state === "stated" && intent.under.length === 0 && pals.has(intent.file))
      .map((intent) => ({ slug: intent.slug, pal: intent.file, line: intent.intent.pos.line }));
    return { files: this.#write(), skipped: this.#skipped, diagnostics: this.#diagnostics, ...(noteCount ? { noteCount } : {}), ...(markerless.length ? { markerless } : {}) };
  }

  // Drafted units and declarations.

  #model(file: CatalogFile): Model {
    const cached = this.#models.get(file.path);
    if (cached) return cached;
    const model: Model = { file, pal: this.#palFor(file), units: new Map(), top: false, flows: new Map() };
    this.#models.set(file.path, model);
    const symbols = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol]));
    const add = (symbol: CodeSymbol | null | undefined) => {
      let outermost: CodeSymbol | undefined;
      for (let current = symbol; current; current = current.parent ? symbols.get(current.parent) : undefined) {
        outermost = current;
        if (!definitionKinds(this.#index.adapterFor(file.path)).has(current.kind) || model.units.has(current.id)) continue;
        model.units.set(current.id, { model, symbol: current, keyword: keywordOf(current), children: [], intents: [] });
      }
      // A member declared beside its type, in another file of its scope (`@owner`): the type is named here, at the
      // member's place, to hold it, as a method written inside its class is held.
      const owner = outermost?.parent && !symbols.has(outermost.parent) && !model.units.has(outermost.parent) ? ownerElsewhere(this.#index, file, outermost.parent) : null;
      if (owner && outermost) model.units.set(owner.symbol.id, { model, symbol: { ...owner.symbol, range: outermost.range }, keyword: keywordOf(owner.symbol), children: [], intents: [] });
    };
    for (const marker of file.scan.markers) {
      if (marker.kind === "anchor" && marker.span) {
        const fn = enclosingSymbol(file.scan.symbols, marker.line, FUNCTIONS);
        if (fn) add(fn);
        else model.top = true;
      }
      if (marker.kind !== "intent") continue;
      add(enclosingSymbol(file.scan.symbols, marker.line, FUNCTIONS) ?? enclosingSymbol(file.scan.symbols, marker.line, memberKinds(this.#index.adapterFor(file.path))));
      add(this.#whole(file, marker));
      if (marker.owner !== null) {
        const named = namedOwner(this.#index, marker.owner, file);
        if (!("problem" in named) && named.kind === "declaration") add(named.symbol);
      }
    }
    for (const unit of [...model.units.values()].sort((a, b) => compare(a.symbol.range.start, b.symbol.range.start))) {
      const parent = unit.symbol.parent ? model.units.get(unit.symbol.parent) : undefined;
      if (parent) parent.children.push(unit);
    }
    return model;
  }

  /** The declaration a Rule C marker governs whole. */
  #whole(file: CatalogFile, marker: Marker): CodeSymbol | null {
    const span = marker.span;
    if (marker.rule !== "next" || !span) return null;
    return (
      file.scan.symbols
        .filter((symbol) => definitionKinds(this.#index.adapterFor(file.path)).has(symbol.kind) && symbol.range.start.line >= span.start.line && lastLine(symbol.range) === lastLine(span))
        .sort((a, b) => a.range.start.line - b.range.start.line)[0] ?? null
    );
  }

  /** The PAL file a real file mirrors to: its covering one, the source root map for the bootstrap, a package map for a package's initialiser, else its module file. */
  #palFor(file: CatalogFile): string | null {
    const covering = this.#index.coveringPal.get(file.path);
    if (covering) return covering.file.path;
    const source = this.#index.sources.get(file.source);
    const adapter = this.#index.adapterFor(file.path);
    if (!source || !adapter) return null;
    if (source.bootstrap === file.path) return this.#index.mapIn(source.pal);
    if (source.path !== "." && !file.path.startsWith(`${source.path}/`)) return null;
    const inner = source.path === "." ? file.path : file.path.slice(source.path.length + 1);
    const dir = posix.dirname(inner);
    if (dir !== "." && adapter.moduleCandidates(dir).includes(inner)) return this.#index.mapIn(`${source.pal}/${dir}`);
    const module = inner.replace(/\.[^./]+$/, "");
    const generic = `${source.pal}/${module}.pal`;
    const conflict = this.#mapping.workspace.diagnostics.find((item) => item.code === "E208" && item.file === generic);
    if (conflict) {
      if (!this.#diagnostics.includes(conflict)) this.#diagnostics.push(conflict);
      return null;
    }
    const prefix = source.path === "." ? "" : `${source.path}/`;
    const siblings = adapter.moduleCandidates(module).filter((candidate) =>
      candidate.slice(0, -posix.extname(candidate).length) === module && this.#index.catalog.has(prefix + candidate));
    const bound = this.#mapping.workspace.files.find(({ path }) => path === generic)?.covers;
    if (siblings.length > 1 || (bound && bound !== file.path)) return `${source.pal}/${inner}.pal`;
    if (adapter.exactModuleExtensions?.includes(posix.extname(inner))) return `${source.pal}/${inner}.pal`;
    return adapter.moduleCandidates(module).includes(inner) ? generic : null;
  }

  #target(pal: string): Target {
    let target = this.#targets.get(pal);
    if (!target) this.#targets.set(pal, (target = { pal, intents: [], units: [], top: null }));
    return target;
  }

  /** Drafts a unit's outermost declaration into its PAL file. */
  #addUnit(unit: Unit): void {
    let root = unit;
    while (root.symbol.parent && root.model.units.has(root.symbol.parent)) root = root.model.units.get(root.symbol.parent)!;
    const target = this.#target(root.model.pal!);
    if (!target.units.includes(root)) target.units.push(root);
  }

  /** The PAL declaration that already maps to a unit's symbol, or that PAL writes under its name in its PAL file. */
  #existing(unit: Unit): MappedDeclaration | null {
    return (
      this.#index.bySymbol.get(`${unit.model.file.path}#${unit.symbol.id}`) ??
      this.#mapping.declarations.find((declaration) => declaration.file === unit.model.pal && declaration.qualifiedName === unit.symbol.id) ??
      null
    );
  }

  // Stage sites and the flow.

  /** The flow of a function (`within` its id) or of the top-level code (`null`); `null` without stage sites. */
  #flow(model: Model, inner: string | null): DraftFlow | null {
    if (model.flows.has(inner)) return model.flows.get(inner)!;
    const file = model.file;
    const fn = inner === null ? null : (file.scan.symbols.find((symbol) => symbol.id === inner) ?? null);
    const params = fn ? fn.params.filter((param) => param.variadic === null).map((param) => param.name) : [];
    const anchors = new Map<string, Marker[]>();
    for (const marker of file.scan.markers) {
      if (marker.kind !== "anchor" || !marker.span || (enclosingSymbol(file.scan.symbols, marker.line, FUNCTIONS)?.id ?? null) !== inner) continue;
      anchors.set(marker.name, [...(anchors.get(marker.name) ?? []), marker]);
    }
    const spans = [...anchors.values()].flat().map((marker) => marker.span!);
    const raw: Stage[] = [...anchors].map(([name, parts]) => ({
      text: `&${name}`,
      kind: "stage",
      ranges: parts.map((part) => part.span!),
      uses: params.filter((param) => parts.some((part) => part.params.includes(param))),
      args: [],
      at: parts.map((part) => part.span!.start).sort(compare)[0]!,
    }));
    const calls = callSites(this.#index, file, inner).filter((call) => call.role !== "private" && !spans.some((span) => within(rangeOf(call.site), span)));
    const stages = calls.filter((call) => call.role === "stage");
    for (const call of calls) {
      const range = rangeOf(call.site);
      // A call on some paths only (a branch, a handler, a loop) is not part of the sequence every run keeps.
      // A stage PAL cannot name (the project's own helper called `and`): left to the flow's `...`, so the file parses.
      const unnamable = call.role === "stage" && call.stage!.text.split(/[.:]+/).some((part) => FORBIDDEN_WORDS.has(part) || KEYWORDS.has(part));
      if (call.role === "stage" && !call.site.branch && !unnamable) {
        raw.push({ text: call.stage!.text, kind: "stage", ranges: [range], uses: uses(call.site.args.map((arg) => argumentValue(this.#index.adapterFor(file.path), arg)), params), args: [], at: call.site.end });
      } else if (!stages.some((stage) => stage !== call && compare(stage.site.position, call.site.position) <= 0 && compare(call.site.end, stage.site.end) <= 0)) {
        raw.push({ text: "...", kind: "omission", ranges: [range], uses: [], args: [], at: call.site.end });
      }
    }
    raw.sort((a, b) => compare(a.at, b.at));
    const items: Stage[] = [];
    for (const item of raw) {
      const last = items.at(-1);
      if (item.kind === "omission" && last?.kind === "omission") last.ranges.push(...item.ranges);
      else items.push(item);
    }
    let flow: DraftFlow | null = null;
    if (items.some((item) => item.kind === "stage")) {
      const callable = new Set(items.filter((item) => item.kind === "stage" && params.includes(item.text)).map((item) => item.text));
      const values = params.filter((param) => !callable.has(param));
      let input: string | null = null;
      let most = 0;
      for (const param of values) {
        const count = items.filter((item) => item.kind === "stage" && item.uses.includes(param)).length;
        if (count > most) [input, most] = [param, count];
      }
      const chain: Stage[] = input === null ? items : [{ text: input, kind: "value", ranges: [], uses: [], args: [], at: { line: 0, col: 0 } }, ...items];
      for (const param of values) {
        if (param === input) continue;
        chain.find((item) => item.kind === "stage" && item.uses.includes(param))?.args.push(param);
      }
      flow = { returns: fn?.returnsValue ?? false, chain, runs: [] };
    }
    model.flows.set(inner, flow);
    return flow;
  }

  /** The chain indices of the stages a span holds whole. */
  #held(flow: DraftFlow | null, span: Range): number[] {
    return flow ? flow.chain.flatMap((item, index) => (item.kind === "stage" && item.ranges.every((range) => within(range, span)) ? [index] : [])) : [];
  }

  // Intents and cases.

  #intent(slug: string): void {
    const located: Located[] = [];
    for (const file of [...this.#index.catalog.values()].sort((a, b) => compareText(a.path, b.path))) {
      if (file.test) continue;
      for (const marker of file.scan.markers) if (marker.kind === "intent" && marker.name === slug) located.push({ model: this.#model(file), marker });
    }
    const first = located[0]!;
    // An intent PAL already writes is placed by PAL: markers that differ only in their @owner (one names the routine
    // it governs from outside) agree, as status reads them.
    const placed = this.#mapping.intents.intents.some((intent) => intent.slug === slug);
    const written = (marker: Marker) => JSON.stringify([marker.text, marker.prove, marker.count, placed ? null : marker.owner, marker.target]);
    // A slot one marker leaves out agrees with any; two that write one name the same set.
    const conflict = (item: Located, at: number) => (written(item.marker) !== written(first.marker) ? first
      : located.slice(0, at).find((other) => !slotsAgree(item.marker, other.marker)));
    const oddAt = located.findIndex((item, at) => conflict(item, at) !== undefined);
    if (oddAt >= 0) {
      const odd = located[oddAt]!;
      const other = conflict(odd, oddAt)!;
      return this.#skip(slug, odd, "markers_disagree", "E404", `The markers of \`${slug}\` disagree: \`${markerText(odd.marker)}\` differs from \`${markerText(other.marker)}\` at \`${where(other)}\`; the intent is not drafted.${odd.marker.owner !== other.marker.owner ? " Every marker of one intent writes the same owner: @package when its files share a folder, @source when they do not (pal-cli docs writing/markers)." : ""}`);
    }
    const text = first.marker.text;
    if (text === null) return this.#skip(slug, first, "cannot_place", "E404", `\`pal-intent: ${slug}\` carries no text, and an intent needs one; the intent is not drafted.`);
    // A marker that governs nothing (inside an expression: E604) would draft a rule no code enforces.
    const loose = located.find((item) => !item.marker.span);
    if (loose && !this.#mapping.intents.intents.some((intent) => intent.slug === slug)) {
      // A region whose closing marker sits in another block (before another clause of the statement) leaves its opening marker no span
      // either: that E601 is the cause, not an expression.
      const unclosed = (loose.model.file.scan.problems ?? []).some(({ code }) => code === "E601");
      return this.#skip(slug, loose, "cannot_place", "E604", unclosed
        ? `\`pal-intent: ${slug}\` at \`${where(loose)}\` governs no code: its region's closing marker sits in another block (the E601 for this file); close the region inside the block it opens in (a clause of the same statement is another block), or drop the closing marker. The intent is not drafted.`
        : `\`pal-intent: ${slug}\` at \`${where(loose)}\` governs no code${(() => {
          // The scan's own reason (above `} else`, nothing after it in its block, inside an expression), not a guess.
          const reason = (loose.model.file.scan.problems ?? []).find(({ code, line }) => code === "E604" && line === loose.marker.line)?.message.replace(/^`[^`]*`\s*/, "");
          return reason ? `: it ${reason.replace(/;.*$/, "")}` : " (inside an expression)";
        })()}; the intent is not drafted. Put the marker on its own line directly above the statement that enforces it (above the statement, not above a clause of it: inside a clause, above the clause's first statement).`);
    }

    // Each slot from the markers that write it (they agree, above), in the glossary's order and spelling.
    const order = slotOrder(this.#mapping.glossary);
    const fromMarkers = (key: SlotKey): string[] | null => {
      const written = located.find((item) => item.marker[key] !== undefined)?.marker[key];
      return written === undefined ? null : inGlossaryOrder(written, order[key], key === "entities");
    };
    const existing = this.#mapping.intents.intents.find((intent) => intent.slug === slug);
    if (existing) {
      const wanted = bracket(first.marker);
      // A slot no marker writes stays as PAL has it: capture never removes one (E404 says the markers lack it).
      const slots = Object.fromEntries(SLOT_KEYS.map((key) => {
        const pal = existing.intent[key].map(({ name }) => name);
        const marked = fromMarkers(key);
        return [key, { names: marked ?? pal, changed: marked !== null && !sameNames(marked, pal, key === "entities") }];
      })) as Record<SlotKey, { names: string[]; changed: boolean }>;
      if (text !== joined(existing.intent.text) || wanted !== bracket(existing.intent) || slots.categories.changed || slots.entities.changed) {
        this.#aligned.set(existing, { text, bracket: wanted, slots: slotsText(slots.categories.names, slots.entities.names) });
      }
      // A marker moved over a flow PAL already writes: capture never moves an intent there, so it says what to do
      // instead of "no PAL changes" while verify reports the difference.
      const moved = this.#mapping.intents.stale.find((stale) => stale.slug === slug && stale.case === null && stale.moved);
      if (moved) this.#skipped.push({ slug, marker: { file: moved.file, line: moved.line }, reason: "existing_flow",
        detail: `PAL already writes [${slug}], and the marker moved: ${moved.moved}. Capture does not move an intent PAL already writes: move \`[${slug}]\` in PAL to where the marker puts it, or move the marker back (pal-cli docs capture).` });
      return;
    }

    let place: Place | null = null;
    for (const item of located) {
      const found = this.#place(item.model, item.marker);
      const problem = "problem" in found ? found.problem : item.marker.target !== null ? this.#targetProblem(found, item.marker.target) : null;
      if (problem !== null) return this.#skip(slug, item, "cannot_place", "E405", `${problem} The intent is not drafted.`);
      const at = found as Place;
      if (place === null) place = at;
      else if (placeKey(place) !== placeKey(at)) {
        // One rule enforced in two routines is declared where both sit: say which owner to write on every marker.
        const sameFile = item.model.file.path === first.model.file.path;
        // Both in one routine: that routine is the owner, not the whole module.
        const routine = sameFile && item.marker.in && item.marker.in === first.marker.in ? item.marker.in : null;
        const owner = routine ? `@${routine} on every marker (both sit in ${routine})` : sameFile ? "@<Class> on every marker when both sit in one class, else @module" : "@package or @source on every marker (the scope that holds both files)";
        return this.#skip(slug, item, "markers_disagree", "E404", `The markers of \`${slug}\` put it in different places: ${placeText(at)} here, ${placeText(place)} at \`${where(first)}\`; the intent is not drafted. To declare it once for both, write ${owner}, with the same full text (pal-cli docs writing/markers, OWNER).`);
      }
    }
    const drafted: Drafted = { slug, bracket: bracket(first.marker), target: first.marker.target, categories: fromMarkers("categories") ?? [], entities: fromMarkers("entities") ?? [],
      text, cases: [], first: { file: first.model.file.path, line: first.marker.line } };
    if (this.#attach(place!, drafted, first)) this.#drafted.set(slug, drafted);
  }

  /** Where a marker puts its intent: by its `@owner`, else by the rules of; a directed marker's goes in a block, never on a stage line. */
  #place(model: Model, marker: Marker): Place | { problem: string } {
    const file = model.file;
    const symbols = file.scan.symbols;
    const unmirrored = { problem: `No PAL file mirrors \`${file.path}\`: it is outside \`@${file.source}\`'s \`path\`.` };
    const module = (pal: string | null): Place | { problem: string } => (pal ? { kind: "module", pal, model: pal === model.pal ? model : null } : unmirrored);
    const unit = (symbol: CodeSymbol): Place | { problem: string } => (model.pal ? { kind: "unit", unit: model.units.get(symbol.id)! } : unmirrored);
    if (marker.owner !== null) {
      const named = namedOwner(this.#index, marker.owner, file);
      if ("problem" in named) return named;
      if (named.kind === "module") return module(named.pal ?? model.pal);
      return named.symbol ? unit(named.symbol) : { kind: "declaration", declaration: named.declaration! };
    }
    if (marker.rule === "module") return module(model.pal);
    const whole = this.#whole(file, marker);
    if (whole) return unit(whole);
    const fn = enclosingSymbol(symbols, marker.line, FUNCTIONS);
    const span = marker.span;
    if (marker.target === null && span) {
      const flow = fn || model.top ? this.#flow(model, fn?.id ?? null) : null;
      const held = this.#held(flow, span);
      if (flow && held.length > 0) {
        const stages = flow.chain.flatMap((item, index) => (item.kind === "stage" ? [index] : []));
        if (held.length === stages.length) return fn ? unit(fn) : module(model.pal);
        const first = held[0]!;
        const last = held.at(-1)!;
        const names = held.map((index) => `\`${flow.chain[index]!.text}\``).join(", ");
        const gap = flow.chain.slice(first, last + 1).find((item, offset) => !held.includes(first + offset) && !(item.kind === "omission" && item.ranges.every((range) => within(range, span))));
        if (gap) return { problem: `\`pal-intent: ${marker.name}\`'s span holds ${names}, which are not consecutive in the drafted flow: \`${gap.text}\` stands between them.` };
        if (first === 0) return { problem: `\`pal-intent: ${marker.name}\`'s span holds the flow's input \`${flow.chain[0]!.text}\` without all its stages, and no stage line holds an input: give the marker an owner${fn ? ` (\`pal-intent: ${marker.name} @${fn.id} ...\`: the intent is then the routine's)` : " (\`@<routine>\`)"}, or span only later stages.` };
        return model.pal ? { kind: "line", model, within: fn?.id ?? null, first, last } : unmirrored;
      }
    }
    if (fn) return unit(fn);
    const cls = enclosingSymbol(symbols, marker.line, memberKinds(this.#index.adapterFor(file.path)));
    return cls ? unit(cls) : module(model.pal);
  }

  /** A target must be a flow input, stage or parameter of the block that holds the intent. */
  #targetProblem(place: Place, target: string): string | null {
    const names = new Set<string>();
    const fromFlow = (flow: DraftFlow | null) => flow?.chain.forEach((item) => item.kind !== "omission" && names.add(item.text));
    const fromPal = (items: readonly Item[]) => {
      for (const item of items) {
        if (item.type !== "statement" || item.expression?.type !== "flow") continue;
        for (const stage of [item.expression.input, ...item.expression.stages]) if (stage.type === "ref") names.add(stage.text);
      }
    };
    let block = "";
    if (place.kind === "unit") {
      const symbol = place.unit.symbol;
      block = symbol.id;
      symbol.params.forEach((param) => names.add(param.name));
      if (FUNCTIONS.has(symbol.kind)) fromFlow(this.#flow(place.unit.model, symbol.id));
      const node = this.#existing(place.unit)?.node;
      if (node && "body" in node) fromPal(node.body ?? []);
    } else if (place.kind === "declaration") {
      const node = place.declaration.node;
      block = place.declaration.qualifiedName;
      if (node.type === "routine") node.params.forEach((param) => param.type === "param" && names.add(param.name));
      if ("body" in node) fromPal(node.body ?? []);
    } else if (place.kind === "module") {
      block = `the top-level code of \`${place.pal}\``;
      if (place.model) fromFlow(this.#flow(place.model, null));
      const existing = this.#palFile(place.pal);
      if (existing) fromPal(existing.parse.file.items);
    } else return null;
    return names.has(target) ? null : `\`-> ${target}\` is no flow input, stage or parameter of ${place.kind === "module" ? block : `\`${block}\``}.`;
  }

  /** Puts a drafted intent in its place, unless the place would change a flow PAL already writes. */
  #attach(place: Place, drafted: Drafted, first: Located): boolean {
    switch (place.kind) {
      case "module":
        this.#target(place.pal).intents.push(drafted);
        this.#homes.set(drafted, place.pal);
        return true;
      case "unit":
        place.unit.intents.push(drafted);
        this.#addUnit(place.unit);
        this.#homes.set(drafted, place.unit.model.pal!);
        return true;
      case "declaration":
        this.#declared.set(place.declaration, [...(this.#declared.get(place.declaration) ?? []), drafted]);
        this.#homes.set(drafted, place.declaration.file);
        return true;
      case "line": {
        const model = place.model;
        const flow = this.#flow(model, place.within)!;
        const stages = flow.chain.slice(place.first, place.last + 1).map((item) => `\`${item.text}\``).join(", ");
        const unit = place.within === null ? null : model.units.get(place.within)!;
        const existing = unit ? this.#existing(unit)?.node : null;
        const written = unit ? existing && "body" in existing && (existing.body ?? []).some(isStatement) : this.#palFile(model.pal!)?.parse.file.items.some(isStatement);
        if (written) {
          const owner = unit ? `\`${unit.symbol.id}\`` : `the top-level code of \`${model.pal}\``;
          this.#skipped.push({ slug: drafted.slug, marker: { file: model.file.path, line: first.marker.line }, reason: "existing_flow", detail: `PAL already writes a flow for ${owner} (${model.pal}), and capture does not edit a written flow. Write the intent there yourself: a line \`!! [${drafted.slug}] <the marker's text>\` directly above the stage line of ${stages}, its ?? cases under it, then pal-cli fmt (pal-cli docs writing/intents). An intent for the whole routine instead: put the !! line first in the routine and name the routine in the marker (pal-intent: ${drafted.slug} @<routine> ...).` });
          return false;
        }
        const same = flow.runs.find((run) => run.first === place.first && run.last === place.last);
        const overlap = flow.runs.find((run) => run.first <= place.last && place.first <= run.last);
        if (!same && overlap) {
          this.#skip(drafted.slug, first, "cannot_place", "E405", `\`pal-intent: ${drafted.slug}\`'s span holds ${stages}, which overlap the stage line of \`[${overlap.intents[0]!.slug}]\`; the intent is not drafted. Mark a span that holds whole stage lines only: move the marker to the statement it enforces, or put it on the same stages.`);
          return false;
        }
        if (same) same.intents.push(drafted);
        else flow.runs.push({ first: place.first, last: place.last, intents: [drafted] });
        flow.runs.sort((a, b) => a.first - b.first);
        if (unit) this.#addUnit(unit);
        else this.#target(model.pal!).top = model;
        this.#homes.set(drafted, model.pal!);
        return true;
      }
    }
  }

  /** `??` cases from proof tags with text, in the order of the tags by file path and line. */
  #cases(tests: readonly CatalogFile[]): void {
    const tags = new Map<string, { file: CatalogFile; marker: Marker; slug: string; name: string; text: string }[]>();
    for (const file of tests) {
      for (const marker of file.scan.markers) {
        if (marker.kind !== "proof" || marker.text === null || marker.cases.length !== 1) continue;
        const { slug, case: name } = marker.cases[0]!;
        const key = `${slug}/${name}`;
        tags.set(key, [...(tags.get(key) ?? []), { file, marker, slug, name, text: marker.text }]);
      }
    }
    for (const [key, found] of tags) {
      const first = found[0]!;
      const odd = found.find((tag) => tag.text !== first.text);
      if (odd) {
        this.#diagnostics.push(fileDiagnostic("E404", odd.file.path, odd.marker.line, 1, `The tags of \`${key}\` disagree on its text: \`${odd.text}\` differs from \`${first.text}\` at \`${first.file.path}:${first.marker.line}\`; the case is not drafted.`));
        continue;
      }
      const existing = this.#mapping.intents.intents.find((intent) => intent.slug === first.slug);
      if (existing) {
        const context = this.#mapping.workspace.files.find((file) => file.path === existing.file);
        if (!context || !governs(context.path, context.source, first.file.source)) continue;
        const written = existing.intent.cases.find((item) => item.name === first.name);
        if (written) {
          if (joined(written.text) !== first.text) this.#alignedCases.set(written, first.text);
        } else this.#addedCases.set(existing, [...(this.#addedCases.get(existing) ?? []), { name: first.name, text: first.text }]);
        continue;
      }
      const drafted = this.#drafted.get(first.slug);
      const home = drafted ? this.#homes.get(drafted)! : null;
      if (drafted && home && governs(home, this.#sourceOf(home), first.file.source)) drafted.cases.push({ name: first.name, text: first.text });
    }
  }

  #sourceOf(pal: string): string | null {
    return [...this.#index.sources.values()].find((source) => pal.startsWith(`${source.pal}/`))?.alias ?? null;
  }

  #skip(slug: string, at: Located, reason: SkipReason, code: Code, message: string): void {
    this.#skipped.push({ slug, marker: { file: at.model.file.path, line: at.marker.line }, reason, detail: message });
    this.#diagnostics.push(fileDiagnostic(code, at.model.file.path, at.marker.line, 1, message));
  }

  // Writing.

  #write(): DraftedFile[] {
    const paths = new Set<string>(this.#targets.keys());
    for (const intent of [...this.#aligned.keys(), ...this.#addedCases.keys()]) paths.add(intent.file);
    for (const written of this.#alignedCases.keys()) paths.add(this.#mapping.intents.intents.find((intent) => intent.intent.cases.includes(written))!.file);
    for (const declaration of this.#declared.keys()) paths.add(declaration.file);

    const files: DraftedFile[] = [];
    for (const pal of [...paths].sort(compareText)) {
      const existing = this.#palFile(pal);
      const before = existing ? (this.#mapping.workspace.tree.read(pal)?.toString("utf8") ?? "") : "";
      if (existing && existing.parse.diagnostics.length > 0) {
        this.#diagnostics.push(...existing.parse.diagnostics.map((item) => ({ ...item, file: pal })));
        continue;
      }
      const text = existing ? this.#merge(existing, before, this.#targets.get(pal)) : this.#create(this.#targets.get(pal)!);
      const formatted = format(text, slotOrder(this.#mapping.glossary));
      if (!formatted.ok) {
        // Name the drafted line at fault (a flow stage the code's construct cannot be written as), not only its number.
        const drafted = text.split("\n");
        const detail = formatted.reason === "diagnostics" ? formatted.diagnostics.map((item) => `${item.code} at line ${item.line}${drafted[item.line - 1]?.trim() ? ` (\`${drafted[item.line - 1]!.trim().slice(0, 100)}\`)` : ""}: ${item.message}`).join("; ") : formatted.message;
        this.#diagnostics.push(fileDiagnostic("E102", pal, 1, 1, `Drafting would write PAL that does not parse, so \`${pal}\` is left as it is (write this one by hand; the files under PAL diff, if any, are still proposed): ${detail}`));
        continue;
      }
      if (existing && formatted.text === before) continue;
      const lines = (text: string) => text.split("\n").slice(0, -1).map((line, index) => ({ line: index + 1, text: line }));
      files.push({ pal, created: existing === null, before, after: formatted.text, pal_diff: unitDiff(lines(before), lines(formatted.text)) ?? "" });
    }
    return files;
  }

  #palFile(pal: string): WorkspaceFile | null {
    return this.#mapping.workspace.files.find((file) => file.path === pal) ?? null;
  }

  /** A new PAL file: module-level intents, declarations in code order, the top-level flow, and `...` for what it does not write. */
  #create(target: Target): string {
    const blocks: string[][] = [];
    const intents = ordered(target.intents).flatMap((intent) => intentLines(intent, 0));
    if (intents.length > 0) blocks.push(intents);
    for (const unit of sortUnits(target.units)) blocks.push(this.#unitLines(unit, 0, true));
    const flow = target.top ? this.#flow(target.top, null) : null;
    if (flow) blocks.push(flowLines(flow, 0));
    const covered = target.top?.file ?? target.units[0]?.model.file ?? this.#covered(target.pal);
    const drafted = new Set(target.units.map((unit) => unit.symbol.id));
    if (covered?.scan.symbols.some((symbol) => symbol.parent === null && symbol.public && symbol.kind !== "variable" && !drafted.has(symbol.id))) blocks.push(["..."]);
    return `${blocks.map((block) => block.join("\n")).join("\n\n")}\n`;
  }

  /** The real file a PAL file drafting creates would cover. */
  #covered(pal: string): CatalogFile | null {
    for (const file of this.#index.catalog.values()) if (!file.test && this.#palFor(file) === pal) return file;
    return null;
  }

  #unitLines(unit: Unit, indent: number, created: boolean): string[] {
    const pad = " ".repeat(indent);
    const symbol = unit.symbol;
    const lines = [`${pad}${unit.keyword} ${symbol.name}${unit.keyword === "routine" ? `(${this.#params(unit)})${this.#returns(unit)}` : ""}`];
    const inner = indent + 2;
    lines.push(...ordered(unit.intents).flatMap((intent) => intentLines(intent, inner)));
    const children = this.#index.childSymbols.get(`${unit.model.file.path}#${symbol.id}`) ?? [];
    if (unit.keyword === "enum") lines.push(...children.filter((child) => child.kind === "enum_member").map((child) => `${" ".repeat(inner)}${child.name}`));
    lines.push(...this.#fields(unit).map((field) => `${" ".repeat(inner)}${field}: ...`));
    for (const child of unit.children) lines.push(...this.#unitLines(child, inner, created));
    const flow = unit.keyword === "routine" ? this.#flow(unit.model, symbol.id) : null;
    if (flow) lines.push(...flowLines(flow, inner));
    if (created && (unit.keyword === "class" || unit.keyword === "protocol")) {
      const written = new Set([...unit.children.map((child) => child.symbol.id), ...this.#fields(unit).map((field) => `${symbol.id}.${field}`)]);
      if (children.some((child) => (child.kind === "method" || child.kind === "field") && child.public && !written.has(child.id))) lines.push(`${" ".repeat(inner)}...`);
    }
    return lines;
  }

  /** The class fields its drafted methods' member stages use as their value. */
  #fields(unit: Unit): string[] {
    if (unit.keyword !== "class") return [];
    const children = this.#index.childSymbols.get(`${unit.model.file.path}#${unit.symbol.id}`) ?? [];
    const fields: string[] = [];
    for (const method of unit.children) {
      const params = new Set(method.symbol.params.map((param) => param.name));
      for (const item of this.#flow(method.model, method.symbol.id)?.chain ?? []) {
        const head = item.text.split(".")[0]!;
        if (item.kind !== "stage" || !item.text.includes(".") || params.has(head) || fields.includes(head)) continue;
        if (children.some((child) => child.kind === "field" && child.name === head)) fields.push(head);
      }
    }
    return fields;
  }

  /** Parameter names in order, variadic ones as one `...`, and a type only on a member stage's value. */
  #params(unit: Unit): string {
    const flow = this.#flow(unit.model, unit.symbol.id);
    const written: string[] = [];
    // Names as the code's language writes them.
    const { name: NAME } = namesOf(this.#index.adapterFor(unit.model.file.path));
    for (const param of unit.symbol.params) {
      // A destructured parameter (`{ code, onClose }`) has no name PAL can write: an omission, like a variadic.
      if (param.variadic !== null || !NAME.test(param.name)) {
        if (written.at(-1) !== "...") written.push("...");
        continue;
      }
      const member = flow?.chain.some((item) => item.kind === "stage" && item.text.startsWith(`${param.name}.`));
      // The types its written type names, read by the language's plugin (`User | Guest`, `Optional[User]`); without
      // `typeNames`, a written type that is one name.
      const typeNames = this.#index.adapterFor(unit.model.file.path)?.typeNames;
      const alternatives = param.type ? (typeNames ? [...typeNames(param.type) ?? []] : [param.type.trim()]) : [];
      written.push(member && alternatives.length > 0 && alternatives.every((part) => NAME.test(part)) ? `${param.name}: ${alternatives.join(" or ")}` : param.name);
    }
    return written.join(", ");
  }

  /** `-> T` when the function returns a value and its return type, unwrapped from the async wrapper, is a single name. */
  #returns(unit: Unit): string {
    const symbol = unit.symbol;
    const type = symbol.async ? (symbol.awaitedType ?? symbol.returnType) : symbol.returnType;
    // A type parameter the routine declares (`-> T` of api<T>) resolves to nothing in PAL: left out.
    if (!symbol.returnsValue || type === null || !namesOf(this.#index.adapterFor(unit.model.file.path)).dotted.test(type) || symbol.typeParameters?.includes(type)) return "";
    // A method returning its own type by a word its language says names that type (`selfTypes`): PAL names the class.
    if (selfTypes(this.#index.adapterFor(unit.model.file.path)).includes(type) && symbol.id.includes(".")) return ` -> ${symbol.id.split(".").at(-2)}`;
    const segments = type.split(".");
    if (segments.length === 1) return ` -> ${type}`;
    const last = segments.at(-1)!;
    return ` -> ${sameRef(this.#typeRef(unit.model.file, symbol.id, type), this.#plainType(unit.model.file, last)) ? last : segments.join("::")}`;
  }

  #typeRef(file: CatalogFile, inner: string | null, text: string): SiteRef {
    const at = { line: 0, col: 0 };
    return siteRefs(this.#index, file, { in: inner, text, position: at, end: at, call: false, args: [] });
  }

  /** A name by the plain lookup of a PAL file over its covered file: the file's own symbols and imports, then the one top-level symbol of the source. */
  #plainType(file: CatalogFile, name: string): SiteRef {
    const own = this.#typeRef(file, null, name);
    if (own.kind !== "none") return own;
    const found = this.#index.topSymbols.get(file.source)?.get(name) ?? [];
    return found.length === 1 ? { kind: "certain", targets: [{ file: found[0]!.file, id: found[0]!.symbol.id }] } : NONE;
  }

  /** Adds to an existing PAL file what it lacks, and aligns texts and counts; never removes or rewrites a decision. */
  #merge(file: WorkspaceFile, text: string, target: Target | undefined): string {
    const parse = file.parse;
    const edits = new Edits();
    const items = parse.file.items;
    if (target) {
      this.#addIntents(edits, parse, items, null, 0, target.intents);
      // Existing declarations first: a bodyless routine's new intents go on the line a new sibling would also be
      // inserted at, and must stay under their own routine.
      const units = sortUnits(target.units);
      for (const unit of units) {
        const existing = this.#existing(unit);
        if (existing) this.#mergeUnit(edits, parse, unit, existing);
      }
      for (const unit of units) if (!this.#existing(unit)) this.#insertAtEnd(edits, parse, items, this.#unitLines(unit, 0, true), true);
      const flow = target.top ? this.#flow(target.top, null) : null;
      if (flow && !items.some(isStatement)) this.#insertAtEnd(edits, parse, items, flowLines(flow, 0), true);
    }
    for (const [declaration, intents] of this.#declared) {
      if (declaration.file !== file.path) continue;
      const node = declaration.node as Declaration;
      this.#addIntents(edits, parse, node.body ?? [], node.pos.line, node.pos.col + 1, intents);
    }
    for (const intent of this.#mapping.intents.intents) {
      if (intent.file !== file.path) continue;
      const aligned = this.#aligned.get(intent);
      if (aligned) edits.replace(intent.intent.pos.line, textEnd(parse, intent.intent.pos.line) - intent.intent.pos.line + 1, [headLine(parse, intent.intent.pos.line, `[${intent.slug}${aligned.bracket}] ${aligned.slots ? `${aligned.slots} ` : ""}${aligned.text}`)]);
      for (const written of intent.intent.cases) {
        const text = this.#alignedCases.get(written);
        if (text !== undefined) edits.replace(written.pos.line, textEnd(parse, written.pos.line) - written.pos.line + 1, [headLine(parse, written.pos.line, `[${written.name}] ${text}`)]);
      }
      const added = this.#addedCases.get(intent);
      if (added) {
        const first = intent.intent.cases[0];
        const indent = first ? layoutIndent(parse, first.pos.line) : layoutIndent(parse, intent.intent.pos.line) + 3;
        edits.insert(endOf(parse, intent.intent) + 1, added.map((item) => `${" ".repeat(indent)}?? [${item.name}] ${item.text}`), true);
      }
    }
    return edits.apply(text);
  }

  /** Drafts into a declaration PAL already writes: its new intents, nested declarations and fields, and a flow when it has no statement. */
  #mergeUnit(edits: Edits, parse: ParseResult, unit: Unit, declaration: MappedDeclaration): void {
    const node = declaration.node as Declaration;
    const indent = node.pos.col + 1;
    const body = node.body ?? [];
    this.#addIntents(edits, parse, body, node.pos.line, indent, unit.intents);
    const at = () => {
      if (node.type === "routine") {
        const statement = body.find(isStatement);
        if (statement) return statement.pos.line;
      } else if (body.at(-1)?.type === "omission") return body.at(-1)!.pos.line;
      return endOf(parse, node) + 1;
    };
    const names = new Set(body.flatMap((item) => ("name" in item && typeof item.name === "string" ? [item.name] : [])));
    const fields = this.#fields(unit).filter((field) => !names.has(field));
    // Existing children first, as in #merge: their new intents stay under them, not under a new field or sibling.
    for (const child of unit.children) {
      const existing = this.#existing(child);
      if (existing) this.#mergeUnit(edits, parse, child, existing);
    }
    if (fields.length > 0) edits.insert(at(), fields.map((field) => `${" ".repeat(indent)}${field}: ...`));
    for (const child of unit.children) if (!this.#existing(child)) edits.insert(at(), this.#unitLines(child, indent, true));
    const flow = node.type === "routine" ? this.#flow(unit.model, unit.symbol.id) : null;
    if (flow && !body.some(isStatement)) edits.insert(endOf(parse, node) + 1, flowLines(flow, indent));
  }

  /** New owner intents after the block's leading owner intents, new directed intents after all its leading intents. */
  #addIntents(edits: Edits, parse: ParseResult, items: readonly Item[], head: number | null, indent: number, intents: readonly Drafted[]): void {
    if (intents.length === 0) return;
    const leading: Intent[] = [];
    for (const item of items) {
      if (item.type !== "intent") break;
      leading.push(item);
    }
    const owners = leading.filter((intent) => intent.attachment.kind === "owner");
    const start = head !== null ? head + 1 : (items[0]?.pos.line ?? 1);
    const after = (list: readonly Intent[]) => (list.length > 0 ? endOf(parse, list.at(-1)!) + 1 : start);
    const blank = head === null && leading.length === 0 && items.length > 0 ? [""] : [];
    const owner = intents.filter((intent) => intent.target === null);
    const directed = intents.filter((intent) => intent.target !== null);
    if (owner.length > 0) edits.insert(after(owners), [...ordered(owner).flatMap((intent) => intentLines(intent, indent)), ...(directed.length === 0 ? blank : [])]);
    if (directed.length > 0) edits.insert(after(leading), [...ordered(directed).flatMap((intent) => intentLines(intent, indent)), ...blank]);
  }

  /** Lines at the end of a block: before a trailing `...` when it has one. */
  #insertAtEnd(edits: Edits, parse: ParseResult, items: readonly Item[], lines: string[], spaced: boolean): void {
    const last = items.at(-1);
    if (!last) edits.insert(parse.layout.length + 1, lines);
    else if (last.type === "omission") edits.insert(last.pos.line, spaced ? [...lines, ""] : lines);
    else edits.insert(endOf(parse, last) + 1, spaced ? ["", ...lines] : lines);
  }
}

/** Line insertions and replacements on a file's text, by its 1-based line numbers. */
class Edits {
  readonly #inserts = new Map<number, string[]>();
  readonly #replaces = new Map<number, { count: number; lines: string[] }>();

  /** `first`: ahead of what else is inserted there, for cases that must stay under their intent. */
  insert(before: number, lines: readonly string[], first = false): void {
    const existing = this.#inserts.get(before) ?? [];
    this.#inserts.set(before, first ? [...lines, ...existing] : [...existing, ...lines]);
  }

  replace(line: number, count: number, lines: readonly string[]): void {
    this.#replaces.set(line, { count, lines: [...lines] });
  }

  apply(text: string): string {
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const out: string[] = [];
    for (let line = 1; line <= lines.length + 1; line++) {
      out.push(...(this.#inserts.get(line) ?? []));
      if (line > lines.length) break;
      const replaced = this.#replaces.get(line);
      if (replaced) {
        out.push(...replaced.lines);
        line += replaced.count - 1;
      } else out.push(lines[line - 1]!);
    }
    return `${out.join("\n")}\n`;
  }
}

function keywordOf(symbol: CodeSymbol): Unit["keyword"] {
  if (FUNCTIONS.has(symbol.kind)) return "routine";
  return symbol.kind === "enum" ? "enum" : symbol.kind === "interface" ? "protocol" : "class";
}

function isStatement(item: Item): boolean {
  return item.type === "statement" || item.type === "omission";
}

/** The parameters a call uses: an argument value (its prefix already stripped) that is the name, or starts with it and `.`. */
function uses(values: readonly string[], params: readonly string[]): string[] {
  return params.filter((param) => values.some((value) => value === param || value.startsWith(`${param}.`)));
}

function rangeOf(site: { position: Position; end: Position }): Range {
  return { start: site.position, end: site.end };
}

/** Owner intents first, then directed ones, each by their first marker's file and line. */
function ordered(intents: readonly Drafted[]): Drafted[] {
  const byMarker = (a: Drafted, b: Drafted) => compareText(a.first.file, b.first.file) || a.first.line - b.first.line;
  return [...intents.filter((intent) => intent.target === null).sort(byMarker), ...intents.filter((intent) => intent.target !== null).sort(byMarker)];
}

function sortUnits(units: readonly Unit[]): Unit[] {
  return [...units].sort((a, b) => compare(a.symbol.range.start, b.symbol.range.start));
}

function intentLines(intent: Drafted, indent: number): string[] {
  const pad = " ".repeat(indent);
  const slots = slotsText(intent.categories, intent.entities);
  return [`${pad}!! ${intent.target ? `${intent.target} ` : ""}[${intent.slug}${intent.bracket}] ${slots ? `${slots} ` : ""}${intent.text}`, ...intent.cases.map((item) => `${pad}   ?? [${item.name}] ${item.text}`)];
}

/** A flow on one line, or over stage lines when intents govern stage lines. */
function flowLines(flow: DraftFlow, indent: number): string[] {
  const pad = " ".repeat(indent);
  const lead0 = flow.returns ? "return " : "";
  const text = (stage: Stage) => (stage.args.length > 0 ? `${stage.text}(${stage.args.join(", ")})` : stage.text);
  // A flow of one kind-marked element (`return ::create_access_token`) has no input: `...` stands for it, as a
  // kind mark is written only on a stage or an input that a stage follows.
  const lead = `${lead0}${flow.chain.length === 1 && (flow.chain[0]!.text.startsWith("::") || flow.chain[0]!.text.startsWith("&")) ? "...|" : ""}`;
  if (flow.runs.length === 0) return [`${pad}${lead}${flow.chain.map(text).join("|")}`];
  const stagePad = " ".repeat(indent + 2);
  const lines = [`${pad}${lead}${text(flow.chain[0]!)}`];
  for (let index = 1; index < flow.chain.length; index++) {
    const run = flow.runs.find((candidate) => candidate.first === index);
    if (!run) {
      lines.push(`${stagePad}| ${text(flow.chain[index]!)}`);
      continue;
    }
    lines.push(...ordered(run.intents).flatMap((intent) => intentLines(intent, indent + 2)));
    lines.push(`${stagePad}| ${flow.chain.slice(run.first, run.last + 1).map(text).join(" | ")}`);
    index = run.last;
  }
  return lines;
}

/** Whether tests of `source` may prove an intent of the PAL file `pal`. */
function governs(pal: string, palSource: string | null, source: string): boolean {
  return isWorkspaceMap(pal) || palSource === source;
}

function placeKey(place: Place): string {
  switch (place.kind) {
    case "module":
      return `module:${place.pal}`;
    case "unit":
      return `unit:${place.unit.model.file.path}#${place.unit.symbol.id}`;
    case "declaration":
      return `declaration:${place.declaration.id}`;
    case "line":
      return `line:${place.model.file.path}#${place.within}:${place.first}-${place.last}`;
  }
}

function placeText(place: Place): string {
  switch (place.kind) {
    case "module":
      return `at module level of \`${place.pal}\``;
    case "unit":
      return `on \`${place.unit.symbol.id}\``;
    case "declaration":
      return `on \`${place.declaration.qualifiedName}\``;
    case "line": {
      const flow = place.model.flows.get(place.within)!;
      return `on the stage line of ${flow.chain.slice(place.first, place.last + 1).map((item) => `\`${item.text}\``).join(", ")}`;
    }
  }
}

function markerText(marker: Marker): string {
  return ["pal-intent:", `${marker.name}${bracket(marker)}`, marker.owner && `@${marker.owner}`, marker.target && `-> ${marker.target}`, slotsText(marker.categories ?? [], marker.entities ?? []), marker.text].filter(Boolean).join(" ");
}

function where(item: Located): string {
  return `${item.model.file.path}:${item.marker.line}`;
}

function sameRef(a: SiteRef, b: SiteRef): boolean {
  if (a.kind === "external" && b.kind === "external") return a.file === b.file && a.local === b.local;
  if ((a.kind !== "certain" && a.kind !== "name-only") || (b.kind !== "certain" && b.kind !== "name-only")) return false;
  return a.targets.length === 1 && b.targets.length === 1 && a.targets[0]!.file === b.targets[0]!.file && a.targets[0]!.id === b.targets[0]!.id;
}

/** An `!!` or `??` head line rewritten with a new bracket and text, keeping its indentation and target. */
function headLine(parse: ParseResult, line: number, rest: string): string {
  const layout = parse.layout[line - 1]!;
  if (layout.role !== "head") throw new Error(`line ${line} is no intent or case head`);
  return `${" ".repeat(layout.indent)}${layout.symbol} ${layout.target ? `${layout.target} ` : ""}${rest}`;
}

function layoutIndent(parse: ParseResult, line: number): number {
  const layout = parse.layout[line - 1];
  return layout && layout.role !== "blank" ? layout.indent : 0;
}

/** The last line of a head's text: the head line and its continuation lines. */
function textEnd(parse: ParseResult, line: number): number {
  let end = line;
  while (parse.layout[end]?.role === "text") end++;
  return end;
}

/** The last line of an item: its deepest position, and the continuation lines of an intent or case text there. */
export function endOf(parse: ParseResult, item: object): number {
  return textEnd(parse, deepest(item));
}

function deepest(value: unknown): number {
  if (value === null || typeof value !== "object") return 0;
  let line = 0;
  for (const [key, inner] of Object.entries(value)) {
    if (key === "pos" && inner && typeof inner === "object" && "line" in inner) line = Math.max(line, (inner as { line: number }).line);
    else line = Math.max(line, deepest(inner));
  }
  return line;
}

function compare(a: Position, b: Position): number {
  return a.line - b.line || a.col - b.col;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
