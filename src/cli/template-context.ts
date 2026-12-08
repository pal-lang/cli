/**
 * `pal-cli context <template>` (or a line of one), and the lines other commands print about templates and the links
 * between entries: what renders a template, what it pulls in and what pulls it in, and each request it makes with the
 * entry it reaches, that entry's guards as written and the intents marked in them. Every link is a hard one: a literal
 * path matched to one entry, a literal name resolved under the roots; the rest is counted and placed as not followed.
 */
import type { SymbolRef } from "../engine/declarations.js";
import type { EntryPoint } from "../engine/entry-points.js";
import { lastLine } from "../engine/intents.js";
import { writtenWords } from "../engine/conditions.js";
import type { Mapping } from "../engine/mapping.js";
import { entriesReaching } from "../engine/structure.js";
import { entryPoints, guardsOf, httpOf } from "../engine/entry-points.js";
import { codeFile, repoFile } from "../engine/ids.js";
import { bridgeLinksInto, entryOf, hasTemplates, type LinkInto, linksInto, nearEntries, outboundFrom, type PathLink, pulledIn, pullersOf, reachedFrom, RENDER_DEPTH, rendersOf, sourceCallees, templateOf } from "../engine/templates.js";
import { siteBridge } from "../engine/bridge-links.js";
import { bridgesOf } from "../engine/bridges.js";
import { BRIDGE_STEP, bridgeRows, bridgeWords, wholeRows } from "./bridge-words.js";
import { servesHttp } from "./render.js";
import { shellWord } from "./reporting.js";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A link as the JSON of a template carries it: the facts kept for a declared bridge (`based`, `parts`) are the bridges lens's. */
const asLinked = ({ based: _based, parts: _parts, ...link }: PathLink): PathLink => link;

/** The JSON fields of a template: its facts, what renders it and what pulls it in. */
export function templateFields(mapping: Mapping, path: string): Record<string, unknown> {
  const template = templateOf(mapping, path);
  return { template: template ? { ...template, requests: template.requests.map(asLinked) } : template,
    rendered_by: rendersOf(mapping, path).map((render) => ({ ...render, handed: render.handed.map(asLinked) })), pulled_in_by: pullersOf(mapping, path) };
}

/** The intents with a marker span starting in a definition's own lines. */
export function markedIn(mapping: Mapping, ref: SymbolRef): string[] {
  const symbol = mapping.index.symbol(ref)?.symbol;
  if (!symbol) return [];
  const [from, to] = [symbol.range.start.line, lastLine(symbol.range)];
  return [...new Set(mapping.intents.intents.filter((intent) => intent.spans.some((span) => span.from === "marker" && span.file === ref.file && span.start >= from && span.start <= to)).map((intent) => intent.slug))];
}

/** A definition as printed: `name (path:line)`. */
export function placed(mapping: Mapping, ref: SymbolRef): string {
  const line = mapping.index.symbol(ref)?.symbol.range.start.line;
  return `${ref.id} (${ref.file}${line ? `:${line}` : ""})`;
}

/** An entry as printed: its label, place and handler. */
export const entryWords = (entry: EntryPoint): string => `${entry.label}   ${entry.file}:${entry.range.start.line}${entry.handler ? `   ${entry.handler.id}` : ""}`;

/** What runs first for an entry, as written, and the intents marked in its handler and in what runs first. */
export function firstWords(mapping: Mapping, entry: EntryPoint): string {
  const guards = guardsOf(entry).map((guard) => placed(mapping, guard));
  const intents = [...new Set([...(entry.handler ? markedIn(mapping, entry.handler) : []), ...guardsOf(entry).flatMap((guard) => markedIn(mapping, guard))])];
  return `${guards.length ? `runs first: ${guards.join(", ")}` : "no guard runs first"} · ${intents.length ? `intents marked: ${intents.map((slug) => `[${slug}]`).join(" ")}` : "no intent marked"}`;
}

/**
 * A request as written: kind, method and path; a path written through a name bound once to it says the name and where
 * it is bound (`redirect GET /login?{…} through login_url, bound at app/x.py:185`).
 */
