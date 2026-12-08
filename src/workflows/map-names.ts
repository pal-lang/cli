/**
 * The maps' older name, `__init__.pal`, renamed to `_map.pal` (`pal-cli init`): every map under the older name, and
 * every place PAL itself wrote its path. The record line files name a map in the keys of its rules (and of what was
 * said about them); a few of the record's notes hold a hash of such a key (a wording referred to the human, a change
 * resolved as preserved), and the local review state (`.pal/agreement-preparations`, `.pal/review-views`) holds keys
 * and hashes of them too. Each is carried across, so the rename opens no review item. Caches need nothing: their
 * digests include the PAL files' paths, so they are made again.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, posix } from "node:path";
import { PROJECT_RECORD_FILE } from "../config/config.js";
import { RepoFiles } from "../config/files.js";
import { MAP_FILE, OLD_MAP_FILE, PAL_ROOT } from "../engine/workspace.js";
import { writeLocalState, writeLocalText } from "../engine/local-state.js";
import { agreementSnapshot, type DecisionChange, type PreparedAgreement } from "./agreement.js";
import { type ChangeGroup, mappedChanges } from "./change-groups.js";
import { agreementEntry, readProjectRecord } from "./project-record.js";
import { decodeLine, encodeLine, folderContext, recordFiles, recordLayout, type LineEntry } from "./record-lines.js";
import { saveReviewView } from "./review-view.js";

export interface MapRename { from: string; to: string }

/** What a rename touched, by file: renamed maps, rewritten record files and local review state. */
export interface MapMigration {
  renamed: MapRename[];
  rewritten: { path: string; lines: number }[];
}

/** A path PAL wrote that names a map by its older name: `pal/backend/__init__.pal`, `@backend/__init__.pal::f`. */
const OLD = new RegExp(`(?<=/)${OLD_MAP_FILE.replace(/[.]/g, "\\.")}(?![\\w.-])`, "g");
/** The same text with every map path under its new name. */
export const renamedText = (text: string): string => text.replace(OLD, MAP_FILE);
const names = (text: string): boolean => { OLD.lastIndex = 0; return OLD.test(text); };

/**
 * The maps under the older name, each with its new path; and the folders that hold both names, which stop the rename
 * (the error names both files).
 */
export function oldMaps(root: string): { renames: MapRename[]; both: [string, string][] } {
  const paths = new RepoFiles(root).walk(PAL_ROOT, ".pal");
  const present = new Set(paths);
  const old = paths.filter((path) => posix.basename(path) === OLD_MAP_FILE);
  const renames = old.map((from) => ({ from, to: `${posix.dirname(from)}/${MAP_FILE}` }));
  return { renames: renames.filter(({ to }) => !present.has(to)), both: renames.filter(({ to }) => present.has(to)).map(({ from, to }) => [to, from]) };
}

const short = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);
const DIR_LINE = /^# \.\/ = (.+)$/m;

/** A record entry with every map path under its new name; its fingerprint follows its words when they are the whole text. */
function renamedEntry(entry: LineEntry): LineEntry {
  const wording = renamedText(entry.wording);
  const digest = wording !== entry.wording && entry.digest === short(entry.wording) ? short(wording) : entry.digest;
  return { ...entry, key: renamedText(entry.key), wording, digest };
}

/**
 * Each record line file's lines that name a map under its older name, written again with the new name; the other
 * lines as they are: `entries` gives a decoded entry's new form, or `null` to keep its line.
 */
function rewriteRecordLines(root: string, entries: (section: string, entry: LineEntry) => LineEntry | null): void {
  for (const path of recordFiles(root, recordLayout(root))) {
    const text = readFileSync(join(root, path), "utf8");
    const dir = DIR_LINE.exec(text)?.[1];
    const ctx = folderContext(dir === undefined ? null : dir === "." ? "" : decodeURIComponent(dir));
    const head: string[] = [];
    const body: string[] = [];
    let lines = 0;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith("#") || /^version \d+$/.test(line)) { (body.length ? body : head).push(raw); continue; }
      const decoded = decodeLine(line, short, ctx);
      const next = decoded ? entries(decoded.section, decoded.entry) : null;
      if (!decoded || !next) { body.push(raw); continue; }
      const written = encodeLine(decoded.section, next, short, ctx);
      if (written !== line) lines++;
      body.push(written);
    }
    if (lines) writeLocalText(join(root, path), `${[...head, ...[...new Set(body)].sort()].join("\n")}\n`);
  }
}

