/**
 * The hub snapshot, `pal-hub-snapshot/1`: the project's decision network as a hub keeps it. Built from the same mapping,
 * review, filing and storyboard the views read (`storyboardIntents`, `whatIfMaker`, `reviewFacts`), the bridges of
 * `pal-bridges.toml` and the entries of `entryPoints`: one builder, no second way to compute a state.
 *
 * Never in it: code of any kind, a symbol name (but an entity's own glossary name), a handler or guard, an absolute path,
 * a user or machine name, an environment value, a token; with `places = false` (the default) no path and no line.
 */
import { readFileSync } from "node:fs";
import { HUB_CONTRACT, notesOf, type Snapshot, type SnapshotBridge, type SnapshotEntry, type SnapshotIntent, type SnapshotMeta, type SnapshotNote, SNAPSHOT_SCHEMA, snapshotDigest } from "@pal-lang/sdk/hub";
import type { Mapping } from "../engine/mapping.js";
import { bridgeLinks } from "../engine/bridge-links.js";
import { bridgesOf } from "../engine/bridges.js";
import { entryPoints } from "../engine/entry-points.js";
import { noteDomains } from "../engine/filing.js";
import type { Glossary } from "../engine/glossary.js";
import { currentBranch, isDirty, resolveCommit } from "../engine/git.js";
import { repoFile } from "../engine/ids.js";
import { searchNotes } from "../engine/notes.js";
import { entryKey } from "../engine/templates.js";
import { hasAlarm } from "../language/notes.js";
import type { ReviewFacts } from "../views/facts.js";
import { decisionEntries } from "../workflows/agreement.js";
import { whatIfMaker } from "../views/intents.js";
import { type ViewNode, type ViewNote, viewCategories } from "../views/model.js";
import { storyboardIntents } from "../views/storyboard.js";
import type { HubConfig } from "./settings.js";

/** A snapshot over this many bytes is refused, with the counts that made it large. */
export const SNAPSHOT_CAP = 5 * 1024 * 1024;

export const CLI_VERSION = (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;

export interface SnapshotOptions {
  places: boolean;
  notes: HubConfig["notes"];
  agreement: boolean;
  /** Only intents that others serve get `reopens` (the cost on a large project); all of them by default. */
  reopensFor?: "all" | "served";
}

const slugOf = (id: string) => id.slice("intent:".length);

type NoteIn = { tags: readonly string[]; categories: readonly string[]; entities: readonly string[]; words: string; place: string; written?: "pal" };

/**
 * A note as the snapshot sends it: its words only when the setting lets them through; `written` and `domains` (the
 * domains that list one of its own categories, `noteDomains`) only when they hold a value; its place with `places`.
 */
function noteOf(note: NoteIn, options: SnapshotOptions, glossary: Glossary): SnapshotNote | null {
  const keep = options.notes === "all" || (options.notes === "alarm" && hasAlarm(note.categories));
  if (!keep) return null;
  const domains = noteDomains({ categories: note.categories }, glossary);
  return { tags: [...note.tags], categories: [...note.categories], entities: [...note.entities], words: note.words,
    ...(note.written ? { written: note.written } : {}), ...(domains.length ? { domains } : {}), ...(options.places ? { place: note.place } : {}) };
}

function viewNote(note: ViewNote): NoteIn {
  return { tags: note.tag.split(", ").filter(Boolean), categories: [...viewCategories(note)], entities: [...(note.entities ?? [])], words: note.words, place: note.place,
    ...(note.written ? { written: note.written } : {}) };
}

/**
 * The what-if rows of one intent as `{slug, reason}`: a row about another intent as it is; the rows about code (its
 * marked code, its tests, helpers, markers, callers) counted into one row on the intent itself, without the places.
 */
function reopensOf(slug: string, rows: readonly { node: string; reason: string }[]): { slug: string; reason: string }[] {
  const centre = `intent:${slug}`;
  const out: { slug: string; reason: string }[] = [];
  let code = 0;
  for (const row of rows) {
    if (row.node === centre) continue;
    if (row.node.startsWith("intent:")) {
      const other = slugOf(row.node);
      if (!out.some((one) => one.slug === other)) out.push({ slug: other, reason: row.reason.replace(/\s*\([^)]*\)$/, "") });
    } else code++;
  }
  if (code) out.push({ slug, reason: `${code === 1 ? "1 place" : `${code} places`} of code checked against its words ${code === 1 ? "is" : "are"} read again` });
  return out;
}

