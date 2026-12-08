import type { CodeSymbol, Position, ReferenceSite } from "../language/contract.js";
import { type Code, type Diagnostic, fileDiagnostic } from "../model/codes.js";
import type { Literal, Omission, Param, Pos } from "../parser/ast.js";
import type { CatalogFile } from "./catalog.js";
import type { MappedDeclaration, SymbolRef } from "./declarations.js";
import type { MappingIndex, PalFileContext } from "./mapping.js";
import { literalText, numberValue } from "../language/literals.js";
import { namesOf } from "../language/names.js";
import type { LanguageAdapter } from "../language/contract.js";
import { siteRefs } from "./refs.js";
import type { Implementation, PendingReason, ResolvedReference, Target } from "./resolve.js";

const PENDING: Record<PendingReason, Code> = { missing: "E301", out_of_order: "E302", anchor_elsewhere: "E303" };

/** A declaration's or module's conformance problem, beside its diagnostic: what the worklist's action names. */
export type Finding = {
  code: Code;
  /** The PAL file, and where in it the problem is written. */
  file: string;
  pos: Pos;
  /** The declaration, or the PAL file id for a module's surface. */
  owner: string;
  /** The real-code symbol the declaration (or a field's or member's parent) maps to; `null` for a module. */
  symbol: SymbolRef | null;
} & (
  /** `parameters` is PAL's parameter list when names, order or defaults differ. */
  | { kind: "signature_mismatch"; parameters: string | null; async: boolean }
  | { kind: "members_mismatch"; member: string }
  | { kind: "value_mismatch"; literal: string }
  | { kind: "surface_exceeded"; extra: SymbolRef }
);

/**
 * Does the real code honour PAL? Gives every mapped call stage
 * its implementation state, and reports `E301`–`E307` with a finding for
 * each declaration problem, then `W601` for anchors no stage names. Syntax
 * facts only.
 */
export function checkConformance(
  index: MappingIndex,
  contexts: readonly PalFileContext[],
  declarations: readonly MappedDeclaration[],
  references: readonly ResolvedReference[],
  diagnostics: Diagnostic[],
  findings: Finding[] = [],
  orphans: OrphanedAnchor[] = [],
): ResolvedReference[] {
  const checked = checkFlows(index, contexts, references, diagnostics);
  const contextOf = new Map(contexts.map((context) => [context.file.path, context]));
  const report: Report = (found, message) => {
    const list = Array.isArray(found) ? found : [found];
    findings.push(...list);
    const first = list[0]!;
    diagnostics.push(fileDiagnostic(first.code, first.file, first.pos.line, first.pos.col, message));
  };
  for (const declaration of declarations) checkDeclaration(index, contextOf.get(declaration.file)!, declaration, report);
  for (const context of contexts) checkModule(index, context, report);
  checkAnchors(index, references, diagnostics, orphans);
  return checked;
}

/** An anchor no anchored stage names (`W601`): its first marker's line and the last line of its first part's span. */
export interface OrphanedAnchor {
  file: string;
  name: string;
  /** The enclosing function's symbol id; `null` in top-level code. */
  in: string | null;
  line: number;
  end: number;
}

/** One diagnostic for one or more findings: a surface lists every extra symbol once, each its own item. */
type Report = (found: Finding | readonly Finding[], message: string) => void;

// Flows.

function checkFlows(index: MappingIndex, contexts: readonly PalFileContext[], references: readonly ResolvedReference[], diagnostics: Diagnostic[]): ResolvedReference[] {
  const byOwner = new Map<string, ResolvedReference[]>();
  for (const reference of references) {
    if (reference.role !== "input" && reference.role !== "stage") continue;
    byOwner.set(reference.owner, [...(byOwner.get(reference.owner) ?? []), reference]);
  }
  const files = new Map(contexts.map((context) => [context.id, context]));
  const states = new Map<ResolvedReference, Implementation>();

  for (const [owner, flow] of byOwner) {
    const body = bodyOf(index, files, owner);
    if (!body) continue;
    const sites = body.file.scan.referenceSites.filter((site) => site.in === body.in).sort((a, b) => compare(a.end, b.end));
    let cursor: Position = { line: 0, col: 0 };
    // A site one stage took is not another's: `| ::now | ::now` maps to two calls, not one twice.
    const taken = new Set<string>();
    for (const reference of flow) {
      if (!reference.call || reference.state !== "mapped") continue;
      const found = occurrences(index, body, sites, reference);
      let implementation: Implementation;
      if (found === "elsewhere") implementation = { state: "pending", reason: "anchor_elsewhere" };
      else if (found.length === 0) implementation = { state: "pending", reason: "missing" };
      else {
        const open = found.filter((position) => compare(position, cursor) >= 0 && !taken.has(`${position.line}:${position.col}`));
        // A flow holds no branches (capture drafts it from the calls on every path): a call inside an if or except
        // (verify_password(password, DUMMY_HASH) for an unknown user) is not the stage when one on every path follows.
        const branch = (position: Position) => sites.some((site) => site.branch && compare(site.end, position) === 0);
        const at = open.find((position) => !branch(position)) ?? open[0];
        if (at) {
          cursor = at;
          taken.add(`${at.line}:${at.col}`);
          implementation = { state: "implemented", at: { file: body.file.path, line: at.line, col: at.col } };
        } else implementation = { state: "pending", reason: "out_of_order" };
      }
      states.set(reference, implementation);
      if (implementation.state === "pending") {
        const where = body.in ? `\`${body.in}\`` : `the top-level code of \`${body.file.path}\``;
        const why = { missing: "is not performed in", out_of_order: "is performed only before the stage written before it in", anchor_elsewhere: "has its anchor outside" }[implementation.reason];
        diagnostics.push(fileDiagnostic(PENDING[implementation.reason], reference.file, reference.pos.line, reference.pos.col, `\`${reference.text}\` ${why} ${where} (${implementation.reason}).`));
      }
    }
  }
  return references.map((reference) => {
    const implementation = states.get(reference);
    return implementation ? { ...reference, implementation } : reference;
  });
}