/** A change group by where its PAL stands, under the new name: the same group before and after the rename. */
const groupKey = (group: ChangeGroup, renamed: (text: string) => string): string =>
  JSON.stringify([group.kind, renamed(group.title), group.previous.pal && renamed(group.previous.pal.path), group.previous.pal?.line, group.previous.pal?.column]);

/**
 * The ids of the workspace's review as it stands, each by what it stands for under the new name, so each id a rename
 * changes is found again: review ids by change key, selection ids by kind and keys, change groups (resolved ones too)
 * with their transitions.
 */
async function identities(root: string, renamed: (text: string) => string) {
  const { portableProjection, reviewIdentities } = await import("./portable-review.js");
  const view = await portableProjection(["."], { root, cwd: root, installedOnly: true, readOnly: true } as Parameters<typeof portableProjection>[1]);
  const { reviewId, selections: listed } = reviewIdentities(view);
  const reviewIds = new Map<string, string>();
  for (const change of [...view.agreement.changes, ...view.open]) reviewIds.set(renamed(change.key), reviewId(change));
  const selections = new Map<string, string>();
  for (const { kind, digest, keys, group } of listed()) {
    selections.set(JSON.stringify([kind, group ? [groupKey(group, renamed)] : keys.map(renamed).sort()]), `${kind}-${digest}`);
  }
  // Every change group, resolved or not (a resolved one is listed only while its receipt is known), with its transition.
  const edited = new Set(view.open.filter(({ before, after }) => before && after).map(({ key }) => key));
  const groups = new Map<string, { id: string; transition: string | null } | null>();
  for (const { group, transition } of mappedChanges(view.mapping, edited, { has: () => true } as unknown as ReadonlySet<string>).changes) {
    const key = groupKey(group, renamed);
    groups.set(key, groups.has(key) ? null : { id: group.id, transition });
  }
  return { reviewIds, selections, groups };
}

/**
 * Renames each map under the older name to `_map.pal` and rewrites what PAL wrote naming them. When notes that hold a
 * hash need carrying, the project is mapped before and after the rename; a project that cannot be mapped throws
 * before anything is renamed.
 */
