import { shellWord } from "../cli/reporting.js";
import { contentHash } from "../engine/acceptance.js";
import { CODES, type Code } from "../model/codes.js";
import { diagnosticBlock, type Located } from "../cli/diagnostic-block.js";
import type { Place } from "./change-groups.js";

export function reportAction(kind: "inspect" | "verify" | "assess" | "approve", ...argv: string[]) {
  return { kind, argv, display: `pal-cli ${argv.map(shellWord).join(" ")}` };
}
type Action = ReturnType<typeof reportAction>;
type ReportPlace = Place & { endLine: number; endColumn: number };
const reportId = (namespace: string, key: string) =>
  Buffer.from(contentHash([namespace, key]), "hex").toString("base64url");
const point = (place: Place | null): ReportPlace | null => place && { ...place, endLine: place.endLine ?? place.line, endColumn: place.endColumn ?? place.column };

type CountKind = "implementation" | "review" | "humanReview";
export interface FindingEvidence {
  baseline: "assessed" | "initial" | "unavailable";
  changes: { field: string; before: unknown; after: unknown }[];
  hunks: { oldStart: number | null; newStart: number | null;
    oldPosition: "absolute" | "span-offset" | "unavailable";
    lines: { kind: "context" | "remove" | "add"; text: string }[] }[];
  proof: { case: string; file: string | null; outcome: string; fresh: boolean | null }[];
  omitted: { hunks: number; lines: number };
}
export interface Finding {
  key: string;
  kind: string;
  category: string;
  label: string;
  reason: string;
  current: { pal: Place | null; code: Place | null };
  previous: { pal: Place | null; code: Place | null };
  selectionId?: string | null;
  select?: string | null;
  count?: CountKind;
  nextActions?: Action[];
  /** An agent row of rules never agreed before: the human's first approve record closes it. */
  onAgreement?: boolean;
  /** A human's code item: every other open item the one record of its answer closes with it (their selection ids). */
  closesWith?: string[];
  /** A human's code item: the human's items its answer leaves open for the agent (their selection ids). */
  toAgent?: string[];
}

export interface FindingRoot {
  key: string;
  primitive: { kind: "intent" | "flow" | "omission" | "related"; label: string };
  case: string;
  trigger: string;
  target: string;
  location: Place | null;
  navigation?: { pal: Place | null; code: Place | null };
  /** A rule's root: its slug and its wording, as PAL states them now, so a reader need not parse the label. */
  slug?: string;
  text?: string;
  findings: Finding[];
}

/**
 * Who may close a review item (contract D2-3). Decision wording is the human's: a new, changed or removed
 * intent or proof case, and anything an agent referred with needs-human-review. The agent closes everything else:
 * governed code, dependency impact, moved or renamed markers and tags, and omission fills.
 */
export function closableBy(finding: { kind: string; escalated?: boolean }): "agent" | "human" {
  return finding.kind === "wording" || finding.escalated ? "human" : "agent";
}

const cases: Record<string, string> = {
  implementation: "Implementation required",
  "human-decision": "Needs human decision",
  agent: "Closes on verify",
  blocked: "Blocked by implementation findings",
  "retained-mismatch": "Contract drift · location retained",
  reconnected: "Markers match PAL · location changed (behavior unchecked)",
  "detached-mismatch": "Contract drift · previous location missing",
  "detached-unknown": "Contract unresolved · previous location missing",
  "aligned-change": "Code edited · markers still match PAL (behavior unchecked)",
  initial: "Review",
  "human-review": "Human review requested",
  removal: "Contract and mapped locations removed",
  related: "Related changes",
};

/** The codes of an error in a marker or a proof tag as written: fixed in the comment, not by writing code. */
const MARKER_ERRORS = new Set(["E402", "E403", "E404", "E405", "E502", "E503", "E505", "E601", "E602", "E603", "E604"]);