export const askedWords = (link: Pick<PathLink, "kind" | "method" | "path" | "bound" | "defaulted">): string =>
  `${link.kind}${link.method ? ` ${link.method}` : ""} ${link.path.replace(/\s+/g, " ")}${link.bound ? ` through ${link.bound.name}, bound at ${link.bound.file}:${link.bound.line}` : ""}${link.defaulted
    ? ` through ${link.defaulted.name}, ${link.defaulted.passed ? "its default" : "handed by its default"} at ${link.defaulted.file}:${link.defaulted.line}` : ""}`;

/** Why a link with a literal default is not followed: calls pass their own value, or match the routine by name only. */
export const defaultWhy = (link: Pick<PathLink, "defaulted">): string | null => (link.defaulted?.passed?.length
  ? `the default is one of its values: ${link.defaulted.passed.length === 1 ? "1 call passes its own or matches by name only" : `${link.defaulted.passed.length} calls pass their own or match by name only`} (${link.defaulted.passed[0]})` : null);

/**
 * A link made certain by its framework's route order: ` (declared before /items/{item_id})`, the paths of the
 * routes it was chosen over; empty for any other link.
 */
export function overWords(mapping: Mapping, link: Pick<PathLink, "over">): string {
  if (!link.over?.length) return "";
  const paths = link.over.map((key) => { const entry = entryOf(mapping, key); return entry?.http?.path ?? entry?.label ?? key; });
  return ` (declared before ${[...new Set(paths)].join(", ")}, which the path also matches)`;
}

/** The conditions written around a request, as written: `inside: if x (path:79)`. */
export const conditionWords = (path: string, link: Pick<PathLink, "conditions">): string | null =>
  link.conditions?.length ? `inside: ${link.conditions.map((one) => `${one.text} (${path}:${one.line})`).join(", then ")}` : null;

/** What a declared bridge says of a link written at `path` (one it does not match to one entry by itself); `null` for none. */
export const linkBridge = (mapping: Mapping, path: string, link: PathLink) => (link.built || link.entries.length !== 1 ? siteBridge(mapping, { file: path, line: link.line, path: link.path }) : null);

/** The step to the bridges lens, under a block that printed a bridged row: its rows' indent, then the instruction. */
export const bridgeStep = (indent: string): string => `${indent}${BRIDGE_STEP.label} (${BRIDGE_STEP.what}): ${BRIDGE_STEP.command}`;

/** One request's lines: as written, then the entry it reaches with what runs first, or why it reaches none. */
export function requestLines(mapping: Mapping, path: string, link: PathLink, alias: string, indent: string, brief = false, said?: Set<string>): string[] {
  const bridge = linkBridge(mapping, path, link);
  // A site a declared bridge matches: its address as written whole on its row (the name it was read through after it).
  const head = bridge ? wholeRows(`${indent}${path}:${link.line}  ${link.kind}${link.method ? ` ${link.method}` : ""} `, link.path, `${indent}  `,
    link.bound ? ` through ${link.bound.name}, bound at ${link.bound.file}:${link.bound.line}` : "") : [`${indent}${path}:${link.line}  ${askedWords(link)}`];
  const condition = conditionWords(path, link);
  const under = `${indent}  `;
  const out = [...head, ...(condition ? [`${under}${condition}`, ...writtenWords(mapping, link.conditions ?? [], said).map((line) => `${under}  ${line}`)] : [])];
  if (bridge) {
    if (bridge.state !== "resolved") return [...out, ...bridgeRows(mapping, bridge, under)];
    const entry = entryOf(mapping, bridge.entries[0]!);
    if (!entry) return out;
    return [...out, `${under}-> ${entry.label} ${bridgeWords(mapping, bridge)}`, `${under}   ${entry.handler ? `handler ${entry.handler.id}   ` : ""}${entry.file}:${entry.range.start.line}`, ...(brief ? [] : [`${under}   ${firstWords(mapping, entry)}`])];
  }
  if (link.built) return [...out, `${under}not followed: ${defaultWhy(link) ?? "the path is built at run time"}`];
  // Written by an entry's name: the entries the framework gives that name.
  if (link.name !== undefined && !link.entries.length) return [...out, `${under}names no entry: no entry has the name ${link.name}`];
  if (link.name !== undefined && link.entries.length > 1) return [...out, `${under}several entries have the name ${link.name}, none certain: ${link.entries.map((key) => entryOf(mapping, key)?.label ?? key).join(", ")}`];
  if (!link.entries.length) {
    const near = nearEntries(mapping, link, alias)[0];
    return [...out, `${under}no entry has this path${near ? `; one differs by a trailing /: ${near.label} (${near.file}:${near.range.start.line})` : ""}`];
  }
  if (link.entries.length > 1) return [...out, `${under}several entries match, none certain: ${link.entries.map((key) => entryOf(mapping, key)?.label ?? key).join(", ")}`];
  const entry = entryOf(mapping, link.entries[0]!);
  if (!entry) return out;
  return [...out, `${under}-> ${entry.label}${overWords(mapping, link)}`, `${under}   ${entry.handler ? `handler ${entry.handler.id}   ` : ""}${entry.file}:${entry.range.start.line}`, ...(brief ? [] : [`${under}   ${firstWords(mapping, entry)}`])];
}

