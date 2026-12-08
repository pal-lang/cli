/**
 * `pal-bridges.toml`: the project's own declaration of the links between its sides, read and validated whole. A bridge
 * names the source whose code writes an address (`from`), the side it reaches (`to`: a source of this setup, or a
 * `[[sides]]` table outside it) and its links, each the address as the calling side writes it and the far end.
 *
 * The file is optional and apart from `pal.toml`: absent, nothing changes anywhere; a fault in it is reported where
 * bridges are printed and never stops a command. `PAL_BRIDGES` names another file to read instead.
 *
 * Nothing here interprets `protocol`: it is printed as written.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parse as parseToml, TomlError } from "smol-toml";
import { repoPath } from "../config/files.js";
import { type AddressPattern, parseFrom, parseTo } from "./bridge-pattern.js";
import type { Mapping } from "./mapping.js";

export const BRIDGES_FILE = "pal-bridges.toml";
export const BRIDGES_ENV = "PAL_BRIDGES";
export const BRIDGES_SCHEMA = 1;

/** How far a bridge's far side is: a source of this setup, a side known and not reachable, a side reached through the hub. */
export type Reach = "setup" | "none" | "hub";

/** A far side's state, in the words every output uses. */
export const REACH_WORDS: Record<Reach, string> = {
  setup: "in this setup",
  none: "known, not resolved",
  hub: "through the hub, not resolved by this version",
};

export interface BridgeSide {
  name: string;
  about: string | null;
  /** `null` when the table's `reach` has a fault. */
  reach: "none" | "hub" | null;
  line: number;
  /** The table has a fault (listed in `faults`). */
  faulty: boolean;
}

export interface BridgeLink {
  line: number;
  /** As written in the file. */
  from: string;
  to: string | null;
  toName: string | null;
  within: string[];
  /** The parsed patterns; `null` when the link's own pattern has a fault. */
  fromPattern: AddressPattern | null;
  toPattern: AddressPattern | null;
}

export interface Bridge {
  name: string;
  line: number;
  protocol: string;
  from: string;
  to: string;
  /** The far side's state; `null` when `to` names neither a source nor a side. */
  reach: Reach | null;
  about: string | null;
  links: BridgeLink[];
  /** The bridge has a fault (listed in `faults`): it is listed as written and none of its links is resolved. */
  faulty: boolean;
}

export interface BridgeFault {
  line: number;
  /** One sentence. */
  text: string;
}

export interface Bridges {
  /** The file as printed: a repository path, or the path `PAL_BRIDGES` gives when it is outside the repository. */
  file: string;
  /** Named by `PAL_BRIDGES`: the path as given. */
  env: string | null;
  /** The file exists and was read. */
  found: boolean;
  sides: BridgeSide[];
  bridges: Bridge[];
  faults: BridgeFault[];
}

type Table = Record<string, unknown>;

const NAME = /^[a-z][a-z0-9_]*$/;

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** The lines of the file's table headers and keys, for faults: `[[sides]]`, `[[bridges]]`, `[[bridges.links]]` by index. */
class Lines {
  readonly sides: { line: number; keys: Map<string, number> }[] = [];
  readonly bridges: { line: number; keys: Map<string, number>; links: { line: number; keys: Map<string, number> }[] }[] = [];
  readonly top = new Map<string, number>();

  constructor(text: string) {
    let current: Map<string, number> = this.top;
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const header = /^\s*\[\[\s*([\w.-]+)\s*\]\]/.exec(line) ?? /^\s*\[\s*([\w.-]+)\s*\]/.exec(line);
      if (header) {
        const name = header[1]!;
        const keys = new Map<string, number>();
        if (name === "sides") this.sides.push({ line: index + 1, keys });
        else if (name === "bridges") this.bridges.push({ line: index + 1, keys, links: [] });
        else if (name === "bridges.links" && this.bridges.length) this.bridges.at(-1)!.links.push({ line: index + 1, keys });
        current = keys;
        continue;
      }
      const key = /^\s*("?)([\w-]+)\1\s*=/.exec(line);
      if (key && !current.has(key[2]!)) current.set(key[2]!, index + 1);
    }
  }
}

/** The file to read: `PAL_BRIDGES` when set (relative to the current folder), else `pal-bridges.toml` at the root. */
export function bridgesPath(root: string, cwd: string, env: NodeJS.ProcessEnv = process.env): { path: string; file: string; env: string | null } {
  const given = env[BRIDGES_ENV];
  if (!given) return { path: resolve(root, BRIDGES_FILE), file: BRIDGES_FILE, env: null };
  const path = resolve(cwd, given);
  const inside = relative(root, path);
  const file = inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside.split(sep).join("/") : path;
  return { path, file, env: given };
}

