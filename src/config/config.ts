import { existsSync } from "node:fs";
import { parse as parseToml, TomlError } from "smol-toml";
import { findAdapter, type Pin, preinstalled } from "../plugins/lang.js";
import { isKind, type Kind, KINDS } from "../plugins/kinds.js";
import { otherKind, type PluginPin, type PluginPins } from "../plugins/registry.js";
import { type Code, type Diagnostic, fileDiagnostic } from "../model/codes.js";
import { RepoFiles, repoPath } from "./files.js";

export const CONFIG_FILE = "pal.toml";
export const PROJECT_RECORD_FILE = "pal-record.json";

/** One `[[sources]]` table; every path is repository-relative and normalised. */
export interface Source {
  alias: string;
  pal: string;
  path: string;
  /** The primary language: the first of `languages`. */
  language: string;
  /** Every language the source's files are written in; a file is read by the one that claims its extension. */
  languages: string[];
  /** Extensions (with the dot) given to one of `languages` by `[sources.extensions]`, overriding the adapters' own claims. */
  extensions: Record<string, string>;
  /** `framework` plugins this source's code uses, by id; absent when not written. */
  frameworks?: string[];
  /** `analyzer` plugins that add facts to this source's languages, by id; absent when not written. */
  analyzers?: string[];
  /**
   * `tpl-engine` plugins that read this source's templates, by id; absent when not written (each preinstalled engine
   * for one of its languages that finds the source uses it is then on); `[]` turns every one off.
   */
  templates?: string[];
  bootstrap: string | null;
  tests: string[];
  exclude: string[];
}

export interface Config {
  name: string | null;
  instructionFile?: string;
  results: string[];
  testRunners: Record<string, TestRunner>;
  /** `[plugins.<kind>]`, by kind then id: exact pins, or `"global"`. Every kind is present. */
  plugins: PluginPins;
  sources: Source[];
  /** `[survey]`: what the project tells survey. `owners` are PAL targets survey lists first. */
  /** refusals: names of the project's own functions whose call refuses (return error(...)): survey counts their calls as refusals. */
  survey?: { owners: string[]; sensitive?: string[]; refusals?: string[] };
  /** Where things are written, for diagnostics: pins by `<kind>/<id>`, and each source's `languages` and `frameworks`. */
  positions: { plugins: Record<string, Position>; languages: Position[]; frameworks?: Record<string, Position>; analyzers?: Record<string, Position>; templates?: Record<string, Position> };
}

export interface TestRunner {
  command: string[];
  cwd: string;
  inputs: string[];
  timeoutMs: number;
  /** False runs proof tests one at a time; by default tests in different files run at once. */
  parallel?: boolean;
}

export interface Position {
  line: number;
  col: number;
}

export interface ConfigResult {
  /** `null` when `pal.toml` is missing or invalid (`E001`). */
  config: Config | null;
  diagnostics: Diagnostic[];
}

const SOURCE_KEYS = ["alias", "pal", "path", "languages", "language", "extensions", "frameworks", "analyzers", "templates", "bootstrap", "tests", "exclude", "incoming_references"];
const ALIAS = /^[a-z][a-z0-9_]*$/;
const LANGUAGE_ID = /^[a-z][a-z0-9-]*$/;
const PIN = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

type Table = Record<string, unknown>;

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Finds the line of a key in `pal.toml`, for messages; falls back to its table's header, then to line 1. */
class Locator {
  readonly #lines: string[];

  constructor(text: string) {
    this.#lines = text.split(/\r?\n/);
  }

  at(table: string | null, index: number, key: string | null): { line: number; col: number } {
    const counts = new Map<string, number>();
    let current: string | null = null;
    let currentIndex = 0;
    let header: { line: number; col: number } | null = null;
    for (const [number, text] of this.#lines.entries()) {
      const array = /^\s*\[\[\s*([\w.-]+)\s*\]\]/.exec(text);
      const single = array ? null : /^\s*\[\s*([\w.-]+)\s*\]/.exec(text);
      if (array || single) {
        current = (array ?? single)![1]!;
        currentIndex = array ? (counts.get(current) ?? 0) : 0;
        if (array) counts.set(current, currentIndex + 1);
        if (current === table && currentIndex === index) header = { line: number + 1, col: 1 };
        continue;
      }
      if (key === null || current !== table || currentIndex !== index) continue;
      const match = new RegExp(`^(\\s*)(${key}|"${key}")\\s*=`).exec(text);
      if (match) return { line: number + 1, col: match[1]!.length + 1 };
    }
    return header ?? { line: 1, col: 1 };
  }
}