/** The repository path of a template a context input names (`app/templates/x.html`, `:12`, a range); `null` for any other input. */
export function templateInput(mapping: Mapping, path: string): { path: string; line: number | null } | null {
  const match = /^(.*?)(?::(\d+)(?:-\d+)?)?$/.exec(path);
  const file = match?.[1] ?? path;
  return templateOf(mapping, file) ? { path: file, line: match?.[2] ? Number(match[2]) : null } : null;
}

/**
 * The briefing on one template: what it is, what renders it and the entries that reach that render (with the links
 * into those entries), what it pulls in and what pulls it in, and its requests with their entries. A line narrows the
 * requests to the one written there.
 */
export function templateBriefing(mapping: Mapping, path: string, line: number | null, brief: boolean): string {
  const template = templateOf(mapping, path)!;
  // A label column ten wide: the briefing's labels name what links the template (RENDERED BY, PULLS IN).
  const label = (name: string, text: string) => `${name.padEnd(10)}${text}`;
  const more = (text: string) => `          ${text}`;
  const out = [label("TARGET", `${path}${line ? `:${line}` : ""}   a template, read by tpl-engine ${template.engine} (${plural(template.lines, "line")})`)];
  // The dotted names of conditions already said to be written in code: each is said once.
  const said = new Set<string>();
  // What renders it, and the entries that reach each render.
  const renders = rendersOf(mapping, path);
  const pullers = pullersOf(mapping, path);
  if (!renders.length) out.push(label("RENDERED", pullers.length ? "by no render in code: other templates pull it in (PULLED IN)" : "by no render in code, and no template pulls it in: nothing PAL reads uses it"));
  else {
    out.push(label("RENDERED", `by ${plural(renders.length, "render")} in code, each with the entries that reach it within ${RENDER_DEPTH} certain calls up (the intents: those marked in an entry's handler and in what runs first)`));
    for (const render of renders) {
      out.push(more(`${render.file}:${render.line}  ${render.in ?? "(top level)"} renders "${render.name}"`));
      if (!render.in) continue;
      const reached = entriesReaching(mapping, { file: render.file, id: render.in }, false);
      const rows = (reached?.rows ?? []).filter((row) => row.hops <= RENDER_DEPTH);
      const shown = brief ? [] : rows.slice(0, 3);
      for (const row of shown) {
        const entry = entryCandidates(mapping, row.file, row.line)[0];
        out.push(more(`  entry ${row.label}   ${repoFile(mapping, row.file)}:${row.line}${row.hops > 1 ? ` (${plural(row.hops - 1, "call")} from its handler)` : row.guard ? " (it runs first)" : " (its handler)"}`));
        if (!entry) continue;
        out.push(more(`    ${firstWords(mapping, entry)}`));
        for (const into of linksInto(mapping, entry).slice(0, 3)) {
          const where = into.template ?? into.file;
          const condition = conditionWords(where, into);
          out.push(more(`    ${into.template ? "linked from" : into.kind === "redirect" ? "redirected to from" : "handed to a template at"} ${where}:${into.line}  ${askedWords(into)}`), ...(condition ? [more(`      ${condition}`)] : []),
            ...(condition && into.template ? writtenWords(mapping, into.conditions ?? [], said).map((line) => more(`        ${line}`)) : []));
        }
        const links = linksInto(mapping, entry).length;
        if (links > 3) out.push(more(`    … ${links - 3} more links into it: pal-cli refs ${shellWord(`${entry.handler!.file}::${entry.handler!.id}`)} --up`));
      }
      if (rows.length > shown.length) out.push(more(`  … ${plural(rows.length - shown.length, "more entry", "more entries")}: pal-cli refs ${shellWord(`${render.file}::${render.in}`)} --up all --code`));
    }
  }
  // What it pulls in, as written, and what pulls it in.
  if (template.pulls.length) {
    out.push(label("PULLS IN", `${plural(template.pulls.length, "template")}, each by the file its written name resolves to`));
    for (const pull of brief ? [] : template.pulls) out.push(more(`${path}:${pull.line}  ${pull.kind} ${pull.template ?? `${pull.name !== null ? `"${pull.name}"` : pull.text}: ${pull.name === null ? "not followed, the name is built at run time" : pull.candidates ? `several files: ${pull.candidates.join(", ")}` : "no template under the roots has this name"}`}`));
    const through = pulledIn(mapping, path).filter((one) => !template.pulls.some((pull) => pull.template === one));
    if (through.length) out.push(more(`and through them: ${through.slice(0, 4).join(", ")}${through.length > 4 ? `, … ${through.length - 4} more` : ""}`));
  } else out.push(label("PULLS IN", "nothing"));
  out.push(label("PULLED IN", pullers.length ? `by ${plural(pullers.length, "template")}: ${pullers.slice(0, 4).map((one) => `${one.template}:${one.pull.line}`).join(", ")}${pullers.length > 4 ? `, … ${pullers.length - 4} more` : ""}` : "by no template"));
  // Its requests, each with its entry.
  const requests = template.requests.filter((one) => line === null || one.line === line);
  const certain = requests.filter((one) => one.entries.length === 1).length;
  if (!template.requests.length) out.push(label("REQUESTS", "none: no form action, link or fetch with a path"));
  else if (!requests.length) out.push(label("REQUESTS", `none written at line ${line}; the template has ${plural(template.requests.length, "request")}: pal-cli context ${path}`));
  else {
    const byName = requests.some((one) => one.name !== undefined) ? "; or an entry's name written as a literal" : "";
    // A bridge link is counted apart from the certain ones.
    const bridged = requests.filter((one) => { const found = linkBridge(mapping, path, one); return found?.state === "resolved"; }).length;
    out.push(label("REQUESTS", `${plural(requests.length, "request")}${line ? ` at line ${line}` : ""}, as written; ${certain} reach${certain === 1 ? "es" : ""} one entry each (a literal path and method, matched as tests' requests are${byName})${bridged ? `; ${bridged} more ${bridged === 1 ? "reaches" : "reach"} one by a bridge link` : ""}`));
    for (const request of requests) out.push(...requestLines(mapping, path, request, template.source, "          ", brief, said));
    if (requests.some((request) => linkBridge(mapping, path, request))) out.push(bridgeStep("          "));
  }
  // The scripts and stylesheets it loads by a literal path: what no plugin of the source may read.
  const loads = (template.loads ?? []).filter((one) => line === null || one.line === line);
  if (loads.length) {
    out.push(label("LOADS", `${plural(loads.length, "script or stylesheet", "scripts and stylesheets")} by a literal path`));
    for (const load of loads) {
      const what = load.file ? `${load.file}${load.read ? ", a file a plugin of this source reads" : ", a file no plugin of this source reads"}` : "no single file of the source ends with that path";
      out.push(more(`${path}:${load.line} loads ${load.kind} ${load.path}${load.through ? ` (through ${load.through}, as written)` : ""}: ${what}`));
      const condition = conditionWords(path, load);
      if (condition) out.push(more(`  ${condition}`));
    }
  }
  // The requests of what it pulls in: counted, with the command that lists them.
  if (line === null) {
    const inner = pulledIn(mapping, path).map((one) => ({ path: one, count: templateOf(mapping, one)?.requests.length ?? 0 })).filter((one) => one.count);
    if (inner.length) {
      const total = inner.reduce((sum, one) => sum + one.count, 0);
      out.push(label("ALSO", `on the page from what it pulls in: ${plural(total, "request")} in ${inner.map((one) => `${one.path} (${one.count})`).slice(0, 3).join(", ")}${inner.length > 3 ? `, … ${inner.length - 3} more` : ""}`),
        more(`See (the first one's requests): pal-cli context ${inner[0]!.path}`));
    }
  }
  const first = renders[0];
  const entryAt = first?.in ? (entriesReaching(mapping, { file: first.file, id: first.in }, false)?.rows ?? []).map((row) => ({ ...row, file: repoFile(mapping, row.file) }))[0] : undefined;
  out.push(label("NEXT", entryAt ? `See (how ${entryAt.label} travels, and the entries its page requests): pal-cli survey --view flow ${shellWord(`${entryAt.file}:${entryAt.line}`)}`
    : `List (every template, with what is not followed): pal-cli survey --section templates`));
  if (first) out.push(more(`Open (the code that renders it): pal-cli context ${first.file}:${first.line}`));
  out.push(label("YOURS", "the links PAL can trace from literal names and paths; a value built at run time is counted, not followed"));
  return `${out.join("\n")}\n`;
}