/**
 * The bridges file of a workspace, read and validated whole; `found: false` when there is none (nothing else is then
 * said anywhere). `sources` are the configured sources, by alias and repository path.
 */
export function readBridges(root: string, cwd: string, sources: readonly { alias: string; path: string }[], env: NodeJS.ProcessEnv = process.env): Bridges {
  const where = bridgesPath(root, cwd, env);
  const empty: Bridges = { file: where.file, env: where.env, found: false, sides: [], bridges: [], faults: [] };
  if (!existsSync(where.path) || !statSync(where.path).isFile()) return empty;
  return { ...parseBridges(readFileSync(where.path, "utf8"), sources), file: where.file, env: where.env, found: true };
}

const ofMapping = new WeakMap<Mapping, Bridges & { text: string | null }>();

/**
 * The bridges file of a mapping's workspace, read once per mapping (`PAL_BRIDGES` relative to the current folder), with
 * its text: what resolution is keyed by. Without the file: `found: false`, and nothing else is read.
 */
export function bridgesOf(mapping: Pick<Mapping, "workspace">): Bridges & { text: string | null } {
  const known = ofMapping.get(mapping as Mapping);
  if (known) return known;
  const { root, config } = mapping.workspace;
  const where = bridgesPath(root, process.cwd());
  let made: Bridges & { text: string | null } = { file: where.file, env: where.env, found: false, sides: [], bridges: [], faults: [], text: null };
  if (config && existsSync(where.path) && statSync(where.path).isFile()) {
    const text = readFileSync(where.path, "utf8");
    made = { ...parseBridges(text, config.sources), file: where.file, env: where.env, found: true, text };
  }
  ofMapping.set(mapping as Mapping, made);
  return made;
}

