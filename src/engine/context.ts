import { impactsByIntent, type IntentImpact } from "./impact-view.js";
import { reasonsAboveCounted, type ReasonAbove } from "./reasons.js";
import { certainCallees, isWholeClass, membersBeside, refLinks, type RefSide, refSide } from "./ref-graph.js";
import { NOTE_CATEGORIES, noteCategories } from "../language/notes.js";
import { definitionKinds } from "../language/scope.js";
import { literalsOn, numbersOn } from "../language/literals.js";
import { bindingsAt, conditionsOn } from "./line-facts.js";
import { type CodeSymbol, type Marker, type RefusalKind } from "../language/contract.js";
import type { Declaration, Flow, Item, Pos, Rung, StageKind } from "../parser/ast.js";
import { renderLine } from "../parser/format.js";
import { fileRung, rungOf } from "../parser/rungs.js";
import type { CatalogFile } from "./catalog.js";
import { coverage } from "./check.js";
import { impactSpans, potentialImpacts, reliedOn } from "./dependency-impact.js";
import { unmarkedSiblings, type UnmarkedSiblings } from "./unmarked-siblings.js";
import { missedRefusals } from "./marker-misses.js";
import { refusalsOf, sourceRefusalKinds, unmarkedRefusals } from "./refusals.js";
import { type Covered, coveredBy } from "./covers.js";
import { entryPoints, guardsOf } from "./entry-points.js";
import type { MappedDeclaration } from "./declarations.js";
import { codeFile, moduleId, repoFile, symbolId } from "./ids.js";
import { enclosingDeclarations, enclosingSymbol, type GoverningIntent, governingIntents, lastLine, type MappedIntent, stageSite } from "./intents.js";
import { type Mapping, palFileId } from "./mapping.js";
import { locateNote, locatePalNote, type LocatedNote } from "./notes.js";
import { palNotes } from "./pal-notes.js";
import { contextFiling, type EntityLink } from "./filing.js";
import type { PendingReason, ResolvedReference } from "./resolve.js";
import { type Target, touches } from "./targets.js";
import { groupImpactReview, type WorkItem, type Worklist } from "./worklist.js";
import { type Structure, structureOf } from "./structure.js";
import type { WorkspaceFile } from "./workspace.js";

/** The level a governing intent comes from. */
export type ContextLevel = "workspace" | "source" | "package" | "module" | "local" | "span";

export interface ContextIntent {
  slug: string;
  level: ContextLevel;
  prove: boolean;
  state: MappedIntent["state"];
  /** `covered/total` proof cases with a proof test, for a proven intent. */
  coverage: string | null;
  text: string;
  /** The declaration it is written in, by qualified name, `stay_fee`; `null` for a file-level or inherited intent. */
  owner: string | null;
  enforcement_points: { file: string; range: [number, number] }[];
  /** The rules it exists because of, as its `^^` line names them; absent when it names none. */
  reasons?: string[];
  /** How many rules name it as their reason; absent when none do. Such a rule needs no marker and no test. */
  under?: number;
  /** Its categories as written; present only when it is filed somewhere (engine/filing.ts). */
  categories?: string[];
  /** Its entities: written on it (`stated`) or named by its marked code (`code`, with the first place). */
  entities?: EntityLink[];
  /** The domains of its categories, its own (`own`) or those of an intent it serves (`through`). */
  domains?: { domain: string; how: "own" | "through" }[];
  /** A test's `file` is repository-relative; `result` is `null`: test results are not read yet. */
  proof_cases: { id: string; text: string | null; written: boolean; tests: { id: string; file: string; result: null }[] }[];
}

export interface ContextStage {
  /** As written, with its kind mark; `...` for an open stage. */
  text: string;
  kind?: StageKind;
  /** `implemented` or `pending` where conformance checks it, else the reference state; `fill` for an open stage. */
  state: string;
  reason?: PendingReason;
  /** First and last line of its code in the flow's real file. */
  range?: [number, number] | null;
  /** The file its call is in, `@<alias>/…`, when it is known. */
  file?: string;
  /** For `...`: the lines it stands for; `null` when a neighbour is pending. */
  fill?: [number, number] | null;
  you_are_here?: true;
  /** With `depth` 1 or more: its lines of code, numbered. */
  snippet?: string;
}

export interface ContextFlow {
  /** The declaration id, or the PAL file id for top-level code. */
  decl: string;
  /** The declaration by qualified name, `stay_fee`; `null` for the file's top-level flows. */
  owner: string | null;
  /** Its position among the block's flows. */
  index: number;
  /** The flow as one line, without intents. */
  text: string;
  /** The real file its stages are in, `@<alias>/…`; `null` without one. */
  file: string | null;
  stages: ContextStage[];
}

/** `pal-cli context`. */
/** A refusal in the target no rule's marker governs: its line and statement, and what is said of it. */
export interface UnmarkedRefusal {
  line: number; text: string; guard?: string; declared?: string; reads?: { name: string; slug: string; line: number }; gate?: { name: string; slugs: string[] };
  near?: { slugs: string[]; span: [number, number] };
}

export interface ContextBundle {
  target: { id: string; file: string; line: number | null };
  pal: {
    file: string; line: number; rung: Rung | null; text: string;
    /** The declaration `text` shows, by id; `null` for the whole PAL file. */
    decl: string | null;
    /** For the whole PAL file: its top-level declarations, each with its line as written, `routine a(x)`. */
    declarations?: { decl: string; line: number; text: string }[];
  } | null;
  intents: ContextIntent[];
  flows: ContextFlow[];
  used_by: { file: string; line: number; decl: string; stage_index: number }[];
  refs: { up: RefSide; down: RefSide } | null;
  /** The line range of the target in real code; with `depth` 1 or more, its lines. */
  code: { file: string; range: [number, number] | null; snippet?: string } | null;
  work: WorkItem[];
  indirect_impacts?: { items: IntentImpact[]; omitted: number };
  /** Intents the target relies on through the code it calls; it inherits their rules. */
  /** `line` is where the intent's marker is; `defined`, where the code it is marked in is defined. */
  relies_on?: { slug: string; text: string; via: string[]; file: string; line: number; defined?: { file: string; line: number }; call?: { file: string; line: number; text: string } }[];
  /** Where the target raises or throws and no rule's marker governs the line (the lang plugin's raises). */
  /** The target code's line comment token, from its language plugin (`#`, `//`): how a marker is written there. */
  comment?: string;
  /** Intent markers in the target that PAL has no intent for yet: written, not captured. */
  uncaptured?: string[];
  /** Rules relied on beyond the ones listed (the nearest first). */
  relies_on_omitted?: number;
  /** A line in no routine, or a whole file: what each intent marked over it holds (its routines and their entries). */
  covers?: ({ slug: string } & Covered)[];
  unmarked_raises?: { file: string; total: number; items: UnmarkedRefusal[] };
  /**
   * The entities a code symbol of the target is (`pal/_entities.pal`): the target is that symbol or holds it. Each with
   * its words, the symbol and how many intents involve it.
   */
  bound_entities?: { name: string; description: string; symbol: string; place: string; intents: number }[];
  /**
   * The same refusals, each with its kind (`raise`, `value`, `abort`, `response`), and `kinds`: those the target's
   * source holds (its rows say their kind only when there are several). `unmarked_raises` holds them too, for one release.
   */
  unmarked_refusals?: { file: string; total: number; kinds: RefusalKind[]; items: (UnmarkedRefusal & { kind: RefusalKind })[] };
  /** Rules marked in other files around a use of this file's code (a router included only in development). */
  marked_where_used?: { slug: string; text: string; places: { file: string; line: number; uses: string }[] }[];
  /** A whole file: per routine, the rules its own calls reach that not every routine of the file reaches (a route's permission check). */
  routine_rules?: { routine: string; line: number; rules: { slug: string; call: string | null }[] }[];
  /** Certain calls from the target into code that raises (a role gate, a limit helper), on lines no marker governs. */
  /** `kind`: the refusal's kind; `kinds`: those its source refuses in (a row says the kind only when there are several). */
  unmarked_checks?: { file: string; total: number; items: { line: number; text: string; callee: string; raises: string; kind: RefusalKind; kinds: RefusalKind[] }[] };
  unmarked_siblings?: UnmarkedSiblings[];
  /**
   * A routine asked for by name: the code that references it (calls it, names it, or a framework entry that runs it,
   * such as a route it guards), each with the rules marked there. Static references only.
   */
  code_users?: { total: number; items: CodeUser[]; omitted: number; ref: string };
  /** The structure around a symbol the scan knows, mapped or not (`engine/structure.ts`): CALLS, CALLERS, ENTRIES,
   * TESTS and TYPED USES. */
  calls?: Structure["calls"];
  callers?: Structure["callers"];
  entries?: Structure["entries"];
  tests?: Structure["tests"];
  typed?: Structure["typed"];
  fields?: Structure["fields"];
  /** For a framework entry's handler: what the framework runs before it (its guards), each with the rules marked in it. */
  runs_first?: { entry: string; guards: { symbol: string; file: string; line: number; rules: string[] }[] };
  notes?: { items: LocatedNote[]; omitted: number };
  /** Per rule here that names reasons: the chain above it, nearest first (its `^^` lines, then theirs), each link
   * with the count of rules under it. */
  reasons?: { slug: string; chain: ReasonAbove[] }[];
}

