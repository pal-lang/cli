/** Directory projections shared by check and status. Counts always precede expansion and paging. */
import { isAbsolute, posix, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { codeFile } from "../engine/ids.js";
import type { Mapping } from "../engine/mapping.js";
import { diagnosticPath, type Target } from "../engine/targets.js";
import { CODES, type Diagnostic } from "../model/codes.js";
import { count } from "./output.js";
import { findRoot } from "./root.js";

export interface ReportOptions {
  depth?: number | undefined;
  files?: boolean | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
  details?: boolean | undefined;
}

export interface ReportNode {
  path: string;
  type: "directory" | "file" | "files" | "project";
  items: number;
  files: number;
  deeper?: number;
  entries?: ReportNode[];
  page?: { offset: number; limit: number; total: number; next: string | null; next_argv: string[] | null };
}

export interface ReportGroup {
  kind: string;
  message?: string;
  items: number;
  files: number;
  entries: ReportNode[];
}

export function reportProblem(options: ReportOptions & { code?: string | undefined }): string | null {
  if (options.depth !== undefined && (!Number.isSafeInteger(options.depth) || (options.depth !== -1 && options.depth < 1))) return "--depth must be a positive integer or -1";
  if (options.offset !== undefined && (!Number.isSafeInteger(options.offset) || options.offset < 0)) return "--offset must be a non-negative integer";
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) return "--limit must be a positive integer";
  if ((options.offset !== undefined || options.limit !== undefined) && !options.files) return "--offset and --limit require --files";
  if (options.code !== undefined && !Object.hasOwn(CODES, options.code)) return `unknown diagnostic code: ${options.code}`;
  return null;
}

export function detailView(target: Target | null, options: ReportOptions): boolean {
  return options.details === true || (target !== null && !((target.kind === "path" || target.kind === "pal") && target.dir));
}

/** PAL queries retain PAL paths; other queries browse the covered/expected code path once per finding. */
export function reportPath(mapping: Mapping, file: string | undefined, target: Target | null): string | null {
  if (!file) return null;
  if (target?.kind === "pal") {
    if (file.endsWith(".pal")) return file;
    return mapping.index.coveringPal.get(file)?.file.path ?? file;
  }
  const path = diagnosticPath(mapping, { file })!;
  return codeFile(mapping, path);
}

export function reportRoot(mapping: Mapping, target: Target | null): string {
  if (!target || target.kind === "intent") return "";
  if (target.kind === "pal") return target.dir ? target.path : posix.dirname(target.path);
  const source = mapping.workspace.config?.sources.find((source) => source.path === target.path);
  const path = (source ? `@${source.alias}` : codeFile(mapping, target.path)).replace(/\/$/, "");
  return target.kind === "path" && target.dir ? (path === "." ? "" : path) : posix.dirname(path);
}