interface Body {
  file: CatalogFile;
  /** The function's symbol id; `null` for a file's top-level code. */
  in: string | null;
}

function bodyOf(index: MappingIndex, files: ReadonlyMap<string, PalFileContext>, owner: string): Body | null {
  const context = files.get(owner);
  if (context) return context.covered ? { file: context.covered, in: null } : null;
  const declaration = index.declarations.get(owner);
  if (declaration?.node.type !== "routine" || !declaration.symbol) return null;
  const file = index.catalog.get(declaration.symbol.file);
  return file ? { file, in: declaration.symbol.id } : null;
}

/** Where the code performs the stage, by its kind; `"elsewhere"` for an anchor in another function. */
function occurrences(index: MappingIndex, body: Body, sites: readonly ReferenceSite[], reference: ResolvedReference): Position[] | "elsewhere" {
  if (reference.kind === "anchored") {
    const anchor = reference.targets.find((target) => target.kind === "anchor");
    if (!anchor || anchor.in !== body.in) return "elsewhere";
    const parts = body.file.scan.markers.filter((marker) => marker.kind === "anchor" && marker.name === anchor.name && marker.span);
    if (parts.some((marker) => marker.in !== body.in)) return "elsewhere";
    return parts.length > 0 ? [parts.map((marker) => marker.span!.start).sort(compare)[0]!] : [];
  }
  const tail = reference.text.split("::").at(-1)!;
  if (reference.kind === "local" || reference.kind === "member" || tail.includes(".")) {
    const written = tail.split(".");
    return sites.filter((site) => endsWith(site.text.split("."), written)).map((site) => site.end);
  }
  const name = reference.text.split("::").at(-1)!.split(".").at(-1)!;
  const symbols = reference.targets.flatMap(symbolOf);
  const imports = reference.targets.flatMap((target) => (target.kind === "import" ? [target] : []));
  const aliases = new Set(body.file.scan.imports.filter((item) => item.name === name).map((item) => item.local));
  const reaches = (site: ReferenceSite) => {
    const ref = siteRefs(index, body.file, site);
    if (ref.kind === "external") return imports.some((target) => target.file === ref.file && target.local === ref.local);
    if (ref.kind === "none") return false;
    return ref.targets.some((target) => symbols.some((symbol) => symbol.file === target.file && symbol.id === target.id));
  };
  const named = sites.filter((site) => site.text.split(".").at(-1) === name || aliases.has(site.text.split(".")[0]!)).filter(reaches);
  // No call by its name: a call under another name is the stage when it reaches the same definition, a name a
  // re-export renamed (`export { notify as alert }`, `from .impl import notify as alert` in a package), which PAL
  // writes by its real name.
  return (named.length || !symbols.length ? named : sites.filter((site) => site.call && reaches(site))).map((site) => site.end);
}

function symbolOf(target: Target): SymbolRef[] {
  if (target.kind === "declaration") return target.symbol ? [target.symbol] : [];
  if (target.kind === "symbol") return [{ file: target.file, id: target.id }];
  return [];
}

// Declarations: each kind's symbol, signature, members and value checks.