export interface CodeUser {
  /** The routine, the entry's handler, a test, or `top-level code`. */
  name: string;
  file: string;
  /** Where it references the target: the call or name, or the entry's own line. */
  line: number;
  /** `call` calls it; `name` names it without calling (passes it on); `entry` a framework entry runs it. */
  via: "call" | "name" | "entry" | "top-level" | "test" | "event" | "binding";
  /** For `entry` and other origins: what the plugin calls it (`<framework> route GET /users/`). */
  label?: string;
  /** The entry runs the target before its handler (a guard), rather than as its handler. */
  guard?: true;
  /** Matched by the name alone: the receiver was not resolved. */
  name_only?: true;
  rules: string[];
}

/** The most users `context` lists; the rest are counted. */
export const CODE_USERS_SHOWN = 8;

const BLOCKS = new Set<Item["type"]>(["routine", "class", "data", "enum", "protocol"]);
/** The most lines a stage's snippet shows, and the target's. */
export const STAGE_SNIPPET_LINES = 5;
export const TARGET_SNIPPET_LINES = 12;

interface Focus {
  id: string;
  file: string;
  line: number | null;
  /** The real file, repository-relative. */
  real: CatalogFile | null;
  symbol: CodeSymbol | null;
  pal: WorkspaceFile | null;
  /** The declaration whose text `pal` shows; `null` for the whole PAL file. */
  declaration: MappedDeclaration | null;
  /** The blocks whose flows the bundle shows: declaration ids, or a PAL file id for its top-level flows. */
  blocks: string[];
  /** Declarations and symbols `used_by` looks for. */
  declarations: Set<string>;
  symbols: Set<string>;
  intents: Map<string, ContextLevel>;
}

/**
 * The context bundle of a target: what was asked for, the
 * covering PAL text, governing intents, the flows it is part of with each
 * stage's state and each omission's fill, the PAL references to it, and the
 * worklist items that touch it.
 */
