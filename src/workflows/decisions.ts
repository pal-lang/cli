import { contextBundle, describeIntent, type ContextIntent } from "../engine/context.js";
import type { SymbolRef } from "../engine/declarations.js";
import { potentialImpacts, type ImpactHop } from "../engine/dependency-impact.js";
import { repoFile, symbolId } from "../engine/ids.js";
import { enclosingSymbol, lastLine } from "../engine/intents.js";
import { refSide } from "../engine/ref-graph.js";
import type { Mapping } from "../engine/mapping.js";
import { changeTouches, type Target } from "../engine/targets.js";
import type { Worklist } from "../engine/worklist.js";
import type { WorkflowScope } from "./evidence.js";

const MAX_SEEDS = 8;
const MAX_CONTEXTS = 16;
const CALLABLES = new Set(["function", "method"]);

function inDirectory(path: string, directory: string): boolean {
  return directory === "." || path.startsWith(directory + "/");
}

type ScopedMapping = { mapping: Mapping; scope: WorkflowScope; worklist: Worklist };

function scopeContexts(evidence: ScopedMapping, details = false) {
  const { mapping, scope, worklist } = evidence;
  const seen = new Set<string>();
  const bundles: { scope: string; target: Target; bundle: ReturnType<typeof contextBundle> }[] = [];
  let omitted = 0;
  for (const { target, key, from } of scope.targets) {
    if (from === "file" || (scope.workspace && target.kind === "path" && target.path === ".")) continue;
    const focus: Target[] = target.kind === "path" && target.dir
      ? [...mapping.catalog.keys()].filter((path) => inDirectory(path, target.path)).map((path) => ({ kind: "path", path, dir: false }))
      : target.kind === "pal" && target.dir
        ? mapping.workspace.files.filter(({ path }) => inDirectory(path, target.path)).map(({ path }) => ({ kind: "pal", path, dir: false }))
        : [target];
    for (const item of focus) {
      const leaf = "dir" in item ? { ...item, dir: false as const } : item;
      const id = JSON.stringify([key, leaf.kind, "path" in leaf ? leaf.path : leaf.slug]);
      if (seen.has(id)) continue;
      seen.add(id);
      if (bundles.length === MAX_CONTEXTS) { omitted++; continue; }
      bundles.push({ scope: key, target: leaf, bundle: contextBundle(mapping, worklist, leaf, { depth: details && leaf.kind === "symbol" ? 1 : 0, includeRefs: false }) });
    }
  }
  return { bundles, omitted };
}

function localEnforcement(mapping: Mapping, target: Target, intent: ContextIntent): boolean {
  if (target.kind !== "symbol") return false;
  return intent.enforcement_points.some(({ file, range }) =>
    repoFile(mapping, file) === target.path &&
    target.symbol.range.start.line <= range[0] && range[0] <= lastLine(target.symbol.range));
}

function scopedIntents(evidence: ScopedMapping, contexts: ReturnType<typeof scopeContexts>, details = false) {
  const { mapping, scope } = evidence;
  const found = new Map<string, { intent: ContextIntent; scopes: string[] }>();
  const related = new Set<string>();
  for (const { scope: key, target, bundle } of contexts.bundles) for (const intent of bundle.intents) {
    const local = localEnforcement(mapping, target, intent);
    if (target.kind === "symbol" && !local && intent.enforcement_points.length) {
      const symbols = mapping.catalog.get(target.path)!.scan.symbols;
      if (intent.enforcement_points.every(({ file, range }) =>
        repoFile(mapping, file) === target.path && enclosingSymbol(symbols, range[0], CALLABLES) !== null)) {
        related.add(intent.slug);
        if (!details) continue;
      }
    }
    const existing = found.get(intent.slug);
    if (!existing) found.set(intent.slug, { intent, scopes: [key] });
    else if (!existing.scopes.includes(key)) existing.scopes.push(key);
  }
  for (const mapped of mapping.intents.intents) {
    const unit = { pal: { file: mapped.file, decl: mapped.block, line: mapped.intent.pos.line }, pal_diff: "", accept_id: "" };
    const targets = scope.targets.filter(({ target }) => changeTouches(mapping, target, unit)).map(({ key }) => key);
    if (found.has(mapped.slug) || (!scope.workspace && !targets.length)) continue;
    found.set(mapped.slug, { intent: describeIntent(mapping, mapped), scopes: targets });
  }
  return { found, related };
}

