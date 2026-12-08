/**
 * The health view: how far the adoption has come, on one screen, from counts other commands already print. It computes
 * nothing of its own: the code files PAL maps (verify's and status's "PAL maps N of M"), the intents and their agreement
 * (decisions' counts line), their proofs (verify's Proof line), the open items (status's), the problems (verify's map
 * problems, the glossary's, `survey --section bridges`'s), and the refusals in files with no PAL file (the coverage
 * view's). Then one next step, the first that applies in a fixed order (`NEXT_ORDER`). It writes nothing.
 */
import { bridgeTotals } from "../engine/bridge-links.js";
import { bridgesOf } from "../engine/bridges.js";
import { checkMapping } from "../engine/check.js";
import type { Mapping } from "../engine/mapping.js";
import { GLOSSARY_CODES } from "../model/codes.js";
import { bridgeFacts } from "../cli/bridges.js";
import { mappedFiles, scanCoverage } from "../cli/coverage.js";
import { type CommandOptions, ProjectionDiagnostics } from "../cli/load.js";
import { REPRESENTATIVE } from "../cli/output.js";
import { waitingWords } from "../workflows/agreement.js";
import { glanceCounts } from "../workflows/decisions-glance.js";
import { portableProjection, portableReview } from "../workflows/portable-review.js";
import { diagnosticInScope, intentsInScope, plannedProofs, proofCounts } from "../workflows/verify.js";
import { coverageView } from "./coverage.js";
import type { ReviewFacts } from "./facts.js";
import { shell } from "./facts.js";
import { type NextStep, plural, type View, VIEW_SCHEMA } from "./model.js";

/** A code and how many findings carry it. */
export interface CodeCount { code: string; count: number }

/** The facts the health view prints, each from the command named beside it (`pal-view/1`'s `health` field). */
export interface HealthFacts {
  /** verify's and status's "PAL maps N of M code files", whole workspace, and the same count per source. */
  mapped: { mapped: number; code: number; sources: { alias: string; path: string; mapped: number; code: number }[] };
  /** decisions' counts line for the scope: agreed, proposed (words not agreed), a case not agreed yet, code changed, not marked. */
  intents: { total: number; files: number; agreed: number; proposed: number; casesOnly: number; changed: number; unmarked: number };
  /** verify's Proof line for the scope: intents with a proof case, with none (by slug), served by others; proof tests found. */
  proofs: { intents: number; withCase: number; untagged: number; served: number; without: string[]; tests: number };
  /** status's open items for the scope: for the human, for you, and its implementation steps. */
  open: { human: number; yours: number; steps: number };
  /** verify's map problems (glossary codes apart) in the scope, and elsewhere in the workspace; the glossary's; the bridges file's. */
  problems: {
    map: CodeCount[];
    elsewhere: CodeCount[];
    glossary: { errors: number; warnings: number };
    bridges: { file: boolean; problems: number; faults: number; undeclared: number };
  };
  /** The coverage view's totals: refusals in files with no PAL file, of all refusals in the scope. */
  refusals: { unmapped: number; all: number };
}

/**
 * The order the one next step is chosen by: the first that applies. Map problems stop verify and close nothing, so they
 * come first; then your own items (they close on your check); then the human's (their words); then the bridges and
 * glossary, which only the project can declare; then the refusals no PAL file maps yet; else nothing waits.
 */
export const NEXT_ORDER = ["map problems", "items for you", "items for the human", "bridges and glossary", "refusals not mapped", "nothing waits"] as const;

