import { join } from "node:path";
import { existsSync } from "node:fs";
import { editDistance } from "./intents.js";
import type { CodeSymbol } from "../language/contract.js";
import { TEST_ID } from "@pal-lang/sdk/lang";
import type { CatalogFile } from "./catalog.js";
import { codeFile, moduleId, repoFile, symbolId } from "./ids.js";
import type { Mapping } from "./mapping.js";
import type { PalChange, PalLocation, WorkItem } from "./worklist.js";
import { endOf } from "./draft.js";
import { PAL_ROOT, type WorkspaceFile } from "./workspace.js";
import type { Diagnostic } from "../model/codes.js";

/**
 * What a command is asked about: a real-code file or
 * directory, a line of a real file, a symbol, a PAL file or directory, or an
 * intent. Paths are repository-relative.
 */
export type Target =
  | { kind: "path"; path: string; dir: boolean }
  | { kind: "line"; path: string; line: number }
  | { kind: "symbol"; path: string; symbol: CodeSymbol }
  | { kind: "pal"; path: string; dir: boolean }
  | { kind: "intent"; slug: string };

export type ReviewTarget = Target | { kind: "accept"; id: string };

export function targetKey(target: Target): string {
  switch (target.kind) {
    case "intent": return JSON.stringify([target.kind, target.slug]);
    case "symbol": return JSON.stringify([target.kind, target.path, target.symbol.id]);
    case "line": return JSON.stringify([target.kind, target.path, target.line]);
    default: return JSON.stringify([target.kind, target.path, target.dir]);
  }
}

/**
 * Resolves `!<slug>`, `<file>:<line>`, a symbol (`CheckoutService.submit_order`,
 * `@backend/checkout/service::CheckoutService.submit_order`, or a file and an
 * id joined by `::`), a PAL file or directory, or a real-code file or
 * directory. Files are repository-relative or written `@<alias>/…`.
 */
