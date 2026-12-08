/**
 * One target grammar for every view and lens that takes a place: a route as the framework plugin reports it, with or
 * without its method (`/account/login`, `'POST /account/token'`), names entries; a view that starts at one entry (flow,
 * impact) takes the one whose path is exactly that, and a view or lens that lists several (access, entry-points) also
 * takes a path prefix (`/admin`: it and every path under it). Generic: a path and a method are what the framework
 * plugin reports, matched as text.
 */
import type { EntryPoint } from "../engine/entry-points.js";
import { shell } from "./facts.js";

/** A route word as typed: its method (upper case) when written, and its path. */
export interface RouteWord { method: string | null; path: string; text: string }

/** A word is a route when it starts with `/`, or with a method and a space before the `/`. */
export function routeWord(text: string): RouteWord | null {
  const found = /^(?:([A-Za-z]+)\s+)?(\/\S*)$/.exec(text.trim());
  if (!found) return null;
  return { method: found[1] ? found[1].toUpperCase() : null, path: found[2]!, text: text.trim() };
}

/** Whether a typed target is a route word (and so no path of this machine). */
export const isRouteWord = (text: string): boolean => routeWord(text) !== null;

const methodFits = (word: RouteWord, entry: EntryPoint) => word.method === null || entry.http?.method?.toUpperCase() === word.method;

/** The entries whose path is exactly the word's (and whose method is its, when written). */
export function exactEntries(entries: readonly EntryPoint[], word: RouteWord): EntryPoint[] {
  return entries.filter((entry) => entry.http?.path === word.path && methodFits(word, entry));
}

/** The entries whose path is the word's or under it (`/admin`: `/admin/settings` too; `/` every path). */
export function entriesUnder(entries: readonly EntryPoint[], word: RouteWord): EntryPoint[] {
  const under = word.path.endsWith("/") ? word.path : `${word.path}/`;
  return entries.filter((entry) => {
    const path = entry.http?.path;
    return path !== undefined && methodFits(word, entry) && (word.path === "/" ? path.startsWith("/") : path === word.path || path.startsWith(under));
  });
}

/** An entry as a command names it: `'GET /x'` (quoted for the shell), or its place when it has no path. */
export const entryWord = (entry: EntryPoint): string => entry.http?.path !== undefined
  ? shell(entry.http.method ? `${entry.http.method.toUpperCase()} ${entry.http.path}` : entry.http.path)
  : shell(`${entry.file}:${entry.range.start.line}`);

/**
 * The problem for a view that starts at one entry when a route word names none exactly: the entries under it (each with
 * the command that starts there, the first three), or none at all.
 */
export function oneEntryProblem(view: "flow" | "impact" | "codebase", entries: readonly EntryPoint[], word: RouteWord): string {
  const under = entriesUnder(entries, word);
  const what = view === "flow" ? "a flow starts at one entry" : view === "impact" ? "an impact starts at one entry's handler" : "the codebase view takes one place";
  if (!under.length) return `no entry has the path ${word.method ? `${word.method} ` : ""}${word.path}, or a path under it: give a route as the framework reports it (GET /x, or /x).\n  List (every entry, with its place): pal-cli survey --section entry-points`;
  const named = under.slice(0, 3).map((entry) => entry.label).join(", ");
  return `${under.length} ${under.length === 1 ? "entry is" : "entries are"} under ${word.text}, none at exactly that path (${named}${under.length > 3 ? `, … ${under.length - 3} more` : ""}): ${what}.\n`
    + `  Run (the first): pal-cli survey --view ${view} ${entryWord(under[0]!)}`;
}
