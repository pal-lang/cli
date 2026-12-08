/**
 * The hub settings: `pal-hub.toml` beside `pal.toml` (committed: the team sees which hub and what is sent), the
 * machine's own `.pal/hub.toml` (the token, and an address for this machine only) and the environment (`PAL_HUB`,
 * `PAL_HUB_URL`, `PAL_HUB_TOKEN`). Read only by `pal-cli hub`: a fault here stops those commands and no other, and
 * nothing is added to `pal.toml`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parse as parseToml, TomlError } from "smol-toml";

export const HUB_FILE = "pal-hub.toml";
/** Names another settings file to read instead of `pal-hub.toml`, relative to the current folder. */
export const HUB_ENV = "PAL_HUB";
export const HUB_URL_ENV = "PAL_HUB_URL";
export const HUB_TOKEN_ENV = "PAL_HUB_TOKEN";
export const HUB_LOCAL_FILE = ".pal/hub.toml";
export const HUB_SCHEMA = 1;

export type NotesSetting = "all" | "alarm" | "none";

export interface HubConfig {
  /** The settings file as printed: a repository path, or the path `PAL_HUB` gives when it is outside the repository. */
  file: string;
  use: string;
  /** Normalised: scheme, host, port and path, no trailing slash. */
  url: string;
  /** Where `url` was read. */
  urlFrom: string;
  project: string;
  places: boolean;
  notes: NotesSetting;
  agreement: boolean;
  options: Record<string, string | number | boolean>;
  token: string | null;
  /** Where the token was read; `null` when none is set. */
  tokenFrom: string | null;
  /** `.pal/hub.toml` exists and was read. */
  local: boolean;
}

export interface HubFault {
  /** The file as printed. */
  file: string;
  line: number;
  text: string;
}

export type HubSettingsRead =
  | { kind: "missing"; file: string }
  | { kind: "faults"; faults: HubFault[] }
  | { kind: "ok"; config: HubConfig };

/** The option keys a hub plugin takes, by its id; `null` when no hub plugin has that id. */
export type OptionKeys = (use: string) => readonly string[] | null;

/** The file to read: `PAL_HUB` when set (relative to the current folder), else `pal-hub.toml` at the root. */
export function hubPath(root: string, cwd: string, env: NodeJS.ProcessEnv = process.env): { path: string; file: string } {
  const given = env[HUB_ENV];
  if (!given) return { path: resolve(root, HUB_FILE), file: HUB_FILE };
  const path = resolve(cwd, given);
  const inside = relative(root, path);
  const file = inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside.split(sep).join("/") : path;
  return { path, file };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PROJECT = /^[a-z0-9-]{1,64}$/;
const TOP_KEYS = ["schema", "use", "url", "project", "places", "notes", "agreement", "options"];
const LOCAL_KEYS = ["url", "token"];

/** A hub address checked and normalised (scheme, host, port, path without a trailing slash), or why it is refused. */
export function normaliseAddress(text: string): { url: string } | { fault: string } {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return { fault: `The hub address \`${text}\` is not an address: write it as https://host/path.` };
  }
  if (url.username || url.password || url.search || url.hash || text.includes("?") || text.includes("#")) {
    return { fault: "The hub address may not hold a user, a password, a query or a fragment." };
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { fault: "The hub address must use https (http only on this machine: localhost, 127.0.0.1 or [::1])." };
  }
  const path = url.pathname.replace(/\/+$/, "");
  return { url: `${url.protocol}//${url.host}${path}` };
}

/** The line of each top-level key and of each key of `[options]`, as written (first one wins). */
function keyLines(text: string): { top: Map<string, number>; options: Map<string, number>; optionsLine: number | null } {
  const top = new Map<string, number>();
  const options = new Map<string, number>();
  let optionsLine: number | null = null;
  let current: Map<string, number> | null = top;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const header = /^\s*\[\s*([\w.-]+)\s*\]/.exec(line);
    if (header) {
      if (header[1] === "options") { optionsLine = index + 1; current = options; } else { current = null; if (!top.has(header[1]!)) top.set(header[1]!, index + 1); }
      continue;
    }
    const key = /^\s*("?)([\w-]+)\1\s*=/.exec(line);
    if (key && current && !current.has(key[2]!)) current.set(key[2]!, index + 1);
  }
  return { top, options, optionsLine };
}