export function worklistReport(source: FindingRoot[], assessed: number, workspace: boolean) {
  const activeCounts = { implementation: 0, review: 0, humanReview: 0 };
  const decisionCounts = { assessed, awaitingAssessment: 0, humanReview: 0 };
  const items = new Map<string, {
    id: string; kind: string; category: string; label: string; reason: string;
    active: boolean; informational: boolean;
    current: { pal: ReportPlace | null; code: ReportPlace | null };
    previous: { pal: ReportPlace | null; code: ReportPlace | null };
    selectionId: string | null; select: string | null; nextActions: Action[]; evidence?: FindingEvidence;
    /** Who may close an active review item; `null` for implementation work and informational rows. */
    closableBy: "agent" | "human" | null;
    /** The human's first agreement of its rules closes it (approve record records it as existing behavior). */
    onAgreement?: boolean;
    /** The human's answer on it closes these open items too, and leaves these of the human's to the agent. */
    closesWith?: string[]; toAgent?: string[];
  }>();
  const buckets = new Map<string, { kind: string; title: string; roots: string[] }>();
  const has = (root: FindingRoot, kind: CountKind) => root.findings.some(({ count }) => count === kind);
  // Wording waits for no code: a root with a human item is the human's even while implementation work remains.
  const order = (root: FindingRoot) => has(root, "humanReview") ? 0 : has(root, "implementation")
    ? has(root, "review") ? 2 : 3
    : 1;
  source.sort((a, b) => order(a) - order(b) || (a.location?.path ?? "").localeCompare(b.location?.path ?? "") ||
    (a.location?.line ?? 0) - (b.location?.line ?? 0) || a.key.localeCompare(b.key));
  const roots = source.map((root) => {
    const id = reportId("root", root.key);
    const primary: string[] = [];
    const references: string[] = [];
    const verify = root.findings.some(({ kind, count }) => kind === "code" && count === "review");
    // The human's code items close by their answer, recorded with resolve: a block of only those names that, not verify.
    const answered = root.findings.filter(({ kind, count, select }) => kind !== "wording" && count === "humanReview" && select);
    const nextActions = [reportAction("inspect", "review", root.target, "--details"),
      ...(verify ? [reportAction("verify", "verify", root.target)] : []),
      ...(answered.length ? [reportAction("assess", "review", "resolve", root.target, ...answered.flatMap(({ select }) => ["--select", select!]), "--disposition", "preserved")] : [])];
    for (const finding of root.findings) {
      const itemId = reportId("item", finding.key);
      if (items.has(itemId)) {
        references.push(itemId);
        continue;
      }
      if (finding.count) activeCounts[finding.count]++;
      if (finding.kind === "wording" && finding.count === "review") decisionCounts.awaitingAssessment++;
      if (finding.count === "humanReview") decisionCounts.humanReview++;
      items.set(itemId, { id: itemId, kind: finding.kind, category: finding.category, label: finding.label, reason: finding.reason,
        active: !!finding.count, informational: !finding.count,
        current: { pal: point(finding.current.pal), code: point(finding.current.code) },
        previous: { pal: point(finding.previous.pal), code: point(finding.previous.code) },
        selectionId: finding.selectionId ?? null, select: finding.select ?? null, nextActions: workspace ? [] : finding.nextActions ?? [],
        closableBy: finding.count === "humanReview" ? "human" : finding.count === "review" ? "agent" : null,
        ...(finding.onAgreement && finding.count === "review" ? { onAgreement: true } : {}),
        ...(finding.closesWith?.length ? { closesWith: finding.closesWith } : {}), ...(finding.toAgent?.length ? { toAgent: finding.toAgent } : {}) });
      primary.push(itemId);
    }
    const kind = (["human-decision", "agent", "blocked", "implementation"] as const)[order(root)];
    const bucket = buckets.get(kind) ?? { kind, title: cases[kind]!, roots: [] };
    bucket.roots.push(id);
    buckets.set(kind, bucket);
    return { id, primitive: root.primitive, case: root.case, trigger: root.trigger,
      primary, references, location: point(root.location), nextActions,
      ...(root.navigation ? { navigation: { pal: point(root.navigation.pal), code: point(root.navigation.code) } } : {}),
      ...(root.slug ? { slug: root.slug, text: root.text ?? null } : {}) };
  });
  const omitted = workspace ? Math.max(0, roots.length - 10) : 0;
  return { version: 1 as const, activeCounts, decisionCounts, buckets: [...buckets.values()], roots, items: [...items.values()],
    nextActions: roots[0]?.nextActions ?? [], omitted: { terminalRoots: omitted, detailRoots: omitted, evidenceLines: 0 } };
}

type ReportItem = ReturnType<typeof worklistReport>["items"][number];

/** What a row is, in the shared terminology, before what it names (contract D3-4). */
const ROW_KINDS: Record<string, string> = {
  wording: "Intent wording", evidence: "Governed code", dependency: "Dependency impact", change: "Relationship",
  marker: "Marker", stage: "Stage", proof: "Proof test", boundary: "Boundary", candidate: "Candidate location",
};

export function rowLabel(item: Pick<ReportItem, "kind" | "category" | "label">): string {
  if (item.category === "Implementation" || item.kind === "diagnostic" || item.kind === "implementation") return item.label;
  const kind = item.label.includes("outside its marker, same routine") ? "Routine code" : ROW_KINDS[item.kind] ?? (item.kind === "code" ? item.category : undefined);
  return kind && !item.label.startsWith(kind) ? `${kind} · ${item.label}` : item.label;
}

