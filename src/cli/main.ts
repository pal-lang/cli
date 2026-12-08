#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command, CommanderError, Option } from "commander";
import type { FmtReport } from "./fmt.js";
import type { CommandOptions } from "./load.js";
import type { NoteOptions } from "./note.js";
import { answersYes, diagnosticLine, emit, printJson, stopped } from "./output.js";
import { findRoot, initRoot } from "./root.js";
import type { RefOptions } from "./refs.js";
import type { StatusOptions } from "./status.js";
import { BY_QUESTION, examples, questionRows, TARGETS } from "./help-text.js";
import { colourOn, disableColour, paint, wrapLine } from "./render.js";
import { registerWorkflows } from "./workflows.js";
import { begin, end } from "../engine/timing.js";
import { startRun } from "../log/run.js";

const { version } = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string };
// The command log (log/run.ts): ids for this run, and a pass-through copy of both streams; writes only in a PAL project.
const run = startRun(process.argv.slice(2), process.env, version);

interface GlobalOptions {
  json?: boolean;
  root?: string;
}

// The same story, in the same words, as the AGENTS.md block, the docs index and workflow/start.
/** Whether pal-cli ran with no argument: its help is then the guide. */
let bareRun = false;

const workflowGuide = [
  "PAL keeps this project's agreed intents beside the code that enforces them, with the notes each",
  "session leaves. It is your briefing and your memory, not your task.",
  "",
  `${BY_QUESTION}:`,
  ...questionRows(),
  "",
  "What PAL gives you:",
  "  pal-cli context <file:line>          the intents at a spot, where each is enforced and tested,",
  "                                       what runs before it, and the notes left there",
  "  pal-cli status <target>              what is waiting in a scope",
  "  pal-cli decisions --match '<words>'  any intent by its words; with no flag, every intent,",
  "                                       one line each",
  "  pal-cli note <tag>                   the notes by tag",
  "  pal-cli sdp                          practice recipes for where a change goes",
  "",
  "What you give back, as comments in the code you build:",
  "  pal-intent: <slug> <the intent in plain words> above the check that enforces it, and",
  "  /pal-intent: <slug> after its last line when the check is more than one statement (a marker alone",
  "  covers the next statement only); pal-proof: <slug>/<case> above its test; pal-note: [doubt] ...",
  "  beside the code it is about.",
  "  pal-cli capture <files> records them and shows what each new marker covers.",
  "",
  "The cycle (each command prints the next one):",
  "  Before:  pal-cli status, then pal-cli context <target> for each spot you change",
  "  During:  code, markers and tests; pal-cli capture <files>; pal-cli status lists what is still",
  "           needed",
  "  After:   pal-cli verify . --run closes your own items once the map agrees with the code; what",
  "           stays open is the human's. Where no test runner is set, run pal-cli verify . alone.",
  "",
  "Where the human comes in:",
  "  An intent their request states is already theirs (new, or a change to an agreed one):",
  "  pal-cli approve . --record once the code follows. An intent nobody asked for, or a change they did",
  "  not ask for: show them pal-cli approve . in business terms; after their yes, the same with",
  "  --record. verify and --record end with what is left.",
  "",
  "Targets: paths, symbols, file:line or quoted '!slug'. A range file:a-b: context shows that range,",
  "other commands read its first line; file:line:col is read as file:line. Output names every file by",
  "its repository path; a target may also name it @alias/path (the source alias from pal.toml). The",
  "target `changed` is what differs from the PAL record:",
  "  See: pal-cli survey --view impact changed",
  "",
  "You are free: PAL is a map, not the territory. Read the code, think, build; PAL says where its",
  "picture ends.",
  "  More (where its picture ends): pal-cli docs workflow/boundaries",
  "  How (the guide): pal-cli docs workflow/start",
  "  List (every topic): pal-cli docs topics",
  "",
].join("\n");

// --no-color: no escape codes on any stream (NO_COLOR does the same; a pipe never gets them).
if (process.argv.includes("--no-color")) disableColour();

const program = new Command("pal-cli")
  .configureOutput({
    // Help and version as every output is laid out: a prose line past the width wraps (a command stays whole).
    writeOut: (text) => process.stdout.write(paint(text.split("\n").flatMap((line) => wrapLine(line)).join("\n"), colourOn(process.stdout))),
    // Commander's own suggestion, `(Did you mean status?)`, said as every pal-cli error says one.
    // An unknown name after a command that has subcommands is said with that command (`under internal`).
    writeErr: (text) => process.stderr.write(paint(text.replace(/\n\(Did you mean (\S+?)\?\)/, (_, name: string) => `\nDid you mean '${name}'?`)
      .replace(/^error: unknown command '([^']+)'$/m, (said, name: string) => { const parent = parentOf(name); return parent ? `${said} under ${parent.name()}${topLevel(name) ? `: ${name} is a top-level command.` : "."}` : said; }),
    colourOn(process.stderr))),
  })
  .description("Map agreed software decisions to code with Progressive Agreement Language.")
  // Bare pal-cli prints the guide, then the commands; --help the usage and the commands, with one line naming the guide,
  // so a reader who ran both reads the guide once.
  .addHelpText("before", () => (bareRun ? workflowGuide : ""))
  .addHelpText("after", () => (bareRun ? "\npal-cli --help prints the usage and the commands alone." : "\nThe guide (by question, what PAL gives, the cycle, targets): pal-cli"))
  .version(version)
  .option("--json", "print JSON output")
  // Colour only repeats what the text says; NO_COLOR or this flag turns it off (help does not list it).
  .addOption(new Option("--no-color").hideHelp())
  // The hub task this run serves, for the command log's correlation id (docs workflow/hub-tasks; help does not list it).
  .addOption(new Option("--for <task>").hideHelp())
  .option("--root <dir>", "repository root (default: nearest directory with pal.toml)")
  .exitOverride()
  // PAL_TIMING=1: what a command computes counts as `rules`, its nested phases apart (engine/timing.ts).
  .hook("preAction", () => begin("rules"))
  .hook("preAction", (_program, action) => run.command(commandName(action), action.optsWithGlobals<GlobalOptions>().json === true))
  .hook("postAction", () => end());

