/**
 * `pal-cli outline [<path>] [--code] [--details]`: the PAL tree (rungs with `--details`),
 * implementation counts and intent states; with `--code`, the real-code
 * symbol tree of the catalog.
 */
import { repoFile } from "../engine/ids.js";
import type { Mapping } from "../engine/mapping.js";
import { type CodeOutlineFile, outline as outlineOf, outlineCode, type OutlineIntent, type OutlineSource } from "../engine/outline.js";
import { resolveBatch } from "./batch.js";
import { type CommandOptions, loadMapping, targetText } from "./load.js";
import { type CommandResult, stopped } from "./output.js";
import { WIDTH } from "./render.js";
import { shellWord } from "./reporting.js";
import { span } from "./status.js";
import { waitingParts, waitingWords } from "../workflows/agreement.js";

export async function outline(path: string | readonly string[] | undefined, options: CommandOptions & { code: boolean; details?: boolean }): Promise<CommandResult> {
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("outline", [], loaded.errors);
  const mapping = loaded.mapping;
  const inputs = typeof path === "string" ? [path] : path;
  if (inputs?.length === 0) return stopped("outline", ["Give at least one path or omit the scope."]);
  const scopes = inputs ? resolveBatch(inputs, (input) => scopeOf(mapping, input, options), (scope) => JSON.stringify(scope)) : null;
  if (scopes && "problem" in scopes) return stopped("outline", [scopes.problem]);
  const matches = (alias: string | null | undefined, ...files: (string | null)[]) => scopes === null ||
    scopes.some((scope) => scope.alias ? alias === scope.alias : scope.paths.some((item) =>
      files.some((file) => file !== null && (item === "." || file === item || file.startsWith(`${item}/`)))));
  const result = { command: "outline", base: null, errors: [], warnings: [], stderr: [], exitCode: 0 as const };
  if (options.code) {
    const files = outlineCode(mapping, (file) => matches(mapping.catalog.get(file)?.source, file));
    return { ...result, fields: { files }, text: codeText(files) };
  }
  const sources = outlineOf(mapping, (file) => matches(file.source, file.path, file.covers));
  // What waits for the human's yes (as decisions says): the rule's words, or only some of its cases.
  const waiting = new Map([...waitingParts(mapping, options.root)].map(([slug, part]) => [slug, waitingWords(part)!]));
  const parents = new Set(mapping.intents.intents.filter(({ under }) => under.length).map(({ slug }) => slug));
  // A rule marked in several files is source-wide: said with where it is written and how many files mark it.
  const markedFiles = new Map(mapping.intents.intents.map(({ slug, spans }) => [slug, new Set(spans.filter(({ from }) => from === "marker").map(({ file }) => file)).size]));
  const title = `outline${options.details ? " --details" : ""}: ${inputs?.length ? inputs.join(" ") : "the whole workspace"}`;
  return { ...result, fields: { sources }, text: outlineText(sources, options.details === true, (path) => repoFile(mapping, path), waiting, parents, (alias) => mapping.workspace.config?.sources.find((one) => one.alias === alias)?.frameworks ?? [],
    { title, scope: (inputs ?? []).filter((input) => input !== "."), markedIn: (slug) => markedFiles.get(slug) ?? 0, writtenAt: (slug) => { const one = mapping.intents.intents.find((intent) => intent.slug === slug); return one ? `${one.file}:${one.intent.pos.line}` : null; },
      // Each row's place: an intent where it is marked first (else its PAL line), a declaration's PAL line.
      intentAt: (slug) => {
        const one = mapping.intents.intents.find((intent) => intent.slug === slug);
        // Every place it is marked, each whole (an intent marked twice shows both), else its PAL line.
        const marked = [...new Set((one?.spans ?? []).filter(({ from }) => from === "marker").sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start)
          .map(({ file, start }) => `${repoFile(mapping, file)}:${start}`))];
        return marked.length ? marked.join(", ") : one ? `${one.file}:${one.intent.pos.line}` : null;
      },
      declAt: (pal, name) => { const found = mapping.declarations.find((one) => one.file === pal && one.qualifiedName === name); return found ? `${pal}:${found.node.pos.line}` : null; } }) };
}