export function contextBundle(mapping: Mapping, worklist: Worklist, target: Exclude<Target, { dir: true }>, options: { depth: number; includeRefs?: boolean; window?: [number, number] }): ContextBundle {
  const focus = focusOf(mapping, target);
  const lines = (path: string) => linesOf(mapping, path);
  const snippet = (path: string, range: [number, number], max: number) => (options.depth > 0 ? numbered(lines(path), range, max, path) : undefined);

  // A file-level intent named by '!slug': its own lines (wording and cases), not the whole PAL file.
  const own = target.kind === "intent" && !focus.declaration ? mapping.intents.intents.find(({ slug }) => slug === target.slug) : undefined;
  const ownText = own ? (() => {
    const all = lines(own.file);
    const start = own.intent.pos.line - 1;
    const indent = (all[start] ?? "").search(/\S/);
    let end = start + 1;
    while (end < all.length && (all[end]!.trim() === "" ? (all[end + 1] ?? "").search(/\S/) > indent : all[end]!.search(/\S/) > indent)) end++;
    return all.slice(start, end).join("\n").trimEnd();
  })() : null;
  const pal: ContextBundle["pal"] = focus.declaration ? declarationText(mapping, focus.declaration) : focus.pal ? {
    file: focus.pal.path, line: own ? own.intent.pos.line : 1, rung: fileRung(focus.pal.parse.file.items), text: ownText ?? lines(focus.pal.path).join("\n").trimEnd(), decl: null,
    ...(own ? {} : { declarations: mapping.declarations.filter((item) => item.file === focus.pal!.path && item.parent === null && BLOCKS.has(item.node.type))
      .map((item) => ({ decl: item.id, line: item.node.pos.line, text: (lines(focus.pal!.path)[item.node.pos.line - 1] ?? "").trim() })) }),
  } : null;
  const flows = focus.blocks.flatMap((block) => flowsOf(mapping, block, target.kind === "line" ? target.line : null, snippet));
  const used_by = mapping.references
    .filter((reference) => (reference.role === "stage" || reference.role === "input") && reference.targets.some((item) => (item.kind === "declaration" && (focus.declarations.has(item.id) || (item.symbol !== null && focus.symbols.has(`${item.symbol.file}#${item.symbol.id}`)))) || (item.kind === "symbol" && focus.symbols.has(`${item.file}#${item.id}`))))
    .map((reference) => ({ file: reference.file, line: reference.pos.line, decl: mapping.index.declarations.get(reference.owner)?.qualifiedName ?? reference.owner, stage_index: Number(reference.key.slice(reference.key.lastIndexOf(".") + 1)) }));
  const work = groupImpactReview([...worklist.implement, ...worklist.review].filter((item) => touches(mapping, target, item)));

  let code: ContextBundle["code"] = null;
  if (focus.real) {
    const range: [number, number] | null = focus.symbol ? [focus.symbol.range.start.line, lastLine(focus.symbol.range)] : focus.line !== null ? [focus.line, focus.line] : null;
    // A line inside a routine: the lines around it (5 before, 9 after, inside the routine), the line marked `>`; a
    // range target: the range (40 lines at most). Else the routine from its start.
    // A range target shows the whole range asked for, past the routine's end when it runs on (docs context).
    const fileEnd = focus.real ? Math.max(1, lines(focus.real.path).length) : 1;
    // A test: the proof tags written just above it (`pal-proof:` lines over its decorator) are shown with it.
    const tagged = focus.real.test && range ? (() => {
      const proofs = new Set(focus.real!.scan.markers.filter((marker) => marker.kind === "proof").map(({ line }) => line));
      let top = range[0];
      while (proofs.has(top - 1)) top--;
      return top;
    })() : null;
    const around = target.kind === "line" && focus.symbol && range && options.depth > 0
      ? (options.window ? [Math.max(1, options.window[0]), Math.min(fileEnd, options.window[1])] as [number, number]
        : [Math.max(tagged !== null && target.line - 5 <= range[0] ? tagged : range[0], target.line - 5), Math.min(range[1], target.line + 9)] as [number, number]) : null;
    const shown = around && range ? windowed(lines(focus.real.path), around, range, options.window ?? [target.kind === "line" ? target.line : 0, target.kind === "line" ? target.line : 0], focus.real.path, options.window !== undefined)
      : range ? snippet(focus.real.path, range, TARGET_SNIPPET_LINES) : undefined;
    code = { file: codeFile(mapping, focus.real.path), range, ...(shown !== undefined ? { snippet: shown } : {}) };
  }

  // A range target: the notes inside the range; else the routine's (a line), or the file's own (a file).
  const window = options.window;
  const notes = focus.real?.scan.notes?.filter((note) => window && target.kind === "line" ? note.position.line >= window[0] && note.position.line <= window[1] : focus.symbol !== null
    ? note.in === focus.symbol.id && note.position.line >= focus.symbol.range.start.line && note.position.line <= lastLine(focus.symbol.range)
    : target.kind !== "line" || note.in === null) ?? [];
  // A PAL target: the notes written in PAL files it holds: an intent's (in its block), a PAL file's or folder's, a PAL
  // line's (the note on that line, or those on the intent whose `!!` line it is).
  const written = palNotes(mapping.workspace).filter((note) => target.kind === "intent" ? note.on === target.slug
    : target.kind === "pal" ? note.file === target.path || (target.dir && (target.path === "." || note.file.startsWith(`${target.path}/`)))
      : target.kind === "line" && target.path.endsWith(".pal") && note.file === target.path
        && (note.line === target.line || mapping.intents.intents.some((one) => one.slug === note.on && one.file === target.path && one.intent.pos.line === target.line)))
    .map((note) => locatePalNote(mapping, note));
  // A vulnerability first, then a security note, then the rest.
  const priority = (note: { category?: string; categories?: readonly string[] }) =>
    Math.max(0, ...noteCategories(note).map((category) => NOTE_CATEGORIES.indexOf(category as (typeof NOTE_CATEGORIES)[number])));
  notes.sort((a, b) => priority(b) - priority(a));
  // A file:line inside a routine briefs that routine's indirect rules too, as its symbol form does.
  const symbol = target.kind === "symbol" ? { file: target.path, id: target.symbol.id }
    : target.kind === "line" && focus.symbol && focus.real ? { file: focus.real.path, id: focus.symbol.id } : null;
  const indirect = impactsByIntent(work);
  if (!indirect.length && symbol) {
    const helper = { file: codeFile(mapping, symbol.file), symbol: symbolId(mapping, symbol.file, symbol.id), range: code?.range ?? null };
    for (const { intent, path } of potentialImpacts(mapping, [symbol])[0]!.evidence) {
      indirect.push({
        slug: intent.slug,
        pal: { file: intent.file, line: intent.intent.pos.line, decl: intent.block },
        helpers: [{ code: helper, path }],
        proof_tests: intent.cases.flatMap(({ tests }) => tests.map(({ file, test }) => ({ file, test }))),
      });
    }
    indirect.sort((a, b) => a.helpers[0]!.path.length - b.helpers[0]!.path.length || a.slug.localeCompare(b.slug, "en"));
  }
  // A rule enforced in a routine this one hands work to (guard(require_csrf)) is relied on: only rules marked in it are its own.
  // The rules the target line's own call reaches come first (a route's permission check, before the sign-in rules
  // every route reaches through its request parser), so the twelve shown are the ones this line decides with.
  const reliedAll = (symbol ? reliedOn(mapping, symbol, markedIn(mapping, symbol)) : [])
    .map((one, order) => ({ one, order, here: target.kind === "line" && (one.root ?? one.call)?.line === target.line ? 0 : 1 }))
    .sort((a, b) => a.here - b.here || a.order - b.order).map(({ one }) => one);
  const relies = reliedAll.map(({ slug, via, file, line, call, defined }) => ({
    slug, via, file: codeFile(mapping, file), line, ...(defined !== undefined ? { defined: { file: codeFile(mapping, file), line: defined } } : {}),
    ...(call ? { call: { file: codeFile(mapping, call.file), line: call.line, text: (lines(call.file)[call.line - 1] ?? "").trim() } } : {}),
    text: (mapping.intents.intents.find((intent) => intent.slug === slug)?.intent.text ?? "").replace(/\s+/g, " ").trim(),
  }));
  // The refusals here that no marked rule governs: "PAL none" must not read as "nothing is decided here".
  const unmarked = (() => {
    if (!focus.real) return null;
    const file = focus.real;
    const range = focus.symbol ? [focus.symbol.range.start.line, focus.symbol.range.end.line] as const : null;
    // A shared gate (`require(Perm.X)` → RequirePermission.__call__ raises): routines of this file that marked code in
    // other files calls by an imported name, and what those reach inside this file. Its refusals are those rules'.
    const behind = (() => {
      const symbols = file.scan.symbols;
      const byName = new Map<string, Set<string>>();
      for (const intent of mapping.intents.intents) for (const span of intent.spans) {
        if (span.from !== "marker" || span.file === file.path) continue;
        const other = mapping.catalog.get(span.file)?.scan;
        if (!other) continue;
        for (const site of other.referenceSites.filter((one) => one.call && one.position.line >= span.start && one.position.line <= span.end)) {
          const name = site.text.split(".").at(-1)!.replace(/\W.*$/, "");
          if (!other.imports.some((item) => item.local === name || item.name === name)) continue;
          if (!symbols.some((one) => one.name === name && one.parent === null)) continue;
          byName.set(name, (byName.get(name) ?? new Set()).add(intent.slug));
        }
      }
      // Reached inside this file: the named top-level symbols, what their bodies name, and a class's methods.
      const reached = new Map<string, { gate: string; slugs: Set<string> }>();
      const queue = [...byName].flatMap(([name, slugs]) => symbols.filter((one) => one.name === name && one.parent === null).map((one) => ({ symbol: one, gate: name, slugs })));
      while (queue.length) {
        const { symbol, gate, slugs } = queue.shift()!;
        if (reached.has(symbol.id)) continue;
        reached.set(symbol.id, { gate, slugs });
        for (const child of symbols.filter((one) => one.parent === symbol.id)) queue.push({ symbol: child, gate, slugs });
        for (const site of file.scan.referenceSites.filter((one) => one.in === symbol.id)) {
          const name = site.text.split(".").at(-1)!.replace(/\W.*$/, "");
          for (const target of symbols.filter((one) => one.name === name && one.parent === null)) queue.push({ symbol: target, gate, slugs });
        }
      }
      return reached;
    })();
    // A rule's marker ending just above the refusal, in the same routine (docs writing/markers): the two facts meet.
    const missed = missedRefusals(mapping, [file.path]);
    const items = unmarkedRefusals(mapping, file.path, range).map(({ line, text, kind }) => {
        // The condition that decides it (`!(await canDeleteWebsite(auth, websiteId))` above `return unauthorized();`): the
        // clause the scan says is written on the line above and encloses it.
        const site = conditionsOn(file.scan, line - 1).find((one) => one.body.start.line <= line && line <= one.body.end.line);
        // The condition itself (`not claims`), not the clause's keyword; a plugin that gives none keeps the clause as written.
        const guard = site ? (site.test ?? site.text) : null;
        // A call to a refusal the project declares ([survey] refusals): what it reaches by name, PAL does not follow. The
        // calls on its line, by the scan.
        const called = file.scan.referenceSites.filter((site) => site.call && site.position.line === line).map((site) => site.text);
        const declared = (mapping.workspace.config?.survey?.refusals ?? []).find((name) => called.some((one) => one === name || one.endsWith(`.${name}`)));
        // Its condition reads a name set on a line a rule's marker governs (`setting_lock = …` under the marker, then
        // `if setting_lock …: raise`): the rule's, one statement on. Said, not inferred away.
        // The names it reads and the lines that bind them, by the scan.
        const reads = site ? (() => {
          for (const name of new Set((site.names ?? []).flatMap((one) => one.split(".")))) {
            for (const intent of mapping.intents.intents) for (const span of intent.spans) {
              if (span.from !== "marker" || span.file !== file.path || span.end >= line) continue;
              for (let at = span.start; at <= span.end; at++) {
                if (bindingsAt(file.scan, at).some((one) => one.name === name)) return { name, slug: intent.slug, line: at };
              }
            }
          }
          return null;
        })() : null;
        const gate = (() => {
          const holder = [...behind.keys()].map((id) => file.scan.symbols.find((one) => one.id === id)!).filter((one) => one.range.start.line <= line && line <= one.range.end.line)
            .sort((a, b) => (b.range.start.line - a.range.start.line))[0];
          const found = holder ? behind.get(holder.id)! : null;
          return found ? { name: found.gate, slugs: [...found.slugs].sort() } : null;
        })();
        const near = missed.find((one) => one.line === line);
        return { line, text: text.trim(), ...(guard ? { guard } : {}), ...(declared ? { declared } : {}), ...(reads ? { reads } : {}), ...(gate ? { gate } : {}),
          ...(near && !reads ? { near: { slugs: near.slugs, span: near.span } } : {}), kind };
      });
    // Every one in the JSON; the text shows the first few. The kinds its source refuses in, in the contract's order.
    return items.length ? { file: codeFile(mapping, file.path), total: items.length, kinds: [...sourceRefusalKinds(mapping, file.source)], items } : null;
  })();
  // The calls into code that refuses (require_role(user, "admin")): a "who may" answer the raises alone do not show.
  const checks = (() => {
    if (!focus.real) return null;
    const file = focus.real;
    const marked = mapping.intents.intents.flatMap(({ spans }) => spans.filter((span) => span.from === "marker" && span.file === file.path));
    const callers = focus.symbol ? [focus.symbol] : file.scan.symbols.filter((one) => one.kind === "function" || one.kind === "method");
    const seen = new Set<number>();
    const items: { line: number; text: string; callee: string; raises: string; kind: RefusalKind; kinds: RefusalKind[] }[] = [];
    for (const caller of callers) {
      for (const { callee, sites } of certainCallees(mapping, { file: file.path, id: caller.id })) {
        // A refusal a rule's marker governs in the callee is mapped already (RELIES ON names it): only the others count.
        let raiseFile = callee.file;
        const raisesOf = (ref: { file: string; id: string }) => {
          const governed = mapping.intents.intents.flatMap(({ spans }) => spans.filter((span) => span.from === "marker" && span.file === ref.file));
          const all = refusalsOf(mapping.catalog.get(ref.file)?.scan).filter((one) => one.in === ref.id);
          return { all, open: all.filter((one) => !governed.some((span) => span.start <= one.line && one.line <= span.end)) };
        };
        let { all, open } = raisesOf(callee);
        // A check that refuses through a helper it calls (`checkOwnablePermission` -> `showPermissionError`, which throws):
        // one level down, named in the line.
        let through: string | null = null;
        if (!all.length) {
          for (const inner of certainCallees(mapping, { file: callee.file, id: callee.id })) {
            const found = raisesOf(inner.callee);
            if (!found.all.length) continue;
            ({ all, open } = found);
            raiseFile = inner.callee.file;
            through = inner.callee.id.split(".").at(-1)!.split("#")[0]!;
            break;
          }
        }
        if (!all.length) continue;
        for (const site of sites) {
          // A call passing its own value (a role name, a limit) chooses what the rule refuses here: listed even so.
          const name = callee.id.split(".").at(-1)!.split("#")[0]!;
          // Its arguments as the scan holds them: a literal written in one (a string, a number) chooses.
          const adapter = mapping.index.adapterFor(file.path);
          const args = file.scan.referenceSites.find((one) => one.call && one.position.line === site.line && one.text.split(".").at(-1) === name)?.args ?? [];
          const chooses = args.some((arg) => literalsOn(adapter, arg).length > 0 || numbersOn(adapter, arg, false).length > 0);
          const raised = chooses ? all : open;
          if (!raised.length) continue;
          if (seen.has(site.line) || marked.some((span) => span.start <= site.line && site.line <= span.end)) continue;
          if (site.line < caller.range.start.line || site.line > caller.range.end.line) continue;
          seen.add(site.line);
          items.push({ line: site.line, text: (lines(file.path)[site.line - 1] ?? "").trim(), callee: symbolId(mapping, callee.file, callee.id),
            // Where the refusal is, whole: `through x, at path:line: raise …` (nothing cut).
            raises: `${through ? `through ${through}, ` : ""}at ${codeFile(mapping, raiseFile)}:${raised[0]!.line}: ${raised[0]!.text.trim()}`,
            kind: raised[0]!.kind, kinds: [...sourceRefusalKinds(mapping, mapping.catalog.get(raiseFile)?.source ?? file.source)] });
        }
      }
    }
    items.sort((a, b) => a.line - b.line);
    return items.length ? { file: codeFile(mapping, file.path), total: items.length, items } : null;
  })();
  // A route's guards run before its handler: their rules hold here too, though no call in the handler shows it. Any
  // framework's entry may have guards (no web gate): with no framework at all there is none.
  const runsFirst = (() => {
    if (!focus.real || !focus.symbol || !mapping.workspace.frameworks?.size) return null;
    let entry: ReturnType<typeof entryPoints>["entries"][number] | undefined;
    try { entry = entryPoints(mapping).entries.find((one) => one.handler?.file === focus.real!.path && one.handler.id === focus.symbol!.id && guardsOf(one).length); } catch { return null; }
    if (!entry) return null;
    // One guard reached by two routes of dependencies (open_session from two bases) is listed once; a check of
    // what the handler takes (a body validator) is no guard.
    const own = guardsOf(entry);
    const unique = own.filter((guard, index) => own.findIndex((other) => other.file === guard.file && other.id === guard.id) === index);
    const guards = unique.map((guard) => {
      const symbol = mapping.catalog.get(guard.file)?.scan.symbols.find((one) => one.id === guard.id);
      const rules = symbol ? mapping.intents.intents.filter(({ spans }) => spans.some((span) => span.from === "marker" && span.file === guard.file &&
        span.start >= symbol.range.start.line && span.end <= symbol.range.end.line)).map(({ slug }) => slug) : [];
      return { symbol: symbolId(mapping, guard.file, guard.id), file: codeFile(mapping, guard.file), line: symbol?.range.start.line ?? 1, rules };
    });
    return { entry: entry.label, guards };
  })();
  // A range target: every intent marked inside the range, in whichever routine (docs context).
  const real = focus.real?.path;
  if (window && real) for (const intent of mapping.intents.intents) {
    if (!focus.intents.has(intent.slug) && intent.spans.some((span) => span.from === "marker" && span.file === real && span.start <= window[1] && window[0] <= span.end)) focus.intents.set(intent.slug, "span");
  }
  return {
    target: { id: focus.id, file: focus.file, line: focus.line },
    pal,
    intents: [...focus.intents].map(([slug, level]) => contextIntent(mapping, slug, level)),
    ...(() => {
      const chains = [...focus.intents.keys()].map((slug) => ({ slug, chain: reasonsAboveCounted(mapping, slug) })).filter(({ chain }) => chain.length);
      return chains.length ? { reasons: chains } : {};
    })(),
    flows,
    used_by,
    refs: symbol && options.includeRefs !== false ? { up: refSide(mapping, symbol, "up"), down: refSide(mapping, symbol, "down") } : null,
    code,
    work,
    ...(indirect.length ? { indirect_impacts: { items: indirect, omitted: 0 } } : {}),
    ...(relies.length ? { relies_on: relies, ...(reliedAll.length > relies.length ? { relies_on_omitted: reliedAll.length - relies.length } : {}) } : {}),
    ...(unmarked ? { unmarked_raises: { file: unmarked.file, total: unmarked.total, items: unmarked.items.map(({ kind: _, ...one }) => one) }, unmarked_refusals: unmarked } : {}),
    ...(() => {
      // A line in no routine that an intent's marker holds (a file-level marker), or a whole file: what each such
      // intent's marked range holds, so "which routes does it cover" is a list, not a read of the file.
      const real = focus.real;
      if (!real || real.test) return {};
      const line = target.kind === "line" && !focus.symbol ? target.line : null;
      if (line === null && !(target.kind === "path" && !target.dir)) return {};
      const seen = new Set<string>();
      const covers = mapping.intents.intents.flatMap((intent) => intent.spans.filter((span) => span.from === "marker" && span.file === real.path && (line === null || (span.start <= line && line <= span.end)))
        .flatMap((span) => {
          const key = `${intent.slug}\0${span.start}\0${span.end}`;
          if (seen.has(key)) return [];
          seen.add(key);
          const held = coveredBy(mapping, real.path, span.start, span.end);
          // A whole file names a range only when it holds more than one routine (one routine is its own context).
          return line === null && held.routines.length < 2 ? [] : [{ slug: intent.slug, ...held }];
        }));
      return covers.length ? { covers } : {};
    })(),
    ...(() => {
      // A whole file (a route module): which rule each routine decides with, minus the plumbing every routine shares.
      if (target.kind !== "path" || target.dir || !focus.real) return {};
      const file = focus.real;
      const routines = file.scan.symbols.filter((one) => one.kind === "function" || one.kind === "method");
      if (!routines.length || routines.length > 40) return {};
      const per = routines.map((routine) => ({ routine, rules: reliedOn(mapping, { file: file.path, id: routine.id }, markedIn(mapping, { file: file.path, id: routine.id }))
        .filter((one) => (one.root ?? one.call)?.file === file.path) }));
      const common = per.length > 1 ? new Set(per[0]!.rules.map(({ slug }) => slug).filter((slug) => per.every(({ rules }) => rules.some((one) => one.slug === slug)))) : new Set<string>();
      const rows = per.flatMap(({ routine, rules }) => {
        const own = rules.filter(({ slug }) => !common.has(slug)).slice(0, 3)
          .map(({ slug, root, call }) => ({ slug, call: (root ?? call) ? (lines(file.path)[((root ?? call)!.line) - 1] ?? "").trim() : null }));
        return own.length ? [{ routine: routine.id, line: routine.range.start.line, rules: own }] : [];
      });
      return rows.length ? { routine_rules: rows.slice(0, 12) } : {};
    })(),
    ...(() => {
      // A whole file: the rules whose marked code in another file uses its code (include_router(private.router) under
      // a development-only rule). Those rules decide whether this code runs at all, though no marker sits here.
      // A line or symbol of a file no PAL file covers too: there, these rules are all PAL holds about it.
      if (!focus.real || (target.kind === "path" && target.dir) || (target.kind !== "path" && (pal || (target.kind !== "line" && target.kind !== "symbol")))) return {};
      const found = markedWhereUsed(mapping, focus.real.path, new Set(focus.intents.keys()));
      return found.length ? { marked_where_used: found } : {};
    })(),
    ...(checks ? { unmarked_checks: checks } : {}),
    // A whole file: its other top-level calls of a name that its marked statements call (a policy's `allow(...)`).
    ...(() => {
      if (!focus.real || target.kind !== "path" || target.dir) return {};
      const found = unmarkedSiblings(mapping, [focus.real.path]);
      return found.length ? { unmarked_siblings: found } : {};
    })(),
    ...(runsFirst ? { runs_first: runsFirst } : {}),
    ...(() => {
      // Any symbol the scan knows, mapped or not: its calls, users, entries, tests and typed uses.
      if (options.includeRefs === false || !focus.real) return {};
      const bound = target.kind === "line" && !focus.symbol ? focus.real.scan.symbols
        .find((one) => one.kind === "variable" && one.parent === null && one.range.start.line <= target.line && target.line <= lastLine(one.range)) : undefined;
      const code = focus.symbol ?? bound ?? null;
      if (!code || (target.kind !== "symbol" && target.kind !== "line")) return {};
      return structureOf(mapping, { file: focus.real.path, id: code.id }, code);
    })(),
    ...(() => {
      // A routine, or a name bound at module level (`gate = require_role(...)`), asked for by name (or on its first
      // line): what uses it, with the rules there. Module level is the plugin's own `parent: null`.
      if (options.includeRefs === false) return {};
      // A file:line on a module-level binding's first line asks about that name (no routine encloses it).
      const bound = target.kind === "line" && !focus.symbol && focus.real ? focus.real.scan.symbols
        .find((one) => one.kind === "variable" && one.parent === null && one.range.start.line === target.line) : undefined;
      const named = bound ?? focus.symbol;
      const used = named && (named.kind === "function" || named.kind === "method" || (named.kind === "variable" && named.parent === null));
      if (!named || !used || !focus.real) return {};
      if (target.kind !== "symbol" && !(target.kind === "line" && target.line === named.range.start.line)) return {};
      const at = target.kind === "symbol" ? { file: target.path, id: target.symbol.id } : { file: focus.real.path, id: named.id };
      const users = codeUsers(mapping, at);
      return users ? { code_users: { ...users, ref: symbolId(mapping, at.file, at.id) } } : {};
    })(),
    ...(focus.real && mapping.index.adapterFor(focus.real.path)?.lineComment ? { comment: mapping.index.adapterFor(focus.real.path)!.lineComment } : {}),
    ...(() => {
      if (!focus.real) return {};
      const range = focus.symbol ? [focus.symbol.range.start.line, focus.symbol.range.end.line] as const : null;
      const known = new Set(mapping.intents.intents.map(({ slug }) => slug));
      const names = [...new Set(focus.real.scan.markers.filter((marker) => marker.kind === "intent" && !known.has(marker.name) &&
        (!range || (marker.line >= range[0] && marker.line <= range[1]))).map(({ name }) => name))];
      return names.length ? { uncaptured: names } : {};
    })(),
    ...(notes.length ? { notes: { items: notes.map((note) => locateNote(mapping, focus.real!, note)), omitted: 0 } }
      : written.length ? { notes: { items: written, omitted: 0 } } : {}),
  };
}