/** The source facts outside the digest: the commit, branch and whether the tree differs, when it is a Git checkout. */
export function snapshotMeta(root: string): SnapshotMeta {
  const commit = resolveCommit(root, "HEAD");
  return {
    generator: { cli: CLI_VERSION, contract: HUB_CONTRACT },
    source: { commit: commit === null || commit === "unborn" ? null : commit, branch: commit === null ? null : currentBranch(root), dirty: commit === null ? null : isDirty(root) },
  };
}

/** The entries another project could address, each once by key; the internal key of each (for the bridges' `reaches`). */
function entriesOf(mapping: Mapping): { entries: SnapshotEntry[]; keyOf: Map<string, string> } {
  const entries: SnapshotEntry[] = [];
  const keyOf = new Map<string, string>();
  const seen = new Set<string>();
  for (const entry of entryPoints(mapping).entries) {
    // Middleware that wraps every request is no address.
    if (entry.http?.wraps === "every") continue;
    const method = entry.http?.method ?? null;
    const address = entry.http?.path ?? entry.name ?? null;
    if (!address) continue;
    const key = `${entry.source}:${entry.kind}:${method ? `${method} ` : ""}${address}`;
    keyOf.set(entryKey(entry), key);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ key, source: entry.source, kind: entry.kind, method, address });
  }
  return { entries, keyOf };
}

/** Every bridge without a fault, with its links as written and, for a link resolved in this setup, the entries it reaches. */
function bridgesOfSnapshot(mapping: Mapping, keyOf: ReadonlyMap<string, string>): SnapshotBridge[] {
  const declared = bridgesOf(mapping);
  if (!declared.found) return [];
  const links = declared.bridges.some((bridge) => !bridge.faulty) ? bridgeLinks(mapping) : null;
  return declared.bridges.filter((bridge) => !bridge.faulty && bridge.reach !== null).map((bridge) => ({
    name: bridge.name,
    protocol: bridge.protocol,
    from: bridge.from,
    to: bridge.to,
    reach: bridge.reach!,
    about: bridge.reach === "setup" ? null : declared.sides.find((side) => side.name === bridge.to)?.about ?? null,
    links: bridge.links.map((link) => {
      const match = links?.links.find((one) => one.bridge === bridge.name && one.line === link.line);
      const reaches = [...new Set((match?.sites ?? []).filter((site) => site.state === "resolved").flatMap((site) => site.entries.map((key) => keyOf.get(key)).filter((key): key is string => !!key)))].sort();
      return { from: link.from, to: link.to, toName: link.toName, reaches };
    }),
  }));
}

/** The snapshot of a mapping and its review; deterministic: the same mapping and record give the same digest anywhere. */
export function buildSnapshot(mapping: Mapping, review: ReviewFacts, options: SnapshotOptions, meta: SnapshotMeta): Snapshot {
  const rules = new Map(review.rules.map((rule) => [rule.slug, rule]));
  const whatIf = whatIfMaker(mapping, review);
  const ordered = storyboardIntents(mapping, review);
  const served = new Set(ordered.filter((one) => one.parts.length).map((one) => one.slug));
  return assembleSnapshot(mapping, review, options, meta, ordered, rules, whatIf, served);
}