/** `@<alias>` is a source; any other path selects the PAL files and real files at or under it, and the real file a PAL file covers. */
function scopeOf(mapping: Mapping, path: string, options: CommandOptions): { alias: string | null; paths: string[] } | { problem: string } {
  const alias = /^@([^/]+)\/?$/.exec(path)?.[1];
  if (alias !== undefined) {
    return mapping.workspace.config?.sources.some((source) => source.alias === alias) ? { alias, paths: [] } : { problem: `no source has the alias \`${alias}\`.` };
  }
  const dir = repoFile(mapping, targetText(path, options)).replace(/\/+$/, "") || ".";
  const pal = mapping.workspace.files.find((file) => file.path === dir);
  const known = dir === "." || mapping.workspace.files.some((file) => file.path.startsWith(`${dir}/`)) || [...mapping.catalog.keys()].some((file) => file === dir || file.startsWith(`${dir}/`));
  if (!pal && !known) return { problem: "no PAL file or catalogued real-code file is at or under this path.\n  List (the whole PAL tree): pal-cli outline" };
  return { alias: null, paths: pal?.covers ? [dir, pal.covers] : [dir] };
}

export function outlineText(sources: readonly OutlineSource[], details = false, repoPath: (path: string) => string = (path) => path, waiting: ReadonlyMap<string, string> = new Map(), parents: ReadonlySet<string> = new Set(), frameworks: (alias: string) => readonly string[] = () => [],
  extra: { title?: string; scope?: readonly string[]; markedIn?: (slug: string) => number; writtenAt?: (slug: string) => string | null;
    intentAt?: (slug: string) => string | null; declAt?: (pal: string, name: string) => string | null } = {}): string {
  // A row's place beside it when the row fits the width, else on its own line under the row, two in ("at" with it).
  const placed = (row: string, place: string | null | undefined) => !place ? [row] : row.length + 5 + place.length <= 100 ? [`${row}  at ${place}`]
    : [row, `${/^ */.exec(row)![0]}  at ${place}`];
  // The first row of each kind, for the next steps.
  let firstFile: string | null = null;
  let firstIntent: string | null = null;
  const intentText = (intent: OutlineIntent, bracketed: boolean) => stateText(intent, bracketed, waiting.get(intent.slug) ?? null, parents.has(intent.slug));
  const out: string[] = [];
  for (const source of sources) {
    const named = source.alias === null ? [] : frameworks(source.alias);
    const folder = source.path === "." ? "./" : `${source.path}/`;
    out.push(source.alias === null ? "workspace" : `source ${folder} · ${[(source.languages ?? [source.language]).join(", "), ...named].join(" · ")}`);
    const width = columnWidth(source.files.map((file) => file.pal.length + 2));
    for (const file of source.files) {
      // The code file it covers, by its repository path (one spelling per file).
      const covers = file.covers ? `covers ${repoPath(source.alias !== null && !file.covers.startsWith("@") && !file.covers.startsWith(`${source.path}/`) ? `@${source.alias}/${file.covers}` : file.covers)}` : "";
      out.push(`  ${file.pal.padEnd(width - 2)}   ${covers}`.trimEnd());
      firstFile ??= file.covers ? repoPath(file.covers) : null;
      // A file's own rules (written for the module, no routine of it): one a row.
      // A file's rule marked in several files is source-wide (it applies in every file under the source).
      out.push(...file.intents.map((intent) => {
        const files = extra.markedIn?.(intent.slug) ?? 0;
        firstIntent ??= intent.slug;
        return files > 1 ? [`    source-wide intent  ${intentText(intent, true)} (written at ${extra.writtenAt?.(intent.slug) ?? file.pal}${covers ? `, the PAL file that ${covers}` : ""}; applies in every file under ${folder}; marked in ${files} files)`]
          : placed(`    module intent  ${intentText(intent, true)}`, extra.intentAt?.(intent.slug));
      }).flat());
      for (const decl of file.decls) {
        const depth = decl.name.split(".").length + 1;
        out.push(...placed(`${"  ".repeat(depth)}${decl.kind} ${decl.signature}`, extra.declAt?.(file.pal, decl.name)));
        if (decl.intents[0]) firstIntent ??= decl.intents[0].slug;
        // Under the declaration: each of its rules a row, then how much of its flow the code implements.
        const flow = [decl.total > 0 ? `flow: ${decl.implemented}/${decl.total} stages implemented` : "", details ? decl.rung : ""].filter(Boolean).join(" · ");
        const rows = decl.intents.map((intent) => intentText(intent, true));
        if (flow && rows.length) rows[rows.length - 1] += ` · ${flow}`;
        else if (flow) rows.push(flow);
        // Each intent's place last on its row, after the flow its last row carries.
        out.push(...rows.flatMap((row, index) => placed(`${"  ".repeat(depth + 1)}${row}`, decl.intents[index] ? extra.intentAt?.(decl.intents[index]!.slug) : null)));
      }
    }
  }
  if (out.length === 0) return "no PAL files\n";
  const key = [
    "Key: [slug] an intent; marked: its marker is in the code",
    "     stated: written in PAL, to be marked in the code, and not marked yet (E401)",
    "     at path:line: where an intent is marked, each place (else its PAL line); for a declaration, its PAL line",
    "     N/M cases tested: its cases with a proof test; no proof case: an intent with none",
    "     proposed: an intent's words wait for the human's yes; N case(s) not agreed yet: only its cases do",
    "     module intent: written for the whole file; source-wide intent: written for the whole source",
    "     served by others, no marker needed: other intents name it on their ^^ line; it needs no",
    "       marker or test of its own",
    "     flow: N/M stages implemented: the routine's flow stages found in the code",
    ...(details ? ["     rung-N: how much of a declaration's shape PAL fixes, from 1 (each stage in order with an intent)", "       to 6 (only that it exists); more: pal-cli docs writing/rungs"] : []),
  ];
  const scoped = extra.scope?.length ? ` ${extra.scope.map(shellWord).join(" ")}` : "";
  return `${[...(extra.title ? [extra.title, ""] : []), ...key, "", ...out, "", "Next step",
    ...(firstFile ? [`  Open (one file, its intents and code): pal-cli context ${shellWord(firstFile)}`] : []),
    ...(firstIntent ? [`  See (one intent in full): pal-cli decisions ${shellWord(`!${firstIntent}`)}`] : []),
    ...(scoped ? [`  List (each intent here in full, with where it is marked): pal-cli decisions${scoped}`]
      : ["  List (each intent in one line, with its place in the code): pal-cli decisions", "  List (each intent in full): pal-cli decisions . --all"])].join("\n")}\n`;
}

