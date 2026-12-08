import { loadTemplateEngine, sourceEngines } from "../plugins/tpl-engine.js";
import { verbatim, WIDTH } from "./render.js";
import { editDistance } from "../model/edit-distance.js";
/**
 * `pal-cli docs [index | <topic> | lang/<id> | all]`: bundled
 * topics, bundled and configured adapter guides, and project
 * topics in `pal/skills/*.md`, which override bundled ones with the same id.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findAdapter, installedAdapter, loadAdapter, preinstalled, readAdapterGuide } from "../plugins/lang.js";
import { pluginPins, type Config, CONFIG_FILE, loadConfig } from "../config/config.js";
import { componentContributors, loadFramework } from "../plugins/framework.js";
import { loadPlugin, resolvePlugin, trustState } from "../plugins/registry.js";
import { RepoFiles } from "../config/files.js";
import { columns, type CommandResult, stopped } from "./output.js";
import { BY_QUESTION, QUESTIONS, questionRows } from "./help-text.js";

/** The question table in JSON: each question and the command that answers it. */
const questions = QUESTIONS.map(([question, command]) => ({ question, command }));

export type TopicTier = "bundled" | "plugin" | "project";

export interface Topic {
  id: string;
  tier: TopicTier;
  /** The header's one-line summary: `# <id>: <summary>`. */
  summary: string;
  text: string;
}

interface Orientation {
  purpose: string;
  /** The topics an agent reads on an ordinary day, in reading order. */
  daily: string[];
  read_first: string | null;
  before_authoring: string[];
  workflow: string | null;
  reporting: string | null;
  first_proof: string | null;
  command_loop: { when: string; command: string; topic: string }[];
  procedures: { when: string; topic: string }[];
  languages: string[];
  /** The topics of the frameworks and analyzers the sources name. */
  plugin_topics: string[];
  available_languages: string[];
  commands: string | null;
}

/**
 * The bundled topics by the task that needs them, in reading order: `docs topics` prints these groups and
 * `docs` lists the first as the daily set. Writing PAL by hand is a rare route (code first is the usual one),
 * so its topics sit together, after the ones a daily change reads.
 */
export const TOPIC_GROUPS = [
  { title: "Daily: what an ordinary change reads", ids: ["workflow/start", "workflow/feature", "workflow/fix", "workflow/boundaries", "workflow/reporting", "writing/markers"] },
  { title: "When the task is a whole project, a PR, or work without pal-cli", ids: ["workflow/adopt", "workflow/greenfield", "workflow/storyboard", "workflow/audit", "workflow/without-cli"] },
  { title: "Look up: one command, its output and flags", ids: ["workflow/status", "workflow/decisions", "workflow/review", "workflow/verify", "context", "capture", "survey",
    "bridges", "views", "refs", "calls", "test-runner", "writing/note", "writing/decision-or-code", "workflow/cli", "workflow/errors", "workflow/examples", "workflow/reading"] },
  { title: "Writing PAL by hand: when the human wants an intent agreed before code, or edits PAL", ids: ["writing/intent-rules", "writing/intents", "writing/proofs",
    "writing/rungs", "writing/declarations", "writing/flows", "writing/stage-anchored", "writing/stage-local", "writing/stage-shared", "writing/stage-scoped",
    "writing/stage-member", "writing/omission", "writing/glossary", "writing/storyboard", "lang/pal"] },
  { title: "Setup", ids: ["setup", "setup/config", "setup/commit", "setup/plugins", "workflow/hub", "workflow/hub-tasks", "logs", "logs/records"] },
  // Last: an agent at work reads the groups above; this one is for a reader who does not know PAL yet.
  { title: "About PAL: for any reader, what it is, why it exists, one example, its words", ids: ["about", "about/example", "about/vocabulary"] },
] as const;

const DAILY_TOPICS: readonly string[] = TOPIC_GROUPS[0].ids;