/** The options every command reads: the repository root and the working directory. */
function context(command: Command): { global: GlobalOptions; options: CommandOptions } {
  const global = command.optsWithGlobals<GlobalOptions>();
  const cwd = process.cwd();
  return { global, options: { root: findRoot(cwd, global.root), cwd } };
}

program.command("status")
  .description("what is waiting in a scope: work the change still needs, problems, and a count of open items")
  .argument("[target...]", `${TARGETS}, or changed (what differs from the PAL record: work not yet reviewed; not a git diff)`)
  .addHelpText("after", examples(["pal-cli status", "pal-cli status app/pricing.py"], "make the code and PAL agree\nThen: pal-cli verify . --run") +
    "\nstatus exits 0 even with open work: it lists, it does not gate. verify exits 1 on map problems or failing tests.")
  .option("--details", "show item evidence")
  .action(async (targets: string[], flags: { details?: boolean }, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("../workflows/portable-review.js")).portableReview("status", targets, { ...options, ...flags }), global.json === true);
  });

program.command("context")
  .description("the intents at a spot: where each is enforced and tested, what runs before it, callers and notes")
  .argument("<target...>", "the spot: a file, file:line, symbols, PAL files, '!slug' for one intent")
  .addHelpText("after", examples(["pal-cli context app/pricing.py:42", "pal-cli context '!coupon_floor' --brief"],
    "edit there\nThen (what the change requires): pal-cli status") + "\nIt prints TARGET, PAL, INTENTS (at this line, same routine, module, source, workspace), SERVES, FLOW, CALLS, CALLERS, ENTRIES, TESTS, CODE (the lines around the target, marked >) and NOTES.\ncontext exits 0; 2 when the target names nothing.\n")
  .option("--brief", "INTENTS with one line of each intent's words, SERVES one line per chain, no CODE or PAL text")
  .option("--details", "also how much of the routine's shape PAL fixes, and how to add an intent at this spot")
  .option("--depth <n>", "0: places only (the default with --brief); 1: the lines around each place", (value: string) => Number(value))
  .action(async (target: string[], options: { brief?: boolean; details?: boolean; depth?: number }, command: Command) => {
    const { global, options: common } = context(command);
    const extra = options.depth === undefined ? {} : { depth: options.depth };
    emit(await (await import("./context.js")).context(target, { ...common, brief: options.brief === true, details: options.details === true, ...extra }), global.json === true);
  });

registerWorkflows(program, context);

program
  .command("init")
  .description("set up PAL in this repository: pal.toml, the PAL maps, .gitignore and AGENTS.md")
  .option("--yes", "write a new workspace without asking")
  .option("--instruction-file <path>", "save the project-relative Markdown instruction file")
  .option("--source <alias=path:language>", "register a source on a new or existing workspace (repeatable)", (value: string, all: string[]) => [...all, value], [] as string[])
  .action(async (options: { yes?: boolean; source: string[]; instructionFile?: string }, command: Command) => {
    const global = command.optsWithGlobals<GlobalOptions>();
    const interactive = process.stdin.isTTY && process.stderr.isTTY && global.json !== true;
    const confirm = async (question: string): Promise<boolean> => {
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      const answer = await prompt.question(question);
      prompt.close();
      return answersYes(question, answer);
    };
    const root = initRoot(process.cwd(), global.root);
    const { recordExists } = await import("../workflows/project-record.js");
    const { recordBaselines } = await import("../workflows/portable-review.js");
    const hadRecord = recordExists(root);
    const result = await (await import("./init.js")).init({ root, yes: options.yes === true, sources: options.source, ...(options.instructionFile !== undefined ? { instructionFile: options.instructionFile } : {}), ...(interactive ? { confirm } : {}) });
    // An existing workspace gets the review baselines it lacks (a project from before routine code evidence).
    const recorded = result.exitCode === 0 && hadRecord ? await recordBaselines({ root, cwd: process.cwd() }) : 0;
    emit(recorded ? { ...result, text: `${result.text}Noted the current code of ${recorded === 1 ? "1 place" : `${recorded} places`} in the record (pal/**/.pal-record): a later edit there is listed for review.\n` } : result, global.json === true);
  });

program
  .command("version")
  
  .description("show the package version and installed CLI build identity")
  .action(async (_options: unknown, command: Command) => {
    emit((await import("./version.js")).cliVersion(version), command.optsWithGlobals<GlobalOptions>().json === true);
  });

program
  .command("docs")
  .description("print the topic index, one topic, or all topics")
  .argument("[topic...]", "index (default), workflow, writing, lang, a topic, or all")
  .addHelpText("after", "\nThe writing topics: pal-cli docs writing\nWhere to start: pal-cli docs writing/decision-or-code")
  .action(async (topic: string[], _options: unknown, command: Command) => {
    const global = command.optsWithGlobals<GlobalOptions>();
    emit(await (await import("./docs.js")).docs(topic.length ? topic : undefined, { root: findRoot(process.cwd(), global.root) }), global.json === true);
  });

program
  .command("sdp")
  
  .description("find software development practices and project overrides")
  .argument("[topic]", "omit for the index or choose a named practice")
  .action(async (topic: string | undefined, _options: unknown, command: Command) => {
    const { global, options } = context(command);
    emit((await import("./sdp.js")).sdp(topic, options.root), global.json === true);
  });

const plugin = program.command("plugin")
  .description("list, show, add, trust and remove plugins: languages, frameworks, analyzers, template engines and hubs")
  .addHelpText("after", "\nOrigins: local (.pal/plugins/<kind>/<id>/), pinned ([plugins.<kind>]), global (~/.pal/plugins/<kind>/<id>/),\npreinstalled (with pal-cli), builtin (lang pal), missing (named in [[sources]], found nowhere).\nGuide: pal-cli docs setup/plugins\nWriting a language plugin: pal-cli docs plugins/lang\nWriting a framework plugin: pal-cli docs plugins/framework");