/** The health facts of a scope (`null`: the whole workspace), from the same functions the commands use. Reads only. */
export async function healthFacts(mapping: Mapping, scope: string | null, options: CommandOptions, review: ReviewFacts): Promise<HealthFacts | { problem: string }> {
  const inputs = scope === null ? [] : [scope];
  const loaded = { ...options, loaded: mapping } as CommandOptions;
  // The coverage line verify and status print, and the same count per source.
  const coverage = scanCoverage(mapping);
  const sources = coverage.fields.sources.map((source) => ({ alias: source.alias, path: source.path, mapped: mappedFiles(mapping, source.alias), code: source.code_files }));
  // verify's Proof line and map problems, for the scope.
  let projected: Awaited<ReturnType<typeof portableProjection>>;
  try {
    projected = await portableProjection(inputs, loaded);
  } catch (error) {
    return { problem: error instanceof ProjectionDiagnostics ? error.diagnostics.map((one) => `${one.code} ${one.message}`).join("\n")
      : error instanceof Error ? error.message : String(error) };
  }
  const { requested } = intentsInScope(projected, inputs);
  // decisions' counts line (the whole workspace's review); for a scope, of the intents verify speaks for there.
  const waiting = new Map([...review.waiting].map(([slug, part]) => [slug, waitingWords(part)!] as const));
  const counts = glanceCounts(scope === null ? review.rules : review.rules.filter(({ slug }) => requested.has(slug)), waiting);
  const proof = proofCounts(mapping, requested, plannedProofs(mapping, requested, inputs).tests);
  const conformance = checkMapping(mapping, true);
  const targets = projected.agreement.targets;
  const byCode = (items: readonly { code: string }[]): CodeCount[] => {
    const tally = new Map<string, number>();
    for (const { code } of items) tally.set(code, (tally.get(code) ?? 0) + 1);
    return [...tally].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([code, count]) => ({ code, count }));
  };
  const own = conformance.errors.filter((item) => diagnosticInScope(mapping, targets, item));
  const map = byCode(own.filter(({ code }) => !GLOSSARY_CODES.has(code)));
  const elsewhere = targets.workspace ? [] : byCode(conformance.errors.filter((item) => !own.includes(item) && !GLOSSARY_CODES.has(item.code)));
  // The glossary's own errors and warnings, as `pal-cli glossary` counts them.
  const glossary = mapping.diagnostics.filter(({ code }) => GLOSSARY_CODES.has(code));
  // The bridges file, as `survey --section bridges` reads it: its problems, its faults, the sites no link matches.
  const bridges = bridgesOf(mapping);
  const links = bridgeFacts(mapping);
  const undeclared = links.undeclared.reduce((sum, one) => sum + one.count, 0);
  // status's open items, read only (no baseline is recorded).
  const status = await portableReview("status", inputs, { ...loaded, remember: false } as Parameters<typeof portableReview>[2]);
  if (status.exitCode === 2) return { problem: status.stderr.join("\n") || "the status of this scope could not be computed" };
  const open = status.open ?? { human: 0, yours: 0, steps: 0 };
  // The coverage view's totals: its parts add up to them.
  const covered = coverageView(mapping, scope !== null && !scope.startsWith("!") ? scope : null);
  const parts = "problem" in covered ? [] : covered.nodes.filter((node) => node.kind === "part");
  const refusals = { unmapped: parts.reduce((sum, node) => sum + (node.facts.raisesInFilesWithNoPal ?? 0), 0), all: parts.reduce((sum, node) => sum + (node.facts.raises ?? 0), 0) };
  return {
    mapped: { mapped: coverage.fields.mapped_files, code: coverage.fields.code_files, sources },
    intents: { total: counts.intents, files: counts.files, agreed: counts.agreed, proposed: counts.proposed, casesOnly: counts.casesOnly, changed: counts.changed, unmarked: counts.unmarked },
    proofs: { intents: proof.scoped.length, withCase: proof.withCase.length, untagged: proof.untagged, served: proof.served, without: proof.unproven, tests: proof.tests },
    open,
    problems: {
      map, elsewhere,
      glossary: { errors: glossary.filter(({ code }) => code.startsWith("E")).length, warnings: glossary.filter(({ code }) => code.startsWith("W")).length },
      bridges: { file: bridges.found, problems: links.links ? bridgeTotals(links.links).problems : 0, faults: bridges.faults.length, undeclared },
    },
    refusals,
  };
}

const total = (codes: readonly CodeCount[]) => codes.reduce((sum, one) => sum + one.count, 0);
const codesText = (codes: readonly CodeCount[]) => codes.map(({ code, count }) => `${code} ${count}`).join(", ");

/** The one next step: the first of `NEXT_ORDER` that applies, with the command that does it. */
export function healthNext(facts: HealthFacts, scope: string | null): NextStep {
  const at = scope === null ? "." : shell(scope);
  const { problems, open } = facts;
  const mapProblems = total(problems.map) + problems.glossary.errors;
  if (mapProblems) return { label: "Next", what: `${NEXT_ORDER[0]} first: verify lists ${mapProblems === 1 ? "it" : "each"} with its repair`, command: `pal-cli verify ${at}` };
  if (open.yours || open.steps) return { label: "Next", what: `${NEXT_ORDER[1]}: status lists them and the check that closes them`, command: `pal-cli status${scope === null ? "" : ` ${at}`}` };
  if (open.human) return { label: "Next", what: `${NEXT_ORDER[2]}: the words to bring them, by intent`, command: `pal-cli review ${at}` };
  const { bridges } = problems;
  if (bridges.problems || bridges.faults || bridges.undeclared) return { label: "Next", what: `${NEXT_ORDER[3]}: the bridge links to declare or mend`, command: "pal-cli survey --section bridges" };
  if (problems.glossary.warnings) return { label: "Next", what: `${NEXT_ORDER[3]}: the glossary's warnings`, command: "pal-cli status" };
  if (facts.refusals.unmapped) return { label: "Next", what: `${NEXT_ORDER[4]}: the slices to map next, if their refusals carry business weight`, command: "pal-cli survey --section slices" };
  return { label: "Next", what: `${NEXT_ORDER[5]}: run status before the next change`, command: `pal-cli status${scope === null ? "" : ` ${at}`}` };
}