function focusOf(mapping: Mapping, target: Exclude<Target, { dir: true }>): Focus {
  const empty = { declarations: new Set<string>(), symbols: new Set<string>(), intents: new Map<string, ContextLevel>() };
  const covering = (path: string) => mapping.index.coveringPal.get(path)?.file ?? null;
  const palId = (file: WorkspaceFile) => palFileId(file, mapping.workspace.config?.sources.find((source) => source.alias === file.source) ?? null);
  const fileDeclarations = (file: WorkspaceFile | null) => (file ? mapping.declarations.filter((declaration) => declaration.file === file.path && BLOCKS.has(declaration.node.type)) : []);

  switch (target.kind) {
    case "line": {
      const real = mapping.catalog.get(target.path)!;
      const symbol = enclosingSymbol(real.scan.symbols, target.line, definitionKinds(mapping.index.adapterFor(real.path)));
      const anchor = innermostAnchor(real.scan.markers, target.line);
      const declaration = enclosingDeclarations(mapping, real, target.line).at(-1) ?? null;
      const pal = covering(target.path);
      const id = `${symbol ? symbolId(mapping, real.path, symbol.id) : moduleId(mapping, codeFile(mapping, real.path))}${anchor ? `#${anchor.name}` : ""}`;
      const focus: Focus = { ...empty, id, file: codeFile(mapping, real.path), line: target.line, real, symbol, pal, declaration, blocks: declaration ? [declaration.id] : symbol === null && pal ? [palId(pal)] : [] };
      if (declaration) focus.declarations.add(declaration.id);
      if (symbol) focus.symbols.add(`${real.path}#${symbol.id}`);
      addGoverning(focus, governingIntents(mapping, real.path, target.line));
      // A marker's own comment lines belong to the rule it marks, whose span starts below them.
      for (const marker of real.scan.markers) {
        if (marker.kind !== "intent" || target.line < marker.line || target.line >= Math.max(marker.line + 1, marker.span?.start.line ?? 0)) continue;
        if (!focus.intents.has(marker.name) && mapping.intents.intents.some((intent) => intent.slug === marker.name)) focus.intents.set(marker.name, "span");
      }
      // An intent marked elsewhere in the same routine (one attached to a stage of its flow, say) is that routine's
      // too: it is listed as "same routine", so a line outside its span still names it (D6).
      if (symbol) for (const intent of mapping.intents.intents) {
        if (focus.intents.has(intent.slug)) continue;
        if (intent.spans.some((span) => span.from === "marker" && span.file === real.path && span.start >= symbol.range.start.line && span.end <= lastLine(symbol.range))) focus.intents.set(intent.slug, "local");
      }
      return focus;
    }
    case "symbol": {
      const real = mapping.catalog.get(target.path)!;
      const declaration = mapping.index.bySymbol.get(`${real.path}#${target.symbol.id}`) ?? null;
      const children = declaration ? mapping.declarations.filter((item) => item.parent === declaration.id && item.node.type === "routine") : [];
      const focus: Focus = { ...empty, id: symbolId(mapping, real.path, target.symbol.id), file: codeFile(mapping, real.path), line: target.symbol.range.start.line, real, symbol: target.symbol, pal: covering(real.path), declaration, blocks: [declaration, ...children].flatMap((item) => (item ? [item.id] : [])) };
      if (declaration) focus.declarations.add(declaration.id);
      focus.symbols.add(`${real.path}#${target.symbol.id}`);
      addGoverning(focus, governingIntents(mapping, real.path, target.symbol.range.start.line));
      addSpans(mapping, focus, real.path, [target.symbol.range.start.line, lastLine(target.symbol.range)]);
      // A type taken whole: the intents marked over its members declared beside it (`@owner`) are its own too.
      const at = { file: real.path, id: target.symbol.id };
      if (isWholeClass(mapping, at)) for (const member of membersBeside(mapping, at)) addSpans(mapping, focus, member.file, [member.symbol.range.start.line, lastLine(member.symbol.range)]);
      return focus;
    }
    case "path":
    case "pal": {
      const pal = target.kind === "pal" ? (mapping.workspace.files.find((file) => file.path === target.path) ?? null) : covering(target.path);
      const realPath = target.kind === "path" ? target.path : pal?.covers ?? null;
      const real = realPath ? (mapping.catalog.get(realPath) ?? null) : null;
      const declarations = fileDeclarations(pal);
      const id = target.kind === "pal" ? palId(pal!) : moduleId(mapping, codeFile(mapping, target.path));
      const file = target.kind === "pal" ? target.path : codeFile(mapping, target.path);
      const focus: Focus = { ...empty, id, file, line: null, real, symbol: null, pal, declaration: null, blocks: [...(pal ? [palId(pal)] : []), ...declarations.map((item) => item.id)] };
      for (const declaration of declarations) focus.declarations.add(declaration.id);
      if (real) {
        addGoverning(focus, governingIntents(mapping, real.path, 1));
        for (const symbol of real.scan.symbols) {
          if (symbol.parent !== null) continue;
          focus.symbols.add(`${real.path}#${symbol.id}`);
          addGoverning(focus, governingIntents(mapping, real.path, symbol.range.start.line));
        }
        addSpans(mapping, focus, real.path, null);
      } else if (pal) {
        for (const item of pal.inherited) focus.intents.set(item.intent.slug, item.level);
      }
      if (pal) for (const intent of mapping.intents.intents) if (intent.file === pal.path && !focus.intents.has(intent.slug)) focus.intents.set(intent.slug, levelOf(mapping, intent));
      return focus;
    }
    case "intent": {
      const intent = mapping.intents.intents.find((item) => item.slug === target.slug)!;
      const declaration = mapping.index.declarations.get(intent.block) ?? null;
      const pal = mapping.workspace.files.find((file) => file.path === intent.file) ?? null;
      const focus: Focus = { ...empty, id: `!${intent.slug}`, file: intent.file, line: intent.intent.pos.line, real: null, symbol: null, pal, declaration, blocks: declaration && declaration.node.type === "routine" ? [declaration.id] : [] };
      focus.intents.set(intent.slug, levelOf(mapping, intent));
      return focus;
    }
  }
}