/** The entry at a place a row of `entriesReaching` names (its file as `@alias/…` or a repository path, and its line). */
function entryCandidates(mapping: Mapping, file: string, line: number): EntryPoint[] {
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  return entries.filter((one) => (codeFile(mapping, one.file) === file || one.file === file) && one.range.start.line === line);
}

/**
 * RENDERS and REDIRECT for a routine: the templates it renders and the paths it redirects to, in its own body or within
 * `RENDER_DEPTH` certain calls (nearest first), each with its place; a name or path built at run time is said so.
 */
export function routineLinkLines(mapping: Mapping, ref: SymbolRef, alias: string): string[] {
  // With a bridges file: the sites a bridge matches of a source that serves no HTTP, and the bridge links into the
  // entries this routine handles.
  const bridged = bridgesOf(mapping).found ? [...callsOutLines(mapping, ref, alias), ...bridgedIntoLines(mapping, ref)] : [];
  if (!hasTemplates(mapping) && !httpOf(mapping, alias).length) return onceStep(bridged);
  const reached = reachedFrom(mapping, ref, sourceCallees(mapping, alias));
  const out: string[] = [];
  const via = (list: readonly string[]) => (list.length ? ` (via ${list.join(" -> ")})` : "");
  if (reached.renders.length) {
    const own = reached.renders.filter(({ via: path }) => !path.length).length;
    out.push(`RENDERS ${plural(reached.renders.length, "render")}: ${own} in its own body${reached.renders.length > own ? `, ${reached.renders.length - own} within ${RENDER_DEPTH} certain calls` : ""}`);
    const shown = reached.renders.slice(0, 6);
    for (const { render, via: path } of shown) {
      out.push(`          ${render.file}:${render.line}  ${render.template ?? (render.name !== null ? `"${render.name}": ${render.candidates ? `several templates: ${render.candidates.join(", ")}` : "no template under the roots has this name"}` : `${render.text}: not followed, the name is built at run time`)}${via(path)}`);
      for (const handed of render.handed) out.push(...requestLines(mapping, render.file, handed, alias, "            ", true));
    }
    if (reached.renders.length > shown.length) out.push(`          … ${reached.renders.length - shown.length} more`);
    const template = shown.find(({ render }) => render.template)?.render.template;
    if (template) out.push(`          See (the template: what it pulls in, its requests and their entries): pal-cli context ${template}`);
  }
  if (reached.redirects.length) {
    out.push(`REDIRECT ${plural(reached.redirects.length, "redirect")}, in its own body or within ${RENDER_DEPTH} certain calls`);
    for (const { redirect, via: path } of reached.redirects.slice(0, 6)) {
      const rows = requestLines(mapping, redirect.file, redirect, alias, "          ", true);
      // A bridged row's address is whole on its row: the calls on the way go under it.
      if (linkBridge(mapping, redirect.file, redirect)) out.push(...rows, ...(path.length ? [`            ${via(path).trim()}`] : []));
      else out.push(...rows.map((text, index) => (index === 0 ? `${text}${via(path)}` : text)));
    }
    if (reached.redirects.length > 6) out.push(`          … ${reached.redirects.length - 6} more`);
    if (reached.redirects.slice(0, 6).some(({ redirect }) => linkBridge(mapping, redirect.file, redirect))) out.push(bridgeStep("          "));
  }
  return onceStep([...out, ...bridged]);
}