/** Scope-to-intent association shared by verification and the decision view. */
export function workflowIntentSlugs(evidence: ScopedMapping): string[] {
  return [...scopedIntents(evidence, scopeContexts(evidence)).found.keys()];
}

interface ImpactHint {
  confidence: "certain-call" | "certain-reference" | "name-only";
  slug: string | null;
  targets: string[];
  paths: ImpactHop[][];
}

export function scopedImpacts(evidence: ScopedMapping, details: boolean) {
  const { mapping, scope } = evidence;
  const seeds = new Map<string, { symbol: SymbolRef; target: string }>();
  for (const { target, from } of scope.targets) {
    if (from === "file") continue;
    const file = "path" in target && mapping.catalog.get(target.path);
    if (!file) continue;
    const symbols = target.kind === "symbol" ? [target.symbol] :
      target.kind === "line" ? file.scan.symbols.filter(({ range }) => range.start.line <= target.line && target.line <= range.end.line).slice(-1) :
      details && target.kind === "path" && !target.dir ? file.scan.symbols.filter(({ parent }) => parent === null) : [];
    for (const { id } of symbols) {
      const symbol = { file: file.path, id };
      const name = symbolId(mapping, symbol.file, symbol.id);
      seeds.set(name, { symbol, target: name });
    }
  }
  const selected = [...seeds.values()].slice(0, MAX_SEEDS);
  const hints = new Map<string, ImpactHint>();
  const add = (id: string, confidence: ImpactHint["confidence"], slug: string | null, target: string, path: ImpactHop[]) => {
    const found = hints.get(id);
    if (!found) hints.set(id, { confidence, slug, targets: [target], paths: [path] });
    else if (found.targets.includes(target)) {
      const index = found.targets.indexOf(target);
      if (path.length < found.paths[index]!.length) found.paths[index] = path;
    } else {
      found.targets.push(target);
      found.paths.push(path);
    }
  };
  const walked = potentialImpacts(mapping, selected.map(({ symbol }) => symbol));
  let directOmitted = 0;
  for (const [index, { symbol, target }] of selected.entries()) {
    for (const { intent, path } of walked[index]!.evidence) add(intent.slug, "certain-call", intent.slug, target, path);
    const governedSites = new Set(walked[index]!.evidence.filter(({ path }) => path.length === 1)
      .map(({ path: [hop] }) => hop!.caller));
    const refs = refSide(mapping, symbol, "up", 30);
    directOmitted += refs.truncated;
    for (const { symbols } of refs.files) for (const caller of symbols) {
      const certain = caller.sites.find(({ match }) => match === "certain");
      const named = caller.sites.find(({ match }) => match === "name");
      if (certain && !governedSites.has(caller.id)) {
        add(`certain:${caller.id}`, "certain-reference", null, target, [{ caller: caller.id, file: certain.file, line: certain.line, col: certain.col }]);
      }
      if (named) add(`name:${caller.id}`, "name-only", null, target, [{ caller: caller.id, file: named.file, line: named.line, col: named.col }]);
    }
  }
  const ranked = [...hints.values()].map((hint) => {
    const paths = hint.paths.map((path, index) => ({ path, target: hint.targets[index]! }))
      .sort((a, b) => a.path.length - b.path.length);
    return { ...hint, paths: paths.map(({ path }) => path), targets: paths.map(({ target }) => target) };
  });
  return {
    hints: ranked.sort((a, b) => Number(a.confidence === "name-only") - Number(b.confidence === "name-only") ||
      a.paths[0]!.length - b.paths[0]!.length ||
      Number(a.confidence === "certain-reference") - Number(b.confidence === "certain-reference")),
    coverage: {
      examined: selected.length, omittedSeeds: seeds.size - selected.length, directOmitted,
      limitedSearches: walked.filter(({ limited }) => limited).length,
      limits: "Governed caller paths use static same-source calls. Dynamic receivers, other sources and unsupported framework sites can be missed. Inspect application callers where needed.",
    },
  };
}
