/**
 * The words every view and command says a declared bridge with, beside a site it matches: one wording everywhere. A
 * link a bridge resolves is a bridge link, never a certain one: `by bridge <name> (pal-bridges.toml:<line>)`; a link
 * to a side outside the setup says the side and its state; a link that resolves nothing says why, as the bridges lens
 * does. What the project wrote (a side's `about`, a link's name) and what the code writes at a site are printed as
 * written; no other word names a protocol.
 */
import { REACH_WORDS } from "../engine/bridges.js";
import { type SiteBridge } from "../engine/bridge-links.js";
import type { Mapping } from "../engine/mapping.js";
import { bridgesOf } from "../engine/bridges.js";
import { entryOf, type LinkInto } from "../engine/templates.js";
import { shortened } from "./bridges.js";
import { servesHttp, VERBATIM, WIDTH } from "./render.js";

/** The lens that lists every bridge, its links and the sites they match: the next step from a bridged row. */
export const BRIDGES_LENS = "pal-cli survey --section bridges";

/** The next step a view gives when it printed a bridged row. */
export const BRIDGE_STEP = { label: "See" as const, what: "each bridge, its links and the sites they match", command: BRIDGES_LENS };

/** The one LIMITS line of a view that used a bridge: where a bridge link is declared. */
export const bridgeLimit = (mapping: Mapping): string => `A bridge link is declared in ${baseName(bridgesOf(mapping).file)}, not written at the site.`;

const baseName = (file: string): string => file.slice(file.lastIndexOf("/") + 1);

/** `by bridge desk_to_ledger (pal-bridges.toml:20)`: the bridge and the line its link is declared on. */
export const declaredBy = (one: SiteBridge): string => `by bridge ${one.bridge} (${one.file}:${one.link})`;

/** A far side's state in the words of every output; a side whose declaration has a fault says so. */
export const reachWords = (one: SiteBridge): string => (one.reach ? REACH_WORDS[one.reach] : "a side whose declaration has a fault");

/**
 * An entry a bridge reaches, as a bridge row names it: its label and place; its kind too on a source that serves no
 * HTTP (a command, a job), as the bridges lens names it.
 */
export function farEntryWords(mapping: Mapping, key: string): string {
  const entry = entryOf(mapping, key);
  if (!entry) return key;
  const kind = servesHttp(entry.source) || entry.label.startsWith(`${entry.kind} `) ? "" : `the ${entry.kind} `;
  return `${kind}${entry.label} at ${entry.file}:${entry.range.start.line}`;
}

/**
 * What a bridge says of a site, in one sentence: the bridge and, for a link it does not resolve to one entry, why;
 * a link to a side outside the setup names the side and its state. `reached`: a resolved link says the entry it
 * reaches too (`: reaches GET /v1/entries at ledger/main.py:6`).
 */
export function bridgeWords(mapping: Mapping, one: SiteBridge, reached = false): string {
  const by = declaredBy(one);
  switch (one.state) {
    case "resolved": {
      const named = one.toName !== null ? `${by}, entry named ${one.toName}` : by;
      return reached ? `${named}: reaches ${farEntryWords(mapping, one.entries[0]!)}` : named;
    }
    case "outside": return `to ${one.to} ${by}: ${reachWords(one)}`;
    case "none": return one.toName !== null ? `${by}: names no entry: no entry has the name ${one.toName}` : `${by}: no entry of ${one.to} matches ${one.address}`;
    case "several": return one.toName !== null ? `${by}: several entries have the name ${one.toName}, none certain` : `${by}: ${one.entries.length} entries match, none chosen`;
    case "unaddressed": return `${by}: ${one.to} has no addressed entries: a link reaches it by an entry's name (to_name)`;
    case "twice": return `matched by the bridge links at ${(one.lines ?? [one.link]).map((line) => `${one.file}:${line}`).join(" and ")}: resolved by neither`;
  }
}

/** A side's `about`, as written, in ‘…’; empty when the side says none. */
export const aboutWords = (one: SiteBridge): string => (one.about !== null ? `‘${one.about}’` : "");

/**
 * The bridge's rows under a site, at `indent`: its words, then, for a side outside the setup, what the project wrote
 * of the side in ‘…’ on the same row when it has room, else on the next row.
 */
export function bridgeRows(mapping: Mapping, one: SiteBridge, indent: string, reached = false): string[] {
  const words = `${indent}${bridgeWords(mapping, one, reached)}`;
  if (one.state !== "outside" || one.about === null) return [words];
  return `${words} ${aboutWords(one)}`.length <= WIDTH ? [`${words} ${aboutWords(one)}`] : [words, `${indent}${aboutWords(one)}`];
}

/**
 * Rows that hold an address as written whole: `lead` then the address (and `after` on the same row when it fits). A
 * row that cannot hold them goes on: `after` under it at `under`; an address that does not fit after `lead` goes whole
 * on the next row at `under` (or as far in as it fits), and only one longer than a row is cut with ` …`. The rows that
 * hold the address are marked verbatim: the layout does not wrap them.
 */
export function wholeRows(lead: string, address: string, under: string, after = ""): string[] {
  const text = address.replace(/\s+/g, " ").trim();
  if (`${lead}${text}${after}`.length <= WIDTH) return [`${VERBATIM}${lead}${text}${after}`];
  const rest = after ? [`${under}${after.replace(/^[,:;]?\s*/, "")}`] : [];
  if (`${lead}${text}`.length <= WIDTH) return [`${VERBATIM}${lead}${text}`, ...rest];
  const indent = [under.length, under.length + 2].find((one) => one + text.length <= WIDTH) ?? Math.max(4, WIDTH - text.length);
  // A lead of white space alone gives no row of its own.
  return [...(lead.trim() ? [lead.trimEnd()] : []), `${VERBATIM}${" ".repeat(indent)}${shortened(text, WIDTH - indent)}`, ...rest];
}

/**
 * A bridge link into an entry as one line of a view's asides: `prefix`, the site's place, its kind and method when
 * both sides serve HTTP (`http`), its address as written, and the calling source; with where the address starts and
 * ends in the line, so the text never breaks a row inside it.
 */
export function bridgedAside(link: LinkInto, http: boolean, prefix = ""): { line: string; at: number; end: number } {
  const kind = http && link.source !== undefined && servesHttp(link.source) ? `${link.kind}${link.method ? ` ${link.method}` : ""} ` : "";
  const head = `${prefix}${link.file}:${link.line}  ${kind}`;
  const address = link.path.replace(/\s+/g, " ").trim();
  return { line: `${head}${address}   (from ${link.source ?? "another source"}${link.in !== undefined ? `, in ${link.in ?? "top-level code"}` : ""})`, at: head.length, end: head.length + address.length };
}