const ask = async (question: string): Promise<boolean> => {
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await prompt.question(question);
  prompt.close();
  return answersYes(question, answer);
};
plugin.command("list")
  .description("every plugin: kind, id, origin, package, the sources using it, and trust; loads no plugin code")
  .option("--kind <kind>", "only lang, framework, analyzer, tpl-engine or hub")
  .action(async (flags: { kind?: string }, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("./plugins.js")).pluginList(options.root, flags.kind), global.json === true);
  });
plugin.command("show")
  .description("one plugin: where it comes from, its trust, what it reads or recognises, and its guide")
  .argument("<kind>", "lang, framework, analyzer, tpl-engine or hub")
  .argument("<id>", "the plugin id")
  .action(async (kind: string, id: string, _flags: unknown, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("./plugins.js")).pluginShow(options.root, kind, id, { cwd: options.cwd }), global.json === true);
  });
plugin.command("add")
  .description("install a plugin from npm (@pal-lang/<kind>-<id>, else pal-plugin-<kind>-<id>) and pin it in pal.toml; a tarball or folder is copied into .pal/plugins/<kind>/<id>/")
  .argument("<kind>", "lang, framework, analyzer, tpl-engine or hub")
  .argument("<id>", "the plugin id, optionally with @<version>; or <package>@<version>, a tarball or a folder")
  .option("--package <name>", "the npm package, when it has neither of those names")
  .option("--trust", "trust it now (in a terminal, add asks instead); not for an analyzer, whose trust names its program")
  .addHelpText("after", examples(["pal-cli plugin add framework django", "pal-cli plugin add lang ruby@2.0.1 --trust", "pal-cli plugin add lang ./pal-plugin-lang-ruby-1.0.0.tgz"], "use it in a source's [[sources]] table (languages = [...], frameworks = [...] or analyzers = [...])."))
  .action(async (kind: string, id: string, flags: { package?: string; trust?: boolean }, command: Command) => {
    const { global, options } = context(command);
    const interactive = process.stdin.isTTY && process.stderr.isTTY && global.json !== true;
    emit(await (await import("./plugins.js")).pluginAdd(kind, id, { root: options.root, cwd: options.cwd, ...(flags.package !== undefined ? { package: flags.package } : {}),
      trust: flags.trust === true, ...(interactive ? { confirm: ask } : {}) }), global.json === true);
  });
plugin.command("trust")
  .description("check that a reviewed plugin loads, then allow it to run in this project; a pin not installed yet is installed for review first; for an analyzer, also the program it runs; for a hub, the address it contacts")
  .argument("<kind>", "lang, framework, analyzer, tpl-engine or hub")
  .argument("<id>", "the plugin id")
  .action(async (kind: string, id: string, _flags: unknown, command: Command) => {
    const { global, options } = context(command);
    const interactive = process.stdin.isTTY && process.stderr.isTTY && global.json !== true;
    emit(await (await import("./plugins.js")).pluginTrust(options.root, kind, id, { cwd: options.cwd, ...(interactive ? { confirm: ask } : {}) }), global.json === true);
  });
plugin.command("remove")
  .description("unpin a plugin; refused while a source uses it and no preinstalled one would serve it (a local folder is deleted by hand)")
  .argument("<kind>", "lang, framework, analyzer, tpl-engine or hub")
  .argument("<id>", "the plugin id")
  .action(async (kind: string, id: string, _flags: unknown, command: Command) => {
    const { global, options } = context(command);
    emit((await import("./plugins.js")).pluginRemove(options.root, kind, id), global.json === true);
  });

const hub = program.command("hub")
  .description("keep this project's stories, features and decisions on a hub and hear back from it, through the hub plugin pal-hub.toml names")
  .addHelpText("after", "\nOnly these commands contact a hub, and only when run. Settings: pal-hub.toml (committed), .pal/hub.toml (the token).\nGuide: pal-cli docs workflow/hub");
hub.command("status")
  .description("the hub this project names, its trust, whether connect runs, the last sync and the outbox; contacts nothing")
  .option("--check", "also ask the hub who it is and what it holds")
  .action(async (flags: { check?: boolean }, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("../hub/commands.js")).hubStatus({ ...options, check: flags.check === true }), global.json === true);
  });
hub.command("push")
  .description("build the snapshot (decisions, links, states, notes, bridges and entry addresses; never code) and sync it once")
  .option("--dry-run", "say what would be sent, and what changed since the last sync; contacts nothing")
  .option("--out <file>", "write the snapshot JSON to a file; contacts nothing")
  .addHelpText("after", examples(["pal-cli hub push --dry-run", "pal-cli hub push"], "see the hub's view: pal-cli hub status --check"))
  .action(async (flags: { dryRun?: boolean; out?: string }, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("../hub/commands.js")).hubPush({ ...options, dryRun: flags.dryRun === true, ...(flags.out !== undefined ? { out: flags.out } : {}) }), global.json === true);
  });
hub.command("connect")
  .description("keep the link open: sync the map soon after it changes (0.6 s after a lone save, 2 s after a run of saves, at most 10 s), read the hub's events from a stored cursor, send the outbox; stop with Ctrl-C")
  .option("--once", "one sync if the map changed, one read of what waits, one outbox send, then exit (for CI and tests)")
  .action(async (flags: { once?: boolean }, command: Command) => {
    const { global, options } = context(command);
    const { layout: lay } = await import("./render.js");
    const result = await (await import("../hub/connect.js")).hubConnect({ ...options, once: flags.once === true }, { print: (line) => process.stdout.write(`${lay(line)}\n`) });
    if (result.exitCode !== 0 || result.stderr.length) emit(result, global.json === true);
    process.exitCode = result.exitCode;
  });

hub.command("tasks")
  .description("the tasks the hub sent this project, oldest first, from the store; reads the hub once first when connect does not run")
  .option("--all", "also the tasks done, rejected, confirmed or withdrawn")
  .option("--offline", "read the store only; contact nothing")
  .addHelpText("after", examples(["pal-cli hub tasks", "pal-cli hub tasks --offline"], "read one: pal-cli hub task <number>"))
  .action(async (flags: { all?: boolean; offline?: boolean }, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("../hub/task-commands.js")).hubTasks({ ...options, all: flags.all === true, offline: flags.offline === true }), global.json === true);
  });