/** A diagnostic's code meaning, shared by every occurrence; the rest of its message is the case at hand. */
function meaning(item: ReportItem): { head: string; detail: string } | null {
  if (item.kind !== "diagnostic") return null;
  const code = item.label.split(" · ", 1)[0]!;
  const text = CODES[code as Code];
  const message = item.label.slice(`${code} · `.length);
  return text && message.startsWith(text) ? { head: `${code} · ${text}`, detail: message.slice(text.length).trim() } : null;
}

/** A diagnostic row as the shared diagnostic block reads it: its code, message and place. */
function asDiagnostic(item: ReportItem): Located {
  const code = item.label.split(" · ", 1)[0]!;
  const at = item.current.code ?? item.previous.code ?? item.current.pal ?? item.previous.pal;
  return { code, message: item.label.slice(`${code} · `.length), file: at?.path ?? null, ...(at ? { line: at.line } : {}) };
}

/** Repeated rows of one group appear once, with every location: equal actions, and diagnostics of one code (contract D3-5). */
function mergeDiagnostics(items: readonly ReportItem[]): { item: ReportItem; places: ReportItem[]; head?: string }[] {
  const rows: { item: ReportItem; places: ReportItem[]; head?: string }[] = [];
  for (const item of items) {
    const shared = meaning(item);
    const key = shared?.head ?? item.label;
    const same = item.selectionId ? undefined : rows.find((row) => !row.item.selectionId && row.item.kind === item.kind && (row.head ?? row.item.label) === key);
    if (same) same.places.push(item);
    else rows.push({ item, places: [item], ...(shared ? { head: shared.head } : {}) });
  }
  return rows;
}

/** The plate as the implementation view lists it: groups, actions, and diagnostics (contract D3-3). */
export function implementationSummary(report: ReturnType<typeof worklistReport>): { groups: number; actions: number; diagnostics: number } {
  const items = new Map(report.items.map((item) => [item.id, item]));
  let groups = 0, actions = 0, diagnostics = 0;
  for (const root of report.roots) {
    const work = root.primary.flatMap((id) => items.get(id) ?? []).filter((item) => item.active &&
      (item.category === "Implementation" || item.kind === "diagnostic" || item.kind === "implementation"));
    if (!work.length) continue;
    groups++;
    diagnostics += work.filter(({ kind }) => kind === "diagnostic").length;
    actions += mergeDiagnostics(work.filter(({ kind }) => kind !== "diagnostic")).length;
  }
  return { groups, actions, diagnostics };
}