/** The step to the bridges lens named once, under the last block that printed a bridged row. */
function onceStep(lines: readonly string[]): string[] {
  const step = bridgeStep("          ");
  const last = lines.lastIndexOf(step);
  return lines.filter((line, index) => line !== step || index === last);
}

/**
 * BRIDGE for a routine of a source that serves no HTTP: the sites a declared bridge matches that it writes, in its own
 * body or within `RENDER_DEPTH` certain calls, each by its place and address as written, and the bridge. Said in a
 * bridge's words only: such a source has no requests.
 */
function callsOutLines(mapping: Mapping, ref: SymbolRef, alias: string): string[] {
  if (httpOf(mapping, alias).length) return [];
  const sites = outboundFrom(mapping, ref, sourceCallees(mapping, alias)).flatMap(({ redirect, via }) => {
    const bridge = siteBridge(mapping, redirect);
    return bridge ? [{ redirect, via, bridge }] : [];
  });
  if (!sites.length) return [];
  const out = [`BRIDGE  ${sites.length === 1 ? "1 site calls" : `${sites.length} sites call`} out to another side, matched by a declared bridge, in its own body or within ${RENDER_DEPTH} certain calls`];
  for (const { redirect, via, bridge } of sites.slice(0, 6)) {
    out.push(...wholeRows(`          ${redirect.file}:${redirect.line}  calls out to `, redirect.path, "            ", redirect.bound ? ` through ${redirect.bound.name}, bound at ${redirect.bound.file}:${redirect.bound.line}` : ""),
      ...(via.length ? [`            (via ${via.join(" -> ")})`] : []), ...bridgeRows(mapping, bridge, "            ", true));
  }
  if (sites.length > 6) out.push(`          … ${sites.length - 6} more`);
  return [...out, bridgeStep("          ")];
}