/** Reading routes use the merged catalog, including project overrides, rather than copied topic bodies. */
function orientationOf(all: readonly Topic[], configured: ReadonlySet<string>): Orientation {
  const available = new Set(all.map((topic) => topic.id));
  const topic = (id: string) => available.has(id) ? id : null;
  return {
    purpose: "PAL (Progressive Agreement Language) keeps this project's agreed intents beside the code that enforces them, with the notes each session leaves.",
    daily: DAILY_TOPICS.filter((id) => available.has(id)),
    read_first: topic("workflow/start"),
    before_authoring: ["writing/decision-or-code", "writing/rungs"].filter((id) => available.has(id)),
    workflow: topic("workflow/start"),
    reporting: topic("workflow/reporting"),
    first_proof: topic("workflow/verify"),
    command_loop: [
      { when: "Before the work", command: "pal-cli status <target>", topic: "workflow/status" },
      { when: "Triage review", command: "pal-cli review <target>", topic: "workflow/start" },
      { when: "Check and close your items", command: "pal-cli verify <target>", topic: "workflow/verify" },
      { when: "Capture marked intents", command: "pal-cli capture <paths>", topic: "workflow/adopt" },
      { when: "Record developer approval", command: "pal-cli approve <target> --record", topic: "workflow/start" },
    ].filter((step) => available.has(step.topic)),
    procedures: [
      { when: "little/no code", topic: "workflow/greenfield" },
      { when: "existing code without PAL", topic: "workflow/adopt" },
      { when: "intent change or PAL edited", topic: "workflow/feature" },
      { when: "bug fix/refactor, no intent change", topic: "workflow/fix" },
    ].filter((route) => available.has(route.topic)),
    languages: all.filter(({ id }) => id.startsWith("lang/") && configured.has(id)).map(({ id }) => id),
    plugin_topics: all.filter(({ id }) => !id.startsWith("lang/") && configured.has(id)).map(({ id }) => id),
    available_languages: all.filter(({ id }) => id.startsWith("lang/")).map(({ id }) => id),
    commands: topic("workflow/cli"),
  };
}

export const BUNDLED_DIR = fileURLToPath(new URL("../../../docs/", import.meta.url));

const NAMESPACES = ["workflow", "writing", "lang"] as const;
type Namespace = typeof NAMESPACES[number];

export const BUNDLED_ORDER = TOPIC_GROUPS.flatMap(({ ids }) => ids);

const aliases = new Map<string, string>(BUNDLED_ORDER.flatMap((id) => {
  const [namespace, topic] = id.split("/");
  if (!topic) return [];
  if (namespace === "lang") return [["language", id]];
  if (namespace === "workflow" && ["fix", "feature", "adopt", "greenfield"].includes(topic)) {
    return [[`procedure-${topic}`, id]];
  }
  return [[topic, id]];
}));
aliases.set("workflow", "workflow/start");
aliases.set("notes", "writing/note");
// Both groups have a storyboard topic: the bare name opens the method, which points to the shape.
aliases.set("storyboard", "workflow/storyboard");

function projectTopics(directory: string, namespace?: Namespace): Topic[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name }) => {
      const leaf = name.slice(0, -".md".length);
      const id = namespace ? `${namespace}/${leaf}` : leaf;
      return topicOf(id, "project", readFileSync(join(directory, name), "utf8"));
    });
}