hub.command("task")
  .description("one task in full and the map as it is now; or answer it (one answer per run), through the outbox")
  .argument("<task>", "its number (T-12) or id")
  .option("--accept", "it fits the code and the agreed decisions: you will do it")
  .option("--note <text>", "with --accept: a note for the author")
  .option("--reject <reason>", "it cannot be done as asked, or contradicts an agreed decision: why, in business words")
  .option("--amend <proposal>", "a smaller or different change gives the author what they need")
  .option("--ask <question>", "one question whose answer changes what you would build")
  .option("--start", "the work on an accepted task begins")
  .option("--needs <title>", "raise a further task the author could not know about (with --brief)")
  .option("--brief <text>", "with --needs: why it is needed, in business words")
  .option("--done <summary>", "the work is done: sends the map first, then what changed, in business words")
  .option("--offline", "read the store only, and leave an answer in the outbox; contact nothing")
  .addHelpText("after", examples(["pal-cli hub task T-12", "pal-cli hub task T-12 --accept", "pal-cli hub task T-12 --ask \"Does this apply to credit notes?\""], "list them: pal-cli hub tasks"))
  .action(async (task: string, flags: { accept?: boolean; note?: string; reject?: string; amend?: string; ask?: string; start?: boolean; needs?: string; brief?: string; done?: string; offline?: boolean }, command: Command) => {
    const { global, options } = context(command);
    const given = [flags.accept ? "--accept" : null, flags.reject !== undefined ? "--reject" : null, flags.amend !== undefined ? "--amend" : null, flags.ask !== undefined ? "--ask" : null,
      flags.start ? "--start" : null, flags.needs !== undefined ? "--needs" : null, flags.done !== undefined ? "--done" : null].filter((one): one is string => one !== null);
    const problems = [
      ...(given.length > 1 ? [`one answer per run: ${given.join(" and ")} were given.`] : []),
      ...(flags.note !== undefined && !flags.accept ? ["--note goes with --accept."] : []),
      ...(flags.brief !== undefined && flags.needs === undefined ? ["--brief goes with --needs."] : []),
      ...(flags.needs !== undefined && flags.brief === undefined ? ["--needs needs --brief \"<why, in business words>\"."] : []),
    ];
    if (problems.length) {
      emit(stopped("hub task", problems), global.json === true);
      return;
    }
    const answer = flags.accept ? { type: "accept" as const, note: flags.note ?? null } : flags.reject !== undefined ? { type: "reject" as const, reason: flags.reject }
      : flags.amend !== undefined ? { type: "amend" as const, proposal: flags.amend } : flags.ask !== undefined ? { type: "ask" as const, question: flags.ask }
      : flags.start ? { type: "start" as const } : flags.needs !== undefined ? { type: "needs" as const, title: flags.needs, brief: flags.brief ?? "" }
      : flags.done !== undefined ? { type: "done" as const, summary: flags.done } : undefined;
    emit(await (await import("../hub/task-commands.js")).hubTask({ ...options, task, offline: flags.offline === true, ...(answer ? { answer } : {}) }), global.json === true);
  });

const log = program.command("log")
  .description("the local record of runs and hub traffic; sends nothing")
  .option("--flows", "every flow, one line each")
  .option("--since <when>", "only records since then: 30m, 2h, 3d or a date (2026-12-05)")
  .addHelpText("after", examples(["pal-cli log", "pal-cli log show T-12", "pal-cli log export --no-output"], "See (one flow in order): pal-cli log show <id>") +
    "\nThe logs are local files (.pal/log/, .pal/hub/log/); no log command contacts anything.\nGuide: pal-cli docs logs")
  .action(async (flags: { flows?: boolean; since?: string }, command: Command) => {
    const { global, options } = context(command);
    emit((await import("../log/commands.js")).logStatus({ root: options.root, flows: flags.flows === true, ...(flags.since !== undefined ? { since: flags.since } : {}) }), global.json === true);
  });
log.command("show")
  .description("one flow, or one request, in time order across the command log and the hub log")
  .argument("<id>", "a correlation id, a request id, a task's number (T-12), or the start of one id")
  .option("--output", "also what each run printed")
  .action(async (id: string, flags: { output?: boolean }, command: Command) => {
    const { global, options } = context(command);
    emit((await import("../log/commands.js")).logShow({ root: options.root, id, output: flags.output === true }), global.json === true);
  });
log.command("export")
  .description("write a bundle of the logs to share (people's names replaced; outputs whole unless --no-output); prints what it holds; sends nothing")
  .option("--out <dir>", "the folder to write (default: pal-log-export-<UTC time>/ here; never inside .pal/)")
  .option("--since <when>", "only records since then: 30m, 2h, 3d or a date (2026-12-05)")
  .option("--flow <id>", "only this flow: a correlation id, a request id or a task's number (repeatable)", (value: string, all: string[] | undefined) => [...(all ?? []), value])
  .option("--sqlite", "also logs.sqlite, one table per record type, through Node's built-in SQLite module")
  .option("--no-output", "leave out what the runs printed (sizes stay)")
  .option("--names", "keep people's names as they are")
  .action(async (flags: { out?: string; since?: string; flow?: string[]; sqlite?: boolean; output?: boolean; names?: boolean }, command: Command) => {
    const { global, options } = context(command);
    // Commander hands a --since written after `export` to `log`, which has one too: either one is the export's window.
    const since = flags.since ?? command.parent?.opts<{ since?: string }>().since;
    emit(await (await import("../log/export.js")).logExport({ root: options.root, cwd: options.cwd, flows: flags.flow ?? [], sqlite: flags.sqlite === true, output: flags.output !== false,
      names: flags.names === true, ...(flags.out !== undefined ? { out: flags.out } : {}), ...(since !== undefined ? { since } : {}) }), global.json === true);
  });