function addGoverning(focus: Focus, governing: readonly GoverningIntent[]): void {
  for (const item of governing) if (!focus.intents.has(item.slug)) focus.intents.set(item.slug, item.level === "declaration" ? "local" : item.level);
}

/** Intents whose governed spans touch the lines of a file (`null`: anywhere in it). */
function addSpans(mapping: Mapping, focus: Focus, path: string, range: [number, number] | null): void {
  for (const intent of mapping.intents.intents) {
    if (focus.intents.has(intent.slug)) continue;
    if (intent.spans.some((span) => span.file === path && (range === null || (span.start <= range[1] && range[0] <= span.end)))) focus.intents.set(intent.slug, "span");
  }
}

/** The intents with a marker inside a symbol's own code. */
function markedIn(mapping: Mapping, symbol: { file: string; id: string }): Set<string> {
  const code = mapping.catalog.get(symbol.file)?.scan.symbols.find(({ id }) => id === symbol.id);
  if (!code) return new Set();
  const [start, end] = [code.range.start.line, code.range.end.line];
  return new Set(mapping.intents.intents.filter(({ spans }) => impactSpans(spans).some((span) => span.file === symbol.file && span.start <= end && start <= span.end)).map(({ slug }) => slug));
}

/** Where PAL declares an intent: its map's level, `module` at a module file's top level, `local` in a declaration. */
function levelOf(mapping: Mapping, intent: MappedIntent): ContextLevel {
  const role = mapping.workspace.files.find((file) => file.path === intent.file)?.role;
  if (mapping.index.declarations.has(intent.block)) return "local";
  return role === "workspace" || role === "source" || role === "package" ? role : "module";
}