function checkDeclaration(index: MappingIndex, context: PalFileContext, declaration: MappedDeclaration, report: Report): void {
  const node = declaration.node;
  const at = { code: "E305" as const, file: declaration.file, owner: declaration.id };
  const features = context.adapter?.features ?? [];

  if (!declaration.symbol) {
    const parent = declaration.parent ? index.declarations.get(declaration.parent) : null;
    if ((node.type === "field" || node.type === "member") && parent?.symbol) {
      report(
        { ...at, pos: node.pos, symbol: parent.symbol, kind: "members_mismatch", member: node.name },
        `\`${parent.qualifiedName}\` has no ${node.type === "field" ? "field" : "member"} \`${node.name}\` in \`${parent.symbol.file}\`: add it (members_mismatch).`,
      );
    }
    return;
  }
  const symbol = index.symbol(declaration.symbol)?.symbol;
  if (!symbol) return;
  const where = `\`${declaration.symbol.file}\``;
  // The code's own language: how its names and literals are written.
  const adapter = index.adapterFor(declaration.symbol.file) ?? context.adapter;
  const mapped = { file: declaration.file, owner: declaration.id, symbol: declaration.symbol };

  switch (node.type) {
    case "routine": {
      const problems = signature(node.params, symbol, adapter);
      const async = node.async && features.includes("async") && !symbol.async;
      if (async) problems.push("it is not async in code");
      if (problems.length > 0) {
        const parameters = problems.length > (async ? 1 : 0) ? `(${node.params.map(param).join(", ")})` : null;
        report({ ...mapped, code: "E304", pos: node.pos, kind: "signature_mismatch", parameters, async }, `\`${declaration.qualifiedName}\` in ${where}: ${problems.join("; ")} (signature_mismatch).`);
      }
      break;
    }
    case "class":
      for (const base of node.bases) {
        const name = base.members.at(-1) ?? base.name;
        // A base as written starts with its dotted name, as the language writes names (`mod.Base[T]` is `mod.Base`).
        if (!symbol.bases.some((written) => namesOf(adapter).dottedStart.exec(written)?.[0].split(".").at(-1) === name)) {
          report(
            { ...mapped, code: "E305", pos: base.pos, kind: "members_mismatch", member: base.text },
            `\`${declaration.qualifiedName}\` in ${where} does not have \`${base.text}\` among its bases: add it (members_mismatch).`,
          );
        }
      }
      surface(index, declaration, symbol, features.includes("visibility") ? ["method", "field"] : [], report);
      break;
    case "data":
      surface(index, declaration, symbol, features.includes("visibility") ? ["field"] : [], report);
      break;
    case "enum":
      surface(index, declaration, symbol, ["enum_member", "field"], report, false);
      break;
    case "constant":
      if (node.value.type === "literal" && (symbol.value === null || !sameLiteral(node.value, symbol.value, adapter))) {
        report(
          { ...mapped, code: "E307", pos: node.pos, kind: "value_mismatch", literal: node.value.value },
          `\`${declaration.qualifiedName}\` is \`${symbol.value ?? "not a literal"}\` in ${where}; PAL writes \`${node.value.value}\` (value_mismatch).`,
        );
      }
      break;
  }
}

/** A PAL parameter as the signature action writes it: its name and literal default. */
/** A routine's signature as PAL writes it, `stay_fee(minutes, electric)`; `async ` first when it is async. */
export function routineSignature(node: { async: boolean; qualifiedName: string; params: readonly (Param | Omission)[] }): string {
  return `${node.async ? "async " : ""}${node.qualifiedName}(${node.params.map(param).join(", ")})`;
}

function param(item: Param | Omission): string {
  if (item.type === "omission") return "...";
  return item.default?.type === "literal" ? `${item.name} = ${item.default.value}` : item.name;
}

/** Parameter names in order, closed or open at `...`, and literal defaults. */
function signature(written: readonly (Param | Omission)[], symbol: CodeSymbol, adapter: LanguageAdapter | null | undefined): string[] {
  const problems: string[] = [];
  const code = symbol.params.map((param) => param.name);
  if (!matches(written, code)) {
    const pal = written.map((item) => (item.type === "omission" ? "..." : item.name)).join(", ");
    problems.push(`its parameters are (${code.join(", ")}); PAL writes (${pal})`);
  }
  for (const param of written) {
    if (param.type !== "param" || param.default?.type !== "literal") continue;
    const actual = symbol.params.find((item) => item.name === param.name);
    if (actual && (actual.default === null || !sameLiteral(param.default, actual.default, adapter))) {
      problems.push(`\`${param.name}\` defaults to ${actual.default === null ? "nothing" : `\`${actual.default}\``}; PAL writes \`${param.default.value}\``);
    }
  }
  return problems;
}

/** Whether code parameters match PAL's, where each `...` stands for any parameters. */
function matches(written: readonly (Param | Omission)[], code: readonly string[]): boolean {
  const [first, ...rest] = written;
  if (!first) return code.length === 0;
  if (first.type === "omission") return code.some((_, skip) => matches(rest, code.slice(skip))) || matches(rest, []);
  return code[0] === first.name && matches(rest, code.slice(1));
}