log.command("off")
  .description("stop recording in this checkout (.pal/log.json); what is kept stays")
  .action(async (_flags: unknown, command: Command) => {
    const { global, options } = context(command);
    emit((await import("../log/commands.js")).logSwitch({ root: options.root, on: false }), global.json === true);
  });
log.command("on")
  .description("record again in this checkout")
  .action(async (_flags: unknown, command: Command) => {
    const { global, options } = context(command);
    emit((await import("../log/commands.js")).logSwitch({ root: options.root, on: true }), global.json === true);
  });

program.command("lsp").description("run PAL’s editor language server")
  .command("serve")
  .description("run PAL’s editor language server over stdio")
  .option("--stdio", "talk over stdin and stdout")
  .action(async (_options: unknown, command: Command) => {
    const global = command.optsWithGlobals<GlobalOptions>();
    (await import("../lsp/server.js")).serveLsp({ version, ...(global.root === undefined ? {} : { root: global.root }) });
  });

program.command("audit")
  .description("compare saved PAL and marked source lines against a Git commit for PR review (edits elsewhere in a routine and changed intent values: review)")
  .argument("[target...]", TARGETS)
  .option("--base <ref>", "the Git commit to compare with: HEAD (the default) audits the uncommitted changes; a PR compares with its merge base, origin/main for example")
  .option("--details", "also each item in full: its intents, their proof tests and what to do")
  .option("--by-intent", "group indirect effects by intent")
  .option("--impact-offset <n>", "skip groups in --by-intent", Number)
  .option("--depth <n>", "directory levels (default 1; -1 for all)", Number)
  .option("--files", "list direct files")
  .option("--offset <n>", "zero-based file offset per directory", Number)
  .option("--limit <n>", "files per directory page", Number)
  .action(async (target: string[], flags: StatusOptions & { base?: string }, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("./status.js")).audit(target.length ? target : undefined, { ...options, ...flags, base: flags.base ?? "HEAD" }), global.json === true);
  });

// refs and calls are top-level commands; `internal refs` and `internal calls` are the same commands, kept for older
// sessions (same arguments, flags, exit codes and JSON).
const internal = program.command("internal")
  .description("the older names of refs and calls, kept for older sessions")
  .addHelpText("before", "refs and calls are also top-level commands; these forms are kept for older sessions.\n");

/** The target forms survey takes, said once: the path argument, a lens and every view read them the same way. */
const SURVEY_TARGETS = `
Target forms (the same for the path, a lens and every view):
  @app  src/routes  src/access.py    a source, a folder, a code file
  src/templates/page.html            a template: its briefing, as context gives it (no lens)
  src/access.py::require_owner       a symbol; src/access.py:42 a line (flow, impact)
  /items/new  'GET /items/new'       a route: the entry at that path; flow, impact and codebase
                                     start at its handler, a lens reads the file declaring it
  /admin                             a path prefix: every entry at it or under it (access,
                                     entry-points, a lens's files)
  '!slug'  changed                   one intent (intents and storyboard views); your change (impact)
`;

program.command("survey")
  .description("walk the real code before adopting: the overview (each source's parts and lenses), then one part (--part), one file (its path), or one lens (--section)")
  .argument("[path...]", "where to look, in the target forms below (default: every source); with --section entry-points a route lists its entries; with --section areas, also an area by its name as listed (quoted when it holds spaces) or its id")
  .option("--part <name>", "open one structural part: control, core, shared, periphery or isolated")
  .option("--depth <n>", "test reach: how many certain calls to follow from what a test calls (1 to 5, default 3); with --view flow, how many levels of calls the flow lists (1 to 6, default 1); with --view journey, how many certain calls from each entry's handler a link is followed (1 to 6, default 4)", Number)
  .option("--churn", "read Git history: commits per file in the last 90 days, as a risk signal")
  .option("--section <name>", "open one lens across the parts: entry-points, files, hubs, untested, test-only, unreferenced, not-followed, refusals (raises: its old name), not-scanned, templates, containers, owners, areas, structure, slices, modules, adoption; or bridges, what the workspace's pal-bridges.toml declares")
  .option("--limit <n>", "rows per section (default: what fits one screen; JSON output is never cut)", Number)
  .option("--by <order>", "with --section hubs: their order, callers (the most caller files first, the default) or entries (the most entries reaching each within 5 calls first)")
  .option("--refusing", "with --section hubs: only the hubs that refuse (in their own body) or hold intents")
  .option("--shared", "with --section areas: also list the areas of one shared file each, and the core cycle's (counted by default)")
  .option("--details", "with --section entry-points: each entry's refusals listed whole (counted by default)")
  .option("--view [name]", "one view of what PAL holds, drawn from its facts: codebase, intents, storyboard, flow, journey, access, impact, coverage or health, each with a target in the forms below; no name lists the views")
  .option("--tests", "with --view impact: the caller tree lists the tests that call each caller too (code only by default)")
  .option("--format <format>", "a view's format: text (the default), mermaid, or html (one page with every level below it, to open in a browser); --json prints its model (pal-view/1)")
  .option("--out <file>", "write the view to this file instead of printing it, and say so in one sentence")
  .option("--category <name>", "with --view intents: only the intents filed under this category, and what they serve up to the top; with --view storyboard: the stories filed so (repeatable: any of them)", (value: string, all: string[] = []) => [...all, value])
  .option("--domain <name>", "with --view intents: only the intents in this domain, and what they serve up to the top; with --view storyboard: that domain's stories (repeatable: any of them)", (value: string, all: string[] = []) => [...all, value])
  .option("--entity <name>", "with --view intents: only the intents that involve this entity, and what they serve up to the top; with --view storyboard: the stories that do (repeatable; different flags: all of them)", (value: string, all: string[] = []) => [...all, value])
  .addHelpText("after", SURVEY_TARGETS)
  .action(async (path: string[], flags: { depth?: number; churn?: boolean; section?: string; limit?: number; by?: string; part?: string; view?: string | true; format?: string; out?: string; tests?: boolean; details?: boolean; refusing?: boolean; shared?: boolean; category?: string[]; domain?: string[]; entity?: string[] }, command: Command) => {
    const { global, options: common } = context(command);
    emit(await (await import("./survey.js")).survey(path.length ? path : undefined, { ...common, ...flags, ...(global.json === true ? { json: true } : {}) }), global.json === true);
  });