function innermostAnchor(markers: readonly Marker[], line: number): Marker | null {
  let best: Marker | null = null;
  for (const marker of markers) {
    if (marker.kind !== "anchor" || !marker.span || marker.span.start.line > line || lastLine(marker.span) < line) continue;
    if (best === null || marker.span.start.line >= best.span!.start.line) best = marker;
  }
  return best;
}

function contextIntent(mapping: Mapping, slug: string, level: ContextLevel): ContextIntent {
  const intent = mapping.intents.intents.find((item) => item.slug === slug)!;
  return describeIntent(mapping, intent, level);
}

export function describeIntent(mapping: Mapping, intent: MappedIntent, level = levelOf(mapping, intent)): ContextIntent {
  const texts = new Map(intent.intent.cases.map((item) => [item.name, item.text]));
  return {
    slug: intent.slug,
    level,
    prove: intent.intent.prove,
    state: intent.state,
    coverage: coverage(intent),
    text: intent.intent.text,
    owner: mapping.index.declarations.get(intent.block)?.qualifiedName ?? null,
    enforcement_points: intent.points.map((point) => ({ file: codeFile(mapping, point.file), range: point.marker.span ? [point.marker.span.start.line, lastLine(point.marker.span)] : [point.marker.line, point.marker.line] })),
    ...(intent.reasons.length ? { reasons: intent.reasons } : {}),
    ...(intent.under.length ? { under: intent.under.length } : {}),
    ...contextFiling(mapping, intent.slug),
    proof_cases: intent.cases.map((item) => ({
      id: item.name,
      text: texts.get(item.name) ?? null,
      written: item.written,
      tests: item.tests.map((test) => ({ id: `${moduleId(mapping, codeFile(mapping, test.file))}::${test.test}`, file: test.file, result: null })),
    })),
  };
}

/** A declaration's text as written: from the intents written above it to the line before the next item of its block. */
function declarationText(mapping: Mapping, declaration: MappedDeclaration): NonNullable<ContextBundle["pal"]> {
  const file = mapping.workspace.files.find((item) => item.path === declaration.file)!;
  const [start, end] = declarationLines(mapping, file, declaration);
  const text = linesOf(mapping, file.path).slice(start - 1, end).join("\n").trimEnd();
  const node = declaration.node;
  return { file: file.path, line: node.pos.line, rung: BLOCKS.has(node.type) ? rungOf((node as Declaration).body) : null, text, decl: declaration.id };
}