export function worklistLines(report: ReturnType<typeof worklistReport>, details: boolean, view: "all" | "implementation" | "review" = "all",
  detailLines?: (item: ReturnType<typeof worklistReport>["items"][number]) => string[],
  implementationLines?: (item: ReturnType<typeof worklistReport>["items"][number]) => string[] | undefined,
  rootLines?: (root: ReturnType<typeof worklistReport>["roots"][number], rows: ReturnType<typeof worklistReport>["items"]) => string[],
  // The agent's own items, which verify closes: one line each (the full form with --details or a '!slug' target).
  compactAgent = false,
  // The command that shows what changed in these files, or null (no Git): the compact group's last line names it.
  diffOf: (files: readonly string[]) => string | null = () => null,
  // What PAL knows about a diagnostic's place beyond its message (a malformed tag's valid copy).
  diagnosticExtra: (diagnostic: Located) => string[] = () => [],
  // A wording item's whole block for the human, when the caller renders it (review's rule, case and test).
  humanBlock?: (root: ReturnType<typeof worklistReport>["roots"][number], rows: ReturnType<typeof worklistReport>["items"]) => string[] | undefined,
  // The command that printed this output: never printed as its own next step.
  self?: string,
  // A rule's marked code as every command prints it (the governed lines, not the marker's own line).
  markedAt?: (slug: string) => string | null,
  // Under a changed routine's rows: how many tests call it, and the command that lists them.
  testLines?: (rows: ReturnType<typeof worklistReport>["items"]) => string[],
): string[] {
  const items = new Map(report.items.map((item) => [item.id, item]));
  // A set of dependency impact helpers already listed under one rule, by its rows: the next rule names that rule.
  const dependencySets = new Map<string, string>();
  const isImplementation = ({ category, kind }: ReturnType<typeof worklistReport>["items"][number]) =>
    category === "Implementation" || kind === "diagnostic" || kind === "implementation";
  const eligible = report.roots.filter((root) => {
    if (view === "all") return true;
    return root.primary.some((id) => {
      const item = items.get(id);
      return item?.active && isImplementation(item) === (view === "implementation");
    });
  });
  // The human's decisions are never paged away: they go to the human in one message. Other groups page at 10.
  const humanRoots = new Set(report.buckets.find(({ kind }) => kind === "human-decision")?.roots ?? []);
  const paged = eligible.filter(({ id }) => !humanRoots.has(id)).slice(0, report.omitted.terminalRoots ? 10 : undefined);
  const shown = eligible.filter(({ id }) => humanRoots.has(id) || paged.includes(eligible.find((root) => root.id === id)!));
  const shownById = new Map(shown.map((root) => [root.id, root]));
  // A starting point with a human item stays under Needs human decision for its human rows; its rows the agent
  // closes are listed again under Closes on verify, so that group holds every row verify closes.
  // Rows the human's first agreement closes are counted once, not listed (--details lists them).
  const folded = (item: ReportItem) => !details && view !== "implementation" && item.active && item.closableBy === "agent" && !!item.onAgreement;
  const agentRow = (item: ReportItem) => item.active && item.closableBy === "agent" && !folded(item);
  const working = (id: string) => shownById.get(id)?.primary.some((item) => {
    const found = items.get(item);
    return !!found?.active && (found.category === "Implementation" || found.kind === "diagnostic" || found.kind === "implementation");
  }) ?? false;
  const split = new Set(report.buckets.find(({ kind }) => kind === "human-decision")?.roots
    .filter((id) => !working(id) && shownById.get(id)?.primary.some((item) => { const found = items.get(item); return !!found && agentRow(found); })) ?? []);
  const sections: { kind: string; title: string; roots: string[]; rows?: "human" | "agent" }[] = view === "implementation"
    ? [{ kind: "implementation", title: cases.implementation!, roots: report.buckets.flatMap(({ roots }) => roots) }]
    : report.buckets.flatMap((bucket) => {
      if (bucket.kind === "human-decision" && split.size) {
        const agent = report.buckets.find(({ kind }) => kind === "agent");
        return [{ ...bucket, rows: "human" as const }, ...(agent ? [] : [{ kind: "agent", title: cases.agent!, roots: [...split], rows: "agent" as const }])];
      }
      if (bucket.kind === "agent" && split.size) return [{ ...bucket, roots: [...split, ...bucket.roots] }];
      return [bucket];
    });
  const lines = sections.flatMap((bucket) => {
    const roots = bucket.roots.flatMap((id) => shownById.get(id) ?? []);
    if (!roots.length) return [];
    // With --details, rows the human's agreement keeps are listed: under their own title when they are all the group holds.
    const agentItems = bucket.kind === "agent" ? roots.flatMap((root) => root.primary.flatMap((id) => { const item = items.get(id); return item?.active && item.closableBy === "agent" ? [item] : []; })) : [];
    // Implementation work that is only errors in markers or proof tags (a misspelt tag, a broken marker): a fix, not
    // code to write.
    const implementationItems = bucket.kind === "implementation" ? roots.flatMap((root) => root.primary.flatMap((id) => { const item = items.get(id); return item?.active ? [item] : []; })) : [];
    const title = details && agentItems.length && agentItems.every((item) => item.onAgreement) ? "Closes with the human's agreement (kept as they are today; nothing for you to close)"
      : implementationItems.length && implementationItems.every((item) => item.kind === "diagnostic" && MARKER_ERRORS.has(item.label.split(" · ", 1)[0]!)) ? "To fix"
      : bucket.title;
    // A long wording reason shared by several intents is said once, at the top of the group.
    const shared = new Map<string, string>();
    const note: string[] = [];
    const compactFiles: string[] = [];
    // Each shared reason heads the first group it explains, not the whole section: a code item for the human
    // below a wording group is not "not yet agreed".
    const body = roots.flatMap((root) => { const noted = note.length; const out = ((): string[] => {
      const location = root.location ? ` · ${root.location.path}:${root.location.line}` : "";
      const inSplit = split.has(root.id) && bucket.kind !== "human-decision" ? "agent" : split.has(root.id) ? "human" : null;
      const all = root.primary.flatMap((id) => items.get(id) ?? []).filter(({ active }) => details || active);
      const primary = all.filter((item) => !folded(item))
        .filter((item) => inSplit === null || (inSplit === "agent") === agentRow(item));
      if (!primary.length && all.some(folded)) return [];
      const visible = view === "implementation" ? primary.filter(isImplementation) :
        view === "review" ? [...primary.filter((item) => item.active && !isImplementation(item)),
          ...primary.filter((item) => !item.active || isImplementation(item))] : primary;
      // A marker that differs from PAL: no "markers match" label above it.
      const markerStale = visible.some((item) => item.kind === "marker_stale" || /Marker differs from PAL/.test(item.label));
      const subtitle = !(root.case === "retained-mismatch" && root.primitive.kind === "intent") && !["related", "initial", bucket.kind].includes(root.case) &&
        !(markerStale && root.case === "aligned-change") ? ` · ${cases[root.case]}` : "";
      const code = root.navigation?.code;
      const marked = root.primitive.kind === "intent" && root.slug ? markedAt?.(root.slug) ?? null : null;
      const mapping = code ? ` → ${root.primitive.kind === "intent" ? "Marker" : "Code"} ${marked ?? `${code.path}:${code.line}${code.endLine > code.line ? `-${code.endLine}` : ""}`}` : "";
      // Under Needs human decision, a split intent leads with why the human is needed, not with an agent row's reason.
      // So does one whose agent rows the human's agreement closes (counted, not listed).
      const humanReason = inSplit === "human" || (bucket.kind === "human-decision" && all.some(folded)) ? primary.find((item) => item.kind === "wording")?.reason : undefined;
      let [trigger, ...diagnostics] = (humanReason ?? root.trigger).split(/ · (?=E\d{3}(?: · E\d{3})*$)/);
      const short = /^([^:]{3,40}): (.{40,})$/.exec(trigger ?? "");
      if (short && bucket.kind === "human-decision") {
        if (!shared.has(short[1]!)) {
          shared.set(short[1]!, short[2]!);
          note.push(`${short[1]}: ${short[2]}`);
        }
        trigger = short[1]!;
      }
      // A decision whose only row is its wording: one line, since the group's note says what to do with it.
      // Only when the group note already says why (a shared reason) and nothing else is particular to it.
      if (bucket.kind === "human-decision" && !details && view !== "implementation" && short && !subtitle && !diagnostics.length &&
          visible.length && visible.every((item) => item.kind === "wording") && !rootLines?.(root, visible)?.length) {
        return [`  ${markerStale ? root.primitive.label.replace(" · edited, markers aligned", " · edited") : root.primitive.label}${location}${mapping}`];
      }
      // A new rule not agreed yet, its wording its only row: one line; the next step says what to do with it.
      if (bucket.kind === "human-decision" && !details && view !== "implementation" && trigger === "Not agreed yet" && !subtitle && !diagnostics.length &&
          visible.length && visible.every((item) => item.kind === "wording") && !rootLines?.(root, visible)?.length) {
        return [`  ${root.primitive.label}${location}${mapping} · not agreed yet`];
      }
      // The agent copy of a split intent lists only its rows: its location, trigger and hints are under its human copy.
      const again = inSplit === "agent";
      // Diagnostics only (a file with malformed markers): the file, then one block per code (docs workflow/reading).
      if (visible.length && visible.every((item) => item.kind === "diagnostic")) {
        return [`  ${root.primitive.label}`, ...diagnosticBlock(visible.map(asDiagnostic), "    ", diagnosticExtra)];
      }
      // The human's wording, rendered whole by the caller (its rule, what changed, its cases and their tests).
      const block = bucket.kind === "human-decision" && !again && visible.length && visible.every((item) => item.kind === "wording") ? humanBlock?.(root, visible) : undefined;
      if (block) return [block[0]!, ...(subtitle ? [`    ${subtitle.slice(3)}`] : []), ...block.slice(1), ...(rootLines?.(root, visible) ?? []), ...(details && detailLines ? visible.flatMap((item) => detailLines(item).map((line) => `    ${line}`)) : [])];
      // Items verify closes: the rule, the place, and what changed, one line a row.
      if (bucket.kind === "agent" && compactAgent && !details && view !== "implementation") return mergeDiagnostics(visible).flatMap(({ item }) => {
        const at = item.current.code ?? item.previous.code ?? item.current.pal ?? item.previous.pal;
        if (at) compactFiles.push(at.path);
        const name = /\[[^\]]+\]/.exec(root.primitive.label)?.[0] ?? root.primitive.label;
        // The row's own facts, without what the line already says (its kind, its rule, its place) or what verify
        // does not need ("also in this routine"): "relied on by [x]" and a span warning stay.
        const parts = rowLabel(item).split(" · ").filter((part, index) => !(index === 0 && part === "Governed code") && part !== name && !part.startsWith("also in this routine"))
          .map((part) => part.replace(/^changed since its last review(?:, now .+)?$/, "changed since its last review"));
        return [`  ${name}  ${at ? `${at.path}:${at.line}` : "(no location)"}  ${parts.join(" · ")}`, ...testLines?.([item]) ?? []];
      });
      // The agent copy of a split intent: one line per row, since its details are under its human copy.
      if (again && !details) return mergeDiagnostics(visible).map(({ item }) => {
        const at = item.current.code ?? item.previous.code ?? item.current.pal ?? item.previous.pal;
        return `  ${markerStale ? root.primitive.label.replace(" · edited, markers aligned", " · edited") : root.primitive.label} · ${rowLabel(item)}${at ? ` · ${at.path}:${at.line}` : ""}`;
      });
      return [again ? `  ${markerStale ? root.primitive.label.replace(" · edited, markers aligned", " · edited") : root.primitive.label} · details under Needs human decision` : `  ${markerStale ? root.primitive.label.replace(" · edited, markers aligned", " · edited") : root.primitive.label}`,
        ...(!again && (location || mapping) ? [`    Location${location}${mapping}`] : []),
        ...(!again && subtitle ? [`    ${subtitle.slice(3)}`] : []), ...(again ? [] : [`    ${trigger}`]),
        ...(!again && diagnostics.length ? [`    Diagnostics: ${[...new Set(diagnostics)].join(", ")}`] : []),
        ...(again ? [] : rootLines?.(root, visible) ?? []),
        ...(again ? [] : testLines?.(visible) ?? []),
        // Under Needs human decision, the agent's own work for that decision is labelled as such: it is not the human's.
        ...(() => {
          const row = ({ item, places, head }: ReturnType<typeof mergeDiagnostics>[number]): string[] => {
          const implementation = implementationLines?.(item);
          if (implementation) return implementation;
          if (item.kind === "diagnostic") return diagnosticBlock(places.map(asDiagnostic), "    ", diagnosticExtra);
          const codeFirst = ["marker_slug_mismatch", "proof_tag_slug_mismatch", "marker", "stage", "proof", "boundary", "candidate", "dependency", "evidence", "code", "diagnostic"].includes(item.kind);
          const place = (entry: typeof item) => codeFirst ? entry.current.code ?? entry.previous.code ?? entry.current.pal ?? entry.previous.pal :
            entry.current.pal ?? entry.current.code ?? entry.previous.pal ?? entry.previous.code;
          const where = places.map(place).flatMap((at) => at ? [`${at.path}:${at.line}`] : []);
          // The same closing sentence on every place (the marker form an E603 names) is said once, after them.
          const detailsOf = head && places.length > 1 ? places.map((entry) => meaning(entry)?.detail ?? "") : [];
          const lastSentence = (text: string) => text.split(/(?<=\.) (?=[A-Z])/).at(-1) ?? "";
          const shared = detailsOf.length > 1 && detailsOf.every((detail) => detail.includes(". ") && lastSentence(detail) === lastSentence(detailsOf[0]!)) ? lastSentence(detailsOf[0]!) : "";
          const perPlace = head && places.length > 1 ? [...places.map((entry, index) => {
            const at = place(entry);
            const detail = shared ? detailsOf[index]!.slice(0, -shared.length).trimEnd() : detailsOf[index];
            return `      ${at ? `${at.path}:${at.line}` : "(no location)"}${detail ? ` · ${detail}` : ""}`;
          }), ...(shared ? [`      ${shared}`] : [])] : null;
          // A group of one row says its action and location once: the row then names only its kind.
          const label = perPlace ? head! : rowLabel(item);
          const alone = visible.length === 1 && !perPlace && !again;
          const said = alone && label.endsWith(` · ${trigger}`);
          const located = alone && where.length === 1 && (location ?? "").includes(where[0]!);
          return [`    - ${said ? label.slice(0, -(` · ${trigger}`).length) : label}`,
            ...(perPlace ?? (where.length && !located ? [`      ${where.length > 1 ? "Locations" : "Location"}: ${where.join(", ")}`] : [])),
            ...(item.kind === "diagnostic" ? ["      See pal-cli docs workflow/errors"] : []),
            ...(details && item.select ? [`      Select: ${item.select}`] : []),
            ...(details && detailLines ? detailLines(item).map((line) => `      ${line}`) : [])];
          };
          const human = bucket.kind === "human-decision" && visible.some((item) => item.kind === "wording");
          // Two rules of one routine depend on the same helpers: the second says so in one line, not 23 rows again.
          const dependencies = visible.filter((item) => item.kind === "dependency");
          const signature = dependencies.map((item) => item.label).sort().join("\n");
          const earlier = dependencies.length > 2 && !details ? dependencySets.get(signature) : undefined;
          if (dependencies.length > 2 && !earlier) dependencySets.set(signature, root.primitive.label.split(" · ")[0]!);
          const shown = earlier ? visible.filter((item) => item.kind !== "dependency") : visible;
          const same = earlier ? [`    - the same ${dependencies.length} dependency impact helpers as ${earlier} (one routine holds both intents; with --details review lists them)`] : [];
          // The human's own code items (a changed helper condition) sit with the wording, never under the agent's heading.
          const theirs = (item: ReportItem) => item.kind === "wording" || item.closableBy === "human";
          const wording = human ? shown.filter(theirs) : shown;
          const work = human ? shown.filter((item) => !theirs(item)) : [];
          return [...mergeDiagnostics(wording).flatMap(row), ...(human ? [] : same),
            ...(work.length || (human && same.length) ? ["    Your work for it first (then the human sees the wording with code and tests that follow it):", ...mergeDiagnostics(work).flatMap(row), ...(human ? same : [])] : [])];
        })(),
        // Per block: verify where it lists the agent's rows, how the human's answer is recorded where it lists theirs.
        ...(view === "implementation" || again ? [] : root.nextActions.filter(({ display }) => display !== self).flatMap(({ kind, display }) =>
          kind === "verify" ? bucket.kind === "human-decision" && !visible.some(agentRow) ? [] : [`    ${display}`]
            : kind === "assess" ? visible.some((item) => item.active && item.closableBy === "human" && item.kind !== "wording")
              ? [`    Then (once the human answers): ${display}`, `    Then (if you put the code back instead): ${display.replace(/--disposition preserved$/, "--disposition fixed")}`] : []
              : [`    ${display}`]))];
    })(); return [...note.slice(noted).map((line) => `  ${line}`), ...out]; });
    // One helper two rules depend on (one routine holds both) is one line naming both rules, not a line per rule.
    const merged: string[] = [];
    const helperAt = new Map<string, number>();
    for (const line of body) {
      const row = /^ {2}Intent \[([^\]]+)\] · Dependency impact · \[\1\] (.+)$/.exec(line);
      if (!row) { merged.push(line); continue; }
      const at = helperAt.get(row[2]!);
      if (at === undefined) { helperAt.set(row[2]!, merged.length); merged.push(line); continue; }
      merged[at] = merged[at]!.replace(/^( {2}Intent \[[^\]]+\])((?:, \[[^\]]+\])*) · Dependency impact · (?:\[[^\]]+\] )?/, `$1$2, [${row[1]}] · Dependency impact · `);
    }
    const compact = bucket.kind === "agent" && compactAgent && !details && view !== "implementation";
    const diff = compact && merged.length ? diffOf(compactFiles) : null;
    if (compact && merged.length) merged.push(`  (--details shows each item; ${diff ? `${diff} shows what changed; ` : ""}a '!slug' target shows one intent in full)`);
    // A group whose rows are all counted elsewhere (the human's agreement records them) has nothing to list.
    return merged.length ? ["", title, ...merged] : [];
  });
  const closing = report.items.filter(folded);
  if (closing.length) {
    const rules = new Set(report.roots.filter((root) => root.primary.some((id) => closing.some((item) => item.id === id))).map((root) => root.id));
    // The count is the summary's; here only the span warnings, once each: a marker governing one line of a longer
    // routine may be meant, or may miss the rule.
    const block: string[] = [];
    const warnings = [...new Set(closing.flatMap((item) => item.label.split(" · ").flatMap((part) => part.split("; "))
      .filter((part) => part.startsWith("its marker governs ")).map((part) => {
        const found = /^its marker governs (\d+) of the (\d+) code lines of (\S+) \(\[([^\]]+)\]/.exec(part);
        return found ? `[${found[4]}] governs ${found[1]} of the ${found[2]} code lines of ${found[3]}` : part;
      })))];
    if (warnings.length === 1) block.push(`  Span to check: ${warnings[0]} (covers more? close a region)`, "    how: pal-cli docs writing/markers");
    else if (warnings.length) block.push("  Spans to check (an intent that covers more: close a region; how: pal-cli docs writing/markers)".replace("; how: pal-cli docs writing/markers)", ")"), "    how: pal-cli docs writing/markers",
      ...warnings.slice(0, 12).map((line) => `    ${line}`),
      ...(warnings.length > 12 ? [`    and ${warnings.length - 12} more; every one: pal-cli review . --details`] : []));
    // After the human's group: what their agreement closes follows what they agree.
    const human = lines.indexOf(cases["human-decision"]!);
    const after = human >= 0 ? lines.indexOf("", human) : -1;
    if (block.length) lines.splice(after >= 0 ? after : lines.length, 0, ...block);
  }
  if (eligible.length > shown.length) {
    lines.push(`Showing ${shown.length} of ${eligible.length} starting points`);
    const directories = new Map<string, number>();
    for (const root of eligible.slice(shown.length)) {
      const directory = root.location?.path.split("/").slice(0, -1).join("/") || ".";
      directories.set(directory, (directories.get(directory) ?? 0) + 1);
    }
    for (const [path, count] of [...directories].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`  ${path} · ${count} · ${reportAction("inspect", view === "implementation" ? "status" : "review", path, "--details").display}`);
    }
  }
  return lines;
}