/** A bridge link into an entry, as a row names its site: the place and, for a source that serves HTTP, its kind and method. */
export function bridgedSiteRows(link: LinkInto, indent: string, under: string, http: boolean): string[] {
  const kind = http && link.source !== undefined && servesHttp(link.source) ? `${link.kind}${link.method ? ` ${link.method}` : ""} ` : "";
  const where = `(from ${link.source ?? "another source"}${link.in !== undefined ? `, in ${link.in ?? "top-level code"}` : ""})`;
  return wholeRows(`${indent}${link.file}:${link.line}  ${kind}`, link.path, under, `   ${where}`);
}

/**
 * BRIDGED for an entry's handler: the sites a declared bridge matches to the entries it handles, each with the calling
 * source and the bridge; "requested by" for a source that serves HTTP, "reached by" for any other. Never certain links.
 */
function bridgedIntoLines(mapping: Mapping, ref: SymbolRef): string[] {
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries.filter((entry) => entry.handler?.file === ref.file && entry.handler.id === ref.id); } catch { entries = []; }
  const links = entries.flatMap((entry) => bridgeLinksInto(mapping, entry).map((link) => ({ entry, link })));
  if (!links.length) return [];
  const http = entries.some((entry) => httpOf(mapping, entry.source).length);
  const out = [`BRIDGED ${http ? "requested" : "reached"} by ${plural(links.length, "bridge link")}: sites of other code a declared bridge matches to its ${entries.length === 1 ? "entry" : "entries"} alone (never a certain link)`];
  for (const entry of entries) {
    const mine = links.filter((one) => one.entry === entry);
    if (!mine.length) continue;
    out.push(`          ${entry.label}   ${entry.file}:${entry.range.start.line}`);
    for (const { link } of mine.slice(0, 6)) out.push(...bridgedSiteRows(link, "            ", "              ", http), `              ${intoWords(mapping, link)}`);
    if (mine.length > 6) out.push(`            … ${mine.length - 6} more: pal-cli refs ${shellWord(`${ref.file}::${ref.id}`)} --up all`);
  }
  return [...out, bridgeStep("          ")];
}

/** The bridge of a bridge link into an entry, in the words every row says it with (`by bridge …, entry named …`). */
export function intoWords(mapping: Mapping, link: LinkInto): string {
  const found = siteBridge(mapping, link);
  return found ? bridgeWords(mapping, found) : `by bridge ${link.bridge?.name ?? ""}`;
}