/** Members in code that PAL does not write, when the block has no `...`. */
function surface(
  index: MappingIndex,
  declaration: MappedDeclaration,
  symbol: CodeSymbol,
  kinds: readonly string[],
  report: Report,
  publicOnly = true,
): void {
  const node = declaration.node;
  if (kinds.length === 0 || !("body" in node) || node.body === null || node.body.some((item) => item.type === "omission")) return;
  const written = new Set((index.childDeclarations.get(declaration.id) ?? []).map((child) => child.node.name));
  const file = declaration.symbol!.file;
  const extra = (index.childSymbols.get(`${file}#${symbol.id}`) ?? []).filter((child) => kinds.includes(child.kind) && (!publicOnly || child.public) && !written.has(child.name));
  if (extra.length === 0) return;
  const names = extra.map((child) => `\`${child.name}\``).join(", ");
  const them = extra.length > 1 ? "them" : "it";
  report(
    extra.map((child): Finding => ({ code: "E306", file: declaration.file, pos: node.pos, owner: declaration.id, symbol: declaration.symbol, kind: "surface_exceeded", extra: { file, id: child.id } })),
    `\`${declaration.qualifiedName}\` has ${names} in \`${file}\`, which PAL does not write: make ${them} private, or add ${them} or \`...\` to PAL (surface_exceeded).`,
  );
}

/**
 * A module without a top-level `...` exposes no public top-level function,
 * class or type beyond PAL's declarations. A variable counts only as the
 * constant PAL declares: otherwise it is the top-level code's own.
 */
function checkModule(index: MappingIndex, context: PalFileContext, report: Report): void {
  const covered = context.covered;
  if (!covered || !context.adapter?.features.includes("visibility")) return;
  const items = context.file.parse.file.items;
  if (items.some((item) => item.type === "omission")) return;
  const written = new Set((index.childDeclarations.get(context.id) ?? []).map((declaration) => declaration.node.name));
  const extra = covered.scan.symbols.filter((symbol) => symbol.parent === null && symbol.public && symbol.kind !== "variable" && !written.has(symbol.name));
  if (extra.length === 0) return;
  const names = extra.map((symbol) => `\`${symbol.name}\``).join(", ");
  const them = extra.length > 1 ? "them" : "it";
  report(
    extra.map((symbol): Finding => ({ code: "E306", file: context.file.path, pos: { line: 1, col: 1 }, owner: context.id, symbol: null, kind: "surface_exceeded", extra: { file: covered.path, id: symbol.id } })),
    `\`${covered.path}\` exposes ${names}, which PAL does not write: make ${them} private, or add ${them} or a top-level \`...\` to PAL (surface_exceeded).`,
  );
}

/** Anchors that no anchored stage names, wherever they are: `W601`, at the first part. */
function checkAnchors(index: MappingIndex, references: readonly ResolvedReference[], diagnostics: Diagnostic[], orphans: OrphanedAnchor[]): void {
  const named = new Set(references.flatMap((reference) => reference.targets.flatMap((target) => (target.kind === "anchor" ? [`${target.file}&${target.name}`] : []))));
  for (const file of index.catalog.values()) {
    if (file.test) continue;
    const seen = new Set<string>();
    for (const marker of file.scan.markers) {
      if (marker.kind !== "anchor" || marker.span === null || seen.has(marker.name)) continue;
      seen.add(marker.name);
      if (named.has(`${file.path}&${marker.name}`)) continue;
      orphans.push({ file: file.path, name: marker.name, in: marker.in, line: marker.line, end: marker.span.end.line });
      diagnostics.push(fileDiagnostic("W601", file.path, marker.line, 1, `\`pal-anchor: ${marker.name}\` is named by no anchored stage: remove the anchor, or reference it in PAL (anchor_orphaned).`));
    }
  }
}

/** The same literal, with quotes and number formatting normalised: the code's string read by its language's `stringLiteral` (else core's default). */
function sameLiteral(literal: Literal, code: string, adapter: LanguageAdapter | null | undefined): boolean {
  if (literal.kind === "string") {
    // PAL writes a string between its own quotes.
    const value = literalText(adapter, code);
    return value !== null && value === literal.value.slice(1, -1);
  }
  // The code's number by its language's `numberLiteral`; PAL's own literal by PAL's notation (digits, `_` between).
  const code_ = numberValue(adapter, code.trim());
  return Number.isFinite(code_) && code_ === Number(literal.value.replaceAll("_", ""));
}

function endsWith(segments: readonly string[], suffix: readonly string[]): boolean {
  return suffix.length <= segments.length && suffix.every((segment, i) => segments[segments.length - suffix.length + i] === segment);
}

function compare(a: Position, b: Position): number {
  return a.line - b.line || a.col - b.col;
}