/** Every topic `docs` serves in this project, in index order. */
async function topics(root: string, config: Config | null, requested: readonly string[]) {
  const bundled = BUNDLED_ORDER.filter((id) => existsSync(join(BUNDLED_DIR, `${id}.md`))).map((id) => topicOf(id, "bundled", readFileSync(join(BUNDLED_DIR, `${id}.md`), "utf8")));
  const languages: Topic[] = [];
  const explicit = new Set(requested.filter((id) => id.startsWith("lang/") && id !== "lang/pal").map((id) => id.slice(5)));
  const pins = pluginPins(config).lang;
  const bundledIds = new Set(preinstalled().flatMap((pkg) => pkg.declaration.languages));
  // A language plugin in a folder (local or global) serves its guide once trusted.
  const folders = new Set((config?.sources ?? []).flatMap((source) => source.languages).filter((id) => {
    const kind = findAdapter(id, pins, root)?.kind;
    return kind === "local" || kind === "global";
  }));
  const supported = new Set([...bundledIds, ...Object.keys(pins), ...explicit, ...folders]);
  for (const language of [...supported].sort()) {
    const pin = Object.hasOwn(pins, language) ? pins[language] : undefined;
    const installed = pin && pin !== "global" ? installedAdapter(pin, language) : null;
    const guide = installed && !("code" in installed) ? readAdapterGuide(installed, language) : null;
    if (guide !== null) {
      languages.push(topicOf(`lang/${language}`, "plugin", guide));
      continue;
    }
    if (!bundledIds.has(language) && !explicit.has(language) && !folders.has(language)) continue;
    const adapter = await loadAdapter(language, explicit.has(language) || folders.has(language) ? pins : {}, { root, installedOnly: true, frameworkPins: pluginPins(config).framework });
    if (!("code" in adapter)) languages.push(topicOf(`lang/${language}`, "plugin", adapter.languageTopic()));
  }
  // A framework's topic, `framework/<id>`, for each framework a source names, each that reads the components of a
  // source's language without being named (it is on for that source), and any the request asks for.
  const frameworks: Topic[] = [];
  const reading: string[] = [];
  for (const language of new Set((config?.sources ?? []).flatMap((source) => source.languages))) {
    reading.push(...(await componentContributors(language, { root, pins: pluginPins(config) })).map(({ id }) => id));
  }
  const wanted = new Set([...(config?.sources ?? []).flatMap((source) => source.frameworks ?? []), ...reading, ...requested.filter((id) => id.startsWith("framework/")).map((id) => id.slice(10))]);
  // The template engines those frameworks need, and that are there, are on with them: their topics are listed below.
  const needed: string[] = [];
  for (const id of [...wanted].sort()) {
    const loaded = await loadFramework(id, ["*"], { root, pins: pluginPins(config), installedOnly: true, anyLanguage: true });
    if ("code" in loaded) continue;
    if (loaded.spec.topic) frameworks.push(topicOf(`framework/${id}`, "plugin", loaded.spec.topic));
    needed.push(...loaded.needs.filter((one) => one.kind === "tpl-engine" && one.there).map((one) => one.id));
  }
  // An analyzer's topic, `analyzer/<id>`, the same way.
  const analyzers = new Set([...(config?.sources ?? []).flatMap((source) => source.analyzers ?? []), ...requested.filter((id) => id.startsWith("analyzer/")).map((id) => id.slice(9))]);
  for (const id of [...analyzers].sort()) {
    const loaded = await loadPlugin("analyzer", id, { root, pins: pluginPins(config), installedOnly: true });
    const topic = "code" in loaded ? undefined : (loaded.exported as { topic?: unknown } | undefined)?.topic;
    if (typeof topic === "string") frameworks.push(topicOf(`analyzer/${id}`, "plugin", topic));
  }
  // A template engine's topic, `tpl-engine/<id>`: those the sources use (named, or on because the source uses it), those
  // a framework listed above needs, and any asked for.
  const used: string[] = [];
  for (const source of config?.sources ?? []) used.push(...(await sourceEngines(source, new RepoFiles(root), { root, pins: pluginPins(config) })).ids);
  const engines = new Set([...used, ...needed, ...requested.filter((id) => id.startsWith("tpl-engine/")).map((id) => id.slice(11))]);
  for (const id of [...engines].sort()) {
    const loaded = await loadTemplateEngine(id, null, { root, pins: pluginPins(config), installedOnly: true });
    if (!("code" in loaded) && loaded.spec.topic) frameworks.push(topicOf(`tpl-engine/${id}`, "plugin", loaded.spec.topic));
  }
  const skills = join(root, "pal", "skills");
  const catalog = new Map([...bundled, ...languages, ...pluginGuides(), ...frameworks].map((topic) => [topic.id, topic]));
  const legacy = new Map<string, Topic>();
  for (const topic of projectTopics(skills)) {
    const id = aliases.get(topic.id);
    if (id) {
      legacy.set(topic.id, topic);
      catalog.set(id, { ...topic, id, text: topic.text.replace(`# ${topic.id}: `, `# ${id}: `) });
    } else {
      catalog.set(topic.id, topic);
    }
  }
  const namespaced = NAMESPACES.flatMap((namespace) => projectTopics(join(skills, namespace), namespace));
  for (const topic of namespaced) {
    catalog.set(topic.id, topic);
  }
  return { catalog: [...catalog.values()], legacy, namespacedIds: new Set(namespaced.map(({ id }) => id)) };
}

/** How to write a plugin of each kind: `plugins/<kind>`, the guides `@pal-lang/sdk` ships, without their skill frontmatter. */
export const PLUGIN_GUIDES = ["plugins/lang", "plugins/framework", "plugins/analyzer", "plugins/tpl-engine", "plugins/hub"] as const;

function pluginGuides(): Topic[] {
  const guides = new URL("./guides/", import.meta.resolve("@pal-lang/sdk/package.json"));
  return PLUGIN_GUIDES.flatMap((id) => {
    try {
      const text = readFileSync(new URL(`${id.slice("plugins/".length)}.md`, guides), "utf8").replace(/^---\n[\s\S]*?\n---\n+/, "");
      return [topicOf(id, "bundled", text)];
    } catch {
      return [];
    }
  });
}