/** Reads and validates `pal.toml` at `root`. */
export function loadConfig(root: string, files = new RepoFiles(root)): ConfigResult {
  const kind = files.kind(CONFIG_FILE);
  if (kind !== "file") {
    // A root that does not exist (a mistyped --root): init there would set up the wrong place.
    const detail = kind === null && !existsSync(root)
      ? `The folder ${root} does not exist: check --root (or the current folder). pal-cli init sets up an existing project folder.`
      : kind === null
      ? `There is no \`${CONFIG_FILE}\` in ${root}. Inside a project that uses PAL, run pal-cli from its root (where pal.toml is) or pass --root; to set PAL up here, run \`pal-cli init\`.`
      : `\`${CONFIG_FILE}\` must be a file.`;
    return { config: null, diagnostics: [fileDiagnostic("E001", CONFIG_FILE, 1, 1, detail)] };
  }
  const text = files.read(CONFIG_FILE);
  if (text === null) return { config: null, diagnostics: [fileDiagnostic("E001", CONFIG_FILE, 1, 1, `Cannot read \`${CONFIG_FILE}\`.`)] };
  return parseConfig(text.toString("utf8"), files);
}

/** Validates config text against the repository, including a proposed edit. */
export function parseConfig(text: string, files: RepoFiles): ConfigResult {
  const diagnostics: Diagnostic[] = [];
  let data: Table;
  try {
    data = parseToml(text);
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    const reason = error.message.split("\n")[0]!.replace(/^Invalid TOML document:\s*/, "");
    return { config: null, diagnostics: [fileDiagnostic("E001", CONFIG_FILE, error.line, error.column, `Not valid TOML: ${reason}.`)] };
  }

  const where = new Locator(text);
  const report = (code: Code, at: { line: number; col: number }, detail: string): void => {
    diagnostics.push(fileDiagnostic(code, CONFIG_FILE, at.line, at.col, detail));
  };
  const invalid = (table: string | null, index: number, key: string | null, detail: string): void => report("E001", where.at(table, index, key), detail);
  const checkKeys = (table: Table, allowed: readonly string[], name: string | null, index: number, context: string): void => {
    for (const key of Object.keys(table)) {
      if (!allowed.includes(key)) invalid(name, index, key, `Unknown key \`${key}\`${context}.`);
    }
  };
  const optionalString = (table: Table, key: string, name: string | null, index: number, context: string): string | null => {
    const value = table[key];
    if (value === undefined) return null;
    if (typeof value === "string") return value;
    invalid(name, index, key, `\`${key}\`${context} must be a string.`);
    return null;
  };
  const optionalStrings = (table: Table, key: string, name: string | null, index: number, context: string): string[] => {
    const value = table[key];
    if (value === undefined) return [];
    if (isStrings(value)) return value;
    invalid(name, index, key, `\`${key}\`${context} must be an array of strings.`);
    return [];
  };
  const path = (value: string | null, key: string, name: string | null, index: number, context: string): string | null => {
    if (value === null) return null;
    const normal = repoPath(value);
    if (normal === null) invalid(name, index, key, `\`${key}\`${context} must be a path inside the repository, relative to its root: found \`${value}\`.`);
    return normal;
  };
  const section = (key: string, allowed: readonly string[] | null): Table => {
    const value = data[key];
    if (value === undefined) return {};
    if (!isTable(value)) {
      invalid(null, 0, key, `\`${key}\` must be a table: \`[${key}]\`.`);
      return {};
    }
    if (allowed) checkKeys(value, allowed, key, 0, ` in [${key}]`);
    return value;
  };

  // Keys an older pal-cli wrote: each names its replacement, and init rewrites them.
  const MIGRATE = `Run \`pal-cli init\` to rewrite ${CONFIG_FILE}, or change the key by hand.`;
  if (data["languages"] !== undefined) invalid("languages", 0, null, `\`[languages]\` is now \`[plugins.lang]\`. ${MIGRATE}`);
  if (data["caps"] !== undefined) invalid(null, 0, "caps", `\`[caps.<kind>]\` is now \`[plugins.<kind>]\`. ${MIGRATE}`);
  checkKeys(data, ["project", "base", "proof", "plugins", "sources", "test_runners", "instructions", "survey", "languages", "caps"], null, 0, "");
  const plugins: PluginPins = { lang: {}, framework: {}, analyzer: {}, "tpl-engine": {}, hub: {} };
  const pluginPositions: Record<string, Position> = {};
  if (data["plugins"] !== undefined) {
    if (!isTable(data["plugins"])) invalid(null, 0, "plugins", "`plugins` must be tables by kind: `[plugins.framework]`.");
    else for (const [kind, table] of Object.entries(data["plugins"])) {
      const name = `plugins.${kind}`;
      if (!isKind(kind)) {
        invalid(name, 0, null, `Unknown plugin kind \`${kind}\` in [plugins]; the kinds are ${KINDS.map((one) => `\`${one}\``).join(", ")}.`);
        continue;
      }
      if (!isTable(table)) {
        invalid(name, 0, null, `\`${name}\` must be a table: \`[${name}]\`.`);
        continue;
      }
      for (const [id, value] of Object.entries(table)) {
        const pin = typeof value === "string" ? PIN.exec(value) : null;
        if (!LANGUAGE_ID.test(id)) invalid(name, 0, id, `The plugin id \`${id}\` in [${name}] must be lower case, starting with a letter.`);
        else if (value !== "global" && !pin) invalid(name, 0, id, `\`${id}\` in [${name}] must pin an exact version, \`"<package>@<version>"\` such as \`"pal-plugin-${kind}-${id}@1.0.0"\` or \`"@pal-lang/${kind}-${id}@1.0.0"\`, or be \`"global"\` for \`~/.pal/plugins/${kind}/${id}/\`.`);
        else {
          (plugins[kind] as Record<string, PluginPin>)[id] = value === "global" ? "global" : { package: pin![1]!, version: pin![2]! };
          pluginPositions[`${kind}/${id}`] = where.at(name, 0, id);
        }
      }
    }
  }
  const project = section("project", ["name"]);
  const base = section("base", ["ref"]);
  const proof = section("proof", ["results"]);
  const name = optionalString(project, "name", "project", 0, " in [project]");
  const instructions = section("instructions", ["file"]);
  const instructionFile = path(optionalString(instructions, "file", "instructions", 0, " in [instructions]"), "file", "instructions", 0, " in [instructions]");
  if (instructionFile !== null && (!instructionFile.endsWith(".md") || instructionFile.split("/").some((part) => part === ".git" || part === ".pal"))) {
    invalid("instructions", 0, "file", "The instruction file must be a project Markdown file.");
  }
  optionalString(base, "ref", "base", 0, " in [base]"); // Accepted for older project files.
  // The project's canonical owners, as targets: survey checks them against the mapping and lists them first.
  const surveyTable = section("survey", ["owners", "sensitive", "refusals"]);
  const owners = optionalStrings(surveyTable, "owners", "survey", 0, " in [survey]");
  // Words that mark sensitive data in names: the project's list replaces survey's default.
  const sensitive = surveyTable["sensitive"] === undefined ? null : optionalStrings(surveyTable, "sensitive", "survey", 0, " in [survey]");
  // Functions whose call is a refusal returned as a value (return error("terminal_capacity", 429)): not a raise.
  const refusals = optionalStrings(surveyTable, "refusals", "survey", 0, " in [survey]");
  const results = optionalStrings(proof, "results", "proof", 0, " in [proof]").flatMap((result) => path(result, "results", "proof", 0, " in [proof]") ?? []);

  const sources: Source[] = [];
  const tables = data["sources"] ?? [];
  if (!Array.isArray(tables) || !tables.every(isTable)) {
    invalid(null, 0, "sources", "`sources` must be written as `[[sources]]` tables.");
  } else {
    for (const [index, table] of tables.entries()) {
      const context = ` in [[sources]] ${index + 1}`;
      checkKeys(table, SOURCE_KEYS, "sources", index, context);
      const required = (key: string): string | null => {
        if (table[key] === undefined) {
          invalid("sources", index, null, `\`${key}\` is required${context}.`);
          return null;
        }
        return optionalString(table, key, "sources", index, context);
      };
      const alias = required("alias");
      const pal = path(required("pal"), "pal", "sources", index, context);
      const real = path(required("path"), "path", "sources", index, context);
      let languages: string[] = [];
      if (table["language"] !== undefined) {
        const written = typeof table["language"] === "string" ? `"${table["language"]}"` : "…";
        invalid("sources", index, "language", `\`language\`${context} is now \`languages = [${written}]\`. ${MIGRATE}`);
      } else if (table["languages"] === undefined) {
        invalid("sources", index, null, `\`languages\` is required${context}: \`languages = ["<id>"]\`, with an installed lang plugin's id (pal-cli plugin list --kind lang).`);
      } else {
        languages = optionalStrings(table, "languages", "sources", index, context);
        if (Array.isArray(table["languages"]) && !languages.length && isStrings(table["languages"])) invalid("sources", index, "languages", `\`languages\`${context} must name at least one language.`);
        if (new Set(languages).size !== languages.length) invalid("sources", index, "languages", `\`languages\`${context} lists a language twice.`);
      }
      for (const id of languages) if (!LANGUAGE_ID.test(id)) invalid("sources", index, "languages", `The language id \`${id}\`${context} must be lower case, starting with a letter.`);
      const language = languages[0] ?? null;
      const extensions: Record<string, string> = {};
      const extensionTable = table["extensions"];
      if (extensionTable !== undefined) {
        if (!isTable(extensionTable)) invalid("sources", index, "extensions", `\`extensions\`${context} must be a table, such as \`extensions = { ".mjs" = "javascript" }\`.`);
        else for (const [extension, id] of Object.entries(extensionTable)) {
          const dotted = extension.startsWith(".") ? extension : `.${extension}`;
          if (!/^\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(dotted)) invalid("sources", index, "extensions", `\`${extension}\` in \`extensions\`${context} is not a file extension.`);
          else if (typeof id !== "string" || !languages.includes(id)) invalid("sources", index, "extensions", `\`${extension}\` in \`extensions\`${context} must name one of the source's languages (${languages.map((one) => `\`${one}\``).join(", ")}).`);
          else extensions[dotted] = id;
        }
      }
      const frameworks = table["frameworks"] === undefined ? null : optionalStrings(table, "frameworks", "sources", index, context);
      for (const id of frameworks ?? []) if (!LANGUAGE_ID.test(id)) invalid("sources", index, "frameworks", `The framework id \`${id}\`${context} must be lower case, starting with a letter.`);
      if (frameworks && new Set(frameworks).size !== frameworks.length) invalid("sources", index, "frameworks", `\`frameworks\`${context} lists a framework twice.`);
      const analyzers = table["analyzers"] === undefined ? null : optionalStrings(table, "analyzers", "sources", index, context);
      for (const id of analyzers ?? []) if (!LANGUAGE_ID.test(id)) invalid("sources", index, "analyzers", `The analyzer id \`${id}\`${context} must be lower case, starting with a letter.`);
      if (analyzers && new Set(analyzers).size !== analyzers.length) invalid("sources", index, "analyzers", `\`analyzers\`${context} lists an analyzer twice.`);
      const templates = table["templates"] === undefined ? null : optionalStrings(table, "templates", "sources", index, context);
      for (const id of templates ?? []) if (!LANGUAGE_ID.test(id)) invalid("sources", index, "templates", `The template engine id \`${id}\`${context} must be lower case, starting with a letter.`);
      if (templates && new Set(templates).size !== templates.length) invalid("sources", index, "templates", `\`templates\`${context} lists a template engine twice.`);
      if (table["incoming_references"] !== undefined) {
        const written = typeof table["incoming_references"] === "string" ? `"${table["incoming_references"]}"` : "…";
        invalid("sources", index, "incoming_references", `\`incoming_references\`${context} is now \`analyzers = [${written}]\`. ${MIGRATE}`);
      }
      const bootstrap = path(optionalString(table, "bootstrap", "sources", index, context), "bootstrap", "sources", index, context);
      const tests = optionalStrings(table, "tests", "sources", index, context);
      const exclude = optionalStrings(table, "exclude", "sources", index, context);
      if (alias !== null && !ALIAS.test(alias)) invalid("sources", index, "alias", `The alias \`${alias}\`${context} must be lower snake_case, starting with a letter.`);
      const earlier = sources.findIndex((source) => source.alias === alias);
      if (alias !== null && earlier >= 0) invalid("sources", index, "alias", `The alias \`${alias}\` is already used by [[sources]] ${earlier + 1}.`);
      if (alias !== null && pal !== null && pal !== `pal/${alias}` && !(pal === "pal" && tables.length === 1)) {
        const allowed = tables.length === 1 ? `\`pal/${alias}\` or \`pal\`` : `\`pal/${alias}\``;
        invalid("sources", index, "pal", `\`pal\`${context} must be ${allowed}: found \`${pal}\`.`);
      }
      if (real !== null) {
        const other = sources.findIndex((source) => overlaps(source.path, real));
        if (other >= 0) invalid("sources", index, "path", `\`path\` \`${real}\`${context} overlaps \`${sources[other]!.path}\` of [[sources]] ${other + 1}: a real file belongs to one source.`);
      }
      sources.push({ alias: alias ?? "", pal: pal ?? "", path: real ?? "", language: language ?? "", languages, extensions, ...(frameworks ? { frameworks } : {}), ...(analyzers ? { analyzers } : {}), ...(templates ? { templates } : {}), bootstrap, tests, exclude,
      });
    }
  }
  const testRunners: Record<string, TestRunner> = Object.create(null);
  for (const [alias, value] of Object.entries(section("test_runners", null))) {
    const table = `test_runners.${alias}`;
    const context = ` in [${table}]`;
    if (!isTable(value) || !sources.some((source) => source.alias === alias)) {
      invalid(table, 0, null, `[${table}] must be a table for a configured source alias.`);
      continue;
    }
    checkKeys(value, ["command", "cwd", "inputs", "timeout_ms", "parallel"], table, 0, context);
    const command = optionalStrings(value, "command", table, 0, context);
    const args = command.slice(1).join("\n");
    if (!command[0] || /[{}]/.test(command[0]) || !args.includes("{file}") || !/\{test(?:_pattern)?\}/.test(args) ||
        /[{}]/.test(args.replaceAll(/\{(?:file|test|test_pattern|report)\}/g, "")) || command.some((arg) => arg.includes("\0"))) {
      invalid(table, 0, "command", `\`command\`${context} needs an executable and arguments containing {file} and {test} or {test_pattern}. The optional {report} names a fresh report file.`);
    }
    const cwd = path(optionalString(value, "cwd", table, 0, context), "cwd", table, 0, context) ?? ".";
    const inputs = optionalStrings(value, "inputs", table, 0, context).flatMap((input) => path(input, "inputs", table, 0, context) ?? []);
    const timeout = value["timeout_ms"] ?? 60_000;
    if (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 600_000) {
      invalid(table, 0, "timeout_ms", `\`timeout_ms\`${context} must be a whole number between 1 and 600000.`);
    }
    const parallel = value["parallel"] ?? true;
    if (typeof parallel !== "boolean") invalid(table, 0, "parallel", `\`parallel\`${context} must be true or false.`);
    testRunners[alias] = { command, cwd, inputs, timeoutMs: Number(timeout), ...(parallel === false ? { parallel: false } : {}) };
  }
  if (diagnostics.length > 0) return { config: null, diagnostics };

  for (const [index, source] of sources.entries()) {
    const at = (key: string) => where.at("sources", index, key);
    if (files.kind(source.path) !== "dir") report("E002", at("path"), `The source \`${source.alias}\` has no directory \`${source.path}\`.`);
    if (files.kind(source.pal) !== "dir") report("E002", at("pal"), `The source \`${source.alias}\` has no PAL root \`${source.pal}\`.`);
    for (const id of source.languages) if (findAdapter(id, plugins.lang, files.root) === null) {
      const known = [...new Set(preinstalled().flatMap((item) => item.declaration.languages))].map((one) => `\`${one}\``).join(", ");
      const other = otherKind("lang", id, { root: files.root, pins: plugins });
      report("E003", at("languages"), other ? other.detail : `No lang plugin for \`${id}\`: use ${known}, or add one with \`pal-cli plugin add lang ${id}\`.`);
    }
    if (source.bootstrap !== null && files.kind(source.bootstrap) !== "file") report("E004", at("bootstrap"), `The source \`${source.alias}\` has no file \`${source.bootstrap}\`.`);
  }
  const positions = {
    plugins: pluginPositions,
    languages: sources.map((_source, index) => where.at("sources", index, "languages")),
    ...(sources.some((source) => source.frameworks) ? { frameworks: Object.fromEntries(sources.flatMap((source, index) => source.frameworks ? [[source.alias, where.at("sources", index, "frameworks")]] : [])) } : {}),
    ...(sources.some((source) => source.analyzers) ? { analyzers: Object.fromEntries(sources.flatMap((source, index) => source.analyzers ? [[source.alias, where.at("sources", index, "analyzers")]] : [])) } : {}),
    ...(sources.some((source) => source.templates) ? { templates: Object.fromEntries(sources.flatMap((source, index) => source.templates ? [[source.alias, where.at("sources", index, "templates")]] : [])) } : {}),
  };
  return { config: { name, ...(instructionFile === null ? {} : { instructionFile }), results, plugins, sources, testRunners, ...(owners.length || sensitive || refusals.length ? { survey: { owners, ...(sensitive ? { sensitive } : {}), ...(refusals.length ? { refusals } : {}) } } : {}), positions }, diagnostics };
}

/** Every kind's pins for the plugin registry; none without a config. */
export function pluginPins(config: Config | null | undefined): PluginPins {
  return config?.plugins ?? { lang: {}, framework: {}, analyzer: {}, "tpl-engine": {}, hub: {} };
}

function overlaps(a: string, b: string): boolean {
  return a === b || a === "." || b === "." || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