function parse(text: string, file: string): { data: Record<string, unknown> } | { faults: HubFault[] } {
  try {
    return { data: parseToml(text) as Record<string, unknown> };
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    const reason = error.message.split("\n")[0]!.replace(/^Invalid TOML document:\s*/, "").replace(/\.$/, "");
    return { faults: [{ file, line: error.line, text: `Not valid TOML: ${reason}; nothing in the file is read.` }] };
  }
}

/**
 * Reads the hub settings whole: every fault with its file and line, or the settings; `missing` when there is no
 * `pal-hub.toml` (nothing else is read then). `optionKeys` names the keys the chosen plugin takes, from its manifest.
 */
export function readHubSettings(root: string, cwd: string, optionKeys: OptionKeys, env: NodeJS.ProcessEnv = process.env): HubSettingsRead {
  const where = hubPath(root, cwd, env);
  if (!existsSync(where.path) || !statSync(where.path).isFile()) return { kind: "missing", file: where.file };
  const faults: HubFault[] = [];
  const text = readFileSync(where.path, "utf8");
  const parsed = parse(text, where.file);
  if ("faults" in parsed) return { kind: "faults", faults: parsed.faults };
  const data = parsed.data;
  const lines = keyLines(text);
  const at = (key: string) => lines.top.get(key) ?? 1;
  const fault = (line: number, sentence: string, file = where.file) => faults.push({ file, line, text: sentence });

  const schema = data["schema"];
  if (schema === undefined) return { kind: "faults", faults: [{ file: where.file, line: 1, text: `\`schema\` is missing: this pal-cli reads schema ${HUB_SCHEMA}, written first as \`schema = ${HUB_SCHEMA}\`.` }] };
  if (schema !== HUB_SCHEMA) return { kind: "faults", faults: [{ file: where.file, line: at("schema"), text: `\`schema = ${typeof schema === "string" ? `"${schema}"` : String(schema)}\`: this pal-cli reads schema ${HUB_SCHEMA}.` }] };

  if (data["token"] !== undefined) {
    fault(at("token"), `${where.file} is committed, so it may not hold \`token\`: move it to ${HUB_LOCAL_FILE} or ${HUB_TOKEN_ENV}; if this file was ever committed with it, revoke that token at the hub.`);
  }
  for (const key of Object.keys(data)) {
    if (!TOP_KEYS.includes(key) && key !== "token") fault(at(key), `Unknown key \`${key}\`: ${where.file} holds schema, use, url, project, places, notes, agreement and [options].`);
  }

  const use = data["use"];
  let options: string[] | null = null;
  if (use === undefined) fault(1, "`use` is missing: name the hub plugin by its id (pal-cli plugin list --kind hub lists them).");
  else if (typeof use !== "string" || (options = optionKeys(use) as string[] | null) === null) fault(at("use"), `No hub plugin \`${String(use)}\`: run pal-cli plugin list --kind hub.`);

  const project = data["project"];
  if (typeof project !== "string" || !PROJECT.test(project)) fault(project === undefined ? 1 : at("project"), "`project` is the hub's name for this project: lower case letters, digits and `-`, 1 to 64 characters.");
  const places = data["places"] ?? false;
  if (typeof places !== "boolean") fault(at("places"), "`places` is true or false.");
  const notes = data["notes"] ?? "all";
  if (notes !== "all" && notes !== "alarm" && notes !== "none") fault(at("notes"), "`notes` is \"all\", \"alarm\" or \"none\".");
  const agreement = data["agreement"] ?? false;
  if (typeof agreement !== "boolean") fault(at("agreement"), "`agreement` is true or false.");

  const given: Record<string, string | number | boolean> = {};
  const table = data["options"];
  if (table !== undefined) {
    if (typeof table !== "object" || table === null || Array.isArray(table) || table instanceof Date) fault(at("options"), "`options` must be a table: `[options]`.");
    else for (const [key, value] of Object.entries(table)) {
      const line = lines.options.get(key) ?? lines.optionsLine ?? 1;
      if (options !== null && !options.includes(key)) {
        fault(line, `The hub plugin \`${String(use)}\` takes no option \`${key}\`; ${options.length ? `it takes: ${options.join(", ")}` : "it takes none"}.`);
      } else if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        fault(line, `The option \`${key}\` is text, a number or true or false.`);
      } else given[key] = value;
    }
  }

  // The machine's own file: the token, and an address for this machine only.
  const localPath = resolve(root, HUB_LOCAL_FILE);
  let local: Record<string, unknown> = {};
  const hasLocal = existsSync(localPath) && statSync(localPath).isFile();
  let localLines: Map<string, number> = new Map();
  if (hasLocal) {
    const localText = readFileSync(localPath, "utf8");
    const read = parse(localText, HUB_LOCAL_FILE);
    if ("faults" in read) faults.push(...read.faults);
    else {
      local = read.data;
      localLines = keyLines(localText).top;
      for (const key of Object.keys(local)) {
        if (!LOCAL_KEYS.includes(key)) fault(localLines.get(key) ?? 1, `Unknown key \`${key}\`: ${HUB_LOCAL_FILE} holds url and token.`, HUB_LOCAL_FILE);
      }
      if (local["token"] !== undefined && (typeof local["token"] !== "string" || !local["token"].trim())) fault(localLines.get("token") ?? 1, "`token` is the text the hub issued.", HUB_LOCAL_FILE);
      if (local["url"] !== undefined && typeof local["url"] !== "string") fault(localLines.get("url") ?? 1, "`url` is the hub's address, as text.", HUB_LOCAL_FILE);
    }
  }

  // The address: PAL_HUB_URL, then .pal/hub.toml, then pal-hub.toml.
  const fromEnv = env[HUB_URL_ENV];
  const candidates: { value: unknown; from: string; file: string; line: number }[] = [
    { value: fromEnv || undefined, from: HUB_URL_ENV, file: HUB_URL_ENV, line: 0 },
    { value: local["url"], from: HUB_LOCAL_FILE, file: HUB_LOCAL_FILE, line: localLines.get("url") ?? 1 },
    { value: data["url"], from: where.file, file: where.file, line: at("url") },
  ];
  if (data["url"] !== undefined && typeof data["url"] !== "string") fault(at("url"), "`url` is the hub's address, as text.");
  const chosen = candidates.find((one) => typeof one.value === "string" && one.value.trim());
  let url = "";
  if (!chosen) fault(1, `No hub address: set \`url\` in ${where.file}, or in ${HUB_LOCAL_FILE} for this machine only, or ${HUB_URL_ENV}.`);
  else {
    const normal = normaliseAddress(chosen.value as string);
    if ("fault" in normal) fault(chosen.line, normal.fault, chosen.file);
    else url = normal.url;
  }

  const envToken = env[HUB_TOKEN_ENV];
  const token = envToken ? envToken : typeof local["token"] === "string" && local["token"].trim() ? local["token"].trim() : null;
  const tokenFrom = envToken ? HUB_TOKEN_ENV : token !== null ? HUB_LOCAL_FILE : null;

  if (faults.length) return { kind: "faults", faults: faults.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file === where.file ? -1 : 1)) };
  return {
    kind: "ok",
    config: { file: where.file, use: use as string, url, urlFrom: chosen!.from, project: project as string, places: places as boolean, notes: notes as NotesSetting,
      agreement: agreement as boolean, options: given, token, tokenFrom, local: hasLocal },
  };
}

/** The sentence for a missing token, when the hub is to be contacted. */
export const NO_TOKEN = `No token for the hub: put \`token = "…"\` in ${HUB_LOCAL_FILE} or set ${HUB_TOKEN_ENV}; the hub shows a token once when it is created.`;

/** The sentence when Git does not ignore `.pal/hub.toml`. */
export const TRACKED_TOKEN = `\`${HUB_LOCAL_FILE}\` holds the token and Git does not ignore it: add \`/.pal/*\` to .gitignore, as pal-cli init writes.`;
