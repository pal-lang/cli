import { verbatim } from "../cli/render.js";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LoadOptions } from "../plugins/lang.js";
import { prepareDraft, writeDraftFile } from "../cli/capture-draft.js";
import { type CommandResult, count, diagnosticLine, outputSection, REPRESENTATIVE, stopped } from "../cli/output.js";
import { shellWord } from "../cli/reporting.js";
import { contentHash } from "../engine/acceptance.js";
import type { DraftedFile } from "../engine/draft.js";
import { workspaceFingerprint } from "../engine/workspace-fingerprint.js";

/** Longest apply line printed in full (ten typical paths fit; thirty-one did not). */


interface CaptureOptions extends LoadOptions {
  root: string;
  cwd: string;
  apply?: boolean;
  snapshot?: string;
}

function exists(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

/** Check the same saved destination before each write. PAL cannot lock other editors' writes. */
function matches(root: string, file: DraftedFile): boolean {
  const path = join(root, file.pal);
  let ancestor = path;
  while (!exists(ancestor) && ancestor !== root) ancestor = dirname(ancestor);
  if (realpathSync(ancestor) !== ancestor) return false;
  if (file.created) return ancestor !== path && lstatSync(ancestor).isDirectory();
  return ancestor === path && lstatSync(path).isFile() && readFileSync(path, "utf8") === file.before;
}

/** A step as a sentence: its first letter upper-case, a period at the end (a colon that led to a command goes). */
function sentence(text: string): string {
  const said = text.replace(/:$/, ".").replace(/([^.])$/, "$1.");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** Most slugs the closing line names; the rest are counted. */
const NAMED = 5;

/**
 * The intents the diff adds that serve nothing (no `^^` line in their block), in diff order: a decision captured
 * from code belongs to no feature or story until a `^^` line says so.
 */
function servingNothing(files: readonly { pal_diff: string }[]): string[] {
  const slugs: string[] = [];
  for (const { pal_diff } of files) {
    const added = pal_diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1));
    added.forEach((line, at) => {
      const slug = /^\s*!!\s*\[([^\]:]+)/.exec(line)?.[1];
      if (!slug || slugs.includes(slug)) return;
      const indent = line.length - line.trimStart().length;
      const rest = added.slice(at + 1);
      const end = rest.findIndex((next) => next.trim() && next.length - next.trimStart().length <= indent);
      if (!(end < 0 ? rest : rest.slice(0, end)).some((next) => /^\s*\^\^/.test(next))) slugs.push(slug);
    });
  }
  return slugs;
}

/** The closing line for intents that serve nothing yet, once per run: five slugs by name, then a count. */
function servesNothingLine(slugs: readonly string[]): string[] {
  if (!slugs.length) return [];
  const named = slugs.slice(0, NAMED).map((slug) => `[${slug}]`).join(", ");
  const more = slugs.length > NAMED ? ` and ${slugs.length - NAMED} more` : "";
  const one = slugs.length === 1;
  return [`  ${named}${more} ${one ? "serves" : "serve"} nothing yet: add ^^ [parent] under ${one ? "it" : "each"} when it belongs to a feature or a story (pal-cli survey --view storyboard).`];
}