/** The workspace wire form interns repeated paths, labels, identifiers and commands. */
export function compactWorklistReport(report: ReturnType<typeof worklistReport>) {
  const strings: string[] = [];
  const indices = new Map<string, number>();
  const index = (value: string): number => {
    const found = indices.get(value);
    if (found !== undefined) return found;
    const added = strings.length;
    strings.push(value);
    indices.set(value, added);
    return added;
  };
  const nullable = (value: string | null) => value === null ? null : index(value);
  const place = (value: ReportPlace | null) => value === null ? null :
    [index(value.path), value.line, value.column, value.endLine, value.endColumn];
  const actions = (values: Action[]) => values.map(({ kind, argv, display }) => [index(kind), argv.map(index), index(display)]);
  return {
    ...report,
    encoding: "string-table" as const,
    // The tuple layouts, so the wire form reads without the source: every number named "s" indexes strings.
    layout: {
      items: "[id:s, kind:s, category:s, label:s, reason:s, active, informational, [currentPal, currentCode], [previousPal, previousCode], selectionId:s|null, select:s|null, nextActions, closableBy, [closesWith:s[], toAgent:s[]]?]",
      roots: "[id:s, [kind:s, label:s], case:s, trigger:s, primary:s[], references:s[], location, nextActions, [navigationPal, navigationCode]|null, [slug:s, text:s|null]?]",
      place: "[path:s, line, column, endLine, endColumn]",
      action: "[kind:s, argv:s[], display:s]",
      buckets: "[kind:s, title:s, roots:s[]]",
      plain: "give a path or '!slug' for plain JSON (pal-cli docs workflow/cli)",
    },
    strings,
    items: report.items.map((item) => [
      index(item.id), index(item.kind), index(item.category), index(item.label), index(item.reason), item.active, item.informational,
      [place(item.current.pal), place(item.current.code)], [place(item.previous.pal), place(item.previous.code)],
      nullable(item.selectionId), nullable(item.select), actions(item.nextActions), item.closableBy,
      // What the human's answer on it also closes, and leaves to the agent: present only when it does either.
      ...(item.closesWith || item.toAgent ? [[(item.closesWith ?? []).map(index), (item.toAgent ?? []).map(index)]] : []),
    ]),
    roots: report.roots.map((root) => [
      index(root.id), [index(root.primitive.kind), index(root.primitive.label)], index(root.case), index(root.trigger),
      root.primary.map(index), root.references.map(index), place(root.location), actions(root.nextActions),
      // A rule's slug and wording follow its navigation, which is then present, `null` when it has none.
      ...(root.navigation || root.slug ? [root.navigation ? [place(root.navigation.pal), place(root.navigation.code)] : null] : []),
      ...(root.slug ? [[index(root.slug), nullable(root.text ?? null)]] : []),
    ]),
    buckets: report.buckets.map(({ kind, title, roots }) => [index(kind), index(title), roots.map(index)]),
    nextActions: actions(report.nextActions),
  };
}

