/**
 * `pal-cli survey --section bridges`: what `pal-bridges.toml` declares and what PAL made of it: its faults and the
 * problems first, then each bridge with its sides, the far side's state and its links, each link with the sites it
 * matches and the entry each reaches, then the sides outside this setup and the sites built at run time no link
 * matches (UNDECLARED). And the overview's one BRIDGES line when the file exists. The lens's own words are bridge,
 * side, link, address, entry and site; what the project wrote (`protocol`, `about`, the patterns) and what the code
 * writes at a site are printed as written, and a site's kind only for a source that serves HTTP.
 */
import { basename } from "node:path";
import { loadConfig } from "../config/config.js";
import { type BridgeLinks, bridgeLinks, bridgeTotals, type LinkMatch, type SiteReach, type Undeclared, undeclaredSites } from "../engine/bridge-links.js";
import { type Bridge, type BridgeLink, type Bridges, bridgesOf, REACH_WORDS } from "../engine/bridges.js";
import { patternText } from "../engine/bridge-pattern.js";
import type { EntryPoint } from "../engine/entry-points.js";
import type { Mapping } from "../engine/mapping.js";
import { entryOf } from "../engine/templates.js";
import { type CommandOptions, loadMapping } from "./load.js";
import { type CommandResult, count, stopped } from "./output.js";
import { servesHttp, VERBATIM, WIDTH } from "./render.js";

/** What a bridge is, in two lines under the lens's heading (the stub topic says it the same way). */
export const BRIDGE_IS = ["a bridge is the project's own declaration of a link from one of its sources to another side;",
  "PAL reads it and guesses none"] as const;

const DOCS = "pal-cli docs bridges";
const LENS = "pal-cli survey --section bridges";

/** What the lens reads beyond the file: the links matched and resolved, the sites no link matches, the entries by key. */
export interface BridgeFacts {
  links: BridgeLinks | null;
  undeclared: readonly Undeclared[];
  entry: (key: string) => EntryPoint | null;
  /** Whether a source serves HTTP: a site's kind is printed only then. */
  serves: (alias: string) => boolean;
}

/** The facts of a mapping, for the lens and the overview. */
export function bridgeFacts(mapping: Mapping): BridgeFacts {
  return { links: bridgeLinks(mapping), undeclared: undeclaredSites(mapping), entry: (key) => entryOf(mapping, key), serves: (alias) => servesHttp(alias) };
}

/** The far side of a bridge in words: its name and its state, or why it has none. */
function farSide(bridges: Bridges, bridge: Bridge): string {
  if (bridge.reach) return `${bridge.to} (${REACH_WORDS[bridge.reach]})`;
  const side = bridges.sides.find((one) => one.name === bridge.to);
  if (side) return `${bridge.to} (a side whose declaration has a fault)`;
  return bridge.to ? `${bridge.to} (neither a source nor a side: see FAULTS)` : "nothing (no `to`: see FAULTS)";
}

/**
 * How a declaration is placed on a row: the file's base name and the line (`pal-bridges.toml:20`). The file is named
 * whole once, in the BRIDGES heading; a file PAL_BRIDGES names outside the project would else run every row past the width.
 */
const placed = (bridges: Bridges, line: number): string => `${basename(bridges.file)}:${line}`;

/** Text as written on one row: its runs of white space (newlines too) one space each. */
const oneRow = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * Written text in at most `room` columns: whole when it fits, else its first part cut after a space, a comma or an
 * opening bracket when one falls in the last third, and ` …` (the place beside it opens the whole).
 */