export function shellWord(value: string): string {
  return /^[\w@./:=-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

type ReportArguments = Record<string, string | number | boolean | readonly string[]>;
export interface NavigationAction { cli: string; argv: string[] }
interface ReportCommand { command: "verify" | "audit"; root: string; rootRequired: boolean; arguments: ReportArguments; batch?: readonly string[] }

/** Preserve the original scope and verdict options in CLI navigation. */
export function reportCommand(command: "verify" | "audit", options: { complete?: boolean; requireCode?: boolean; code?: string | undefined; base?: string; byIntent?: boolean; depth?: number | undefined; root: string; cwd: string }, batch?: readonly string[]): ReportCommand {
  const rootRequired = realpathSync(findRoot(options.cwd)) !== realpathSync(options.root);
  return { command, root: options.root, rootRequired, ...(batch ? { batch } : {}), arguments: {
    ...(command === "verify" && !options.complete ? { design: true } : {}),
    ...(options.requireCode ? { "require-code": true } : {}),
    ...(options.base !== undefined ? { base: options.base } : {}),
    ...(options.code !== undefined ? { code: options.code } : {}),
    ...(options.byIntent ? { "by-intent": true } : {}),
    ...(options.depth !== undefined ? { depth: options.depth } : {}),
  } };
}

function rootFlags(command: ReportCommand): string[] {
  return command.rootRequired ? ["--root", command.root] : [];
}

function navigationAction(argv: string[]): NavigationAction {
  return { cli: argv.map(shellWord).join(" "), argv };
}

function reportAction(command: ReportCommand, extra: ReportArguments, anchorPath = true): NavigationAction {
  const values = { ...command.arguments, ...extra };
  if (anchorPath && typeof values.target === "string" && !values.target.startsWith("@") && !isAbsolute(values.target)) values.target = resolve(command.root, values.target);
  const args = ["pal-cli", command.command, ...rootFlags(command)];
  if (values.design) args.push("--design");
  if (values["require-code"]) args.push("--require-code");
  for (const key of ["base", "code", "depth"] as const) if (values[key] !== undefined) args.push(`--${key}`, String(values[key]));
  const targets: readonly string[] = typeof values.target === "string" ? [values.target] : Array.isArray(values.target) ? values.target : [];
  const view: string[] = [];
  for (const key of ["files", "details", "by-intent"] as const) if (values[key]) view.push(`--${key}`);
  for (const key of ["offset", "limit"] as const) if (values[key] !== undefined) view.push(`--${key}`, String(values[key]));
  if (targets.some((target) => target.startsWith("-"))) args.push(...view, "--", ...targets);
  else args.push(...targets, ...view);
  return navigationAction(args);
}

export interface ReportNavigation { next?: NavigationAction; help: NavigationAction }

/** One useful step and one reference link, regardless of how many findings the response holds. */
export function reportNavigation(groups: readonly ReportGroup[], command: ReportCommand, scope?: string | readonly string[]): ReportNavigation {
  const help = navigationAction(["pal-cli", ...rootFlags(command), "docs", "workflow/cli"]);
  const choose = (nodes: readonly ReportNode[]): ReportArguments | null => {
    for (const node of nodes) {
      if (node.type === "file") return { target: node.path };
      if (node.type === "files") {
        const file = node.entries?.find((entry) => entry.type === "file");
        if (file) return { target: file.path };
        return { target: node.path, files: true, ...(node.page ? { offset: 0, limit: node.page.limit } : {}) };
      }
      if (node.type === "directory") return { target: node.path, files: true };
      if (node.type === "project") return { ...(scope !== undefined ? { target: scope } : {}), details: true };
    }
    return null;
  };
  for (const group of groups) {
    const selected = choose(group.entries);
    if (selected) {
      const code = command.command === "verify" && command.arguments.code === undefined ? { code: group.kind } : {};
      return { next: reportAction(command, { ...code, ...selected }, !selected.details), help };
    }
  }
  return { help };
}

export function navigationLines(navigation: ReportNavigation): string[] {
  return ["", ...(navigation.next ? [`Next: ${navigation.next.cli}`] : []), `Commands and flags: ${navigation.help.cli}`];
}

interface Tree { path: string; direct: Map<string, number>; children: Map<string, Tree>; items: number; files: number; height: number }
const tree = (path: string): Tree => ({ path, direct: new Map(), children: new Map(), items: 0, files: 0, height: 0 });
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function groupReport<T>(items: readonly T[], kindOf: (item: T) => string, fileOf: (item: T) => string | null, root: string, options: ReportOptions, command: ReportCommand, message?: (kind: string) => string): ReportGroup[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const kind = kindOf(item);
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind)!.push(item);
  }
  return [...groups].sort(([a], [b]) => order(a, b)).map(([kind, members]) => {
    const top = tree(root);
    const external = tree("");
    let project = 0;
    const unique = new Set<string>();
    for (const item of members) {
      const file = fileOf(item);
      if (file === null) { project++; continue; }
      unique.add(file);
      const within = !root || file.startsWith(`${root}/`);
      let node = within ? top : external;
      const parts = (root && within ? file.slice(root.length + 1) : file).split("/");
      const name = parts.pop()!;
      for (const part of parts) {
        if (!node.children.has(part)) node.children.set(part, tree(node.path ? `${node.path}/${part}` : part));
        node = node.children.get(part)!;
      }
      node.direct.set(name, (node.direct.get(name) ?? 0) + 1);
    }
    const total = (node: Tree): void => {
      node.items = [...node.direct.values()].reduce((a, b) => a + b, 0);
      node.files = node.direct.size;
      for (const child of node.children.values()) {
        total(child);
        node.items += child.items; node.files += child.files;
        node.height = Math.max(node.height, child.height + 1);
      }
    };
    total(top); total(external);
    const depth = options.depth ?? 1;
    const expand = (node: Tree, level: number): ReportNode[] => {
      const entries: ReportNode[] = [];
      if (node.direct.size) {
        if (options.files) {
          const offset = options.offset ?? 0; const limit = options.limit ?? 50;
          const sorted = [...node.direct].sort(([a], [b]) => order(a, b));
          const shown = sorted.slice(offset, offset + limit);
          const next = offset + limit < sorted.length
            ? reportAction(command, { target: command.batch ?? (node.path || "."), files: true, offset: offset + limit, limit }, !command.batch)
            : null;
          entries.push({ path: node.path || ".", type: "files", items: [...node.direct.values()].reduce((a, b) => a + b, 0), files: node.direct.size,
            page: { offset, limit, total: sorted.length, next: next?.cli ?? null, next_argv: next?.argv ?? null }, entries: shown.map(([name, n]) => ({ path: node.path ? `${node.path}/${name}` : name, type: "file", items: n, files: 1 })) });
        } else entries.push({ path: node.path || ".", type: "files", items: [...node.direct.values()].reduce((a, b) => a + b, 0), files: node.direct.size });
      }
      for (const child of [...node.children.values()].sort((a, b) => order(a.path, b.path))) {
        const open = depth === -1 || level < depth;
        entries.push({ path: child.path, type: "directory", items: child.items, files: child.files,
          ...(open ? { entries: expand(child, level + 1) } : { deeper: child.height, ...(options.files && child.direct.size ? { entries: expand({ ...child, children: new Map() }, level + 1) } : {}) }) });
      }
      return entries;
    };
    const entries = expand(top, 1);
    if (external.items) entries.push(...expand(external, 1));
    if (project) entries.push({ path: "[project]", type: "project", items: project, files: 0 });
    return { kind, ...(message ? { message: message(kind) } : {}), items: members.length, files: unique.size, entries };
  });
}

