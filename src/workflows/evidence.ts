import { mappedChanges } from "./change-groups.js";
import { changedDecisions, decisionEntries, structureEntries } from "./agreement.js";
import type { AgreementEntry } from "./project-record.js";
/** Shared facts and selection identity for workflow views. No rendering or writes to project content. */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { type CommandOptions, loadMapping, ProjectionDiagnostics, targetText } from "../cli/load.js";
import { isBlocking } from "../cli/output.js";
import type { Mapping } from "../engine/mapping.js";
import { diagnosticTouches, resolveTarget, targetKey, type Target } from "../engine/targets.js";

export interface ScopedTarget {
  target: Target;
  key: string;
  operands: string[];
  from: "current" | "file";
}

export interface WorkflowScope {
  requested: readonly string[];
  targets: ScopedTarget[];
  workspace: boolean;
}

const within = (path: string, target: { path: string; dir: boolean }): boolean =>
  target.dir ? target.path === "." || path.startsWith(target.path + "/") : path === target.path;

function targetIn(mapping: Mapping, files: readonly { path: string }[], input: string, options: CommandOptions, retired: ReadonlySet<string>):
  Pick<ScopedTarget, "target" | "from"> | { problem: string } {
  if (input === ".") return { target: { kind: "path", path: ".", dir: true }, from: "current" };
  const text = targetText(input, options);
  const current = resolveTarget(mapping, text);
  if (!("problem" in current)) return { target: current, from: "current" };
  // An agreed intent removed or renamed in PAL stays a target until the human agrees to the removal.
  if (text.startsWith("!") && retired.has(text.slice(1))) return { target: { kind: "intent", slug: text.slice(1) }, from: "current" };
  if (current.ambiguous) return current;
  const relativePath = relative(options.root, resolve(options.cwd, input));
  const candidates = [text, relativePath.split(sep).join("/")];
  if (input.startsWith("!") || input.startsWith("@") || input.includes("::") || /:\d+$/.test(input)) return current;
  for (const name of candidates) {
    const path = name.replace(/^\.\//, "").replace(/\/$/, "");
    if (!path || isAbsolute(path) || path.split("/").some((part) => part === ".." || part === ".git")) continue;
    const kind = mapping.workspace.tree.kind(path);
    if (kind !== null || files.some((file) => file.path === path)) {
      return { target: { kind: "path", path, dir: kind === "dir" }, from: "file" };
    }
    if (files.some((file) => file.path.startsWith(path + "/"))) {
      return { target: { kind: "path", path, dir: true }, from: "file" };
    }
  }
  return current;
}

export function scopeOf(mapping: Mapping, files: readonly { path: string }[], inputs: readonly string[], options: CommandOptions, retired: ReadonlySet<string> = new Set()): WorkflowScope | { problem: string } {
  const targets = new Map<string, ScopedTarget>();
  for (const input of inputs) {
    if (!input.trim()) return { problem: "An empty operand is not a target." };
    const found = targetIn(mapping, files, input, options, retired);
    if ("problem" in found) return { problem: `${input}: ${found.problem}` };
    const key = input === "." ? JSON.stringify(["workspace"]) : targetKey(found.target);
    const existing = targets.get(key);
    if (existing) existing.operands.push(input);
    else targets.set(key, { ...found, key, operands: [input] });
  }
  const resolved = [...targets.values()];
  const workspace = resolved.length === 0 || targets.has(JSON.stringify(["workspace"]));
  return { requested: [...inputs], targets: resolved, workspace };
}

export function pathsFor(mapping: Mapping, target: Target, file: string): boolean {
  if (target.kind === "path") return within(file, target);
  if (target.kind === "line" || target.kind === "symbol") return file === target.path;
  if (target.kind === "pal") return within(file, target) ||
    mapping.workspace.files.some((pal) => within(pal.path, target) && file === (pal.covers ?? pal.expected));
  return mapping.intents.intents.some((intent) => intent.slug === target.slug &&
    (intent.file === file || intent.spans.some((span) => span.file === file) ||
      intent.points.some((point) => point.file === file) || intent.cases.some((proof) => proof.tests.some((test) => test.file === file))));
}

/** Load agreement proposals from the worktree and portable record only. */
export async function scopedAgreementChanges(
  inputs: readonly string[],
  options: CommandOptions,
  agreed: readonly AgreementEntry[],
) {
  const loaded = await loadMapping(options);
  if ("errors" in loaded) throw new ProjectionDiagnostics(loaded.errors);
  const { changes } = mappedChanges(loaded.mapping);
  const view = projectAgreementChanges(loaded.mapping, inputs, options, agreed, [], changes.flatMap(({ renamed }) => renamed ? [renamed] : []));
  const byKey = new Map(view.changes.map((change) => [change.key, change]));
  const linked = view.renames.filter(([oldKey, newKey]) => {
    const removed = byKey.get(oldKey);
    const added = byKey.get(newKey);
    return removed?.before && !removed.after && added?.after && !added.before;
  });
  return { ...view, linked, mapping: loaded.mapping };
}

/**
 * A routine renamed in PAL (and its code) moves its intents to a new key with the same wording. Renaming is a
 * fix, not a new decision: the agreement follows the intent to its new routine. An agreed entry whose intent was
 * re-recorded under its new routine is superseded and dropped.
 */
export function carryRoutineRenames(mapping: Mapping, agreed: readonly AgreementEntry[]): AgreementEntry[] {
  const current = decisionEntries(mapping);
  const currentKeys = new Set(current.map(({ key }) => key));
  const agreedKeys = new Set(agreed.map(({ key }) => key));
  const place = (key: string) => { const [source, file, , slug] = JSON.parse(key) as unknown[]; return JSON.stringify([source, file, slug]); };
  return agreed.flatMap((entry) => {
    if (currentKeys.has(entry.key) || (JSON.parse(entry.key) as unknown[])[3] === null) return [entry];
    const moved = current.filter(({ key }) => place(key) === place(entry.key));
    if (moved.length !== 1) return [entry];
    if (agreedKeys.has(moved[0]!.key)) return [];
    return moved[0]!.digest === entry.digest ? [{ ...entry, key: moved[0]!.key }] : [entry];
  });
}

export function projectAgreementChanges(
  mapping: Mapping, inputs: readonly string[], options: CommandOptions, recorded: readonly AgreementEntry[], previousCodePaths: readonly string[] = [], renames: readonly [string, string][] = [],
  /** The scope whose syntax errors and duplicate slugs stop the projection: `inputs` unless the caller checked them. */
  blockingScope: readonly string[] = inputs,
) {
  const agreed = carryRoutineRenames(mapping, recorded);
  const blocking = mapping.diagnostics.filter(({ code }) => isBlocking(code) || code === "E201");
  const priorFiles = agreed.map(({ key }) => ({ path: (JSON.parse(key) as [string | null, string])[1] }));
  const present = new Set(mapping.intents.intents.map(({ slug }) => slug));
  const retired = new Set(agreed.map(({ key }) => (JSON.parse(key) as unknown[])[3]).filter((slug): slug is string => typeof slug === "string" && !present.has(slug)));
  renames = mergeRenames(renames, recordRenames(mapping, agreed));
  const files = [...priorFiles, ...previousCodePaths.map((path) => ({ path }))];
  const scope = scopeOf(mapping, files, inputs, options, retired);
  if ("problem" in scope) {
    if (blocking.length) throw new ProjectionDiagnostics(blocking);
    throw new Error(scope.problem);
  }
  // Only the scope's own: a PAL file of another scope that does not parse leaves this one readable (a map above it
  // that does not parse, a configuration fault, does not).
  const checked = blockingScope === inputs ? scope : scopeOf(mapping, files, blockingScope, options, retired);
  const own = "problem" in checked || checked.workspace ? blocking
    : blocking.filter((item) => checked.targets.some(({ target }) => diagnosticTouches(mapping, target, item)));
  if (own.length) throw new ProjectionDiagnostics(own);
  const inScope = ({ key }: { key: string }) => {
    if (scope.workspace) return true;
    const [, file, , slug] = JSON.parse(key) as [string | null, string, string, string];
    return scope.targets.some(({ target }) => target.kind === "intent"
      ? target.slug === slug : pathsFor(mapping, target, file) ||
        mapping.workspace.files.some(({ path, covers }) => path === file && covers !== null && pathsFor(mapping, target, covers)) ||
        // A rule declared elsewhere (`@source`, `@package`) and marked in these files is part of their slice.
        (target.kind !== "pal" && mapping.intents.intents.some((intent) => intent.slug === slug && intent.file === file &&
          intent.spans.some((span) => span.from === "marker" && pathsFor(mapping, target, span.file)))));
  };
  const scopedKeys = new Set(renames.filter(([before, after]) => inScope({ key: before }) || inScope({ key: after })).flat());
  const current = decisionEntries(mapping).filter((entry) => inScope(entry) || scopedKeys.has(entry.key));
  const baseline = agreed.filter(({ key }) => JSON.parse(key)[3] !== null).filter((entry) => inScope(entry) || scopedKeys.has(entry.key));
  const changes = changedDecisions(current, baseline);
  const proposed = new Set(changes.map(({ key }) => key));
  const standing = current.map((entry) => ({ ...entry, standing: proposed.has(entry.key) ? "proposed" : "agreed" }));
  const structure = changedDecisions(structureEntries(mapping), agreed.filter(({ key }) => JSON.parse(key)[3] === null)).filter(inScope);
  return { scope: scope.targets.map(({ key }) => key).sort(), targets: scope, changes, structure, standing, renames };
}

/**
 * An agreed intent no longer in PAL and an unagreed one with the same wording in the same owner: a rename,
 * keyed `[old, new]` like the binding renames. Markers renamed along with PAL leave no binding drift, so the
 * record is the only witness.
 */
export function recordRenames(mapping: Mapping, agreed: readonly AgreementEntry[]): [string, string][] {
  const current = decisionEntries(mapping);
  const keys = new Set(current.map(({ key }) => key));
  const recorded = new Set(agreed.map(({ key }) => key));
  const owner = (key: string) => JSON.stringify((JSON.parse(key) as unknown[]).slice(0, 3));
  const added = current.filter(({ key }) => !recorded.has(key));
  const out: [string, string][] = [];
  for (const removed of agreed) {
    if ((JSON.parse(removed.key) as unknown[])[3] === null || keys.has(removed.key)) continue;
    const same = added.filter(({ key, digest }) => owner(key) === owner(removed.key) && digest === removed.digest);
    if (same.length === 1 && !out.some(([, key]) => key === same[0]!.key)) out.push([removed.key, same[0]!.key]);
  }
  return out;
}

export function mergeRenames(...lists: (readonly (readonly [string, string])[])[]): [string, string][] {
  const out: [string, string][] = [];
  for (const [before, after] of lists.flat()) {
    if (!out.some(([a, b]) => a === before || b === after)) out.push([before, after]);
  }
  return out;
}
