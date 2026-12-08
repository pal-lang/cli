/**
 * Notes written in PAL files. A whole-line comment `# pal-note: [tags] {categories: a} {entities: X} words` in a PAL file
 * is a note, read by the reader code notes are read with (`language/notes.ts`), and goes on as a code note goes on (the
 * next comment line at its indent, its text two or more spaces after `#`). Its pin is where it is written: inside an
 * intent's block (after the `!!` line and indented deeper) it is that intent's, whatever the intent's level; anywhere
 * else in a PAL file it is pinned to no intent. The glossary files hold no note. The parser says which block holds a
 * comment and which comment goes on a note; this module reads the notes. Two collection points read them: the notes
 * of an intent (`workflows/doubts.ts`) and every note (`engine/notes.ts`).
 */
import type { CodeNote } from "../language/contract.js";
import { readNote } from "../language/notes.js";
import { type Diagnostic, fileDiagnostic } from "../model/codes.js";
import { posix } from "node:path";
import type { Workspace, WorkspaceFile } from "./workspace.js";

/** One note written in a PAL file. */
export interface PalNote extends Pick<CodeNote, "tags" | "text" | "category" | "categories" | "entities"> {
  /** The PAL file's repository path: `pal/_map.pal`. */
  readonly file: string;
  readonly line: number;
  readonly col: number;
  /** The slug of the intent whose block holds it; `null` when no intent's block does. */
  readonly on: string | null;
  /**
   * The real code the PAL file covers, what `note --scope` tests: a module file's code file; a source map's source
   * folder; a package map's folder in its source. `null` for the workspace map, and a file that covers no code.
   */
  readonly covers: string | null;
  /** The source whose PAL root holds the PAL file; `null` for none. */
  readonly source: string | null;
}

interface Read {
  readonly notes: readonly PalNote[];
  /** `E605` and `W602` at a note's line, in the words code notes get. */
  readonly problems: readonly Diagnostic[];
}

const read = new WeakMap<Workspace, Read>();

/** Every note written in the workspace's PAL files, by file then line; built once per workspace. */
export function palNotes(workspace: Workspace): readonly PalNote[] {
  return readAll(workspace).notes;
}

/** The problems of the notes written in PAL files: a slot that does not parse (`E605`), the older form (`W602`). */
export function palNoteProblems(workspace: Workspace): readonly Diagnostic[] {
  return readAll(workspace).problems;
}

/** The notes pinned to one intent, by file then line (an intent written in two files: the notes of both blocks). */
export function palNotesOn(workspace: Workspace, slug: string): PalNote[] {
  return palNotes(workspace).filter((note) => note.on === slug);
}

function readAll(workspace: Workspace): Read {
  let found = read.get(workspace);
  if (!found) read.set(workspace, found = readFiles(workspace));
  return found;
}

function readFiles(workspace: Workspace): Read {
  const notes: PalNote[] = [];
  const problems: Diagnostic[] = [];
  for (const file of workspace.files) {
    const { comments, layout } = file.parse;
    if (!comments.some((comment) => comment.text.startsWith("pal-note"))) continue;
    const covers = coveredCode(workspace, file);
    for (const comment of comments) {
      const at = comment.pos.line;
      const role = layout[at - 1];
      // A whole-line comment that does not go on a note above it; a trailing comment is never a note.
      if (role?.role !== "comment" || role.continues) continue;
      const note = readNote(`# ${comment.text}`, "#");
      if (note === null) continue;
      const words = [note.text];
      for (let line = at + 1; layout[line - 1]?.role === "comment" && (layout[line - 1] as { continues?: true }).continues; line++) {
        words.push((layout[line - 1] as { text: string }).text);
      }
      const { problem, oldForm, ...metadata } = note;
      if (problem) problems.push(fileDiagnostic("E605", file.path, at, comment.pos.col, `${problem} The form is \`pal-note: [tags] {categories: a, b} {entities: X, Y} <text>\`; the note is read with its valid names.`));
      if (oldForm) problems.push(fileDiagnostic("W602", file.path, at, comment.pos.col, note.categories?.length
        ? `\`${oldForm}\` reads as \`{categories: ${note.categories.join(", ")}}\`: write that.`
        : `\`${oldForm}\` reads as no category: leave it out.`));
      notes.push({ ...metadata, text: words.join(" ").replace(/\s+/g, " ").trim(), file: file.path, line: at, col: comment.pos.col,
        on: comment.intent ?? null, covers, source: file.source });
    }
  }
  notes.sort((a, b) => a.file.localeCompare(b.file, "en") || a.line - b.line);
  return { notes, problems };
}

/** The code a PAL file covers: a module file's code file; a map's folder in its source; `null` for the workspace map. */
function coveredCode(workspace: Workspace, file: WorkspaceFile): string | null {
  if (file.role === "module" || file.role === "workspace") return file.covers;
  const source = workspace.config?.sources.find((one) => one.alias === file.source);
  if (!source) return file.covers;
  const folder = posix.dirname(file.path.slice(source.pal.length + 1));
  return folder === "." ? source.path : source.path === "." ? folder : `${source.path}/${folder}`;
}
