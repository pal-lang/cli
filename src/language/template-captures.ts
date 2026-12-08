/**
 * What host code says of templates and paths, read from query captures by their fixed names (`@render`,
 * `@render.name`, `@render.path`, `@root`, `@root.dir`, `@redirect`, `@redirect.path`) and from string literals through
 * the language plugin's `stringLiteral`. Core knows no render API and no quoting: the plugins name both.
 */
import { TEMPLATE_CAPTURES } from "@pal-lang/sdk/tpl-engine";
import type { LanguageAdapter, Range } from "./contract.js";
import { leadingInterpolation, stringValue } from "./literals.js";
import { namesOf, plainAccess } from "./names.js";

/** One captured node as the readers here need it. */
export interface Captured { name: string; text: string; range: Range; start: number; end: number }

/**
 * A path written in host code: its literal parts (`null` for a segment that is wholly a value), or built at run time.
 * Built from one value then a literal path (or the value alone): `based`, that value as written and the segments after.
 */
export type HostPath = { path: string; parts: (string | null)[] } | { built: string; based?: { base: string; parts: (string | null)[] } };

/** A value written inside a literal, as `stringValue` fills it: no character a path holds. */
const FILL = "\u0000";

/**
 * A literal path's parts after its leading `/`, without a query or fragment: a segment that is wholly a value written
 * inside the literal is `null`. Built at run time: anything but a string literal, one that starts with a value, or a
 * segment mixing text and a value. `null`: a literal that is no path of this app (`https://…`, `login`).
 */
export function hostPath(adapter: LanguageAdapter | null | undefined, text: string): HostPath | null {
  const filled = stringValue(adapter, text, FILL);
  if (filled === null) {
    const whole = oneValue(adapter, text);
    return { built: text.trim(), ...(whole ? { based: { base: whole, parts: [] } } : {}) };
  }
  if (filled.startsWith(FILL)) {
    const based = leadingBase(adapter, text, filled);
    return { built: text.trim(), ...(based ? { based } : {}) };
  }
  if (!filled.startsWith("/") || filled.startsWith("//")) return null;
  const bare = filled.replace(/[?#].*$/s, "");
  const parts = bare.split("/").slice(1).map((part) => (part === FILL ? null : part));
  if (parts.some((part) => part !== null && part.includes(FILL))) return { built: text.trim() };
  return { path: (stringValue(adapter, text) ?? bare), parts };
}

/**
 * A literal that starts with one value, a dotted name as the language writes one (`leadingInterpolation`), followed by
 * nothing, a query or fragment, or a path from `/` whose segments are text or wholly a value: that name and the
 * segments. `null` for anything else (a value inside a segment, a value that is more than a name).
 */
function leadingBase(adapter: LanguageAdapter | null | undefined, text: string, filled: string): { base: string; parts: (string | null)[] } | null {
  const base = leadingInterpolation(adapter, text);
  if (base === null) return null;
  const rest = filled.slice(FILL.length);
  if (rest === "" || rest.startsWith("?") || rest.startsWith("#")) return { base, parts: [] };
  if (!rest.startsWith("/") || rest.startsWith("//")) return null;
  const parts = rest.replace(/[?#].*$/s, "").split("/").slice(1).map((part) => (part === FILL ? null : part));
  return parts.some((part) => part !== null && part.includes(FILL)) ? null : { base, parts };
}

/**
 * An expression that is one value, as written: a dotted name, or a dotted name called once with the language's call
 * syntax (`jwks_url()`), read through the plugin's names. `null` for anything else (an operator, a conditional).
 */
function oneValue(adapter: LanguageAdapter | null | undefined, text: string): string | null {
  const written = text.trim();
  if (!written) return null;
  const names = namesOf(adapter);
  const plain = plainAccess(adapter, written);
  if (names.dotted.test(plain)) return written;
  const head = names.dottedStart.exec(plain)?.[0];
  if (!head) return null;
  const call = plain.slice(head.length);
  const { open, close } = names.call;
  if (!call.startsWith(open) || !call.endsWith(close)) return null;
  // The call opened after the name closes at the end: one call, not a call followed by more.
  let depth = 0;
  for (let at = 0; at < call.length; at++) {
    if (call.startsWith(open, at)) depth++;
    else if (call.startsWith(close, at) && --depth === 0) return at + close.length === call.length ? written : null;
  }
  return null;
}

export interface RenderCapture {
  /** The render call's node. */
  node: Captured;
  /** The literal name, or `null` when it is built at run time. */
  name: string | null;
  /** The name's text as written. */
  text: string;
  /** The string literals handed to it that are paths, with their nodes. */
  paths: { text: string; node: Captured }[];
}

/** The renders and roots of one file's matches: matches on the same `@render` node are one render. */
export function renderCaptures(matches: readonly { captures: readonly { name: string; node: Captured }[] }[], adapter: LanguageAdapter | null | undefined): { renders: RenderCapture[]; roots: { dir: string; node: Captured }[] } {
  const renders = new Map<string, RenderCapture>();
  const roots: { dir: string; node: Captured }[] = [];
  for (const match of matches) {
    const render = match.captures.find((one) => one.name === TEMPLATE_CAPTURES.render)?.node;
    if (render) {
      const key = `${render.start}:${render.end}`;
      let found = renders.get(key);
      if (!found) renders.set(key, found = { node: render, name: null, text: "", paths: [] });
      const name = match.captures.find((one) => one.name === TEMPLATE_CAPTURES.renderName)?.node;
      if (name && !found.text) {
        found.text = name.text.trim();
        const value = stringValue(adapter, name.text, FILL);
        found.name = value !== null && !value.includes(FILL) ? value : null;
      }
      for (const path of match.captures.filter((one) => one.name === TEMPLATE_CAPTURES.renderPath)) {
        if (!found.paths.some((one) => one.node.start === path.node.start)) found.paths.push({ text: path.node.text, node: path.node });
      }
    }
    const root = match.captures.find((one) => one.name === TEMPLATE_CAPTURES.rootDir)?.node;
    if (root) {
      const dir = stringValue(adapter, root.text, FILL);
      if (dir !== null && !dir.includes(FILL) && !roots.some((one) => one.node.start === root.start)) roots.push({ dir, node: root });
    }
  }
  return { renders: [...renders.values()].filter((one) => one.text).sort((a, b) => a.node.start - b.node.start), roots };
}