/** The health view: its facts as the model carries them, and the one next step. */
export function healthView(facts: HealthFacts, scope: string | null): View {
  const command = `pal-cli survey --view health${scope === null ? "" : ` ${shell(scope)}`}`;
  const next = healthNext(facts, scope);
  return {
    schema: VIEW_SCHEMA, name: "health", title: `health: ${scope ?? "the whole workspace"}`, target: scope, level: "health",
    question: "health: how far the adoption has come, in counts other commands print, and the one next step",
    command, summary: [], legend: [], groups: [], nodes: [], edges: [], limits: [],
    omitted: [{ format: "mermaid", shown: 0, of: 0, what: "counts (which the text shows)", by: "no diagram for this view", command }],
    next: [next, { label: "How", what: "the order the next step is chosen by", command: "pal-cli docs views" }],
    picture: { centre: null, columns: [] }, around: { left: { heading: "", end: "to" }, right: { heading: "", end: "from" } },
    health: facts,
  };
}

/** The health view's body: a label at column 0, its counts beside it, the command that lists them under it. */
export function healthBody(view: View): string[] {
  const facts = view.health!;
  const scope = view.target;
  const at = scope === null ? "." : shell(scope);
  const label = (name: string, lines: readonly string[]) => lines.map((line, index) => `${index ? "" : name}`.padEnd(10) + line);
  const { mapped, intents, proofs, open, problems } = facts;
  const perSource = mapped.sources.length > 1 ? ` (${mapped.sources.map((one) => `${one.alias} ${one.mapped} of ${one.code}`).join(", ")})` : "";
  const agreedWords = [`${intents.agreed} agreed`, `${intents.proposed} proposed (not agreed yet)`, ...(intents.casesOnly ? [`${intents.casesOnly} with a case not agreed yet`] : [])];
  const proofWords = [`${plural(proofs.withCase, "intent")} with a proof case (${plural(proofs.tests, "proof test")}${proofs.untagged ? `; ${proofs.untagged} with no test tagged yet` : ""})`,
    `${proofs.without.length} with no proof case${proofs.without.length ? ` ${REPRESENTATIVE}` : ""}`, ...(proofs.served ? [`${proofs.served} served by others`] : [])];
  const mapCount = total(problems.map);
  const bridges = problems.bridges;
  const bridgeWords = !bridges.file && !bridges.undeclared ? "none (no bridges file, no address built at run time)"
    : bridges.problems || bridges.faults || bridges.undeclared
      ? [bridges.problems ? plural(bridges.problems, "problem") : "", bridges.faults ? plural(bridges.faults, "fault") : "", bridges.undeclared ? `${plural(bridges.undeclared, "site")} built at run time no link declares` : ""].filter(Boolean).join(", ")
      : "none";
  const glossaryWords = problems.glossary.errors || problems.glossary.warnings
    ? [problems.glossary.errors ? plural(problems.glossary.errors, "error") : "", problems.glossary.warnings ? plural(problems.glossary.warnings, "warning") : ""].filter(Boolean).join(", ") : "none";
  return [
    ...label("MAPPED", [`PAL maps ${mapped.mapped} of ${plural(mapped.code, "code file")}${perSource}${scope === null ? "" : " in the whole workspace"}; unmapped code is normal: PAL maps the decisions worth keeping, not every file`]),
    ...label("INTENTS", [`${intents.total} in ${plural(intents.files, "file")}: ${agreedWords.join(", ")}; ${intents.changed} with code changed since agreed; ${intents.unmarked} stated with no marker`]),
    ...label("PROOFS", [proofWords.join(", ")]),
    ...label("OPEN", [`${open.human} for the human; ${open.yours} for you${open.steps ? `, and ${plural(open.steps, "implementation step")}` : ""}`]),
    ...label("PROBLEMS", [
      `map: ${mapCount ? `${mapCount} (${codesText(problems.map)})` : "none"}${problems.elsewhere.length ? `; elsewhere in the workspace: ${total(problems.elsewhere)} (${codesText(problems.elsewhere)})` : ""}`,
      ...(mapCount || problems.elsewhere.length ? [`  List: pal-cli verify${mapCount ? ` ${at}` : ""}`] : []),
      `glossary: ${glossaryWords}`, ...(problems.glossary.errors || problems.glossary.warnings ? ["  List: pal-cli glossary"] : []),
      `bridges: ${bridgeWords}`, ...(bridges.problems || bridges.faults || bridges.undeclared ? ["  List: pal-cli survey --section bridges"] : []),
    ]),
    "",
  ];
}