program.command("note")
  .description("the notes sessions left as pal-note: comments, in code and in PAL files, by tag (those tagged exactly first, then close forms of the tag)")
  .argument("[tag...]", "one or more tags, such as sharing browser-fallback")
  .option("--category <name>", "filter by a category: security, vulnerability, one the project declares, or note (no alarm category); repeatable, any of them; tags are optional with a filter", (value: string, all: string[] = []) => [...all, value])
  .option("--domain <name>", "filter by a domain: the notes that write one of its categories (repeatable, any of them)", (value: string, all: string[] = []) => [...all, value])
  .option("--entity <name>", "filter by an entity the notes write (repeatable, any of them); different flags: all of them", (value: string, all: string[] = []) => [...all, value])
  .option("--scope <path>", "restrict to a real-code file, directory or source alias; a note in a PAL file is in it when the code its PAL file covers is (the workspace map's: only without --scope)")
  .option("--offset <n>", "skip the first n results (default 0)", Number)
  .option("--limit <n>", "results per page (default 20, max 100)", Number)
  .addHelpText("after", "\nExamples:\n  $ pal-cli note sharing browser-fallback --scope frontend/\n  $ pal-cli note --category security --scope frontend/\n  $ pal-cli note sharing browser-fallback --limit 10 --offset 10\n  $ pal-cli note --scope app/billing.py\n  $ pal-cli note --domain finance --entity Invoice\n\nEach note appears once.\nMore (note syntax and how notes match): pal-cli docs writing/note\n")
  .action(async (query: string[], options: NoteOptions, command: Command) => {
    const { global, options: common } = context(command);
    emit(await (await import("./note.js")).note(query, { ...common, ...options }), global.json === true);
  });

program.command("glossary")
  .description("the project's domains, categories and business entities, as pal/_domains.pal, _categories.pal and _entities.pal write them")
  .argument("[name...]", "domains, categories or entities to print in full (an entity's name without regard to case)")
  .addHelpText("after", examples(["pal-cli glossary", "pal-cli glossary finance Invoice"], "More (the files and their checks): pal-cli docs writing/glossary") +
    "\nglossary exits 0; 2 when a name is no domain, category or entity of the project.\n")
  .action(async (names: string[], _flags: unknown, command: Command) => {
    const { global, options } = context(command);
    emit(await (await import("./glossary.js")).glossary(names, options), global.json === true);
  });

/** `calls`: one registration, on the top level and under `internal` (the older name). */
function registerCalls(parent: Command): void {
  parent
    .command("calls")
    .description("list calls in order for each real-code symbol, with targets and stage spellings")
    .argument("<symbol...>", "symbols as Class.method or <file or module>::<id>")
    .option("--with-name-only", "also name the candidates of a call on a name built-in types also have (`headers.get`), which are counted otherwise")
    .addHelpText("after", examples(["pal-cli calls app/services/role_service.py::delete_role", "pal-cli calls CheckoutService.submit_order"],
      "read the calls in source order, then the target of each that matters\nMore (the guide): pal-cli docs calls") + "\ncalls exits 0; 2 when the symbol names nothing.\n")
    .action(async (symbol: string[], flags: { withNameOnly?: boolean }, command: Command) => {
      const { global, options: common } = context(command);
      emit(await (await import("./calls.js")).calls(symbol, { ...common, ...(flags.withNameOnly ? { withNameOnly: true } : {}) }), global.json === true);
    });
}

/** `refs`: one registration, on the top level and under `internal` (the older name). */
function registerRefs(parent: Command): void {
  parent
    .command("refs")
    .description("who uses a symbol (UP) and what it uses (DOWN), each site by file:line:column, before you change it")
    .argument("<symbol-or-mode>", "the symbol to look up, written path::name, as in app/services/role_service.py::delete_role (h or v before it picks the view: h each caller once, by level; v, the default, every site)")
    .argument("[symbol]", "the symbol, after h or v")
    .option("--up [n]", "list up to n direct users (0 to 30, or all); with no number, 30; without the flag, 5 (--up alone: users only)")
    .option("--down [n]", "list up to n direct dependencies (0 to 30, or all); with no number, 30; without the flag, 5 (--down alone: dependencies only)")
    .option("--limit <n>", "with h: symbols per start, default 10, at most 100, or all")
    .option("--code", "only the users and dependencies in code files (with h: walk through code only); those in tests are counted")
    .option("--tests", "only the users and dependencies in test files (with h: walk through tests only); those in code are counted")
    .option("--typed", "also list the places that name it as a type (annotations, caught exceptions); alone: only those")
    .option("--certain", "only certain links, listed and walked; the name-only ones are counted")
    .option("--with-name-only", "also list the name-only matches on a name built-in types also have (`headers.get`), counted otherwise; with h on a class, walk its name-only matches too (its walk is certain only otherwise)")
    .option("--details", "every site of every row (a row with more than 6 shows its first 3 otherwise)")
    .option("--symbol <symbol>", "another symbol to start from (repeatable)", (value: string, all: string[]) => [...all, value], [] as string[])
    .addHelpText("after", examples(["pal-cli refs app/services/role_service.py::delete_role", "pal-cli refs app/services/role_service.py::delete_role --up"],
      "read each caller before changing the symbol\nMore: pal-cli docs refs") + "\nrefs exits 0; 2 when the symbol names nothing.\n")
    .action(async (first: string, second: string | undefined, flags: { up?: string | true; down?: string | true; limit?: string; symbol: string[]; code?: boolean; tests?: boolean; typed?: boolean; certain?: boolean; withNameOnly?: boolean; details?: boolean }, command: Command) => {
      const { global, options } = context(command);
      if (second !== undefined && first !== "h" && first !== "v") {
        emit(stopped("refs", ["Use refs <symbol>, refs v <symbol>, or refs h <symbol>."]), global.json === true);
        return;
      }
      if (flags.code && flags.tests) {
        emit(stopped("refs", ["--code and --tests each leave the other out: give one of them, or neither for both."]), global.json === true);
        return;
      }
      // `all`: every one, no cap.
      const number = (value: string | true): number => value === "all" ? Infinity : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
      const query: RefOptions = { ...(flags.code ? { only: "code" as const } : flags.tests ? { only: "tests" as const } : {}), ...(flags.typed ? { typed: true } : {}),
        ...(flags.certain ? { certain: true } : {}), ...(flags.withNameOnly ? { withNameOnly: true } : {}), ...(flags.details ? { details: true } : {}) };
      if (second !== undefined && first === "h") {
        query.mode = "h";
        if (typeof flags.up === "string" || typeof flags.down === "string" || (flags.up && flags.down)) {
          emit(stopped("refs", ["Horizontal refs accepts one valueless direction flag: --up or --down."]), global.json === true);
          return;
        }
        if (flags.up) query.direction = "up";
      } else {
        // A bare --up or --down means that side only, all of it (up to 30): refs <symbol> --up lists every caller.
        if (flags.up !== undefined) query.up = flags.up === true ? 30 : number(flags.up);
        if (flags.down !== undefined) query.down = flags.down === true ? 30 : number(flags.down);
        if (flags.up === true && flags.down === undefined) query.down = 0;
        if (flags.down === true && flags.up === undefined) query.up = 0;
      }
      if (flags.limit !== undefined) query.limit = number(flags.limit);
      emit(await (await import("./refs.js")).refs([second ?? first, ...flags.symbol], { ...options, ...query }), global.json === true);
    });
}