export function shortened(text: string, room: number): string {
  if (text.length <= room) return text;
  const keep = Math.max(1, room - 2);
  let cut = keep;
  for (let at = keep; at > Math.floor(keep * 2 / 3); at--) {
    if (/[\s,([{]/.test(text[at - 1]!)) { cut = at; break; }
  }
  return `${text.slice(0, cut).trimEnd()} …`;
}

/**
 * A site as printed, never broken inside its address as written: its place, its kind and method for a source that
 * serves HTTP, the address, and the name it was read through. The address goes whole on the next row when it does not
 * fit after the place (under the kind, four in, or as far in as it fits whole), and only an address longer than a whole row is
 * cut. Its rows are marked verbatim: the layout does not wrap them.
 */
function siteRows(facts: BridgeFacts, site: SiteReach["site"], under: string): string[] {
  const kind = facts.serves(site.source) ? `${site.kind}${site.method ? ` ${site.method}` : ""} ` : "";
  const address = oneRow(site.path);
  const bound = site.bound ? `through ${site.bound.name} bound at ${site.bound.file}:${site.bound.line}` : "";
  const place = `${under}${site.file}:${site.line}  `;
  const whole = `${place}${kind}${address}${bound ? `, ${bound}` : ""}`;
  if (whole.length <= WIDTH) return [whole];
  const rows: string[] = [];
  if (place.length + kind.length + address.length <= WIDTH) rows.push(`${VERBATIM}${place}${kind}${address}`);
  else {
    rows.push(`${place}${kind}`.trimEnd());
    // Under the kind, else four in from the site, else as far in as the whole address fits; cut only past a row.
    const indent = [place.length + kind.length, under.length + 4].find((one) => one + address.length <= WIDTH) ?? Math.max(4, WIDTH - address.length);
    rows.push(`${VERBATIM}${" ".repeat(indent)}${shortened(address, WIDTH - indent)}`);
  }
  if (bound) rows.push(`${under}  ${bound}`);
  return rows;
}

/** An entry as a bridge row names it: its label and place; its kind too on a source that serves no HTTP (a command, a job). */
function entryWords(facts: BridgeFacts, key: string): string {
  const entry = facts.entry(key);
  if (!entry) return key;
  // A label that already starts with its kind (`job nightly`) is not told it twice.
  const kind = facts.serves(entry.source) || entry.label.startsWith(`${entry.kind} `) ? "" : `the ${entry.kind} `;
  return `${kind}${entry.label} at ${entry.file}:${entry.range.start.line}`;
}

/** What a site reaches, in one sentence; `null` for a site of a link said once above its sites (`unaddressed`). */
function reachWords(facts: BridgeFacts, bridges: Bridges, bridge: Bridge, link: BridgeLink, one: SiteReach, match: LinkMatch): string | null {
  const byName = link.toName !== null;
  switch (one.state) {
    case "resolved": {
      const over = one.over?.length ? ` (declared first of ${one.over.length + 1} entries that match ${one.address})` : "";
      return `reaches ${entryWords(facts, one.entries[0]!)}${over}`;
    }
    case "none": return byName ? `names no entry: no entry of ${bridge.to} has the name ${link.toName}` : `no entry of ${bridge.to} matches ${one.address}`;
    case "several": {
      const what = byName ? `${one.entries.length} entries of ${bridge.to} have the name ${link.toName}` : `${one.entries.length} entries of ${bridge.to} match ${one.address}`;
      return `${what}, none chosen: ${one.entries.map((key) => entryWords(facts, key)).join("; ")}`;
    }
    case "unaddressed": return null;
    case "outside": return `to ${bridge.to} (${bridge.reach ? REACH_WORDS[bridge.reach] : "a side whose declaration has a fault"})`;
    case "twice": {
      const others = (facts.links?.twice.find((twice) => twice.site.file === one.site.file && twice.site.line === one.site.line && twice.site.path === one.site.path)?.lines ?? [])
        .filter((line) => line !== match.line).map((line) => placed(bridges, line));
      return `also matched by the link at ${others.join(" and ")}: resolved by neither`;
    }
  }
}

/** The nearest fact for a link no site matches: how many sites of the calling source start as it does. */
function nearWords(bridge: Bridge, link: BridgeLink, near: number): string {
  const base = link.fromPattern?.base === null || !link.fromPattern ? null : shortened(writtenBase(link.from), 48);
  if (base !== null) return near ? `${count(near, "site")} of ${bridge.from} ${near === 1 ? "starts" : "start"} with ${base}, none written as declared` : `no site of ${bridge.from} starts with ${base}`;
  return near ? `${count(near, "site")} of ${bridge.from} ${near === 1 ? "writes" : "write"} a literal address from / outside its own entries, none as declared`
    : `${bridge.from} writes no literal address from / outside its own entries`;
}

/** The base a link's `from` starts with, as the file writes it between its braces, its runs of white space one space. */
function writtenBase(from: string): string {
  const text = from.trim();
  let depth = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return oneRow(text.slice(1, at));
  }
  return oneRow(text);
}

/** The sentence of a far source with no addressed entries. */
const unaddressedWords = (far: string): string => `${far} has no addressed entries: a link reaches it by an entry's name (to_name)`;

/** One link: where it is declared and the address as the calling side writes it; under it, its far end, where it is for, and what it matched. */
function linkLines(bridges: Bridges, facts: BridgeFacts, bridge: Bridge, link: BridgeLink, pad: string): string[] {
  const at = placed(bridges, link.line);
  const under = " ".repeat(pad.length + at.length + 2);
  // The address as the file writes it, its runs of white space one space; a pattern's base kept as written.
  const from = link.fromPattern ? (link.fromPattern.base === null ? patternText(link.fromPattern) : `{${writtenBase(link.from)}}${patternText({ base: null, segments: link.fromPattern.segments })}`)
    : link.from || "(no address written)";
  const far = link.to !== null ? `to the address ${link.toPattern ? patternText(link.toPattern) : link.to}`
    : link.toName !== null ? `to the entry named ${link.toName}`
    : `to ${bridge.to || "the far side"} as a whole: no far address or entry declared`;
  const out = [`${pad}${at}  ${from}`, `${under}${far}`, ...(link.within.length ? [`${under}only for the sites in ${link.within.join(", ")}`] : [])];
  const match = facts.links?.links.find((one) => one.bridge === bridge.name && one.line === link.line);
  if (!match) return out;
  if (match.unaddressed) out.push(`${under}${unaddressedWords(bridge.to)}`);
  if (!match.sites.length) return [...out, `${under}matches no site: declared, nothing written matches; ${nearWords(bridge, link, match.near ?? 0)}`];
  out.push(`${under}matches ${count(match.sites.length, "site")}:`);
  for (const one of match.sites) {
    const reach = reachWords(facts, bridges, bridge, link, one, match);
    out.push(...siteRows(facts, one.site, under), ...(reach ? [`${under}  ${reach}`] : []));
  }
  return out;
}

/** The count of bridges by their far side: `5 declared in pal-bridges.toml: 3 to sources of this setup, 2 to sides outside it`. */
function bridgeCounts(bridges: Bridges): { setup: number; outside: number; unknown: number } {
  const sides = new Set(bridges.sides.map((side) => side.name));
  const setup = bridges.bridges.filter((bridge) => bridge.reach === "setup").length;
  const outside = bridges.bridges.filter((bridge) => bridge.reach !== "setup" && sides.has(bridge.to)).length;
  return { setup, outside, unknown: bridges.bridges.length - setup - outside };
}

/** The problems, each one row with its place: a link no site matches, an address for a far source with no addressed entries, a site no entry or several match, a site two links match. */
function problemLines(bridges: Bridges, facts: BridgeFacts): string[] {
  const out: string[] = [];
  for (const match of facts.links?.links ?? []) {
    const bridge = bridges.bridges.find((one) => one.name === match.bridge && one.line === match.bridgeLine)!;
    const link = bridge.links.find((one) => one.line === match.line)!;
    const at = placed(bridges, match.line);
    if (!match.sites.length) out.push(`  ${at}  ${bridge.name}: declared, nothing written matches; ${nearWords(bridge, link, match.near ?? 0)}`);
    if (match.unaddressed) out.push(`  ${at}  ${bridge.name}: ${unaddressedWords(bridge.to)}`);
    for (const one of match.sites) {
      if (one.state !== "none" && one.state !== "several") continue;
      out.push(`  ${one.site.file}:${one.site.line}  by ${bridge.name} (${at}): ${reachWords(facts, bridges, bridge, link, one, match)}`);
    }
  }
  for (const twice of facts.links?.twice ?? []) {
    out.push(`  ${twice.site.file}:${twice.site.line}  matched by the links at ${twice.lines.map((line) => placed(bridges, line)).join(" and ")}: resolved by neither`);
  }
  return out;
}

/** The sites built at run time no link matches, by source and the value each starts with. */
function undeclaredLines(facts: BridgeFacts, found: boolean): string[] {
  const all = facts.undeclared.reduce((sum, one) => sum + one.count, 0);
  if (!all) return [found ? "UNDECLARED  none: every site built at run time is matched by a link" : "UNDECLARED  none: no site of this workspace builds its address at run time", ""];
  const out = [`UNDECLARED  ${count(all, "site")} built at run time ${found ? "that no link matches" : "(none is declared)"}, by the value each starts with as written`];
  for (const source of [...new Set(facts.undeclared.map((one) => one.source))]) {
    const own = facts.undeclared.filter((one) => one.source === source);
    out.push(`  ${source}: ${count(own.reduce((sum, one) => sum + one.count, 0), "site")}`);
    for (const one of own) {
      const place = `${one.first.file}:${one.first.line}`;
      // The value as written, whole when the row holds it, else its first part and ` …`.
      const head = `    ${count(one.count, "site")} ${one.count === 1 ? "starts" : "start"} with `;
      const tail = `: ${one.count === 1 ? "at" : "first at"} ${place}`;
      const written = one.written ?? one.base;
      out.push(written !== null ? `${head}${shortened(written, Math.max(24, WIDTH - head.length - tail.length))}${tail}`
        : `    ${count(one.count, "site")} built another way (no value PAL reads at the start): ${one.count === 1 ? "at" : "first at"} ${place}`);
    }
  }
  return [...out, ""];
}

/** The totals: sites matched, resolved, to sides outside this setup; problems. */
function totalsLine(facts: BridgeFacts): string {
  const links = facts.links;
  if (!links) return "";
  const sites = new Set(links.links.flatMap((link) => link.sites.map((one) => `${one.site.file}:${one.site.line}:${one.site.path}`))).size;
  const { resolved, outside, problems } = bridgeTotals(links);
  return `  Sites matched: ${sites}; ${resolved} resolved to one entry, ${outside} to sides outside this setup. Problems: ${problems || "none"}.`;
}

/** The lens's text, without its title. */
export function bridgesText(bridges: Bridges, facts: BridgeFacts): string[] {
  const out: string[] = [];
  if (!bridges.found) {
    out.push(bridges.env ? `BRIDGES  none: PAL_BRIDGES names ${bridges.file}, and there is no such file` : `BRIDGES  none: no ${bridges.file} at the project root`,
      `  ${BRIDGE_IS[0]}`, `  ${BRIDGE_IS[1]}`, "", ...undeclaredLines(facts, false));
  } else {
    if (bridges.faults.length) {
      out.push(`FAULTS  ${bridges.faults.length} in ${basename(bridges.file)}; a bridge with a fault is listed as written, its links not resolved`,
        ...bridges.faults.map((fault) => `  ${placed(bridges, fault.line)}  ${fault.text}`), "");
    }
    const problems = problemLines(bridges, facts);
    if (problems.length) out.push(`PROBLEMS  ${problems.length}: each is said again under its link below`, ...problems, "");
    const { setup, outside, unknown } = bridgeCounts(bridges);
    const parts = [...(setup ? [`${setup} to ${setup === 1 ? "a source" : "sources"} of this setup`] : []), ...(outside ? [`${outside} to ${outside === 1 ? "a side" : "sides"} outside it`] : []),
      ...(unknown ? [`${unknown} to no known side`] : [])];
    const totals = totalsLine(facts);
    out.push(bridges.bridges.length ? `BRIDGES  ${bridges.bridges.length} declared in ${bridges.file}: ${parts.join(", ")}` : `BRIDGES  none declared in ${bridges.file}`,
      `  ${BRIDGE_IS[0]}`, `  ${BRIDGE_IS[1]}. Each link: where it is declared, the address as the calling`,
      "  side writes it, its far end, then each site that writes it and what the site reaches.", ...(totals ? [totals] : []));
    for (const bridge of bridges.bridges) {
      out.push("", `  ${bridge.name || "(no name)"}  ${placed(bridges, bridge.line)}${bridge.faulty ? "  has a fault (see FAULTS): listed as written" : ""}`,
        `    sides     ${bridge.from || "(no from)"} to ${farSide(bridges, bridge)}`,
        `    protocol  ${bridge.protocol || "(none written)"}`,
        ...(bridge.about !== null ? [`    about     ‘${bridge.about}’`] : []),
        `    links     ${bridge.links.length || "none"}`,
        ...bridge.links.flatMap((link) => linkLines(bridges, facts, bridge, link, "      ")));
    }
    out.push("");
    if (bridges.sides.length) {
      const width = Math.max(...bridges.sides.map((side) => side.name.length));
      out.push(`SIDES  ${bridges.sides.length} declared outside this setup`,
        ...bridges.sides.map((side) => {
          const state = side.reach ? REACH_WORDS[side.reach] : "its declaration has a fault (see FAULTS)";
          return `  ${side.name.padEnd(width)}  ${placed(bridges, side.line)}  ${state}${side.about !== null ? `: ‘${side.about}’` : ""}`;
        }), "");
    }
    out.push(...undeclaredLines(facts, true));
  }
  out.push(`NEXT  How (what a bridge is and how to write one): ${DOCS}`, "      Open (back to the overview): pal-cli survey");
  return out;
}

/** A site and what it reaches, as JSON. */
function reachJson(facts: BridgeFacts, one: SiteReach): Record<string, unknown> {
  const entries = one.entries.map((key) => {
    const entry = facts.entry(key);
    return entry ? { source: entry.source, kind: entry.kind, label: entry.label, file: entry.file, line: entry.range.start.line } : { key };
  });
  return { site: one.site, state: one.state, ...(one.address !== undefined ? { address: one.address } : {}), entries, ...(one.over?.length ? { over: one.over.length } : {}) };
}

/** The fields of `--json`: the same facts, each link's patterns parsed and what it matched. */
export function bridgesJson(bridges: Bridges, facts: BridgeFacts): Record<string, unknown> {
  const matchOf = (bridge: Bridge, link: BridgeLink) => facts.links?.links.find((one) => one.bridge === bridge.name && one.line === link.line);
  return {
    file: bridges.file, ...(bridges.env ? { env: bridges.env } : {}), found: bridges.found,
    faults: bridges.faults.map((fault) => ({ file: bridges.file, line: fault.line, text: fault.text })),
    bridges: bridges.bridges.map((bridge) => ({
      name: bridge.name, line: bridge.line, protocol: bridge.protocol, from: bridge.from, to: bridge.to, reach: bridge.reach,
      state: bridge.reach ? REACH_WORDS[bridge.reach] : null, about: bridge.about, faulty: bridge.faulty,
      links: bridge.links.map((link) => {
        const match = matchOf(bridge, link);
        return { line: link.line, from: link.from, to: link.to, to_name: link.toName, within: link.within, from_pattern: link.fromPattern, to_pattern: link.toPattern,
          ...(match ? { sites: match.sites.map((one) => reachJson(facts, one)), ...(match.unaddressed ? { unaddressed: true } : {}), ...(match.near !== undefined ? { near: match.near } : {}) } : {}) };
      }),
    })),
    sides: bridges.sides.map((side) => ({ name: side.name, line: side.line, about: side.about, reach: side.reach, state: side.reach ? REACH_WORDS[side.reach] : null, faulty: side.faulty })),
    ...(facts.links ? { twice: facts.links.twice, totals: bridgeTotals(facts.links) } : {}),
    undeclared: facts.undeclared,
  };
}

/** `pal-cli survey --section bridges`: reads `pal.toml` for the sources, the bridges file, and the workspace's sites. */
export async function bridgesLens(given: readonly string[] | undefined, options: CommandOptions & { loaded?: Mapping }): Promise<CommandResult> {
  if (given?.length) return stopped("survey", ["--section bridges: the bridges lens reads the whole workspace's bridges file; give it no path."]);
  const { config, diagnostics } = loadConfig(options.root);
  // The same stop as every survey: pal.toml missing or invalid, a source's folder or language missing.
  const errors = diagnostics.filter((item) => /^E0\d\d$/.test(item.code));
  if (config === null || errors.length) return stopped("survey", [], errors);
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("survey", [], loaded.errors);
  const bridges = bridgesOf(loaded.mapping);
  const facts = bridgeFacts(loaded.mapping);
  // The file PAL_BRIDGES names is said in the title, and named whole in the first heading under it.
  const title = `survey: the whole workspace --section bridges${bridges.env ? " (the file PAL_BRIDGES names)" : ""}`;
  return { command: "survey", base: null, fields: { bridges: bridgesJson(bridges, facts) }, errors: [], warnings: [], stderr: [], exitCode: 0,
    text: `${title}\n\n${bridgesText(bridges, facts).join("\n")}\n` };
}

/** The overview's one line, and the lens's command under it; nothing when the project has no bridges file. */
export function bridgesOverview(bridges: Bridges, links: BridgeLinks | null): string[] {
  if (!bridges.found) return [];
  const { resolved, outside, problems } = links ? bridgeTotals(links) : { resolved: 0, outside: 0, problems: 0 };
  const faults = bridges.faults.length ? `; ${count(bridges.faults.length, "fault")} in ${basename(bridges.file)}` : "";
  const from = bridges.env ? `; read from ${bridges.file} (PAL_BRIDGES)` : "";
  return [`BRIDGES  ${bridges.bridges.length} declared: ${count(resolved, "site")} resolved, ${count(outside, "site")} to sides outside this setup, ${problems ? count(problems, "problem") : "no problems"}${faults}${from}`,
    `  See (each bridge, its links and the sites they match): ${LENS}`, ""];
}

/** The overview's JSON field, when the project has a bridges file: the counts its line says. */
export function bridgesSummary(bridges: Bridges, links: BridgeLinks | null): Record<string, unknown> {
  const totals = links ? bridgeTotals(links) : { resolved: 0, outside: 0, problems: 0 };
  return { file: bridges.file, declared: bridges.bridges.length, to_sides: bridgeCounts(bridges).outside, faults: bridges.faults.length,
    sites_resolved: totals.resolved, sites_outside: totals.outside, problems: totals.problems };
}
