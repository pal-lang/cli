/**
 * `pal-cli hub status | push`: the one-shot hub commands. `status` reads the settings, trust and `.pal/hub/` and
 * contacts nothing (with `--check`, it asks the hub who it is); `push` builds the snapshot and syncs it once (a delta
 * when the hub holds what was last synced, else the whole). `hub connect` (connect.ts) keeps the link open. Core holds
 * no network code: every contact goes through the hub plugin's link.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deltaOf, type HubLink, isHubError, itemDigests, itemsOf, notesOf, type Snapshot, type SyncResult } from "@pal-lang/sdk/hub";
import type { Mapping } from "../engine/mapping.js";
import { type CommandOptions, loadMapping } from "../cli/load.js";
import { type CommandResult, diagnosticLine, isBlocking } from "../cli/output.js";
import { reviewFacts } from "../cli/view.js";
import { type HubContext, hubContext, sendsWords } from "./session.js";
import { HUB_FILE, HUB_LOCAL_FILE, HUB_TOKEN_ENV, NO_TOKEN } from "./settings.js";
import { buildSnapshot, CLI_VERSION, snapshotBytes, snapshotMeta, tooLarge } from "./snapshot.js";
import { HubState, type Synced } from "./state.js";
import { taskCounts } from "./tasks.js";
import { errorOf, hubLog, hubLogFacts, logOf, runTrigger, type TracedLink, type Trigger, tracedLink } from "./trace.js";
import { localTime } from "./status-line.js";

export interface HubOptions extends CommandOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

const DOCS = "  More (what a hub is and how a project reaches one): pal-cli docs workflow/hub";

export function result(command: string, fields: Record<string, unknown>, text: string, exitCode: 0 | 1 = 0, stderr: string[] = []): CommandResult {
  return { command, base: null, fields, errors: [], warnings: [], text, stderr, exitCode };
}

/** A hub command that cannot go on: each line an `error:`, then the step that fixes it; exit 1. */
export function failed(command: string, lines: readonly string[], next: string | null = DOCS, fields: Record<string, unknown> = {}): CommandResult {
  return result(command, { problems: [...lines], ...fields }, "", 1, [...lines.map((line) => `error: ${line}`), ...(next ? [next] : [])]);
}

/** The context's stop, as a result: no settings (exit 0, one sentence), faults or a problem (exit 1); `null` when ready. */
export function contextStop(command: string, context: HubContext): CommandResult | null {
  if (context.kind === "missing") {
    return result(command, { hub: null }, `This project names no hub: ${context.file === HUB_FILE ? HUB_FILE : context.file} is missing.\n\nNext step\n${DOCS}\n`);
  }
  if (context.kind === "faults") {
    return failed(command, context.faults.map((one) => `${one.file}${one.line ? `:${one.line}` : ""}: ${one.text}`), DOCS, { faults: context.faults });
  }
  if (context.kind === "problem") return failed(command, [context.problem]);
  return null;
}

/** The first line of every hub command's text: which plugin, which address, which project, and its trust. */
export function hubLine(context: Extract<HubContext, { kind: "ready" }>): string {
  const trust = "address" in context.trust ? "trusted" : context.trust.state === "changed" ? "trusted for another address" : "not trusted";
  return `hub: ${context.hub.id} at ${context.target.address}, project ${context.config.project}, ${trust}`;
}

/** The digest of an intent's words, kept in `synced.json` to tell what changed since. */
const wordsDigest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);

export function wordsOf(snapshot: Snapshot): Record<string, string> {
  return Object.fromEntries(snapshot.intents.map((one) => [one.slug, wordsDigest(one.words)]));
}

/** Each intent's words now, from the mapping alone (no review): what `status` compares with the last sync. */
export function mappingWords(mapping: Mapping): Record<string, string> {
  const out: Record<string, string> = {};
  for (const intent of mapping.intents.intents) if (!(intent.slug in out)) out[intent.slug] = wordsDigest(intent.intent.text);
  return out;
}

export interface Changes { added: string[]; removed: string[]; reworded: string[] }