registerRefs(program);
registerCalls(program);
registerRefs(internal);
registerCalls(internal);

program.command("outline")
  .description("the project's PAL as a tree: each PAL file, its declarations, each intent by [slug] with its state, and how much of each flow the code implements")
  .argument("[path...]", "a source folder, a PAL or code file or directory (default: the whole workspace)")
  .option("--code", "the code's symbols as a tree instead (an exact-name lookup)")
  .option("--details", "also how much of each declaration's shape PAL fixes (1: every stage in order, 6: only that it exists)")
  .addHelpText("after", examples(["pal-cli outline", "pal-cli outline app/services/role_service.py"], "List (each intent in one sentence with its place): pal-cli decisions") + "\noutline exits 0; 2 when the path names nothing.\n")
  .action(async (path: string[], options: { code?: boolean; details?: boolean }, command: Command) => {
    const { global, options: common } = context(command);
    emit(await (await import("./outline.js")).outline(path.length ? path : undefined, { ...common, code: options.code === true, details: options.details === true }), global.json === true);
  });

program.command("fmt")
  .description("normalise the layout of PAL files without changing their meaning")
  .argument("[paths...]", "PAL files or directories (default: pal/)")
  .option("--check", "only report files that are not formatted (exit 1)")
  .action(async (paths: string[], options: { check?: boolean }, command: Command) => {
    const global = command.optsWithGlobals<GlobalOptions>();
    const cwd = process.cwd();
    const report = (await import("./fmt.js")).fmt(paths, { root: findRoot(cwd, global.root), cwd, check: options.check === true });
    print(report, global.json === true, options.check === true);
    process.exitCode = report.exitCode;
  });


// Help lists the commands by what they answer, in the order of the story above.
const HELP_GROUPS: [string, string[]][] = [
  ["Ask PAL:", ["context", "decisions", "note", "survey", "refs", "calls", "outline", "glossary", "internal"]],
  ["Tell PAL:", ["capture"]],
  ["Check and close:", ["status", "verify", "review", "approve", "audit", "fmt"]],
  ["Setup and guidance:", ["init", "docs", "sdp", "plugin", "log"]],
  ["Integrations:", ["hub", "version", "lsp"]],
];
const helpOrder = HELP_GROUPS.flatMap(([group, names]) => names.map((name) => {
  const command = program.commands.find((each) => each.name() === name);
  if (!command) throw new Error(`help group names an unknown command: ${name}`);
  return command.helpGroup(group);
}));
// Commander lists groups and commands in registration order; every command is in one group.
(program.commands as Command[]).sort((a, b) => helpOrder.indexOf(a) - helpOrder.indexOf(b));
if (program.commands.some((command) => !helpOrder.includes(command))) throw new Error("a command has no help group");

function print(report: FmtReport, json: boolean, check: boolean): void {
  const out = (text: string) => process.stdout.write(paint(text, colourOn(process.stdout)));
  if (json) {
    printJson("fmt", { files: report.files, problems: report.problems }, report.errors);
    return;
  }
  for (const error of report.errors) process.stderr.write(`${diagnosticLine(error)}\n`);
  for (const problem of report.problems) process.stderr.write(`${problem}\n`);
  for (const item of report.files) {
    if (item.status === "formatted") out(`formatted ${item.file}: ${item.changed === 1 ? "1 line" : `${item.changed} lines`} changed\n`);
    if (item.status === "unformatted") out(`not formatted ${item.file}${item.lines?.length ? ` (from line ${item.lines.join(", ")}: layout only, run pal-cli fmt to apply)` : ""}\n`);
  }
  if (check && report.exitCode === 0) out(`${report.files.length === 1 ? "1 PAL file is" : `${report.files.length} PAL files are`} already formatted\n`);
  // Written: what was left as it was, in words (one file by its name, several by their count).
  const kept = report.files.filter((item) => item.status === "unchanged");
  if (!check && kept.length) out(`${kept.length === 1 ? `${kept[0]!.file} is` : `${report.files.some((item) => item.status === "formatted") ? "the other " : ""}${kept.length} PAL files are`} already formatted\n`);
}

/** A command's name as typed after pal-cli: `hub task`. */
function commandName(command: Command): string {
  const names: string[] = [];
  for (let at: Command | null = command; at?.parent; at = at.parent) names.unshift(at.name());
  return names.join(" ");
}

