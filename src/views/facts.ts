/**
 * What the view builders read beside the mapping: the review's state as `decisions` computes it (its `rules` and its
 * `report`), and the notes pinned in the code. Read-only: nothing here writes.
 */
import type { Mapping } from "../engine/mapping.js";
import type { GlanceRule } from "../workflows/decisions-glance.js";
import type { WaitingPart } from "../workflows/agreement.js";
import type { AgreementEntry } from "../workflows/project-record.js";
import { diagnosticKind } from "../cli/diagnostic-block.js";
import { plural, type ViewNote } from "./model.js";
import { alarmOf, hasAlarm, noteCategories } from "../language/notes.js";

/** A place in a review item: a repository path and its lines. */
export interface ReviewPlace { path: string; line: number; endLine?: number }

/** One item of the review report, as `decisions --json` prints it under `report.items`. */
export interface ReviewItem {
  id: string;
  kind: string;
  category: string;
  label: string;
  reason: string;
  active: boolean;
  informational: boolean;
  current: { pal: ReviewPlace | null; code: ReviewPlace | null };
  previous: { pal: ReviewPlace | null; code: ReviewPlace | null };
  closableBy: "agent" | "human" | null;
}

/** One root of the review report: the intent it is about, its items, and the command that inspects it. */
export interface ReviewRoot { id: string; slug?: string; primary: string[]; trigger: string; nextActions: { display: string }[] }

/** The review state of the workspace, from one `decisions` review of the mapping the view draws. */
export interface ReviewFacts {
  rules: GlanceRule[];
  items: ReviewItem[];
  roots: ReviewRoot[];
  /** What waits for the human, per intent (`waitingParts`): its words, or only some cases. */
  waiting: ReadonlyMap<string, WaitingPart>;
  /** Every doubt note of the workspace, as `decisions` counts them beside its intents. */
  doubtNotes: number;
  /** The record's code evidence: what was checked against the agreed words (`.pal-record`), read when asked. */
  evidence: () => readonly AgreementEntry[];
  /**
   * What changed on each intent whose words wait for the human, in review's own words (`new intent`, `wording
   * changed`, `what it serves changed`, `new case [x]`), by slug: the words review's open-items sentence puts after
   * each intent. Absent: none known.
   */
  changed?: ReadonlyMap<string, string>;
}

/**
 * Why an open item is open, in a few words taken from the item review lists: a wording item by what changed on its
 * intent (`changed`, review's words) or by its own reason ("an intent it serves was reworded"); a code item by its
 * kind and reason ("its code changed since its last review", "code it reaches not assessed yet"). Nothing is computed
 * beyond the item; an item of another kind keeps the first clause of its own reason.
 */
export function openReason(item: ReviewItem, changed?: string): string {
  const first = item.reason.split(/[:.]/, 1)[0]!.trim();
  const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
  if (item.kind === "wording") {
    if (/^An intent this one serves was reworded/.test(item.reason)) return "an intent it serves was reworded";
    return changed ?? lower(first);
  }
  if (item.kind !== "code" && item.kind !== "evidence") return lower(first);
  const what = item.category === "Dependency impact" ? "code it reaches" : item.category === "Proof tests" ? "its proof tests" : "its code";
  if (/^No previous code assessment|not yet assessed/.test(item.reason)) return `${what} not assessed yet`;
  if (/conditions? changed since its last review/.test(item.label)) return `a condition in ${what} changed since its last review`;
  if (/changed since its last review/.test(item.label) || /^Code evidence changed/.test(item.reason)) return `${what} changed since its last review`;
  return lower(first);
}

/** The items of the report that are open: active, and not only for information. */
export function openItems(review: ReviewFacts): ReviewItem[] {
  return review.items.filter((item) => item.active && !item.informational);
}

/** Implementation work (a worklist step, a diagnostic): what `status` lists; the rest is what `review` lists. */
export const isImplementation = (item: ReviewItem): boolean => item.category === "Implementation" || item.kind === "diagnostic";