export function changesOf(before: Readonly<Record<string, string>> | null, now: Readonly<Record<string, string>>): Changes {
  const old = before ?? {};
  return {
    added: Object.keys(now).filter((slug) => !(slug in old)).sort(),
    removed: Object.keys(old).filter((slug) => !(slug in now)).sort(),
    reworded: Object.keys(now).filter((slug) => slug in old && old[slug] !== now[slug]).sort(),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The changes in words: `2 decisions reworded, 1 added`; `null` when nothing changed. */
export function changeWords(changes: Changes): string | null {
  const parts = ([[changes.reworded.length, "reworded"], [changes.added.length, "added"], [changes.removed.length, "removed"]] as const).filter(([n]) => n > 0);
  return parts.length ? parts.map(([n, word], at) => (at === 0 ? `${plural(n, "intent")} ${word}` : `${n} ${word}`)).join(", ") : null;
}

/**
 * What a sync sends after `previous`, computed as `syncSnapshot` sends it (`deltaOf` against the items last confirmed):
 * `whole` when nothing usable was synced from here, else the items the delta upserts or deletes, grouped for words.
 * The dry run and the push both read this, so they count the same items.
 */
export interface Pending {
  whole: boolean;
  /** Items sent (upserted or deleted); with `whole`, every item of the snapshot. */
  items: number;
  intents: { added: string[]; removed: string[]; changed: string[]; reworded: string[] };
  /** The other items sent, by kind (`head`, `order`, `note`, `domain`, `category`, `entity`, `bridge`, `entry`). */
  others: Record<string, number>;
}

export function pendingOf(previous: Synced | null, snapshot: Snapshot): Pending {
  const usable = previous !== null && Object.keys(previous.items).length > 0;
  const all = itemsOf(snapshot);
  const keys = usable ? (() => {
    const delta = deltaOf({ digest: previous!.digest, items: previous!.items }, snapshot);
    return [...delta.upserts.map((one) => one.key), ...delta.deletes];
  })() : all.map((one) => one.key);
  const now = new Set(all.map((one) => one.key));
  const words = wordsOf(snapshot);
  const intents: Pending["intents"] = { added: [], removed: [], changed: [], reworded: [] };
  const others: Record<string, number> = {};
  for (const key of keys) {
    const kind = key.includes(":") ? key.slice(0, key.indexOf(":")) : key;
    if (kind !== "intent") {
      others[kind] = (others[kind] ?? 0) + 1;
      continue;
    }
    const slug = key.slice("intent:".length);
    if (!usable || !(key in previous!.items)) intents.added.push(slug);
    else if (!now.has(key)) intents.removed.push(slug);
    else {
      intents.changed.push(slug);
      if (previous!.words[slug] !== words[slug]) intents.reworded.push(slug);
    }
  }
  for (const list of Object.values(intents)) list.sort();
  return { whole: !usable, items: keys.length, intents, others };
}

const OTHER_WORDS: Record<string, [string, string]> = {
  head: ["the project summary", "the project summary"], order: ["the list order", "the list order"],
  note: ["note", "notes"], domain: ["domain", "domains"], category: ["category", "categories"], entity: ["entity", "entities"],
  bridge: ["bridge", "bridges"], entry: ["entry", "entries"],
};

/** `6 items: 1 intent added, 3 intents changed, the project summary, the list order`; `null` when nothing is sent. */
export function pendingWords(pending: Pending): string | null {
  if (pending.items === 0) return null;
  const { added, removed, changed } = pending.intents;
  const parts = [
    ...(added.length ? [`${plural(added.length, "intent")} added`] : []),
    ...(changed.length ? [`${plural(changed.length, "intent")} changed`] : []),
    ...(removed.length ? [`${plural(removed.length, "intent")} removed`] : []),
    ...Object.entries(pending.others).map(([kind, n]) => {
      const [one, many] = OTHER_WORDS[kind] ?? [kind, `${kind}s`];
      return one === many ? one : plural(n, one, many);
    }),
  ];
  return `${plural(pending.items, "item")}: ${parts.join(", ")}`;
}

/** The mapping and the snapshot of it, or the blocking error that stops a sync. */
export async function snapshotOf(options: HubOptions, context: Extract<HubContext, { kind: "ready" }>, loaded?: Mapping): Promise<{ snapshot: Snapshot; mapping: Mapping; ms: number } | { blocked: string } | { problem: string }> {
  const started = performance.now();
  const map = loaded ? { mapping: loaded } : await loadMapping(options);
  if ("errors" in map) return { blocked: map.errors.length ? diagnosticLine(map.errors[0]!) : "pal.toml cannot be read" };
  const blocking = map.mapping.diagnostics.filter((one) => isBlocking(one.code));
  if (blocking.length) {
    const first = blocking[0]!;
    return { blocked: `${first.code} at ${first.file ?? "the workspace"}${first.file ? `:${first.line}` : ""}` };
  }
  const review = await reviewFacts(options, map.mapping, []);
  if ("problem" in review) return { problem: review.problem };
  const snapshot = buildSnapshot(map.mapping, review, { places: context.config.places, notes: context.config.notes, agreement: context.config.agreement }, snapshotMeta(options.root));
  return { snapshot, mapping: map.mapping, ms: performance.now() - started };
}

/**
 * The hub's link, made from the settings: contacts nothing until a method is called. Every call is recorded in the hub
 * log and carries the ids of `trigger` (the run's own by default).
 */
export function linkOf(context: Extract<HubContext, { kind: "ready" }>, state: HubState, now: () => Date, trigger: Trigger = runTrigger()): TracedLink {
  const link = context.hub.spec.link(context.settings, { cliVersion: CLI_VERSION, clientId: state.clientId(), now });
  return tracedLink(link, hubLog(state.root, context), trigger);
}

/** What stops a contact before it is made: trust of the address, then the token. */
export function contactStop(command: string, context: Extract<HubContext, { kind: "ready" }>): CommandResult | null {
  if ("problem" in context.trust) return failed(command, [context.trust.problem], `  Next (shows the address and what is sent): pal-cli plugin trust hub ${context.hub.id}`);
  if (context.config.token === null) return failed(command, [NO_TOKEN], DOCS);
  return null;
}

export interface SyncDone { result: SyncResult; changes: Changes; previous: Synced | null }

/** Why a sync ran, for the hub log: its reason, the changed files, the time waited for quiet, the snapshot's build time. */
export interface SyncWhy { why: "files changed" | "start" | "hub asked" | "hub lost it" | "done" | "push"; files?: readonly string[]; waitedMs?: number | null; buildMs?: number | null }

/** The hub log's `sync` record for one sync as core saw it, or for one that did not reach the hub. */
export function logSync(link: HubLink, about: SyncWhy, snapshot: Snapshot | null, fields: Record<string, unknown>): void {
  const traced = logOf(link);
  if (!traced) return;
  traced.log.write("sync", traced.trigger, {
    why: about.why, files: about.files ?? [], waited_ms: about.waitedMs ?? null,
    snapshot: snapshot ? { digest: snapshot.digest, intents: snapshot.intents.length, build_ms: about.buildMs === undefined || about.buildMs === null ? null : Math.round(about.buildMs) } : null,
    ...fields,
  });
}

/**
 * One sync: the delta against the items last confirmed when the hub holds that digest (`hubDigest`, from `check`; when not
 * known, the file is trusted and the plugin falls back to the whole on a mismatch), else the whole; on success the
 * confirmed items are written to `synced.json`. Through a traced link it writes the hub log's `sync` record (`about`).
 */
export async function syncSnapshot(link: HubLink, state: HubState, snapshot: Snapshot, now: Date, hubDigest?: string | null, about: SyncWhy = { why: "push" }): Promise<SyncDone> {
  const previous = state.synced();
  const usable = previous && Object.keys(previous.items).length && (hubDigest === undefined || hubDigest === previous.digest);
  const delta = usable ? deltaOf({ digest: previous!.digest, items: previous!.items }, snapshot) : null;
  let result: SyncResult;
  try {
    result = await link.sync({ snapshot, delta });
  } catch (error) {
    logSync(link, about, snapshot, { result: "failed", version: null, sent: null, changes: null, blocked: null, error: errorOf(error).kind });
    throw error;
  }
  const words = wordsOf(snapshot);
  state.setSynced({ version: result.version, digest: result.digest, at: now.toISOString(), commit: snapshot.meta.source.commit,
    items: itemDigests(itemsOf(snapshot)), words, count: snapshot.intents.length });
  state.refreshSummary(now, { lastContact: now.toISOString() });
  const changes = changesOf(previous?.words ?? null, words);
  logSync(link, about, snapshot, { result: result.unchanged ? "in step" : "synced", version: result.version, sent: result.sent, changes, blocked: null });
  return { result, changes, previous };
}

/** The line said when the hub no longer holds the version last synced from here (hub connect, hub push). */
export function lostLine(synced: { version: number }, held: { version: number } | null): string {
  return `the hub no longer holds version ${synced.version} (${held ? `it holds version ${held.version}` : "it holds no snapshot"}): sending the whole snapshot again`;
}

/** A thrown link error as lines: what happened, then its fix. */
export function errorLines(error: unknown): { lines: string[]; next: string | null } {
  if (isHubError(error)) return { lines: [`${error.message}`], next: `  Next: ${error.fix}` };
  return { lines: [`the hub plugin failed: ${error instanceof Error ? error.message : String(error)}`], next: null };
}


// ---------------------------------------------------------------------------------------------------------------------

/** `pal-cli hub status [--check]`. */
export async function hubStatus(options: HubOptions & { check?: boolean }): Promise<CommandResult> {
  const command = "hub status";
  const context = await hubContext(options);
  const stop = contextStop(command, context);
  if (stop || context.kind !== "ready") return stop!;
  const state = new HubState(options.root);
  const lock = state.lockInfo("connect.lock");
  const summary = state.summary();
  const synced = state.synced();
  // Where the token was read from, never the token: the environment wins over the local file (pal-cli docs workflow/hub).
  const tokenFrom = context.config.tokenFrom;
  const lines = [hubLine(context), "", "TOKEN",
    `  ${tokenFrom === HUB_TOKEN_ENV ? `read from the environment variable ${HUB_TOKEN_ENV}` : tokenFrom === HUB_LOCAL_FILE ? `read from ${HUB_LOCAL_FILE} (not committed)` : `none: neither ${HUB_TOKEN_ENV} nor ${HUB_LOCAL_FILE} holds one`}`];
  const running = lock !== null && (await import("./state.js")).alive(lock.pid);
  // The hub log knows more than the summary: an answer from the hub in a run that then failed, and the failed syncs.
  const logged = hubLogFacts(options.root);
  const lastContact = [summary?.lastContact ?? null, logged.lastAnswer].filter((one): one is string => one !== null).sort().at(-1) ?? null;
  lines.push("CONNECTION");
  // Local time, to the second (a failed sync and the last sync before it are told apart), the date only when not today.
  const nowAt = (options.now ?? (() => new Date()))();
  const timeOf = (iso: string) => localTime(iso, nowAt, true);
  if (running) lines.push(`  pal-cli hub connect runs (pid ${lock!.pid}, since ${timeOf(lock!.startedAt)})${lastContact ? `; last contact ${timeOf(lastContact)}` : ""}`);
  else lines.push(`  not running: nothing is synced until pal-cli hub connect or pal-cli hub push runs${lastContact ? `; last contact ${timeOf(lastContact)}` : ""}`);
  lines.push("LAST SYNC");
  let changes: Changes | null = null;
  let pending: Pending | null = null;
  const failedSyncs = logged.failed.filter((one) => !synced || one.at > synced.at);
  if (!synced) lines.push("  none yet");
  else {
    lines.push(`  version ${synced.version}, ${plural(synced.count, "intent")}, at ${timeOf(synced.at)}${synced.commit ? ` from commit ${synced.commit.slice(0, 7)}` : ""}`);
    // What the next sync sends, counted by the code the dry run and the push use.
    const built = await snapshotOf(options, context);
    if ("snapshot" in built) {
      changes = changesOf(synced.words, wordsOf(built.snapshot));
      pending = pendingOf(synced, built.snapshot);
      const said = pending.whole ? `the whole snapshot to send (${plural(pending.items, "item")})` : pendingWords(pending)?.replace(/^(\d+ items?): /, "$1 to send: ");
      lines.push(said ? `  the map has changed since: ${said}; ${running ? "connect sends them within 10 s" : "pal-cli hub push sends them"}` : "  the map has not changed since");
    } else if ("blocked" in built) lines.push(`  the map has a blocking error, ${built.blocked}: nothing is sent until it is fixed`);
  }
  if (failedSyncs.length) {
    const last = failedSyncs[0]!;
    lines.push(`  ${failedSyncs.length === 1 ? "1 sync failed since" : `${failedSyncs.length} syncs failed since`}; the last at ${timeOf(last.at)}${last.command ? ` (${last.command})` : ""}:`);
    lines.push(`    ${last.message ?? "no message was kept"}`);
  }
  const outbox = state.outbox();
  const failedEvents = state.failed();
  const tasks = await import("./task-commands.js");
  lines.push(...tasks.tasksBlock(state, (options.now ?? (() => new Date()))()));
  lines.push("OUTBOX");
  const named = tasks.outboxLines(state);
  lines.push(...(named.length ? named : ["  empty"]));
  if (failedEvents.length) lines.push("  refused answers are kept in .pal/hub/failed/; the task shows each: pal-cli hub tasks");
  const fields: Record<string, unknown> = {
    hub: { plugin: context.hub.id, address: context.target.address, project: context.config.project, trusted: "address" in context.trust, token: context.config.token !== null, tokenFrom },
    connect: running ? { pid: lock!.pid, since: lock!.startedAt } : null,
    lastContact,
    failedSyncs: failedSyncs.length ? failedSyncs : undefined,
    synced: synced ? { version: synced.version, digest: synced.digest, at: synced.at, commit: synced.commit, decisions: synced.count } : null,
    changed: changes, pending, outbox: outbox.length, failed: failedEvents.length, tasks: taskCounts(state),
  };
  if (options.check) {
    const stopped = contactStop(command, context);
    if (stopped) return stopped;
    try {
      const info = await linkOf(context, state, options.now ?? (() => new Date())).check();
      state.refreshSummary((options.now ?? (() => new Date()))(), { lastContact: (options.now ?? (() => new Date()))().toISOString() });
      lines.push("THE HUB SAYS");
      lines.push(`  project ${info.project.name}${info.project.title ? ` (“${info.project.title}”)` : ""}`);
      lines.push(info.snapshot ? `  latest version ${info.snapshot.version}, digest ${info.snapshot.digest.slice(0, 12)}, ${synced ? (info.snapshot.digest === synced.digest ? "the same as the last sync" : "not the last sync's: the next sync sends the whole") : "no sync from here yet"}` : "  it holds no snapshot of this project yet");
      lines.push(`  speaks versions ${info.capabilities.versions.join(", ")}; features ${info.capabilities.features.join(", ") || "none"}`);
      fields["hubSays"] = info;
    } catch (error) {
      const { lines: said, next } = errorLines(error);
      return failed(command, said, next, fields);
    }
  }
  const next = !("address" in context.trust) ? `  Next (shows the address and what is sent): pal-cli plugin trust hub ${context.hub.id}`
    : context.config.token === null ? `  Next: put the token in .pal/hub.toml or ${"PAL_HUB_TOKEN"}, then pal-cli hub push --dry-run`
      : "  Next (what would be sent, contacting nothing): pal-cli hub push --dry-run";
  return result(command, fields, `${[...lines, "", "Next step", next].join("\n")}\n`);
}

/** `pal-cli hub push [--dry-run] [--out <file>]`. */
export async function hubPush(options: HubOptions & { dryRun?: boolean; out?: string }): Promise<CommandResult> {
  const command = "hub push";
  const now = options.now ?? (() => new Date());
  const context = await hubContext(options);
  const stop = contextStop(command, context);
  if (stop || context.kind !== "ready") return stop!;
  const state = new HubState(options.root);
  const local = options.dryRun || options.out !== undefined;
  // A contact needs the approved address and a token; neither is needed to look at what would be sent.
  if (!local) {
    const stopped = contactStop(command, context);
    if (stopped) return stopped;
  }
  const built = await snapshotOf(options, context);
  if ("blocked" in built) return failed(command, [`the map has a blocking error, ${built.blocked}: nothing is sent until it is fixed.`], "  Next (the errors and where): pal-cli status");
  if ("problem" in built) return failed(command, [built.problem]);
  const snapshot = built.snapshot;
  const large = tooLarge(snapshot);
  if (large) return failed(command, [large]);
  const bytes = snapshotBytes(snapshot);
  const synced = state.synced();
  const changes = changesOf(synced?.words ?? null, wordsOf(snapshot));
  const counts = countsOf(snapshot);
  if (options.out !== undefined) {
    const path = resolve(options.cwd, options.out);
    try {
      writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`);
    } catch (error) {
      return failed(command, [`--out: cannot write ${options.out}: ${(error as NodeJS.ErrnoException).code ?? String(error)}.`], null);
    }
    return result(command, { out: options.out, digest: snapshot.digest, bytes, counts }, `Wrote ${options.out}: the snapshot of ${plural(snapshot.intents.length, "intent")}, ${kb(bytes)}, digest ${snapshot.digest.slice(0, 12)}. Nothing was sent.\n`);
  }
  // Intents and no story: the dry run and the push say so and point to the storyboard; they never refuse.
  const noStory = snapshot.intents.length > 0 && counts.levels.story === 0;
  if (options.dryRun) {
    const pending = pendingOf(synced, snapshot);
    const said = pendingWords(pending);
    const changedList = pending.intents.changed.map((slug) => (pending.intents.reworded.includes(slug) ? `${slug} (reworded)` : slug));
    const lines = [hubLine(context), "", "WHAT IS SENT", ...sendsWords(context.config).map((line) => `  ${line}`), "THIS SNAPSHOT",
      `  ${plural(snapshot.intents.length, "intent")}: ${plural(counts.levels.story, "story", "stories")}, ${plural(counts.levels.feature, "feature")}, ${plural(counts.levels.decision, "decision")}`,
      ...(noStory ? ["  no story is written yet (a story is an intent in pal/_map.pal that others serve)"] : []),
      ...(Object.keys(counts.domains).length ? [`  by domain (an intent can be in several): ${Object.entries(counts.domains).map(([name, n]) => `${name} ${n}`).join(", ")}`] : []),
      ...(Object.keys(counts.states).length ? [`  by state (an intent can be in several): ${Object.entries(counts.states).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([name, n]) => `${name} ${n}`).join(", ")}`] : []),
      ...(counts.notes ? [`  ${notesLine(counts.notes)}`] : []),
      `  ${plural(snapshot.bridges.length, "bridge")}, ${plural(snapshot.entries.length, "entry", "entries")}; ${kb(bytes)}; digest ${snapshot.digest.slice(0, 12)}; built in ${Math.round(built.ms)} ms`,
      synced ? `SINCE THE LAST SYNC (version ${synced.version})` : "SINCE THE LAST SYNC",
      !synced ? "  nothing was synced from here yet: the whole is sent"
        : pending.whole ? `  the whole is sent (${plural(pending.items, "item")})` : `  ${said ? `the push sends ${said}` : "nothing to send"}`,
      ...(pending.whole ? [] : [
        ...(pending.intents.added.length ? [`  added: ${pending.intents.added.join(", ")}`] : []),
        ...(changedList.length ? [`  changed: ${changedList.join(", ")}`] : []),
        ...(pending.intents.removed.length ? [`  removed: ${pending.intents.removed.join(", ")}`] : []),
      ]),
      "", "Nothing was sent.", "", "Next step",
      ...(noStory ? [`  How (name this project's stories${synced ? "" : " before the first push"}): pal-cli docs workflow/storyboard`] : []),
      "address" in context.trust ? "  Run (sends it): pal-cli hub push" : `  Next (shows the address and what is sent): pal-cli plugin trust hub ${context.hub.id}`];
    return result(command, { dryRun: { digest: snapshot.digest, bytes, ms: Math.round(built.ms), counts, changes, pending } }, `${lines.join("\n")}\n`);
  }
  // A sync of connect may be under way: wait for it (at most 30 s), then sync.
  const lock = await waitForLock(state, now, 30_000);
  if (!lock) return failed(command, ["a sync is running; try again."], null);
  try {
    const link = linkOf(context, state, now);
    let hubDigest: string | null | undefined;
    let held: { version: number; digest: string } | null = null;
    try {
      held = (await link.check()).snapshot;
      hubDigest = held?.digest ?? null;
    } catch (error) {
      logSync(link, { why: "push", buildMs: built.ms }, snapshot, { result: "failed", version: null, sent: null, changes: null, blocked: null, error: errorOf(error).kind });
      const { lines, next } = errorLines(error);
      return failed(command, lines, next);
    }
    let done: SyncDone;
    try {
      done = await syncSnapshot(link, state, snapshot, now(), hubDigest, { why: "push", buildMs: built.ms });
    } catch (error) {
      const { lines, next } = errorLines(error);
      return failed(command, lines, next);
    }
    const { result: synced2, previous } = done;
    // The hub lost what was synced from here (or holds another version): said first, in hub connect's words.
    const lost = synced && hubDigest !== synced.digest ? `${lostLine(synced, held)}\n` : "";
    const sent = synced2.sent === "delta" ? pendingWords(pendingOf(previous, snapshot)) : null;
    const text = synced2.unchanged || synced2.sent === "nothing"
      ? `Nothing changed since version ${synced2.version}.`
      : sent ? `Pushed version ${synced2.version}: ${plural(snapshot.intents.length, "intent")}; sent ${sent} (delta).`
        : `Pushed version ${synced2.version}: ${plural(snapshot.intents.length, "intent")} (whole).`;
    return result(command, { push: { version: synced2.version, unchanged: synced2.unchanged, sent: synced2.sent, digest: synced2.digest, counts, url: synced2.url } },
      `${lost}${text}${noStory ? "\nNo story is written yet. How: pal-cli docs workflow/storyboard" : ""}${synced2.url ? `\nSee: ${synced2.url}` : ""}\n`);
  } finally {
    state.releaseLock("sync.lock");
  }
}

/** Takes `sync.lock`, waiting up to `ms` for another process's sync to finish. */
export async function waitForLock(state: HubState, now: () => Date, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    const taken = state.takeLock("sync.lock", {}, now());
    if (taken.taken) return true;
    if (taken.elsewhere || Date.now() >= until) return false;
    await new Promise((done) => setTimeout(done, 200));
  }
}

export interface Counts {
  levels: Record<"story" | "feature" | "decision", number>; domains: Record<string, number>; states: Record<string, number>;
  /** The notes sent, by the level of the intent each is pinned to (`none`: pinned to none); only when one is sent. */
  notes?: Record<"story" | "feature" | "decision" | "none", number>;
}

export function countsOf(snapshot: Snapshot): Counts {
  const levels = { story: 0, feature: 0, decision: 0 };
  const domains: Record<string, number> = {};
  const states: Record<string, number> = {};
  for (const intent of snapshot.intents) {
    levels[intent.storyLevel]++;
    for (const { domain } of intent.domains) domains[domain] = (domains[domain] ?? 0) + 1;
    for (const one of intent.states) states[one] = (states[one] ?? 0) + 1;
  }
  const placed = notesOf(snapshot);
  if (!placed.length) return { levels, domains, states };
  const notes = { story: 0, feature: 0, decision: 0, none: 0 };
  for (const { on } of placed) notes[on?.level ?? "none"]++;
  return { levels, domains, states, notes };
}

/** `4 notes: 1 on a story, 1 on a feature, 1 on a decision, 1 on no intent`, naming only the counts that are not zero. */
function notesLine(notes: NonNullable<Counts["notes"]>): string {
  const all = notes.story + notes.feature + notes.decision + notes.none;
  const parts = ([["story", "on a story"], ["feature", "on a feature"], ["decision", "on a decision"], ["none", "on no intent"]] as const)
    .filter(([level]) => notes[level] > 0).map(([level, words]) => `${notes[level]} ${words}`);
  return `${plural(all, "note")}: ${parts.join(", ")}`;
}

const kb = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`);