function declarationLines(mapping: Mapping, file: WorkspaceFile, declaration: MappedDeclaration): [number, number] {
  const parent = declaration.parent ? mapping.index.declarations.get(declaration.parent) : undefined;
  const items: readonly Item[] = parent && "body" in parent.node ? (parent.node.body ?? []) : file.parse.file.items;
  const end = parent ? declarationLines(mapping, file, parent)[1] : file.parse.layout.length;
  const index = items.indexOf(declaration.node);
  const above = items.filter((item) => item.type === "intent" && item.attachment.kind === "item" && item.attachment.index === index);
  const next = items[index + 1];
  let last = next ? next.pos.line - 1 : end;
  while (last > declaration.node.pos.line && file.parse.layout[last - 1]?.role === "blank") last--;
  return [Math.min(declaration.node.pos.line, ...above.map((item) => item.pos.line)), last];
}

interface FlowSite {
  reference: ResolvedReference | undefined;
  file: string | null;
  range: [number, number] | null;
}

/** The flows of a block with the code site of each position, the real file its stages are in, and the lines a trailing or leading `...` can run to. */
export function blockFlows(mapping: Mapping, block: string): { pal: WorkspaceFile; realPath: string | null; bounds: [number, number] | null; flows: { item: Item; flow: Flow; sites: FlowSite[] }[] } | null {
  const declaration = mapping.index.declarations.get(block);
  const pal = declaration ? mapping.workspace.files.find((file) => file.path === declaration.file) : mapping.workspace.files.find((file) => palFileId(file, mapping.workspace.config?.sources.find((source) => source.alias === file.source) ?? null) === block);
  if (!pal) return null;
  const items = declaration ? ("body" in declaration.node ? (declaration.node.body ?? []) : []) : pal.parse.file.items;
  const statements = items.flatMap((item) => (item.type === "statement" && item.expression?.type === "flow" ? [{ item, flow: item.expression }] : []));
  const fn = declaration?.symbol ? mapping.index.symbol(declaration.symbol) : null;
  const realPath = fn?.file ?? (declaration ? null : pal.covers);
  const bounds: [number, number] | null = fn ? [fn.symbol.range.start.line + 1, lastLine(fn.symbol.range)] : realPath ? [1, linesOf(mapping, realPath).length] : null;
  const references = new Map(mapping.references.filter((reference) => reference.owner === block).map((reference) => [reference.key, reference]));
  const flows = statements.map(({ item, flow }, index) => ({
    item,
    flow,
    sites: [flow.input, ...flow.stages].map((_, position): FlowSite => {
      const reference = references.get(`${block}@${index}.${position}`);
      const site = reference ? stageSite(mapping.index, reference) : null;
      const ranges = site?.ranges ?? [];
      return { reference, file: site?.file ?? null, range: ranges.length ? [Math.min(...ranges.map((range) => range.start.line)), Math.max(...ranges.map(lastLine))] : null };
    }),
  }));
  return { pal, realPath, bounds, flows };
}

/** Each `...` in a block's flows, with the real file and the lines it stands for; `fill` is `null` when a neighbour is pending. */
export function omissionsOf(mapping: Mapping, block: string): { pos: Pos; file: string | null; fill: [number, number] | null }[] {
  const found = blockFlows(mapping, block);
  if (!found) return [];
  const { realPath, bounds } = found;
  return found.flows.flatMap(({ flow, sites }) =>
    [flow.input, ...flow.stages].flatMap((position, at) => (position.type === "omission" ? [{ pos: position.pos, file: realPath, fill: realPath && bounds ? omissionFill(mapping, realPath, bounds, sites, at) : null }] : [])),
  );
}

/** The flows of a block, each stage with its state, code range and fill. */
function flowsOf(mapping: Mapping, block: string, line: number | null, snippet: (path: string, range: [number, number], max: number) => string | undefined): ContextFlow[] {
  const found = blockFlows(mapping, block);
  if (!found) return [];
  const { pal, realPath, bounds } = found;

  return found.flows.map(({ item, flow, sites }, index) => {
    const positions = [flow.input, ...flow.stages];
    const stages: ContextStage[] = [];
    positions.forEach((position, at) => {
      const { reference, range, file: siteFile } = sites[at]!;
      if (position.type === "omission") {
        const fill = realPath && bounds ? omissionFill(mapping, realPath, bounds, sites, at) : null;
        stages.push({ text: "...", state: "fill", fill });
        return;
      }
      if (!reference || (at === 0 && !reference.call)) return;
      const stage: ContextStage = { text: reference.text, ...(reference.kind ? { kind: reference.kind } : {}), state: reference.implementation?.state ?? reference.state, range,
        ...(siteFile ? { file: codeFile(mapping, siteFile) } : {}) };
      if (reference.implementation?.state === "pending") stage.reason = reference.implementation.reason;
      if (line !== null && range && range[0] <= line && line <= range[1]) stage.you_are_here = true;
      const shown = range && realPath ? snippet(realPath, range, STAGE_SNIPPET_LINES) : undefined;
      if (shown !== undefined) stage.snippet = shown;
      stages.push(stage);
    });
    return { decl: block, owner: mapping.index.declarations.get(block)?.qualifiedName ?? null, index, text: flowText(pal, item.pos.line, flow), file: realPath ? codeFile(mapping, realPath) : null, stages };
  });
}

/**
 * An omission's fill: the lines between its implemented
 * neighbours; up to the end of the function when it is last, from its start
 * when nothing implemented comes before it. Blank, comment and closing-bracket
 * lines at either end are not part of it. `null` when a neighbour is pending.
 */
function omissionFill(mapping: Mapping, path: string, bounds: [number, number], sites: readonly FlowSite[], at: number): [number, number] | null {
  const neighbour = (step: -1 | 1): { range: [number, number] | null; pending: boolean } => {
    for (let index = at + step; index >= 0 && index < sites.length; index += step) {
      const { reference, range, file } = sites[index]!;
      if (!reference || (index === 0 && !reference.call)) continue;
      if (reference.implementation?.state !== "implemented" || file !== path) return { range: null, pending: true };
      return { range, pending: false };
    }
    return { range: null, pending: false };
  };
  const before = neighbour(-1);
  const after = neighbour(1);
  if (before.pending || after.pending) return null;
  let start = before.range ? before.range[1] + 1 : bounds[0];
  let end = after.range ? after.range[0] - 1 : bounds[1];
  const lines = linesOf(mapping, path);
  // A comment line in the file's own language (its plugin's line comment; a file no plugin reads has none PAL knows).
  const comment = mapping.index.adapterFor(path)?.lineComment;
  // A line holding no letter or digit (a closing bracket) holds no step either.
  const empty = (line: number) => {
    const text = (lines[line - 1] ?? "").trim();
    return text === "" || (comment !== undefined && text.startsWith(comment)) || !/[\p{L}\p{N}]/u.test(text);
  };
  while (start <= end && empty(start)) start++;
  while (end >= start && empty(end)) end--;
  return end >= start ? [start, end] : null;
}

/** A flow on one line: its code lines without intents, joined, with `|` unspaced and without `return` or an assignment. */
export function flowText(file: WorkspaceFile, line: number, flow: Flow): string {
  const last = Math.max(line, ...[flow.input, ...flow.stages].map((item) => item.pos.line));
  const parts: string[] = [];
  for (let at = line; at <= last; at++) {
    const layout = file.parse.layout[at - 1];
    if (layout?.role === "code") parts.push(renderLine({ ...layout, indent: 0, comment: null }).trim());
  }
  return parts.join(" ").replace(/\s*\|\s*/g, "|").replace(/^(?:return\s+|[\p{L}_$][\p{L}\p{N}_$]*\s*=\s*)/u, "");
}