export async function renameMaps(root: string, renames: readonly MapRename[]): Promise<MapMigration> {
  const layout = recordLayout(root);
  const record = readProjectRecord(root, layout);
  const preparations = localFiles(root, "agreement-preparations");
  const views = localFiles(root, "review-views");
  // Notes that hold a hash of a key: carried across only through the mapping before and after.
  const hashed = (record.record.wordingAssessments?.length ?? 0) + (record.record.changeAssessments?.length ?? 0) + preparations.length + views.length > 0;
  const before = hashed ? await identities(root, renamedText) : null;
  // Each file PAL wrote, as it was: what changed is counted against it at the end.
  const local = [...preparations, ...views].map((path) => posix.relative(root.replaceAll("\\", "/"), path.replaceAll("\\", "/")));
  const read = (path: string) => { try { return readFileSync(join(root, path), "utf8"); } catch { return null; } };
  const was = new Map([PROJECT_RECORD_FILE, ...recordFiles(root, layout), ...local].map((path) => [path, read(path)]));

  for (const { from, to } of renames) renameSync(join(root, from), join(root, to));
  // The older single-file record: its keys are text in JSON.
  if (existsSync(join(root, PROJECT_RECORD_FILE))) {
    const text = readFileSync(join(root, PROJECT_RECORD_FILE), "utf8");
    if (names(text)) {
      writeLocalText(join(root, PROJECT_RECORD_FILE), renamedText(text));
    }
  }
  rewriteRecordLines(root, (_section, entry) => names(entry.key) || names(entry.wording) ? renamedEntry(entry) : null);

  if (before) {
    const after = await identities(root, (text) => text);
    const id = (old: string | null | undefined, table: Map<string, string>, oldTable: Map<string, string>) => {
      for (const [key, value] of oldTable) if (value === old) return table.get(key) ?? null;
      return null;
    };
    // A wording referred to the human, and a code item referred: the hash of the change it was said about.
    // A change resolved as preserved: its group's id and transition.
    rewriteRecordLines(root, (section, entry) => {
      try {
        if (section === "wordingAssessments") {
          const data = JSON.parse(entry.wording) as { id?: string; scope?: string[] };
          const fresh = id(data.id, after.reviewIds, before.reviewIds);
          if (!fresh || fresh === data.id) return null;
          const wording = renamedText(JSON.stringify({ ...data, id: fresh }));
          return { ...agreementEntry(entry.key, wording) };
        }
        if (section === "changeAssessments") {
          const data = JSON.parse(entry.wording) as { snapshot: string; scope: string[] };
          const old = [...before.groups].find(([, group]) => group?.id === entry.key && group.transition === data.snapshot);
          const now = old ? after.groups.get(old[0]) : null;
          if (!now?.transition || now.id === entry.key) return null;
          const { full: _full, ...receipt } = agreementEntry(now.id, JSON.stringify({ snapshot: now.transition, scope: data.scope.map(renamedText) }));
          return receipt;
        }
      } catch { return null; }
      return null;
    });
    const revision = readProjectRecord(root).revision;
    // A preview of wording made before the rename: its keys and scope under the new name, against today's record.
    for (const path of preparations) {
      try {
        const prepared = JSON.parse(readFileSync(path, "utf8")) as PreparedAgreement;
        if (agreementSnapshot(prepared.revision, prepared.scope, prepared.changes) !== prepared.snapshot) continue;
        const changes: DecisionChange[] = prepared.changes.map((change) => ({ ...change, key: renamedText(change.key),
          before: change.before && { ...change.before, key: renamedText(change.before.key) }, after: change.after && { ...change.after, key: renamedText(change.after.key) } }));
        const next = { ...prepared, revision: prepared.revision === record.revision ? revision : prepared.revision, scope: prepared.scope.map(renamedText), keys: changes.map(({ key }) => key), changes };
        next.snapshot = agreementSnapshot(next.revision, next.scope, next.changes);
        if (next.snapshot === prepared.snapshot) continue;
        writeLocalState(path, next);
      } catch { /* a broken preview is left: approve says so */ }
    }
    // What the last review of a scope showed as closable: its scope and selections under the new ids.
    for (const path of views) {
      try {
        const view = JSON.parse(readFileSync(path, "utf8")) as { version: 1; scope: string[]; selections: string[] };
        const selections = view.selections.map((selection) => id(selection, after.selections, before.selections) ?? selection);
        const scope = view.scope.map(renamedText);
        if (JSON.stringify(selections) === JSON.stringify(view.selections) && JSON.stringify(scope) === JSON.stringify(view.scope)) continue;
        rmSync(path, { force: true });
        saveReviewView(root, scope, selections);
      } catch { /* a broken view is left: review makes a new one */ }
    }
  }
  // A review view is kept under the hash of its scope: one renamed is a new file, and the old one is gone.
  const now = [...new Set([PROJECT_RECORD_FILE, ...recordFiles(root, layout), ...[...localFiles(root, "agreement-preparations"), ...localFiles(root, "review-views")]
    .map((path) => posix.relative(root.replaceAll("\\", "/"), path.replaceAll("\\", "/"))), ...was.keys()])];
  const rewritten = now.flatMap((path) => {
    const old = was.get(path) ?? null;
    const text = read(path);
    if (old === text) return [];
    const kept = new Set((old ?? "").split("\n"));
    return [{ path, lines: (text ?? "").split("\n").filter((line) => line && !kept.has(line)).length }];
  }).filter(({ path }) => read(path) !== null);
  return { renamed: [...renames], rewritten: rewritten.sort((a, b) => a.path.localeCompare(b.path)) };
}

/** The JSON files of a folder of `.pal/`, as absolute paths. */
function localFiles(root: string, folder: string): string[] {
  try { return readdirSync(join(root, ".pal", folder)).filter((name) => name.endsWith(".json")).map((name) => join(root, ".pal", folder, name)); }
  catch { return []; }
}