function assembleSnapshot(mapping: Mapping, review: ReviewFacts, options: SnapshotOptions, meta: SnapshotMeta,
  ordered: { slug: string; node: ViewNode; parts: string[] }[], rules: Map<string, ReviewFacts["rules"][number]>,
  whatIf: (slug: string) => { node: string; reason: string }[], served: ReadonlySet<string>): Snapshot {
  const digests = agreementDigestsOf(mapping);
  const pinned = new Set<string>();
  const intents: SnapshotIntent[] = ordered.map(({ slug, node, parts }) => {
    const intent = mapping.intents.intents.find((one) => one.slug === slug)!;
    const rule = rules.get(slug);
    const waiting = review.waiting.get(slug);
    const notes = node.notes.map((note) => { pinned.add(note.place); return noteOf(viewNote(note), options, mapping.glossary); }).filter((note): note is SnapshotNote => note !== null);
    const filing = node.filing;
    const cases = (rule?.cases ?? []).filter((one) => one.text !== null).map((one) => ({
      name: one.name, words: one.text!, tested: one.tests.length > 0, agreed: !waiting || (waiting.rule !== "new" && !waiting.cases.includes(one.name)),
    }));
    const reopens = options.reopensFor === "served" && !served.has(slug) ? [] : reopensOf(slug, whatIf(slug));
    const tests = (rule?.cases ?? []).reduce((sum, one) => sum + one.tests.length, 0);
    const places = options.places ? { places: { pal: `${intent.file}:${intent.intent.pos.line}`, code: (rule?.places ?? []).map((one) => `${one.path}:${one.line}`) } } : {};
    return {
      slug,
      words: node.words ?? intent.intent.text,
      storyLevel: node.storyLevel ?? "decision",
      inStory: node.inStory ?? false,
      stories: [...(node.stories ?? [])],
      standing: waiting && waiting.rule !== null ? "proposed" : (rule?.standing ?? "agreed"),
      agreement: { digest: digests.get(slug) ?? "", waiting: !!waiting },
      states: [...node.states],
      rollup: node.rollup ? { ...node.rollup, ...(node.rollup.shared ? { shared: { decisions: node.rollup.shared.decisions, stories: [...node.rollup.shared.stories] } } : {}) } : null,
      serves: [...new Set(intent.reasons)].filter((one) => one !== slug),
      parts,
      categories: [...(filing?.categories ?? [])],
      through: (filing?.through ?? []).map(({ category, via }) => ({ category, via })),
      domains: (filing?.domains ?? []).map(({ domain, how }) => ({ domain, how })),
      entities: (filing?.entities ?? []).map(({ name, how }) => ({ name, how })),
      cases,
      open: { human: rule?.open.human ?? 0, agent: (rule?.open.agent ?? 0) + (rule?.open.implement ?? 0) },
      enforced: { markers: rule?.places.length ?? 0, tests },
      notes,
      reopens,
      ...places,
    };
  });

  // Notes pinned to no intent: every note whose place no intent's node shows (in code, or in a PAL file outside a block).
  // A node's place is a repository path; a found note's is `@alias/...` for code in a source: compared as repository paths.
  const loose = searchNotes(mapping, [], undefined, () => true)
    .filter((note) => !pinned.has(`${repoFile(mapping, note.file)}:${note.line}`))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
    .map((note) => noteOf({ tags: note.tags, categories: note.categories ?? (note.category ? [note.category] : []), entities: note.entities ?? [], words: note.text, place: `${note.file}:${note.line}`,
      ...(note.on !== undefined ? { written: "pal" as const } : {}) }, options, mapping.glossary))
    .filter((note): note is SnapshotNote => note !== null);

  const glossary = mapping.glossary;
  const { entries, keyOf } = entriesOf(mapping);
  const body = {
    schema: SNAPSHOT_SCHEMA,
    project: { name: mapping.workspace.config?.name ?? "", agreement: options.agreement },
    health: { errors: mapping.diagnostics.filter((one) => one.code.startsWith("E")).length, warnings: mapping.diagnostics.filter((one) => one.code.startsWith("W")).length },
    glossary: {
      domains: [...glossary.domains.values()].map((one) => ({ name: one.name, title: one.shown, description: one.description, categories: [...one.categories] })),
      categories: [...glossary.categories.values()].map((one) => ({ name: one.name, title: one.shown, description: one.description, builtin: one.builtin })),
      entities: [...glossary.entities.values()].map((one) => ({ name: one.name, description: one.description, inCode: one.symbols.length > 0,
        ...(options.places ? { places: one.symbols.map((symbol) => `${symbol.file}:${symbol.line}`) } : {}) })),
    },
    intents,
    notes: loose,
    bridges: bridgesOfSnapshot(mapping, keyOf),
    entries,
  } as const;
  return { schema: body.schema, project: body.project, digest: snapshotDigest(body), health: body.health, glossary: body.glossary,
    intents: body.intents, notes: body.notes, bridges: body.bridges, entries: body.entries, meta };
}

const cached = new WeakMap<Mapping, Map<string, string>>();

/** Each intent's agreement fingerprint, as the record computes it (`decisionEntries`), by slug (its first written place). */
function agreementDigestsOf(mapping: Mapping): Map<string, string> {
  let known = cached.get(mapping);
  if (known) return known;
  known = new Map();
  for (const entry of decisionEntries(mapping)) {
    const slug = (JSON.parse(entry.key) as unknown[])[3];
    if (typeof slug === "string" && !known.has(slug)) known.set(slug, entry.digest);
  }
  cached.set(mapping, known);
  return known;
}

/** The snapshot's size in bytes, as JSON. */
export function snapshotBytes(snapshot: Snapshot): number {
  return Buffer.byteLength(JSON.stringify(snapshot), "utf8");
}

/** Why a snapshot is too large, with the counts that made it so; `null` within the cap. */
export function tooLarge(snapshot: Snapshot): string | null {
  const bytes = snapshotBytes(snapshot);
  if (bytes <= SNAPSHOT_CAP) return null;
  const notes = notesOf(snapshot).length;
  return `The snapshot is ${(bytes / 1024 / 1024).toFixed(1)} MB, over the 5 MB a hub takes: ${snapshot.intents.length} intents, ${notes} notes, ${snapshot.entries.length} entries, ${snapshot.bridges.length} bridges. Send fewer note words (notes = "alarm" or "none" in pal-hub.toml).`;
}