export function diagnosticGroups(mapping: Mapping, items: readonly Diagnostic[], target: Target | null, options: ReportOptions, command: ReportCommand): ReportGroup[] {
  return groupReport(items, (item) => item.code, (item) => reportPath(mapping, item.file, target), reportRoot(mapping, target), options, command, (code) => CODES[code as keyof typeof CODES]);
}

/** The groups by folder; `withMessage` false: the code alone heads a group (its message is printed above it). */
export function reportLines(groups: readonly ReportGroup[], withMessage = true): string[] {
  const lines: string[] = [];
  const nodes = (entries: readonly ReportNode[], indent: string): void => {
    for (const node of entries) {
      const label = node.type === "files" ? "(files directly in this folder)" : node.path + (node.type === "directory" ? "/" : "");
      // How much lies below a folder not opened here, in plain words.
      const deeper = node.deeper === undefined || node.deeper === 0 ? "" : ` · ${count(node.deeper, "more folder level")} below`;
      lines.push(`${indent}${label}  ${count(node.items, "item")}, ${count(node.files, "file")}${deeper}`);
      if (node.page) {
        const shown = node.entries?.length ?? 0;
        lines.push(`${indent}  files ${shown ? node.page.offset + 1 : 0}-${shown ? node.page.offset + shown : 0} of ${node.page.total}`);
      }
      if (node.entries) nodes(node.entries, `${indent}  `);
      if (node.page?.next) lines.push(`${indent}  next: ${node.page.next}`);
    }
  };
  for (const group of groups) {
    lines.push(`  ${group.kind}${group.message && withMessage ? ` — ${group.message}` : ""} (${count(group.items, "item")}, ${count(group.files, "file")})`);
    nodes(group.entries, "    ");
  }
  return lines;
}