/** Every option of every command that takes a value: how the command log reads the words of a command line. */
function valueOptions(command: Command, into = new Set<string>()): Set<string> {
  for (const option of command.options) if (option.required || option.optional) for (const flag of [option.long, option.short]) if (flag) into.add(flag);
  for (const sub of command.commands) valueOptions(sub, into);
  return into;
}

await run.begin(valueOptions(program));

try {
  if (process.argv.length === 2) { bareRun = true; program.outputHelp(); }
  else await program.parseAsync();
} catch (error) {
  if (!(error instanceof CommanderError)) throw error;
  process.exitCode = error.exitCode === 0 ? 0 : 2;
  // A usage error names where the arguments and an example are, as a whole command (not only what was wrong).
  if (process.exitCode !== 0 && !["commander.helpDisplayed", "commander.version"].includes(error.code) && program.opts<GlobalOptions>().json !== true) {
    const names = new Set(program.commands.map((command) => command.name()));
    const words = process.argv.slice(2).filter((word) => !word.startsWith("-"));
    const used = names.has(words[0] ?? "") ? program.commands.find((command) => command.name() === words[0])! : null;
    const sub = used?.commands.find((command) => command.name() === words[1]);
    // A command one or two letters off: named, so the typo is seen as one.
    const close = error.code === "commander.unknownCommand" && words[0] ? [...names].filter((name) => name !== "help").map((name) => [name, distance(name, words[0]!)] as const).filter(([, d]) => d <= 2).sort((a, b) => a[1] - b[1])[0]?.[0] : undefined;
    // Commander names a close command itself, `(Did you mean status?)`; ours only when it did not.
    const said = /Did you mean/.test(error.message);
    // The command it suggests, whole, with the rest of what was typed: one copy away.
    const meant = /Did you mean (\S+?)\?/.exec(error.message)?.[1] ?? close;
    const typed = process.argv.slice(2);
    const rest = meant && words[0] ? [...typed.slice(0, typed.indexOf(words[0])), ...typed.slice(typed.indexOf(words[0]) + 1)] : [];
    // The command it meant, with what was typed after it, only when that runs: one that needs an argument and got
    // none is pointed to by its help instead (a printed step runs as printed, G27).
    const needs = (program.commands.find((command) => command.name() === meant)?.registeredArguments ?? []).some((argument) => argument.required);
    const runIt = error.code === "commander.unknownCommand" && meant && (rest.length || !needs) ? `Run: pal-cli ${[meant, ...rest.map((word) => /^[\w./@:=,+-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`)].join(" ")}\n` : "";
    // A missing argument: what to give, in its own words (the argument's description), before the help that shows one.
    const missing = error.code === "commander.missingArgument" ? /'([^']+)'/.exec(error.message)?.[1] : undefined;
    const argument = missing ? ((sub ?? used)?.registeredArguments ?? []).find((one) => one.name() === missing) : undefined;
    const give = argument?.description ? `It needs ${argument.description}.\n` : "";
    const help = error.code === "commander.unknownCommand" && used && words[1] && parentOf(words[1]) === used ? underCommand(used, words[1], typed, error.message)
      : error.code === "commander.unknownCommand" || !used ? `${close && !said ? `Did you mean '${close}'?\n` : ""}${runIt}${meant && !runIt ? `More (its arguments and an example): pal-cli ${meant} --help\n` : ""}More (every command): pal-cli --help`
      // The older `internal` forms of refs and calls are named as the top-level commands (one spelling).
      : `${give}More (its arguments and an example): pal-cli ${used.name() === "internal" && sub ? sub.name() : `${used.name()}${sub ? ` ${sub.name()}` : ""}`} --help`;
    process.stderr.write(`${paint(help.split("\n").flatMap((line) => wrapLine(line)).join("\n"), colourOn(process.stderr))}\n`);
  }
  if (process.exitCode !== 0 && program.opts<GlobalOptions>().json === true) {
    printJson("pal-cli", { failure: "usage", problems: [error.message.replace(/^error: /, "")] }, []);
  }
}

/** The command typed before `name` when `name` is no subcommand of it: `internal` in `pal-cli internal context x`. */
function parentOf(name: string): Command | null {
  const words = process.argv.slice(2).filter((word) => !word.startsWith("-"));
  const parent = program.commands.find((command) => command.name() === words[0]);
  return parent && words[1] === name && parent.commands.length > 0 && !parent.commands.some((command) => command.name() === name) ? parent : null;
}

/** A top-level command other than `help`. */
function topLevel(name: string): Command | undefined {
  return program.commands.find((command) => command.name() === name && name !== "help");
}

/**
 * The one command for an unknown name under a command with subcommands: the top-level command of that name, the
 * subcommand commander names as close, or that command's help. The older `internal` forms of refs and calls are
 * printed as the top-level `refs` and `calls` (one spelling).
 */
function underCommand(parent: Command, name: string, typed: readonly string[], message: string): string {
  const at = typed.indexOf(name);
  const quote = (word: string) => /^[\w./@:=,+-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
  const rest = typed.slice(at + 1).map(quote);
  const needs = (command: Command) => command.registeredArguments.some((argument) => argument.required);
  const top = topLevel(name);
  if (top) return rest.length || !needs(top) ? `Run: pal-cli ${[name, ...rest].join(" ")}` : `More (its arguments and an example): pal-cli ${name} --help`;
  const close = /Did you mean (\S+?)\?/.exec(message)?.[1];
  const meant = close ? parent.commands.find((command) => command.name() === close) : undefined;
  const words = meant ? (parent.name() === "internal" ? [meant.name()] : [parent.name(), meant.name()]) : [];
  if (meant && (rest.length || !needs(meant))) return `Run: pal-cli ${[...words, ...rest].join(" ")}`;
  return `More (its arguments and an example): pal-cli ${meant ? words.join(" ") : parent.name()} --help`;
}

/** Edits between two words (insert, delete, change one letter). */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = kept;
    }
  }
  return row[b.length]!;
}