/**
 * The width a column of heads is padded to: the longest head of at most `WIDE` characters. A longer head (a routine
 * with many parameters) is followed by the gap alone, so it does not push every other row's next column out.
 */
const WIDE = 56;
function columnWidth(lengths: readonly number[]): number {
  return Math.max(0, ...lengths.filter((length) => length <= WIDE));
}

/** `[slug] marked, 2/2 cases tested, proposed`: the words every command uses for a rule's state (docs workflow/reading). */
function stateText(intent: OutlineIntent, bracketed: boolean, waiting: string | null, parent: boolean): string {
  // A parent decision (other rules name it as their reason) needs no case of its own.
  // An intent others serve and nothing marks is not "stated" (E401): it needs no marker (one phrase everywhere, G30).
  const state = intent.state === "placed" ? "marked" : parent ? "served by others, no marker needed" : intent.state;
  return `${bracketed ? `[${intent.slug}]` : intent.slug} ${state}${intent.coverage ? `, ${intent.coverage} cases tested` : parent ? (intent.state === "placed" ? ", served by others" : "") : ", no proof case"}${waiting ? `, ${waiting}` : ""}`;
}

export function codeText(files: readonly CodeOutlineFile[]): string {
  const out: string[] = [];
  for (const file of files) {
    out.push(file.file);
    // A routine whose type is declared in another file of its scope sits at the file's top level, its type named after it.
    const heads = file.symbols.map((symbol) => `${"  ".repeat(symbol.owner ? 1 : symbol.name.split(".").length)}${symbol.kind} ${symbol.signature}`);
    const width = columnWidth(heads.map((head) => head.length));
    file.symbols.forEach((symbol, index) => {
      const row = `${heads[index]!.padEnd(width)}   ${span(symbol.range).slice(1)}${symbol.public ? "" : "   private"}`;
      if (!symbol.owner) return void out.push(row);
      // The type's place after the row, or on the line below it when the row would pass the width.
      const owner = `of ${symbol.owner.name} at ${symbol.owner.at}`;
      if (row.length + 3 + owner.length <= WIDTH) out.push(`${row}   ${owner}`);
      else out.push(row, `      ${owner}`);
    });
  }
  if (out.length === 0) out.push("no catalogued files");
  return `${out.join("\n")}\n`;
}