export async function capture(paths: readonly string[], options: CaptureOptions): Promise<CommandResult> {
  const command = "capture";
  if (!paths.length || paths.some((path) => !path.trim() || path === "changed")) return stopped(command, ["Give explicit source files or directories to capture."]);
  if (options.apply ? !options.snapshot : options.snapshot !== undefined) {
    return stopped(command, ["Preview the capture first. Use --apply and its original --snapshot together."]);
  }
  try {
    const root = realpathSync(options.root);
    const before = workspaceFingerprint(root);
    const prepared = await prepareDraft(paths, options);
    const { report, files, scope } = prepared;
    if (report.exitCode === 2) return stopped(command, report.problems, report.errors);
    if (workspaceFingerprint(root) !== before) return stopped(command, ["Workspace inputs changed during capture. Preview again."]);
    const invalidDestination = files.find((file) => !matches(root, file));
    const writable = report.exitCode === 0 && files.length > 0 && !invalidDestination;
    const snapshot = writable ? contentHash(["pal-capture/1", root, scope, before, files, report.skipped]) : null;
    if (options.apply && (!snapshot || options.snapshot !== snapshot)) {
      return stopped(command, ["Nothing was written: a file changed since that preview (any code, test or PAL file in scope), so its snapshot no longer matches. Run pal-cli capture <scope> again and apply with the new --snapshot."], report.errors);
    }
    const written: string[] = [];
    let problem = invalidDestination ? `${invalidDestination.pal}: Cannot write the reviewed destination.` : null;
    if (options.apply) for (const file of files) {
      try {
        if (!matches(root, file)) throw new Error("Destination changed after preview.");
        writeDraftFile(root, file);
        written.push(file.pal);
      } catch (error) {
        problem = `${file.pal}: ${error instanceof Error ? error.message : String(error)}. Inspect this file and the written paths before retrying.`;
        break;
      }
    }
    const next = problem ? "Inspect the files on disk and preview again." :
      written.length ? (prepared.runner ? "Read the captured PAL as a proposal, then run its proof tests (a pass lists the review)."
        : "Read the captured PAL as a proposal, then check the map against the code (no test runner here: pal-cli docs test-runner).") :
      snapshot ? "read the PAL diff below, then apply it:" :
      report.errors.length && report.exitCode !== 0 ? "Inspect the blocking findings before applying." :
      files.length ? "read the PAL diff below before applying." :
      report.skipped.length ? "Inspect the skipped intents in the existing PAL before editing." : "nothing to capture here: PAL already holds what these markers say";
    // After apply, the adoption loop runs the slice's proof tests: a pass is its review (docs workflow/adopt).
    const followUp = problem ? null : written.length ? ["pal-cli", "verify", ...paths, ...(prepared.runner ? ["--run"] : [])] :
      snapshot ? ["pal-cli", command, ...paths, "--apply", "--snapshot", snapshot] : null;
    // Nothing to capture: the text names the command that says what is still needed (the JSON keeps followUp null).
    const nothing = !problem && !written.length && !snapshot && !files.length && !report.skipped.length && !(report.errors.length && report.exitCode !== 0);
    return {
      command, base: null, fields: {
        scope: { requested: paths, paths: scope }, preview: !options.apply, files: report.files,
        skipped: report.skipped, notes: report.noteCount ?? 0, marked: report.spans ?? [], missed_refusals: report.missedRefusals ?? [], markerless: report.markerless ?? [], reasons_beside: report.reasonsBeside ?? [], snapshot: options.apply ? null : snapshot, written, problem, next, followUp,
      },
      text: [
        `capture: ${scope.join(", ")} (${options.apply ? "apply" : "preview"})`,
        "",
        "Summary",
        ...[`PAL files: ${files.length} proposed · ${written.length} written · ${count(report.skipped.length, "skipped intent")}`,
          ...(report.noteCount ? [`${count(report.noteCount, "pal-note: comment")} ${report.noteCount === 1 ? "stays" : "stay"} in the code (capture writes no PAL for a note)`] : []),
        // A captured rule has its marker's words, no ?? case: no test will prove it until one is written.
          ...(() => {
            // A rule the draft adds, checked against the whole file after it: a case already under it counts.
            const bare = report.files.flatMap(({ pal, pal_diff }) => {
              const disk = (() => { try { return readFileSync(join(root, pal), "utf8"); } catch { return ""; } })();
              const hasCase = (text: string, slug: string) => {
                const lines = text.split("\n");
                const at = lines.findIndex((line) => new RegExp(`^\\s*!!\\s*\\[${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`).test(line));
                if (at < 0) return false;
                const indent = lines[at]!.length - lines[at]!.trimStart().length;
                const rest = lines.slice(at + 1);
                const end = rest.findIndex((next) => next.trim() && (next.length - next.trimStart().length) <= indent);
                return (end < 0 ? rest : rest.slice(0, end)).some((next) => /^\s*\?\?/.test(next));
              };
              const addedText = pal_diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1)).join("\n");
              const added = new Set(pal_diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).flatMap((line) => {
                const slug = /^\s*!!\s*\[([^\]]+)\]/.exec(line.slice(1))?.[1];
                // A :prove intent is proved by proof tests (agent cases), not by a written ?? case.
                return slug && !slug.includes(":prove") ? [slug] : [];
              }));
              return [...added].filter((slug) => !hasCase(addedText, slug) && !hasCase(disk, slug)).map((slug) => `[${slug}]`);
            });
            // Tags already written in tests the scope left out: the test file to add to the capture, not a missing test.
            const elsewhere = bare.filter((slug) => report.taggedElsewhere?.[slug.slice(1, -1)]);
            const tagLine = elsewhere.length ? [`Proof tags for ${elsewhere.join(", ")} sit in tests outside this scope: capture ${[...new Set(elsewhere.map((slug) => report.taggedElsewhere![slug.slice(1, -1)]!))].slice(0, 3).join(" ")} with it to draft their ?? cases.`] : [];
            bare.splice(0, bare.length, ...bare.filter((slug) => !elsewhere.includes(slug)));
            // The advice once, at the preview; the apply names the rules only.
            const dynamic = report.dynamicTitles?.length ? [`Proof tags on tests whose title is built at run time (no runner selects them by name; tag a test whose title is written out): ${report.dynamicTitles.slice(0, 4).join(", ")}${report.dynamicTitles.length > 4 ? `, +${report.dynamicTitles.length - 4}` : ""}.`] : [];
            const owners = report.narrowerOwners?.length ? [`Declared wider than marked (a @source intent lands in the source's root PAL file and applies to every file): ${report.narrowerOwners.slice(0, 4).join("; ")}${report.narrowerOwners.length > 4 ? `; +${report.narrowerOwners.length - 4} more` : ""}.`] : [];
            return [...(report.missedRefusals ?? []), ...(report.markerless ?? []), ...(report.reasonsBeside ?? []), ...tagLine, ...dynamic, ...owners, ...(bare.length ? [options.apply ? `No proof case: ${bare.join(", ")} ${REPRESENTATIVE}.` : `No proof case: ${bare.join(", ")} ${REPRESENTATIVE}. To add one, tag a test that proves it (pal-proof: <slug>/<case> <text>) and capture again.`] : [])];
          })(),
        ].flatMap((line) => line.split("\n")).map((line) => `  ${line}`),
        // The code each new rule's marker covers, said at the moment it is written.
        ...(report.spans?.length ? ["", "New intents' markers cover", "  (a marker alone: the next statement; more: close with /pal-intent: <slug> after the last line)",
          ...report.spans.slice(0, 12).map((line) => `  ${line}`), ...(report.spans.length > 12 ? [`  and ${report.spans.length - 12} more (context on a marker's line shows its span)`] : [])] : []),
        ...outputSection("Diagnostics", [...report.errors.map(diagnosticLine), ...(problem ? [problem] : [])].map((line) => `  ${line}`)),
        ...outputSection("Written files", written.map((path) => `  ${path}`)),
        ...outputSection("Skipped intents", report.skipped.map(({ slug, marker, detail }) => `  [${slug}] ${marker.file}:${marker.line} · ${detail}`)),
        // The diff as it is: PAL source lines are never wrapped (cli/render.ts).
        ...outputSection("PAL diff", report.files.flatMap(({ pal, pal_diff }) => [`  ${pal}`, verbatim(pal_diff.trimEnd().split("\n").map((line) => `    ${line}`).join("\n"))])),
        // What to do next, last: the apply line is the exact command to copy.
        "",
        "Next step",
        ...(options.apply && report.files.length ? [`  ${problem ? "Stopped" : "Applied"}: ${count(written.length, "PAL file")} written of ${files.length} proposed.`] : []),
        // What to do in a sentence, then the command that does it on its own labelled line (docs workflow/reading).
        `  ${sentence(next.replace("the PAL diff below", "the PAL diff above"))}`,
        // The apply line is the exact command to copy, however long: a placeholder or a JSON field is not a command.
        ...(followUp ? [`  ${snapshot && !written.length ? "Run (apply it)" : prepared.runner ? "Run (its proof tests)" : "Run (check the map)"}: ${followUp.map(shellWord).join(" ")}`]
          : nothing ? [`  See (what is still needed): pal-cli status ${paths.map(shellWord).join(" ")}`] : []),
        // A new decision that serves nothing is a decision in no story: said once, after what to run.
        ...(problem ? [] : servesNothingLine(servingNothing(report.files))),
      ].join("\n") + "\n",
      errors: report.errors, warnings: [], stderr: [], exitCode: problem ? 1 : report.exitCode,
    };
  } catch (error) {
    return stopped(command, [error instanceof Error ? error.message : String(error)]);
  }
}