export function resolveTarget(mapping: Mapping, text: string): Target | { problem: string; ambiguous?: true } {
  // A target quoted twice ("'!slug'"): the shell passed the inner quotes on.
  if (/^(['"]).+\1$/.test(text)) return { problem: `${text} still has its quotes: the shell passed them on. Write it once quoted: ${text.slice(1, -1)}.` };
  if (text.startsWith("!")) {
    const slug = text.slice(1);
    if (mapping.intents.intents.some((intent) => intent.slug === slug)) return { kind: "intent", slug };
    // A case of a rule PAL has (`!rule/case`): the case misspelled is said as a case, with the near one.
    const ofRule = /^([a-z][a-z0-9_]*)\/(.+)$/.exec(slug);
    const rule = ofRule ? mapping.intents.intents.find((intent) => intent.slug === ofRule[1]) : undefined;
    if (rule && rule.cases.some(({ name }) => name === ofRule![2])) return { kind: "intent", slug: rule.slug };
    if (rule) return { problem: caseProblem(mapping, ofRule![1]!, ofRule![2]!) };
    // A typo: the nearest slug, when one is close.
    const near = mapping.intents.intents.map((intent) => intent.slug).find((other) => other === slug.toLowerCase()) ??
      mapping.intents.intents.map((intent) => intent.slug).filter((other) => editDistance(other, slug) <= 2).sort((a, b) => editDistance(a, slug) - editDistance(b, slug))[0];
    // Else the slugs that share a word with it (items_owner_only: items_owner_or_superuser), then where all are listed.
    const words = slug.split(/[_-]/).filter((word) => word.length >= 4);
    // Ranked by the words shared with the slug, then with the rule's text (share_link_expiry: the rule that says "expires").
    const stem = (word: string) => word.toLowerCase().replace(/(?:ations?|ions?|ing|ed|es|e|s|y)$/, "").slice(0, 6);
    const score = (intent: (typeof mapping.intents.intents)[number]) => (intent.slug.startsWith(slug) ? 10 : 0) + words.filter((word) => intent.slug.split(/[_-]/).includes(word)).length * 2 +
      words.filter((word) => (intent.intent.text.toLowerCase().match(/[a-z]+/g) ?? []).some((other) => other.length >= 4 && stem(other) === stem(word))).length;
    const sharing = near ? [] : mapping.intents.intents.map((intent) => ({ slug: intent.slug, score: score(intent) })).filter(({ score: n }) => n >= 2)
      .sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug)).slice(0, 3).map(({ slug: other }) => other);
    // Each way on its own line, its command last (docs workflow/reading).
    // A search by its words only when a word of the slug can name something (not "such", not "intent").
    const STOP = new Set(["such", "that", "this", "with", "from", "into", "only", "when", "then", "than", "have", "must", "some", "none", "other", "intent", "intents", "rule", "rules", "case", "cases", "thing"]);
    const useful = words.filter((word) => !STOP.has(word.toLowerCase()));
    const ways = [...(near || sharing.length || !useful.length ? [] : [`  See (find one by its wording): pal-cli decisions . --match ${shellQuote(useful.join(" "))}`]), "  List (every intent): pal-cli decisions"];
    return { problem: [`PAL has no intent [${slug}].${near ? ` Did you mean '!${near}'?` : sharing.length ? ` Near: ${sharing.map((other) => `'!${other}'`).join(", ")}.` : " No intent's name is close."}`, ...ways].join("\n") };
  }
  // A rule written without its `!` (`superuser_no_self_delete`, `[superuser_no_self_delete]`).
  const bracketed = /^\[([^\]]+)\]$/.exec(text)?.[1];
  if (bracketed !== undefined && mapping.intents.intents.some((intent) => intent.slug === bracketed)) return { problem: `\`${text}\` names an intent: write it '!${bracketed}' (quoted, so the shell keeps the !).` };
  const line = /^(.*):(\d+)$/.exec(text);
  if (line) {
    // A line of a PAL file: the rule written there, else the declaration, else the whole file.
    const palFile = mapping.workspace.files.find((file) => file.path === trimmed(repoFile(mapping, line[1]!)));
    if (palFile) return palLine(mapping, palFile, Number(line[2]));
    const file = realFile(mapping, line[1]!);
    if (!file) {
      const near = nearFiles(mapping, line[1]!, `:${line[2]}`);
      // A file that exists but no source maps (a translation table, an excluded folder): say what to read instead.
      let present = false;
      try { present = !near && mapping.workspace.tree.read(line[1]!.replace(/^\.\//, "")) !== null; } catch { present = false; }
      return { problem: present
        ? `\`${line[1]}\` is a file PAL does not map (excluded in pal.toml, or no source's language): search the code for what reads it (a message key, a setting name) and run pal-cli context on that line.`
        : `no such file \`${line[1]}\`.${near || "\n  See (an overview of the code PAL reads): pal-cli survey"}` };
    }
    const at = Number(line[2]);
    const lines = file.scan.lineHashes.length;
    // A final newline ends the last line; it starts no line of its own.
    const written = (mapping.workspace.tree.read(file.path)?.toString("utf8") ?? "").replace(/\n$/, "").split("\n").length;
    const last = Math.min(lines, written || lines);
    if (at < 1 || (lines > 0 && at > lines)) return { problem: `the file has ${last} lines.\n  Open (its last line): pal-cli context ${file.path}:${last}` };
    return { kind: "line", path: file.path, line: at };
  }
  if (text.includes("::")) return resolveRefSymbol(mapping, text);
  // `file:name` with one colon is how agents first write a symbol in a file: read it as `file::name`.
  const named = /^(.*[^:]):([A-Za-z_$][\w$.]*)$/.exec(text);
  if (named && realFile(mapping, named[1]!)) return resolveRefSymbol(mapping, `${named[1]}::${named[2]}`);

  const source = mapping.workspace.config?.sources.find((source) => text === `@${source.alias}` || text === `@${source.alias}/`);
  if (source) return { kind: "path", path: source.path, dir: true };
  const path = trimmed(repoFile(mapping, text));
  const palRoots = new Set([PAL_ROOT, ...(mapping.workspace.config?.sources ?? []).map((source) => source.pal)]);
  if (mapping.workspace.files.some((file) => file.path === path)) return { kind: "pal", path, dir: false };
  if (mapping.workspace.files.some((file) => file.path.startsWith(`${path}/`)) || palRoots.has(path)) return { kind: "pal", path, dir: true };
  if (mapping.catalog.has(path)) return { kind: "path", path, dir: false };
  const expected = mapping.workspace.files.flatMap((file) => file.expected ? [file.expected] : []);
  if (expected.includes(path)) return { kind: "path", path, dir: false };
  if (path === "." || [...mapping.catalog.keys(), ...expected].some((file) => file.startsWith(`${path}/`))) return { kind: "path", path, dir: true };
  // Several targets quoted as one (`"a.py b.py"`): each is a separate argument.
  // Any part a file, a PAL file or a rule is enough: a shell variable holding the list (zsh does not split it).
  const known = (part: string) => mapping.catalog.has(trimmed(repoFile(mapping, part))) || mapping.workspace.files.some((file) => file.path === trimmed(part)) || part.startsWith("!");
  if (/\s/.test(text.trim()) && text.trim().split(/\s+/).length > 1 && text.trim().split(/\s+/).some(known)) {
    return { problem: `\`${text}\` is several targets in one argument: pass each as its own argument (no quotes around the list).` };
  }
  const near = nearFiles(mapping, text);
  // A path with nothing on disk is most often a typo: say so first; the design-first route is the rare case.
  if (text.includes("/")) {
    // The PAL file a new code file at this path gets: its source's PAL folder, the same path, `.pal` for its extension.
    const clean = text.replace(/^\.\//, "").replace(/\/$/, "");
    const home = (mapping.workspace.config?.sources ?? []).find((one) => one.path === "." || clean.startsWith(`${one.path}/`));
    const mirrored = home ? `${home.pal}/${(home.path === "." ? clean : clean.slice(home.path.length + 1)).replace(/\.[A-Za-z0-9]+$/, "")}.pal` : null;
    const palFirst = mirrored ? `A file not written yet has its PAL written first, at the mirrored path: ${mirrored}.` : "A file not written yet has its PAL written first, at the mirrored path under pal/.";
    let onDisk = false;
    try { onDisk = existsSync(join(mapping.workspace.root, text.replace(/^\.\//, ""))); } catch { onDisk = false; }
    return { problem: onDisk
      ? `\`${text}\` names no file or directory PAL reads, and no PAL file.${near}\n  ${palFirst}\n  How: pal-cli docs workflow/feature`
      : `no such file or directory.${near || "\n  See (an overview of the code PAL reads): pal-cli survey"}\n  ${palFirst}\n  How (a new file, PAL first): pal-cli docs workflow/feature` };
  }
  if (near) return { problem: `\`${text}\` names no file or directory PAL reads.${near}\n  See (an overview of the code PAL reads): pal-cli survey` };
  // A file name (nosuch.py): a file the catalog does not hold, not a symbol.
  const extensions = new Set([...mapping.catalog.keys()].map((file) => file.slice(file.lastIndexOf("."))));
  if (/\.[A-Za-z0-9]+$/.test(text) && extensions.has(text.slice(text.lastIndexOf(".")))) {
    return { problem: `\`${text}\` names no file PAL reads: give its path from the repository root (or by its source, @alias/path).\n  List (the files PAL maps): pal-cli survey` };
  }
  const symbol = resolveSymbol(mapping, text);
  if ("problem" in symbol && !symbol.ambiguous && mapping.intents.intents.some((intent) => intent.slug === text)) {
    return { problem: `${symbol.problem} \`${text}\` is an intent: write it '!${text}' (quoted, so the shell keeps the !).` };
  }
  return symbol;
}

/**
 * Catalogued files a mistyped path most likely means: the same name in a folder (`users.py`), or a near name in the
 * same folder (`itemz.py`). Empty when none, or when the text is no file name.
 */
function nearFiles(mapping: Mapping, text: string, suffix = ""): string {
  const path = trimmed(repoFile(mapping, text));
  if (!/\.[A-Za-z0-9]+$/.test(path)) return "";
  const files = [...mapping.catalog.keys()];
  const name = path.slice(path.lastIndexOf("/") + 1);
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;
  const same = files.filter((file) => file.endsWith(`/${path}`));
  const close = same.length ? [] : files.filter((file) => {
    const other = file.slice(file.lastIndexOf("/") + 1);
    const otherFolder = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : null;
    return (folder === null || otherFolder === folder || otherFolder?.endsWith(`/${folder}`)) && other !== name && editDistance(other, name) <= 2;
  });
  const found = [...same, ...close].slice(0, 3);
  return found.length ? ` Did you mean ${found.map((file) => `\`${codeFile(mapping, file)}${suffix}\``).join(", ")}?` : "";
}

/**
 * A real-code symbol: `<module or file>::<id>`, or an id alone when exactly
 * one non-test file of the catalog has it.
 */
export function resolveSymbol(mapping: Mapping, text: string): { kind: "symbol"; path: string; symbol: CodeSymbol } | { problem: string; ambiguous?: true } {
  text = dottedSymbol(mapping, text);
  const at = text.lastIndexOf("::");
  if (at >= 0) {
    const file = realFile(mapping, text.slice(0, at));
    const id = text.slice(at + 2);
    if (!file && /^\.?$/.test(text.slice(0, at).replace(/^\.\//, ""))) {
      // No file named (`::validate_redirect`): the files whose symbol of that name would resolve.
      const named = [...mapping.catalog.values()].filter((one) => one.scan.symbols.some((candidate) => candidate.id === id)).map((one) => `\`${codeFile(mapping, one.path)}::${id}\``);
      return { problem: `A symbol is named with its file, as path::name.${named.length ? ` Did you mean ${named.slice(0, 3).join(", ")}${named.length > 3 ? ` (${named.length} files define it)` : ""}?` : ` No file PAL reads defines ${id}.`}` };
    }
    if (!file) {
      // A file whose extension the adapter keeps in module ids: `@frontend/Panel.widget::shareTodo`.
      const base = text.slice(0, at).replace(/^@[^/]+\//, "");
      // The extensions an adapter keeps in module ids (its component formats): the adapter declares them.
      const kept = (path: string) => mapping.index.adapterFor(path)?.exactModuleExtensions ?? [];
      const withExtension = [...mapping.catalog.keys()].find((path) => path.replace(/\.[^./]+$/, "").endsWith(`/${base}`) &&
        kept(path).includes(path.slice(path.lastIndexOf("."))));
      // A file named by its bare module (`PlaylistPolicy::edit`): the full path that would resolve.
      const byName = withExtension ? null : [...mapping.catalog.keys()].filter((path) => path.replace(/\.[^./]+$/, "").endsWith(`/${base}`) || path.replace(/\.[^./]+$/, "") === base);
      return { problem: `\`${text.slice(0, at)}\` is not a code file or module PAL reads.${withExtension ? ` A component keeps its extension: ${codeFile(mapping, withExtension)}::${text.slice(at + 2)}.` : byName?.length ? ` Did you mean ${byName.slice(0, 3).map((path) => `\`${codeFile(mapping, path)}::${text.slice(at + 2)}\``).join(", ")}?` : "\n  List (the files PAL maps): pal-cli survey"}` };
    }
    const symbol = file.scan.symbols.find((candidate) => candidate.id === id);
    if (symbol) return { kind: "symbol", path: file.path, symbol };
    // `file::method` for the one method of that name in the file (`PlaylistCollaborationService.acceptUsingToken`).
    const only = file.scan.symbols.filter((candidate) => candidate.id.endsWith(`.${id}`));
    if (only.length === 1) return { kind: "symbol", path: file.path, symbol: only[0]! };
    // A nested function or method is named with its container: suggest those that end with the name.
    const qualified = file.scan.symbols.filter((candidate) => candidate.id.endsWith(`.${id}`)).map((candidate) => `\`${candidate.id}\``);
    // A typo (`shwo`): the symbols whose own name is near it.
    const near = qualified.length ? [] : file.scan.symbols.filter((candidate) => editDistance(candidate.name, id.split(".").at(-1)!) <= 2).map((candidate) => `\`${codeFile(mapping, file.path)}::${candidate.id}\``);
    // Neither: the other files that define it, by place; one is the one meant.
    const elsewhere = qualified.length || near.length ? [] : [...mapping.catalog.values()].filter((other) => other !== file)
      .flatMap((other) => other.scan.symbols.filter((candidate) => candidate.id === id).map((candidate) => ({ file: other, symbol: candidate })));
    const defined = elsewhere.length === 1 ? ` Did you mean \`${codeFile(mapping, elsewhere[0]!.file.path)}::${id}\`?`
      : elsewhere.length ? ` ${elsewhere.length} files define it: ${elsewhere.map((one) => `${codeFile(mapping, one.file.path)}:${one.symbol.range.start.line}`).join(", ")}.` : "";
    return { problem: `\`${codeFile(mapping, file.path)}\` has no symbol \`${id}\`.${qualified.length ? ` Named with its container: ${qualified.slice(0, 4).join(", ")}.` : near.length ? ` Did you mean ${near.slice(0, 3).join(", ")}?` : defined}` };
  }
  const found = [...mapping.catalog.values()].filter((file) => !file.test).flatMap((file) => file.scan.symbols.filter((symbol) => symbol.id === text).map((symbol) => ({ file, symbol })));
  if (found.length === 1) return { kind: "symbol", path: found[0]!.file.path, symbol: found[0]!.symbol };
  if (found.length === 0) {
    // A method is named with its class: suggest the qualified names that end with it.
    const matches = [...mapping.catalog.values()].filter((file) => !file.test)
      .flatMap((file) => file.scan.symbols.filter((symbol) => symbol.id.endsWith(`.${text}`)).map((symbol) => ({ file, symbol })));
    // One method or nested function of that name: it is the one meant.
    if (matches.length === 1) return { kind: "symbol", path: matches[0]!.file.path, symbol: matches[0]!.symbol };
    const qualified = matches.map(({ symbol }) => symbol.id);
    // A typo (delete_items for delete_item): the nearest names, when one is close.
    const near = qualified.length ? [] : [...new Set([...mapping.catalog.values()].filter((file) => !file.test).flatMap((file) => file.scan.symbols.map((symbol) => symbol.id))
      .filter((id) => Math.abs(id.length - text.length) <= 2 && editDistance(id, text) <= 2))].sort((a, b) => editDistance(a, text) - editDistance(b, text)).slice(0, 3);
    return { problem: `No file PAL reads has a symbol \`${text}\`.${qualified.length ? ` Methods are named with their class: ${[...new Set(qualified)].slice(0, 4).map((id) => `\`${id}\``).join(", ")}.` : ""}${near.length ? ` Did you mean ${near.map((id) => `\`${id}\``).join(", ")}?` : ""}${!qualified.length && /^[a-z][\w ]*$/i.test(text) ? ` A target is a file, symbol or '!slug', not a search word.\n  See (intents by their words): pal-cli decisions --match '${text}'` : ""}` };
  }
  return { ambiguous: true, problem: `\`${text}\` is a symbol of several files; write one of ${found.map(({ file, symbol }) => `\`${symbolId(mapping, file.path, symbol.id)}\``).join(", ")}.` };
}

/** Resolve an explicit PAL declaration ID or a real-code symbol. */
export function resolveRefSymbol(mapping: Mapping, text: string): ReturnType<typeof resolveSymbol> {
  text = dottedSymbol(mapping, text);
  const at = text.lastIndexOf("::");
  if (at < 0) return resolveSymbol(mapping, text);
  const file = text.slice(0, at);
  const name = text.slice(at + 2);
  const declaration = mapping.index.declarations.get(text)
    ?? (file.endsWith(".pal") ? mapping.declarations.find((item) => item.file === file && item.qualifiedName === name) : undefined);
  if (!declaration) return resolveSymbol(mapping, text);
  const mapped = declaration.symbol && mapping.index.symbol(declaration.symbol);
  return mapped ? { kind: "symbol", path: mapped.file, symbol: mapped.symbol }
    : { problem: `PAL declaration \`${text}\` has no mapped symbol.` };
}

/**
 * A line of a PAL file as a target: the rule whose block (head, wording, `^^` and `??` lines) holds it; else the
 * innermost declaration whose block holds it, as the code symbol it maps to; else the whole PAL file (a line outside
 * every declaration, or a declaration with no code yet).
 */
function palLine(mapping: Mapping, file: WorkspaceFile, at: number): Target | { problem: string } {
  const lines = (mapping.workspace.tree.read(file.path)?.toString("utf8") ?? "").replace(/\n$/, "").split("\n").length;
  if (at < 1 || at > lines) return { problem: `the file has ${lines} lines.\n  Open (its last line): pal-cli context ${file.path}:${lines}` };
  const holds = (start: number, node: object) => start <= at && at <= Math.max(start, endOf(file.parse, node));
  const innermost = <T>(items: readonly T[], start: (item: T) => number) => [...items].sort((a, b) => start(b) - start(a))[0];
  const intent = innermost(mapping.intents.intents.filter((item) => item.file === file.path && holds(item.intent.pos.line, item.intent)), (item) => item.intent.pos.line);
  if (intent) return { kind: "intent", slug: intent.slug };
  const declaration = innermost(mapping.declarations.filter((item) => item.file === file.path && holds(item.node.pos.line, item.node)), (item) => item.node.pos.line);
  const mapped = declaration?.symbol ? mapping.index.symbol(declaration.symbol) : null;
  return mapped ? { kind: "symbol", path: mapped.file, symbol: mapped.symbol } : { kind: "pal", path: file.path, dir: false };
}

/** A catalogued file by its repository path or `@<alias>/…` form, with or without its extension. */
function realFile(mapping: Mapping, text: string): CatalogFile | null {
  const exact = mapping.catalog.get(trimmed(repoFile(mapping, text)));
  if (exact) return exact;
  for (const file of mapping.catalog.values()) {
    if (moduleId(mapping, file.path) === text || moduleId(mapping, codeFile(mapping, file.path)) === text) return file;
  }
  return null;
}

function trimmed(path: string): string {
  const normal = path.replace(/^\.\//, "").replace(/\/+$/, "");
  return normal === "" ? "." : normal;
}

/** Whether a real file is the target's or lies in its directory. */
function inPath(target: { path: string; dir: boolean }, file: string): boolean {
  return target.dir ? target.path === "." || file.startsWith(`${target.path}/`) : file === target.path;
}

/**
 * Whether a worklist item touches the target: its real-code location, the
 * real file its PAL file covers, its PAL file, its symbol, or its intent and
 * governing intents.
 */
export function touches(mapping: Mapping, target: Target, item: Pick<WorkItem, "pal" | "code" | "intent" | "governing_intents" | "impacts">): boolean {
  const code = item.code ? { file: repoFile(mapping, item.code.file), symbol: item.code.symbol, range: item.code.range } : null;
  switch (target.kind) {
    case "intent":
      // An item about one rule (an enforcement point of [x]) belongs to that rule only, not to every module rule of its file.
      if (item.intent) return item.intent.slug === target.slug || item.impacts?.some(({ slug }) => slug === target.slug) === true;
      return item.governing_intents.includes(target.slug) || item.impacts?.some(({ slug }) => slug === target.slug) === true;
    case "pal":
      return item.pal !== undefined && inPath(target, item.pal.file);
    case "path":
      return (code !== null && inPath(target, code.file)) || covers(mapping, item.pal, (file) => inPath(target, file));
    case "line":
      if (code) return code.file === target.path && (code.range === null || (code.range[0] <= target.line && target.line <= code.range[1]));
      return covers(mapping, item.pal, (file) => file === target.path);
    case "symbol": {
      const id = symbolId(mapping, target.path, target.symbol.id);
      if (code?.symbol === id) return true;
      if (code && code.file === target.path && code.range) return target.symbol.range.start.line <= code.range[0] && code.range[1] <= target.symbol.range.end.line;
      const declaration = item.pal ? mapping.index.declarations.get(item.pal.decl) : undefined;
      return declaration?.symbol?.file === target.path && declaration.symbol.id === target.symbol.id;
    }
  }
}

/** Whether a PAL change touches the target: through its PAL file, the file that covers, the symbol its declaration maps to, or the intents its unit declares. */
export function changeTouches(mapping: Mapping, target: Target, change: PalChange): boolean {
  switch (target.kind) {
    case "intent":
      return mapping.intents.intents.some((intent) => intent.slug === target.slug && (intent.block === change.pal.decl || (intent.file === change.pal.file && unitOf(mapping, intent.block) === change.pal.decl)));
    case "pal":
      return inPath(target, change.pal.file);
    case "path":
      return covers(mapping, change.pal, (file) => inPath(target, file));
    case "line":
    case "symbol": {
      const declaration = mapping.index.declarations.get(change.pal.decl);
      const symbol = declaration?.symbol ? mapping.index.symbol(declaration.symbol)?.symbol : null;
      if (target.kind === "symbol") return declaration?.symbol?.file === target.path && declaration.symbol.id === target.symbol.id;
      if (symbol) return declaration!.symbol!.file === target.path && symbol.range.start.line <= target.line && target.line <= symbol.range.end.line;
      return !declaration && covers(mapping, change.pal, (file) => file === target.path);
    }
  }
}

/** The declaration with a block that holds `decl`, or `decl` itself. */
function unitOf(mapping: Mapping, decl: string): string {
  for (let declaration = mapping.index.declarations.get(decl); declaration; declaration = declaration.parent ? mapping.index.declarations.get(declaration.parent) : undefined) {
    if ("body" in declaration.node) return declaration.id;
  }
  return decl;
}

function covers(mapping: Mapping, pal: PalLocation | undefined, test: (file: string) => boolean): boolean {
  if (!pal) return false;
  const file = mapping.workspace.files.find((file) => file.path === pal.file);
  const covered = file?.covers ?? file?.expected;
  return covered !== null && covered !== undefined && test(covered);
}

/** The real file a PAL diagnostic concerns, including a module that is not implemented yet. */
export function diagnosticPath(mapping: Mapping, item: Pick<Diagnostic, "file">): string | null {
  if (!item.file) return null;
  const file = repoFile(mapping, item.file);
  const pal = mapping.workspace.files.find((candidate) => candidate.path === file);
  return pal?.covers ?? pal?.expected ?? file;
}

/**
 * Whether a diagnostic is the target's own, the scope that check, status and a scoped verify speak for: in a file of
 * the scope (a PAL file by the code it covers), about an intent the target names, in a map the scope holds, or a
 * reason the scope's own result cannot be read (a configuration fault, a finding with no file, a map above the scope
 * that does not parse: the scope inherits its intents). A finding elsewhere, a syntax error of another PAL file
 * included, is the workspace's: a scoped verify counts it apart and its verdict does not include it.
 */
export function diagnosticTouches(mapping: Mapping, target: Target | null, item: Diagnostic): boolean {
  if (target === null || !item.file || /^E0/.test(item.code)) return true;
  const places = [repoFile(mapping, item.file)];
  // A duplicate slug is reported at its second intent and names the first: either place makes it the scope's.
  const first = item.code === "E201" ? /`([^`\s]+):\d+`/.exec(item.message)?.[1] : undefined;
  if (first) places.push(first);
  return places.some((file) => placeTouches(mapping, target, item, file));
}

function placeTouches(mapping: Mapping, target: Target, item: Diagnostic, file: string): boolean {
  const code = diagnosticPath(mapping, { file }) ?? file;
  const syntax = /^E1/.test(item.code);
  const named = (slug: string) => item.message.includes(`[${slug}]`) || item.message.includes(`${slug}/`) || item.message.includes(`\`${slug}\``);
  // The places an intent target stands for: its PAL file, its marked code, its enforcement points, its proof tests.
  const intentFiles = target.kind === "intent" ? mapping.intents.intents.filter((intent) => intent.slug === target.slug)
    .flatMap((intent) => [intent.file, ...intent.spans.map((span) => span.file), ...intent.points.map((point) => point.file), ...intent.cases.flatMap((one) => one.tests.map((test) => test.file))]) : [];
  const pal = mapping.workspace.files.find((candidate) => candidate.path === file);
  if (pal && !pal.covers && !pal.expected && pal.role !== "module") {
    // A map: the scope's when the scope holds it or names one of its intents; a map above the scope only when it does
    // not parse.
    if (target.kind === "intent") return named(target.slug) || (syntax && intentFiles.some((path) => mapAbove(mapping, pal, { kind: "pal", path, dir: false })));
    if ((target.kind === "pal" || target.kind === "path") && inPath(target, file)) return true;
    return mapAbove(mapping, pal, target, !syntax);
  }
  if (target.kind === "intent") return named(target.slug) || intentFiles.some((path) => path === file || path === code);
  if (target.kind === "pal") {
    if (inPath(target, file)) return true;
    return mapping.workspace.files.some((pal) => inPath(target, pal.path) && (pal.covers === file || pal.expected === file));
  }
  return inPath({ path: target.path, dir: target.kind === "path" && target.dir }, file)
    || inPath({ path: target.path, dir: target.kind === "path" && target.dir }, code);
}