/** Validates the text of a bridges file against the configured sources. */
export function parseBridges(text: string, sources: readonly { alias: string; path: string }[]): Omit<Bridges, "file" | "env" | "found"> {
  const faults: BridgeFault[] = [];
  const fault = (line: number, sentence: string) => faults.push({ line, text: sentence });
  let data: Table;
  try {
    data = parseToml(text);
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    const reason = error.message.split("\n")[0]!.replace(/^Invalid TOML document:\s*/, "").replace(/\.$/, "");
    return { sides: [], bridges: [], faults: [{ line: error.line, text: `Not valid TOML: ${reason}; nothing in the file is read.` }] };
  }
  const lines = new Lines(text);
  const schema = data["schema"];
  if (schema === undefined) return { sides: [], bridges: [], faults: [{ line: 1, text: `\`schema\` is missing: this pal-cli reads schema ${BRIDGES_SCHEMA}, written first as \`schema = ${BRIDGES_SCHEMA}\`; nothing in the file is read.` }] };
  if (schema !== BRIDGES_SCHEMA) return { sides: [], bridges: [], faults: [{ line: lines.top.get("schema") ?? 1, text: `\`schema = ${typeof schema === "string" ? `"${schema}"` : String(schema)}\`: this pal-cli reads schema ${BRIDGES_SCHEMA}; nothing in the file is read.` }] };
  for (const key of Object.keys(data)) {
    if (!["schema", "sides", "bridges"].includes(key)) fault(lines.top.get(key) ?? 1, `Unknown key \`${key}\`: the file holds \`schema\`, \`[[sides]]\` and \`[[bridges]]\`.`);
  }
  const aliases = new Map(sources.map((source) => [source.alias, source.path]));
  const sourceList = sources.length ? sources.map((source) => `\`${source.alias}\``).join(", ") : "none";

  // [[sides]]: a far side that is not a source of this setup.
  const sides: BridgeSide[] = [];
  const sideTables = data["sides"] ?? [];
  if (!Array.isArray(sideTables) || !sideTables.every(isTable)) fault(lines.top.get("sides") ?? lines.sides[0]?.line ?? 1, "`sides` must be written as `[[sides]]` tables.");
  else for (const [index, table] of sideTables.entries()) {
    const at = lines.sides[index] ?? { line: 1, keys: new Map<string, number>() };
    const line = (key: string) => at.keys.get(key) ?? at.line;
    const before = faults.length;
    const label = typeof table["name"] === "string" ? `side \`${table["name"]}\`` : `[[sides]] ${index + 1}`;
    for (const key of Object.keys(table)) if (!["name", "about", "reach"].includes(key)) fault(line(key), `Unknown key \`${key}\` in ${label}: a side has \`name\`, \`about\` and \`reach\`.`);
    const name = table["name"];
    if (typeof name !== "string") fault(at.line, `[[sides]] ${index + 1} has no \`name\`: a side needs one, in lower snake_case.`);
    else if (!NAME.test(name)) fault(line("name"), `The side name \`${name}\` must be lower snake_case, starting with a letter.`);
    else if (sides.some((one) => one.name === name)) fault(line("name"), `The side name \`${name}\` is used twice: each side is declared once.`);
    else if (aliases.has(name)) fault(line("name"), `The side \`${name}\` is a source of pal.toml: a side is outside this setup; a bridge names a source by its alias in \`to\`.`);
    const about = table["about"];
    if (about !== undefined && typeof about !== "string") fault(line("about"), `\`about\` of ${label} must be text.`);
    const reach = table["reach"];
    if (reach === undefined) fault(at.line, `${label} has no \`reach\`: "none" (known, not reachable from here) or "hub" (reachable only through the hub).`);
    else if (reach !== "none" && reach !== "hub") fault(line("reach"), `\`reach\` of ${label} is ${JSON.stringify(reach)}: write "none" (known, not reachable from here) or "hub" (only through the hub).`);
    if (typeof name === "string") {
      sides.push({ name, about: typeof about === "string" ? about : null, reach: reach === "none" || reach === "hub" ? reach : null, line: at.line, faulty: faults.length > before });
    }
  }
  const sideNames = new Map(sides.map((side) => [side.name, side]));

  // [[bridges]] and their [[bridges.links]].
  const bridges: Bridge[] = [];
  const bridgeTables = data["bridges"] ?? [];
  if (!Array.isArray(bridgeTables) || !bridgeTables.every(isTable)) fault(lines.top.get("bridges") ?? lines.bridges[0]?.line ?? 1, "`bridges` must be written as `[[bridges]]` tables.");
  else for (const [index, table] of bridgeTables.entries()) {
    const at = lines.bridges[index] ?? { line: 1, keys: new Map<string, number>(), links: [] };
    const line = (key: string) => at.keys.get(key) ?? at.line;
    const before = faults.length;
    const name = typeof table["name"] === "string" ? table["name"] : "";
    const label = name ? `bridge \`${name}\`` : `[[bridges]] ${index + 1}`;
    for (const key of Object.keys(table)) {
      if (!["name", "protocol", "from", "to", "about", "links"].includes(key)) fault(line(key), `Unknown key \`${key}\` in ${label}: a bridge has \`name\`, \`protocol\`, \`from\`, \`to\`, \`about\` and \`[[bridges.links]]\`.`);
    }
    if (typeof table["name"] !== "string") fault(at.line, `[[bridges]] ${index + 1} has no \`name\`: a bridge needs one, in lower snake_case.`);
    else if (!NAME.test(name)) fault(line("name"), `The bridge name \`${name}\` must be lower snake_case, starting with a letter.`);
    else if (bridges.some((one) => one.name === name)) fault(line("name"), `The bridge name \`${name}\` is used twice: each bridge is declared once.`);
    const text = (key: string, what: string): string => {
      const value = table[key];
      if (value === undefined) { fault(at.line, `${label} has no \`${key}\`: ${what}.`); return ""; }
      if (typeof value !== "string" || !value.trim()) { fault(line(key), `\`${key}\` of ${label} must be non-empty text: ${what}.`); return typeof value === "string" ? value : ""; }
      return value;
    };
    const protocol = text("protocol", "a plain reference such as \"http\", printed as written");
    const from = text("from", "the source whose code writes the addresses, by its alias in pal.toml");
    if (from && !aliases.has(from)) fault(line("from"), `\`from = "${from}"\` of ${label} names no source of pal.toml: the sources are ${sourceList}.`);
    const to = text("to", "the side it reaches: a source alias of pal.toml or a [[sides]] name");
    const reach: Reach | null = aliases.has(to) ? "setup" : sideNames.get(to)?.reach ?? null;
    if (to && !aliases.has(to) && !sideNames.has(to)) {
      fault(line("to"), `\`to = "${to}"\` of ${label} names neither a source (${sourceList}) nor a side (${sides.length ? sides.map((side) => `\`${side.name}\``).join(", ") : "none declared"}).`);
    }
    const about = table["about"];
    if (about !== undefined && typeof about !== "string") fault(line("about"), `\`about\` of ${label} must be text.`);
    const links: BridgeLink[] = [];
    const linkTables = table["links"];
    if (linkTables === undefined || (Array.isArray(linkTables) && !linkTables.length)) fault(at.line, `${label} has no links: add a [[bridges.links]] table under it, with \`from\` and the far end.`);
    else if (!Array.isArray(linkTables) || !linkTables.every(isTable)) fault(line("links"), `\`links\` of ${label} must be written as [[bridges.links]] tables.`);
    else for (const [number, link] of linkTables.entries()) {
      const place = at.links[number] ?? { line: at.line, keys: new Map<string, number>() };
      const linkLine = (key: string) => place.keys.get(key) ?? place.line;
      const which = `link ${number + 1} of ${label}`;
      for (const key of Object.keys(link)) if (!["from", "to", "to_name", "within"].includes(key)) fault(linkLine(key), `Unknown key \`${key}\` in ${which}: a link has \`from\`, \`to\` or \`to_name\`, and \`within\`.`);
      const writtenFrom = link["from"];
      let fromPattern: AddressPattern | null = null;
      if (writtenFrom === undefined) fault(place.line, `${which} has no \`from\`: the address as ${from ? `\`${from}\`` : "the calling side"} writes it.`);
      else if (typeof writtenFrom !== "string") fault(linkLine("from"), `\`from\` of ${which} must be text: the address as the calling side writes it.`);
      else {
        const parsed = parseFrom(writtenFrom);
        if ("fault" in parsed) fault(linkLine("from"), `\`from\` of ${which}: ${parsed.fault}.`);
        else fromPattern = parsed.pattern;
      }
      const writtenTo = link["to"];
      const toName = link["to_name"];
      let toPattern: AddressPattern | null = null;
      if (writtenTo !== undefined && toName !== undefined) fault(linkLine("to_name"), `${which} has both \`to\` and \`to_name\`: the far end is one of them, the address or the entry's name.`);
      if (writtenTo === undefined && toName === undefined && reach === "setup") {
        fault(place.line, `${which} has neither \`to\` nor \`to_name\`: \`${to}\` is a source of this setup, so the far end is needed (the address as it spells it, or its entry's name).`);
      }
      if (writtenTo !== undefined) {
        if (typeof writtenTo !== "string") fault(linkLine("to"), `\`to\` of ${which} must be text: the address as the far side spells it, from /.`);
        else {
          // A `from` with a fault carries nothing PAL can check the names against: `to` is read alone.
          const parsed = parseTo(writtenTo, fromPattern);
          if ("fault" in parsed) fault(linkLine("to"), `\`to\` of ${which}: ${parsed.fault}.`);
          else toPattern = parsed.pattern;
        }
      }
      if (toName !== undefined && (typeof toName !== "string" || !toName.trim())) fault(linkLine("to_name"), `\`to_name\` of ${which} must be non-empty text: the far entry's name, as its framework gives it.`);
      const within: string[] = [];
      const writtenWithin = link["within"];
      if (writtenWithin !== undefined) {
        if (!Array.isArray(writtenWithin) || !writtenWithin.every((one) => typeof one === "string")) fault(linkLine("within"), `\`within\` of ${which} must be a list of files or folders of \`${from || "the calling source"}\`.`);
        else for (const path of writtenWithin as string[]) {
          const normal = repoPath(path);
          const home = aliases.get(from);
          if (normal === null) fault(linkLine("within"), `\`within\` of ${which} holds \`${path}\`: a file or folder inside the repository, relative to its root.`);
          else if (home !== undefined && !(home === "." || normal === home || normal.startsWith(`${home}/`))) fault(linkLine("within"), `\`within\` of ${which} holds \`${path}\`, which is outside \`${from}\` (${home}/).`);
          else within.push(normal);
        }
      }
      links.push({ line: place.line, from: typeof writtenFrom === "string" ? writtenFrom : "", to: typeof writtenTo === "string" ? writtenTo : null,
        toName: typeof toName === "string" ? toName : null, within, fromPattern, toPattern });
    }
    bridges.push({ name, line: at.line, protocol, from, to, reach, about: typeof about === "string" ? about : null, links, faulty: faults.length > before });
  }
  faults.sort((a, b) => a.line - b.line);
  return { sides, bridges, faults };
}