/**
 * The one sentence status, review, verify and every closing write print for the open review items: who each is for,
 * and the rules the human's are on (`[slug]`, with what of it is new: `[slug] (new case [name])`). A case is never
 * counted as a rule (docs workflow/reading).
 */
export function openItemsLine(counts: { human: number; yours: number; humanRules?: readonly string[]; scope?: readonly string[] }): string {
  const { human, yours, humanRules = [], scope = [] } = counts;
  // A narrower scope says so, so its count does not read as the workspace's ("on [x]: none for you" beside "2 for you").
  const where = scopeLabel(scope);
  if (!human && !yours) return `Open items${where}: none`;
  const named = (rule: string) => where.startsWith(" on ") && where.includes(/^\[[^\]]+\]/.exec(rule)?.[0] ?? rule);
  const others = humanRules.filter((rule) => !named(rule));
  const list = others.length <= 3 ? `${others.slice(0, -1).join(", ")}${others.length > 1 ? " and " : ""}${others.at(-1) ?? ""}` : `${others.slice(0, 3).join(", ")} and ${others.length - 3} more`;
  // The rule the scope names already: only what waits on it ("(new case [x])").
  const own = humanRules.filter(named).map((rule) => / \(.*\)$/.exec(rule)?.[0] ?? "").join("");
  const on = others.length ? `, on ${others.length === 1 ? "intent" : "intents"} ${list}` : own;
  return `Open items${where}: ${human ? `${human} for the human${on}` : "none for the human"}; ${yours ? `${yours} for you` : "none for you"}`;
}

/** The scope of a count, as words: "" for the workspace, " on [slug]" for rules, " in <path>" otherwise. */
export function scopeLabel(inputs: readonly string[]): string {
  const named = inputs.map((input) => input.replace(/^\.\//, "").replace(/\/$/, "")).filter((input) => input && input !== "." && input !== "changed");
  if (!named.length) return "";
  const shown = named.map((input) => input.startsWith("!") ? `[${input.slice(1)}]` : input);
  return named.every((input) => input.startsWith("!")) ? ` on ${shown.join(", ")}` : ` in ${shown.join(", ")}`;
}