/**
 * Whether a map governs the target: the workspace map every target, a source's or package's map the targets in its
 * folder. `whole`: only when the target holds the whole folder the map governs (a directory around it), so that a
 * finding of the map that is no syntax error is the target's own.
 */
function mapAbove(mapping: Mapping, pal: WorkspaceFile, target: Exclude<Target, { kind: "intent" }>, whole = false): boolean {
  const dir = (target.kind === "path" || target.kind === "pal") && target.dir;
  if (pal.role === "workspace") return !whole || (dir && target.path === ".");
  const source = mapping.workspace.config?.sources.find((source) => source.alias === pal.source);
  if (!source) return false;
  const suffix = pal.path.slice(source.pal.length + 1).split("/").slice(0, -1).join("/");
  const base = target.kind === "pal" ? source.pal : source.path;
  const scope = suffix ? `${base}/${suffix}` : base;
  const holds = dir && (target.path === "." || target.path === scope || scope.startsWith(`${target.path}/`));
  if (whole) return holds;
  return holds || scope === "." || target.path === scope || target.path.startsWith(`${scope}/`);
}

/** A word quoted for the shell, as the examples write it. */
function shellQuote(word: string): string {
  return `'${word.replace(/'/g, "'\\''")}'`;
}

/** A case a rule does not have: said as a case, the near one named, and the command that lists the rule's cases. */
export function caseProblem(mapping: Mapping, slug: string, name: string): string {
  const cases = mapping.intents.intents.find((intent) => intent.slug === slug)?.cases.map(({ name: one }) => one) ?? [];
  const near = cases.filter((one) => editDistance(one, name) <= 2).sort((a, b) => editDistance(a, name) - editDistance(b, name))[0];
  return [`PAL has no case [${name}] in [${slug}].${near ? ` Did you mean '!${slug}/${near}'?` : ""}`, `  List (its cases): pal-cli decisions '!${slug}'`].join("\n");
}

/**
 * A test as the text prints it, `tests/x.py::Class::name` (its names joined as its language plugin's `testId` says), is
 * the symbol `tests/x.py::Class.name`.
 */
export function dottedSymbol(mapping: Mapping, text: string): string {
  const file = /^(.*?\.[A-Za-z]\w*)::(.+)$/.exec(text);
  if (!file) return text;
  const separator = (mapping.index.adapterFor(repoFile(mapping, file[1]!))?.testId ?? TEST_ID).separator;
  return separator && file[2]!.includes(separator) ? `${file[1]}::${file[2]!.replaceAll(separator, ".")}` : text;
}