/** The catalogued bundled topics that this `pal-cli` does not ship yet. */
export function unwritten(): string[] {
  return BUNDLED_ORDER.filter((id) => !existsSync(join(BUNDLED_DIR, `${id}.md`)));
}

export async function docs(topic: string | readonly string[] | undefined, options: { root: string }): Promise<CommandResult> {
  const files = new RepoFiles(options.root);
  const config = files.kind(CONFIG_FILE) === "file" ? loadConfig(options.root, files).config : null;
  // The topics of every plugin the sources turn on: languages, frameworks and analyzers.
  const configured = new Set(config?.sources.flatMap((source) => [...source.languages.map((id) => `lang/${id}`),
    ...(source.frameworks ?? []).map((id) => `framework/${id}`), ...(source.analyzers ?? []).map((id) => `analyzer/${id}`)]) ?? []);
  let inputs = typeof topic === "string" ? [topic] : topic;
  const { catalog, legacy, namespacedIds } = await topics(options.root, config, inputs ?? []);
  const all = catalog;
  const findTopic = (id: string) => {
    const canonical = aliases.get(id) ?? id;
    const found = all.find((item) => item.id === canonical);
    // The old start and workflow cards can have separate local overrides.
    return id === "start" && legacy.has("workflow") && !namespacedIds.has(canonical) ? legacy.get(id) ?? found : found;
  };
  const missing = unwritten().filter((id) => !all.some((item) => item.id === id));
  // `docs workflow boundaries`: a section and a topic in it, written with a space for the slash.
  if (inputs?.length === 2 && !findTopic(inputs[1]!) && findTopic(`${inputs[0]}/${inputs[1]}`)) inputs = [`${inputs[0]}/${inputs[1]}`];
  if (inputs?.length === 0) return stopped("docs", ["Give at least one topic or omit it for the index."]);
  if (inputs && inputs.length > 1) {
    const selected: Topic[] = [];
    for (const name of new Set(inputs)) {
      if (["index", "all", "writing", "lang", "plugins"].includes(name)) return stopped("docs", [`docs ${name}: use it on its own.`]);
      const found = findTopic(name);
      if (!found) return stopped("docs", [topicProblem(name, missing, options.root, config, all.map(({ id }) => id))]);
      if (!selected.includes(found)) selected.push(found);
    }
    return { command: "docs", base: null, fields: { topics: selected }, errors: [], warnings: [],
      text: verbatim(selected.map(({ text }) => text.trimEnd()).join("\n\n---\n\n")) + "\n", stderr: [], exitCode: 0 };
  }
  const id = inputs?.[0] ?? "index";
  if (id === "index" || id === "writing" || id === "lang" || id === "plugins") {
    const category = id !== "index" ? id : null;
    const index = all.filter((topic) => !category || topic.id.startsWith(`${category}/`))
      .map(({ id, tier, summary }) => ({ id, tier, summary }));
    const orientation = orientationOf(all, configured);
    const text = category
      ? [category === "writing" ? "Writing PAL" : category === "plugins" ? "Writing a plugin, by kind (pal-cli plugin list shows the ones available)" : "Language guides",
        ...(category === "writing" ? ["Markers and notes are daily (writing/markers, writing/note). The rest is for writing PAL by hand, when the human wants an intent agreed before code or edits PAL. Read one with pal-cli docs <topic>."] : []),
        ...columns([["TOPIC", "TIER", "SUMMARY"], ...index.map(({ id, tier, summary }) => [id, tier, summary])])].join("\n")
      : indexText(orientation, (topic) => all.find((one) => one.id === topic)?.summary ?? "");
    return { command: "docs", base: null, fields: { orientation, topics: index, unwritten: category ? missing.filter((id) => id.startsWith(`${category}/`)) : missing, ...(category ? {} : { questions }) },
      errors: [], warnings: [], text: text + "\n", stderr: [], exitCode: 0 };
  }
  // Every topic by name, one line each, grouped by the task that needs it: the routes above name the main ones only.
  if (id === "topics") {
    const groups = topicGroups(all);
    // Each row the whole command that prints its topic, then what the topic is.
    const row = (item: Topic) => {
      const summary = (item.text.split("\n")[0] ?? "").replace(/^#\s*[^:]+:\s*/, "");
      const lead = `  ${`pal-cli docs ${item.id}`.padEnd(41)} `;
      const lines: string[] = [];
      let current = lead;
      for (const word of summary.split(" ")) {
        if (current.trim() && current.length + word.length + 1 > WIDTH && current.length > lead.length) { lines.push(current.trimEnd()); current = " ".repeat(lead.length); }
        current += current.length === lead.length && lines.length === 0 ? word : current.trim() && !current.endsWith(" ") ? ` ${word}` : word;
      }
      lines.push(current.trimEnd());
      return lines.join("\n");
    };
    return { command: "docs", base: null, fields: { topics: all.map(({ id: topic }) => topic), groups: groups.map(({ title, topics }) => ({ title, topics: topics.map(({ id: topic }) => topic) })), questions },
      errors: [], warnings: [], stderr: [], exitCode: 0,
      // The question table first (the command that answers each), then the topics by task.
      text: [`TOPICS  ${all.length}, by task; each row is the command that prints the topic`, "", BY_QUESTION, ...questionRows(),
        ...groups.flatMap(({ title, topics }) => ["", title, ...topics.map(row)])].join("\n") + "\n" };
  }
  if (id === "all") {
    return { command: "docs", base: null, fields: { topics: all }, errors: [], warnings: [], text: verbatim(all.map((item) => item.text.trimEnd()).join("\n\n---\n\n")) + "\n", stderr: [], exitCode: 0 };
  }
  const found = findTopic(id);
  if (found) return { command: "docs", base: null, fields: { topic: found }, errors: [], warnings: [], text: `${verbatim(found.text.replace(/\n$/, ""))}\n`, stderr: [], exitCode: 0 };
  return stopped("docs", [topicProblem(id, missing, options.root, config, all.map(({ id: known }) => known))]);
}

function topicProblem(id: string, missing: readonly string[], root: string, config: Config | null, known: readonly string[] = []): string {
  // A plugin's topic is read from its code, which runs only once the plugin is trusted.
  const plugin = /^(lang|framework|analyzer)\/([a-z][a-z0-9-]*)$/.exec(id);
  if (plugin) {
    const found = resolvePlugin(plugin[1] as "lang" | "framework" | "analyzer", plugin[2]!, { root, pins: pluginPins(config) });
    if (found && trustState(found, root) !== "trusted") return `docs ${id}: its plugin is not trusted for this project on this machine, so its topic is not read. Review it, then run pal-cli plugin trust ${plugin[1]} ${plugin[2]}.`;
  }
  if (missing.includes(id)) return `docs ${id}: not written yet. Its content is summarised in pal-cli docs writing/flows and pal-cli docs lang/<id>.`;
  if (id.startsWith("lang/")) return `docs ${id}: no available language guide. Use pal-cli docs index for available guides.`;
  // A near name (writing/proof for writing/proofs): name the topics it may mean, by a shared prefix of the last part.
  const stem = (topic: string) => topic.split("/").at(-1)!.replace(/s$/, "");
  const near = known.filter((topic) => topic !== id && (stem(topic) === stem(id) || (stem(id).length >= 4 && topic.split("/").at(-1)!.startsWith(stem(id))) ||
    // workflow/auditing for workflow/audit: the topic's name starts the one asked for.
    (stem(topic).length >= 4 && stem(id).startsWith(stem(topic))) ||
    // workflow/fixes for workflow/fix, workflow/reveiw for workflow/review: a near spelling of the last part.
    editDistance(topic.split("/").at(-1)!, id.split("/").at(-1)!) <= 2 && topic.split("/").slice(0, -1).join("/") === id.split("/").slice(0, -1).join("/")));
  // A misspelt section (`docs workflw`): the section it may mean.
  if (!near.length && !id.includes("/")) near.push(...[...new Set(known.map((topic) => topic.split("/")[0]!))].filter((part) => editDistance(part, id) <= 2));
  // Each way on its own line, its command last.
  return [`docs ${id}: no such topic.`, ...near.slice(0, 3).map((topic) => `  See (near): pal-cli docs ${topic}`), "  List (every topic): pal-cli docs topics"].join("\n");
}

/** The catalog in the groups of TOPIC_GROUPS, then language and plugin guides, then the project's own topics. */
function topicGroups(all: readonly Topic[]): { title: string; topics: Topic[] }[] {
  const byId = new Map(all.map((topic) => [topic.id, topic]));
  const grouped: { title: string; topics: Topic[] }[] = TOPIC_GROUPS.map(({ title, ids }) => ({ title, topics: ids.flatMap((id) => byId.get(id) ?? []) }));
  const placed = new Set<string>(BUNDLED_ORDER);
  const rest = all.filter(({ id }) => !placed.has(id));
  const plugin = (topic: Topic) => /^(lang|plugins|framework|analyzer|tpl-engine)\//.test(topic.id);
  grouped.push({ title: "Languages and plugins: PAL in each language, and how to write a plugin", topics: rest.filter(plugin) });
  grouped.push({ title: "This project's own topics (pal/skills)", topics: rest.filter((topic) => !plugin(topic)) });
  return grouped.filter(({ topics }) => topics.length);
}

function topicOf(id: string, tier: TopicTier, text: string): Topic {
  const header = /^# ([^\n:]+): ([^\n]+)/.exec(text);
  return { id, tier, summary: header && header[1] === id ? header[2]!.trim() : "", text };
}

function indexText(orientation: Orientation, summaryOf: (id: string) => string = () => ""): string {
  // A summary as a sentence start, unless it starts with a name written in lower case (pal-intent).
  const said = (id: string) => { const text = summaryOf(id); return text && /^[a-z]+\b(?!-)/.test(text) ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text; };
  return [
    // The purpose wrapped here, flush left, as every paragraph of prose is.
    ...flush(orientation.purpose),
    "It is your briefing and your memory, not your task.",
    "",
    // The question an agent asks, and the command that answers it (help-text.ts: the same table as root help).
    BY_QUESTION,
    ...questionRows(),
    "",
    // One command a line (two choices are two lines), the label in its own column, the command whole after it.
    // One table, so both parts share their columns; a blank row between them.
    ...wrappedTable([
      ["Ask PAL", "pal-cli context <file:line>", "The intents at a spot, where enforced and tested"],
      ["", "pal-cli decisions --match '<words>'", "Any intent by its words"],
      ["", "pal-cli decisions", "Every intent, one line each"],
      ["", "pal-cli note <tag>", "The notes by tag"],
      ["", "pal-cli survey", "The code before adoption"],
      ["", "pal-cli outline", "The PAL as a tree"],
      ["Tell PAL", "pal-cli capture <files>", "Turn your markers and code into the record"],
      ["Check and close", "pal-cli status <target>", "What is waiting in a scope"],
      ["", "pal-cli verify <scope> --run", "Checks intents and tests; closes your items"],
      ["", "pal-cli review <scope>", "Open items, by who closes them"],
      ["", "pal-cli approve <scope> --wording", "The wording to show the human"],
      ["", "pal-cli approve <scope> --record", "Records their yes to that wording"],
      ["", "", ""],
      // Each daily topic as the command that prints it, in reading order.
      ...orientation.daily.map((id, index) => [index ? "" : "Daily topics", `pal-cli docs ${id}`, said(id)]),
      ["Every topic", "pal-cli docs topics", "By task: daily, project or PR, look up, by hand, setup"],
      ["Practices", "pal-cli sdp", "Recipes for where a change goes, by topic"],
      ["Write PAL", "pal-cli docs writing", "Markers and notes; writing PAL by hand"],
      ["Setup", "pal-cli docs setup", "pal.toml, plugins, tests"],
      ["Languages", "pal-cli docs lang", "The language guides"],
      ["About PAL", "pal-cli docs about", "What PAL is and why, for any reader"],
      // Each configured topic as the command that prints it, one a line.
      ...[...orientation.languages, ...orientation.plugin_topics].map((id, index) => [index ? "" : "Configured", `pal-cli docs ${id}`, said(id)]),
    ]),
  ].join("\n");
}

/**
 * Rows of cells in columns, three spaces apart; the last cell wraps under its own column so no line passes the width
 * (a row that starts with a command is never wrapped by the general layout, so it is done here).
 */
function wrappedTable(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows) row.slice(0, -1).forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, cell.length)));
  const start = widths.reduce((sum, width) => sum + width + 3, 0);
  return rows.flatMap((row) => {
    const lead = row.slice(0, -1).map((cell, index) => cell.padEnd(widths[index]!)).join("   ") + "   ";
    const lines: string[] = [];
    let current = lead;
    for (const word of (row.at(-1) ?? "").split(" ").filter(Boolean)) {
      if (current.length > start && current.length + 1 + word.length > WIDTH) { lines.push(current); current = " ".repeat(start) + word; }
      else current += current.length > start ? ` ${word}` : word;
    }
    lines.push(current.trimEnd());
    return lines;
  });
}

/** A paragraph as lines of at most WIDTH, each flush left. */
function flush(text: string): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > WIDTH) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...out, line] : out;
}