/**
 * The open items in the groups the commands that list them name: `review` says "N for the human; N for you", `status`
 * says its implementation work ("2 invalid proof tags in tests/x.py (E603)", "N implementation steps") for you. The
 * groups add up to every open item; a command that lists each group follows, one a line.
 */
export function openItemSentences(review: ReviewFacts, inFiles?: number): string[] {
  const open = openItems(review);
  if (!open.length) return ["Open items: none (review and status list none)."];
  const work = open.filter(isImplementation);
  const human = open.filter((item) => !isImplementation(item) && item.closableBy === "human").length;
  const yours = open.filter((item) => !isImplementation(item) && item.closableBy !== "human").length;
  // status's own words for its work: each diagnostic code by file, then the other implementation steps.
  const groups = new Map<string, { code: string; file: string; messages: { message: string }[] }>();
  for (const item of work.filter((one) => one.kind === "diagnostic")) {
    const code = item.label.split(" · ", 1)[0]!;
    const file = itemPlace(item)?.path ?? "";
    const key = `${code}\0${file}`;
    if (!groups.has(key)) groups.set(key, { code, file, messages: [] });
    groups.get(key)!.messages.push({ message: item.label.slice(code.length + 3) });
  }
  const steps = work.filter((item) => item.kind !== "diagnostic").length;
  const said = [...[...groups.values()].map(({ code, file, messages }) => `${diagnosticKind(code, messages as never)}${file ? ` in ${file}` : ""} (${code})`),
    ...(steps ? [plural(steps, "implementation step")] : [])];
  const reviewed = human || yours ? `${human ? `${human} for the human` : "none for the human"}; ${yours ? `${yours} for you` : "none for you"}, as review counts them` : "";
  const fixed = said.length ? `${said.join(", ")} for you, as status counts ${work.length === 1 ? "it" : "them"}` : "";
  const where = inFiles === undefined ? "" : ` ${inFiles} of them ${inFiles === 1 ? "is" : "are"} in these files${open.length > inFiles ? `, ${open.length - inFiles} elsewhere (tests, PAL files)` : ""}.`;
  return [`Open items: ${[reviewed, fixed].filter(Boolean).join("; ")} (${open.length} in all).${where}`,
    ...(human || yours ? ["List (the human's and yours to review): pal-cli review ."] : []),
    ...(work.length ? [`List (the ${work.length === 1 ? "step" : "steps"} to fix): pal-cli status`] : [])];
}

/** The code place an item is about: where it is now, else where it was. */
export function itemPlace(item: ReviewItem): ReviewPlace | null {
  return item.current.code ?? item.previous.code;
}

/** A note PAL pins on what it sits beside: a doubt, or a note filed in category security or vulnerability. */
export function pinned(note: { tags: readonly string[]; category?: string; categories?: readonly string[] }): boolean {
  return note.tags.includes("doubt") || hasAlarm(noteCategories(note));
}

/** A note as a view shows it: its first alarm category, and its slots' names when it writes them. */
export function viewNote(note: { tags: readonly string[]; category?: string; categories?: readonly string[]; entities?: readonly string[]; written?: "pal" }, words: string, place: string): ViewNote {
  const categories = noteCategories(note);
  return { tag: note.tags.join(", "), category: alarmOf(categories), ...(categories.length ? { categories } : {}),
    ...(note.entities?.length ? { entities: note.entities } : {}), words, place, ...(note.written ? { written: note.written } : {}) };
}

/** The pinned notes of a file, by line, as view notes. */
export function fileNotes(mapping: Mapping, path: string, from = 1, to = Infinity): ViewNote[] {
  return (mapping.catalog.get(path)?.scan.notes ?? []).filter((note) => pinned(note) && note.position.line >= from && note.position.line <= to)
    .sort((a, b) => a.position.line - b.position.line || a.position.col - b.position.col)
    .map((note) => viewNote(note, note.text.replace(/\s+/g, " ").trim(), `${path}:${note.position.line}`));
}

/** A word as a shell reads it: quoted when it holds anything but plain path characters. */
export function shell(value: string): string {
  return /^[\w@./:=-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}