function linesOf(mapping: Mapping, path: string): string[] {
  const bytes = mapping.workspace.tree.read(path);
  return bytes ? bytes.toString("utf8").split(/\r?\n/) : [];
}

/**
 * Lines `window` of a routine spanning `routine`, each after its number, the lines in `marked` with `>` before it; the
 * routine's lines left out, by where they are.
 */
function windowed(lines: readonly string[], asked: [number, number], routine: [number, number], marked: [number, number], path: string, exact = false): string {
  // Two lines or fewer of the routine left out around a line target: shown, rather than a step to open them. A
  // range asked for is shown as asked.
  const outside = Math.max(0, asked[0] - routine[0]) + Math.max(0, routine[1] - asked[1]);
  const window: [number, number] = !exact && outside > 0 && outside <= 2 ? [Math.min(asked[0], routine[0]), Math.max(asked[1], routine[1])] : asked;
  const shown: string[] = [];
  for (let line = window[0]; line <= window[1]; line++) shown.push(`${line >= marked[0] && line <= marked[1] ? ">" : " "} ${line}  ${lines[line - 1] ?? ""}`);
  const lines_ = (a: number, b: number) => a === b ? `${a}` : `${a}-${b}`;
  const rest = [...(window[0] > routine[0] ? [lines_(routine[0], window[0] - 1)] : []), ...(window[1] < routine[1] ? [lines_(window[1] + 1, routine[1])] : [])];
  // The lines left out, by the command that shows the whole routine.
  if (rest.length) shown.push(`See (the whole routine, lines ${routine[0]}-${routine[1]}): pal-cli context ${path}:${routine[0]}-${routine[1]}`);
  return shown.join("\n");
}

/** Lines `range` of a file, each after its number, at most `max`; the lines left out by where they are. */
function numbered(lines: readonly string[], range: [number, number], max: number, path: string): string {
  const last = Math.min(range[1], range[0] + max - 1);
  const shown: string[] = [];
  for (let line = range[0]; line <= last; line++) shown.push(`${line}  ${lines[line - 1] ?? ""}`);
  if (last < range[1]) shown.push(`See (the rest, lines ${last + 1}-${range[1]}): pal-cli context ${path}:${last + 1}-${range[1]}`);
  return shown.join("\n");
}

/**
 * The rules marked, in other files, around a use of this file's code (include_router(private.router) under a
 * development-only rule): those rules may decide whether its code runs at all, though no marker sits in it.
 */
export function markedWhereUsed(mapping: Mapping, path: string, own: ReadonlySet<string> = new Set()):
  { slug: string; text: string; places: { file: string; line: number; uses: string }[] }[] {
  const file = mapping.catalog.get(path);
  if (!file) return [];
  const found = new Map<string, { slug: string; text: string; places: { file: string; line: number; uses: string }[] }>();
  for (const symbol of file.scan.symbols.filter(({ id }) => !id.includes("."))) {
    for (const ref of refSide(mapping, { file: path, id: symbol.id }, "up", 50).files) {
      const other = repoFile(mapping, ref.file);
      if (other === path) continue;
      for (const site of ref.symbols.flatMap(({ sites }) => sites)) {
        for (const intent of mapping.intents.intents) {
          if (own.has(intent.slug) || !intent.spans.some((span) => span.from === "marker" && span.file === other && span.start <= site.line && site.line <= span.end)) continue;
          const entry = found.get(intent.slug) ?? { slug: intent.slug, text: intent.intent.text.replace(/\s+/g, " ").trim(), places: [] };
          if (!entry.places.some((place) => place.file === codeFile(mapping, other) && place.line === site.line)) entry.places.push({ file: codeFile(mapping, other), line: site.line, uses: symbol.id });
          found.set(intent.slug, entry);
        }
      }
    }
  }
  return [...found.values()].slice(0, 5);
}

/** Rules whose marker spans part of `start..end` of a file. */
function rulesMarkedIn(mapping: Mapping, path: string, start: number, end: number): string[] {
  return mapping.intents.intents.filter(({ spans }) => spans.some((span) => span.from === "marker" && span.file === path && span.start <= end && start <= span.end))
    .map(({ slug }) => slug);
}

/**
 * The code that references a routine or a module-level name, from the scan's reference sites and the framework plugins' entries (a route
 * whose guards include it): static references only. Top-level names inside an entry's own lines (a decorator's
 * dependency list) are that entry's, so they are not listed twice. A name a built-in type's method also has is left out.
 */
export function codeUsers(mapping: Mapping, target: { file: string; id: string }): { total: number; items: CodeUser[]; omitted: number } | null {
  const links = refLinks(mapping, target, "up").filter(({ sites }) => !sites.every((site) => site.builtin));
  if (!links.length) return null;
  let entries: ReturnType<typeof entryPoints>["entries"] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  const symbolOf = (path: string, id: string) => mapping.catalog.get(path)?.scan.symbols.find((one) => one.id === id);
  const rows: (CodeUser & { test: boolean; rank: number })[] = [];
  for (const { symbol, sites } of links) {
    const test = mapping.catalog.get(symbol.file)?.test ?? false;
    const first = [...sites].sort((a, b) => a.line - b.line || a.col - b.col)[0]!;
    const nameOnly = sites.every((site) => site.match === "name") ? { name_only: true as const } : {};
    const origin = symbol.origin;
    if (origin?.kind === "entry") {
      const entry = entries.find((one) => one.file === symbol.file && one.range.start.line === origin.position.line && one.range.start.col === origin.position.col);
      const handler = entry?.handler ? symbolOf(entry.handler.file, entry.handler.id) : undefined;
      const guard = entry ? entry.guards.some((one) => one.file === target.file && one.id === target.id) : false;
      rows.push({ name: handler && !(entry!.handler!.file === target.file && entry!.handler!.id === target.id) ? handler.id : origin.label, file: codeFile(mapping, symbol.file),
        line: origin.position.line, via: "entry", label: origin.label, ...(guard ? { guard: true as const } : {}),
        rules: handler ? rulesMarkedIn(mapping, entry!.handler!.file, handler.range.start.line, lastLine(handler.range)) : [], test, rank: 0 });
      continue;
    }
    if (origin?.kind === "module") {
      const inEntry = (line: number) => entries.some((one) => one.file === symbol.file && one.range.start.line <= line && line <= lastLine(one.range));
      const own = sites.filter((site) => !inEntry(site.line)).sort((a, b) => a.line - b.line || a.col - b.col);
      if (!own.length) continue;
      rows.push({ name: "top-level code", file: codeFile(mapping, symbol.file), line: own[0]!.line, via: "top-level", ...nameOnly,
        rules: [...new Set(own.flatMap((site) => rulesMarkedIn(mapping, symbol.file, site.line, site.line)))], test, rank: 3 });
      continue;
    }
    if (origin) {
      rows.push({ name: origin.label, file: codeFile(mapping, symbol.file), line: first.line, via: origin.kind, ...nameOnly,
        rules: rulesMarkedIn(mapping, symbol.file, first.line, first.line), test, rank: 4 });
      continue;
    }
    const routine = symbolOf(symbol.file, symbol.id);
    const called = sites.some((site) => site.kind === "call");
    rows.push({ name: symbol.id, file: codeFile(mapping, symbol.file), line: first.line, via: called ? "call" : "name", ...nameOnly,
      rules: routine ? rulesMarkedIn(mapping, symbol.file, routine.range.start.line, lastLine(routine.range)) : [], test, rank: nameOnly.name_only ? 5 : called ? 1 : 2 });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => Number(a.test) - Number(b.test) || a.rank - b.rank || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line);
  const items = rows.slice(0, CODE_USERS_SHOWN).map(({ test: _test, rank: _rank, ...row }) => row);
  return { total: rows.length, items, omitted: rows.length - items.length };
}
