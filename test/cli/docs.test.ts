import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACME } from "../acme.js";
import { BACKEND, WEB, repository, toml } from "../repository.js";
import { run } from "./run.js";
import { BRIDGE_PROJECT } from "../bridge-fixture.js";

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DOCS = join(PACKAGE, "docs");
const TEMPLATE = readFileSync(join(PACKAGE, "templates", "AGENTS.template.md"), "utf8");
type Json = Record<string, any>;

// The topics by task, as `docs topics` groups them (TOPIC_GROUPS in src/cli/docs.ts).
// For any reader: what PAL is, one example, its words. Prose, so the bounds of an agent's briefing do not apply.
const ABOUT = ["about", "about/example", "about/vocabulary"];
// Who a topic speaks to, said on its FOR line under the title: one of these three, word for word.
const FOR_ANYONE = "FOR  anyone: a developer, an agent or a model learning what PAL is";
const FOR_AGENT = 'FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.';
const FOR_SETUP = 'FOR  the coding agent setting PAL up in a project, or the developer doing it by hand: "you"';
const DAILY = ["workflow/start", "workflow/feature", "workflow/fix", "workflow/boundaries", "workflow/reporting", "writing/markers"];
const TASKS = ["workflow/adopt", "workflow/greenfield", "workflow/storyboard", "workflow/audit", "workflow/without-cli"];
const LOOK_UP = ["workflow/status", "workflow/decisions", "workflow/review", "workflow/verify", "context", "capture", "survey", "bridges", "views", "refs", "calls",
  "test-runner", "writing/note", "writing/decision-or-code", "workflow/cli", "workflow/errors", "workflow/examples", "workflow/reading"];
const BY_HAND = ["intent-rules", "intents", "proofs", "rungs", "declarations", "flows", "stage-anchored", "stage-local", "stage-shared", "stage-scoped",
  "stage-member", "omission", "glossary", "storyboard"].map((id) => `writing/${id}`);
const SETUP = ["setup", "setup/config", "setup/commit", "setup/plugins", "workflow/hub", "workflow/hub-tasks", "logs", "logs/records"];
const PUBLIC = [...DAILY, ...TASKS, ...LOOK_UP, ...BY_HAND, "lang/pal", ...SETUP, ...ABOUT];
const WRITING = PUBLIC.filter((id) => id.startsWith("writing/"));
const MVP = PUBLIC;
const LANGUAGE_GUIDES = ["lang/javascript", "lang/python", "lang/typescript"];
const PLUGIN_GUIDES = ["plugins/lang", "plugins/framework", "plugins/analyzer", "plugins/tpl-engine", "plugins/hub"];
/** The commands of 16 that this pal-cli does not have yet. */
const MISSING = /--results/;
const bundled = (id: string) => readFileSync(join(DOCS, `${id}.md`), "utf8");
const pointers = (text: string) => [...text.matchAll(/docs ([a-z][a-z/-]*[a-z])/g)].map(([, topic]) => topic!);
const category = new Set(["workflow", "writing", "lang", "plugins", "index", "all", "topics"]);

test("the shipped catalog has one file per topic", () => {
  const files = readdirSync(DOCS, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3));
  assert.deepEqual(files.sort(), [...MVP].sort());
});

for (const id of MVP.filter((id) => id !== "setup")) {
  test(`topic ${id} meets the measurable parts of 18 §5`, () => {
    const lines = bundled(id).trimEnd().split("\n");
    // Every topic says who it speaks to, on one FOR line under its title, before any "you"; the line and its blank
    // are not counted below.
    const audience = 2;
    assert.equal(lines[audience], ABOUT.includes(id) ? FOR_ANYONE : id.startsWith("setup/") ? FOR_SETUP : FOR_AGENT, "the FOR line under the title");
    assert.equal(lines[audience + 1], "", "a blank line after the FOR line");
    lines.splice(audience, 2);
    // Under 80 lines, each at most 100 columns outside a code block (the width every output keeps). Clarity before
    // line count: the error codes take one row each, and context and workflow/reading name every section label
    // context can print (round 5, G32), so those three may run to 104 lines. context also quotes and explains the
    // five structure blocks every symbol gets (CALLS, CALLERS, ENTRIES, TESTS, TYPED USES; plan 056/002): 130; and
    // COVERS, what an intent's marked range holds, with the field step under TYPED USES (plan 056/006): 134; and the
    // kinds CALLS counts by (a name built-in types also have, a receiver outside the project, a call in the signature)
    // and the users CALLERS counts apart (plan 057/002): 137. survey also says what an area and a slice are, how one
    // area opens by its name and what the slices' order is for (plan 057/003): 91; and the overview's ENTRIES and
    // ADOPTION blocks, the entry path filter, the hubs' order and what each decides, an area's deciders, the four
    // entry counts said apart, re-exports, returned errors and the two kinds of test link (plan 057/006): 102.
    // context also names the --brief step a briefing past 120 lines prints (plan 057/006): 138. Templates and literal
    // paths (plan 057/004): survey says what a template engine reads and how a literal path links an entry, what is not
    // followed, path sets and text files that name a route: 116; context says a template target, RENDERS and REDIRECT
    // and the template briefing's blocks: 147; views says what flow, access, impact and coverage show of them: 81; refs says REQUESTED BY: 81.
    // Round 2 (plan 057/007): survey says the target forms, the new lenses (test-only, adoption, --refusing, --details),
    // deciders, slices' order, names bound once, HTTP requests, loads and middleware reach: 135; context names TEST
    // ONLY and LOADS: 151; views says the journey view, route targets, hubs folded in a flow and the source map line: 96.
    // Round 3 (plan 057/008): context says where code writes a condition's dotted name: 152; survey says a template as
    // the path, the part's leads, ADOPTION last, a family's shared facts once, checks of what a handler takes, NOT
    // REQUESTED, route order, defaults handed on and areas --shared: 149; views says the journey's --depth, the access
    // view's groups, the flow's middleware lines and the one-line LIMITS: 103.
    // The framework contract's http facet: survey says what an HTTP framework adds and how a link by a route's name
    // reaches its entry: 161; views says what a view shows of an entry of a framework that serves no HTTP: 107.
    // bridges is the reference and the how-to in one, for an agent that knows bridges only from it: what a bridge is
    // and is not, when to write one, the steps from the lens's UNDECLARED, the file with every key commented, the
    // lens's rows it gives, the pattern, to or to_name, the far side's three states, keeping the file true, what to
    // ask the human and the limits: 135; then within shown with a folder as well as a file, and what the hub is meant
    // to be and what reach = "hub" does today, which a reader could not tell from the state's words alone: 146. Where a bridge appears in the others: survey names the bridges lens, the
    // overview's BRIDGES line, BY A BRIDGE ONLY, and that sources are linked by declaring a bridge: 168; views says
    // LEAVES THE SETUP, what a bridge link is in each view and that a bridge can name a stop: 116; context names its
    // BRIDGE and BRIDGED blocks and a bridged site under REDIRECT and REQUESTS: 158; refs says the bridge links of
    // REQUESTED BY and BRIDGE LINKS: 84. The map's new name: workflow/errors gives E007, two maps in one folder, its
    // row: 105. refs says which framework plugins read components: 85. A source naming a framework plugin that only reads components, W003, two rows: 107.
    // A plugin needs a plugin that is not there, W004, two rows: 109. setup/plugins says one kind and id is one plugin,
    // a package with several plugins and a plugin that needs another: 88. The glossary files' codes are explained in
    // writing/glossary; workflow/errors points there in one row: 110. The slots' codes join that pointer, which
    // becomes two lines: 111. writing/glossary says what a slot is, with an example, and explains the slots' five
    // codes beside the glossary files' (E110 the only one that stops a command): 89. It then says how much each entry
    // is used, quotes the usage lines, and how decisions, note and the intents view read by them: an intent's own
    // categories, those through what it serves, its domains, and the entities its marked code names: 103.
    // context says FILED UNDER, an intent's slots after its [slug] and the ENTITY block: 160; views says the intents
    // view's --domain, --category and --entity and the page's outline by domain: 117; views names the storyboard view,
    // its targets, what a feature in no story is, and its one word per story or feature: 122.
    // writing/glossary says what @alias/path::Name means, with an example: 105. workflow/storyboard teaches the case
    // where stories already exist (the five-question story test, testing each existing story before anything else,
    // what each way out asks of the human, a worked example of a story only decisions serve): 111. It says a feature whose
    // words name routes, vendors or tokens keeps them while it is hung, its rewording a later question: 113. It says
    // where a finding about a story or a feature that is no rule goes (a note in its block) and, with a hub, that the
    // stories are laid out before the first push, which the dry run counts: 116.
    // setup/plugins names the hub kind and its address trust, two lines: 90. workflow/storyboard says its five
    // commands give anchor points from a static map, and to read the code before naming a story from them: 118.
    // setup/plugins says how a published plugin is named on npm and GitHub, which name is PAL's own, and which name
    // plugin add asks for first: 102.
    assert.ok(lines.length < (ABOUT.includes(id) ? 170 : id === "bridges" ? 146 : id === "context" ? 161 : id === "workflow/errors" ? 112 : id === "workflow/reading" ? 105 : id === "survey" ? 168
      : id === "views" ? 123 : id === "refs" ? 85 : id === "setup/plugins" ? 103 : id === "writing/glossary" ? 106 : id === "workflow/storyboard" ? 119 : 80), `${lines.length} lines`);
    let code = false;
    for (const line of lines) {
      if (line.startsWith("```")) code = !code;
      else if (!code) assert.ok(line.length <= 100, `${line.length} columns: ${line}`);
    }
    assert.match(lines[0]!, new RegExp(`^# ${id}: \\S`), "header `# <id>: <summary>`");
    assert.equal(lines[1], "", "a blank line after the header");
    const brief = lines.slice(2, lines.indexOf("", 2));
    assert.ok(brief.length >= 1 && brief.length <= 3, `brief of ${brief.length} lines`);
    if (id !== "workflow/greenfield" && !ABOUT.includes(id)) assert.ok(lines.some((line) => line.startsWith("RIGHT")) && lines.some((line) => line.startsWith("WRONG")), "a RIGHT and WRONG pair");
    // about/example quotes pal-cli's output as printed, with its quotation marks and its middle dot.
    if (id !== "about/example") assert.ok(/^[\x20-\x7e\n]*$/.test(bundled(id)), "ASCII only");
    assert.doesNotMatch(bundled(id), MISSING, "names a command this pal-cli lacks");
    for (const topic of pointers(bundled(id))) assert.ok(MVP.includes(topic) || LANGUAGE_GUIDES.includes(topic) || PLUGIN_GUIDES.includes(topic) || category.has(topic), `points to docs ${topic}`);
  });
}

test("the AGENTS.md template names only commands pal-cli has, and only shipped topics", () => {
  assert.doesNotMatch(TEMPLATE, MISSING);
  assert.match(TEMPLATE, /pal-cli status <target>/);
  for (const topic of pointers(TEMPLATE)) assert.ok(MVP.includes(topic) || LANGUAGE_GUIDES.includes(topic) || PLUGIN_GUIDES.includes(topic) || category.has(topic), `points to docs ${topic}`);
  assert.doesNotMatch(TEMPLATE, /pal_docs|pal_sdp/);
  assert.match(TEMPLATE, /Record agreement only after the human has seen the exact\s+wording/);
});

test("the hub and the storyboard point to each other; a hub task is read from its story; the AGENTS.md block names the hub topic", () => {
  const hub = bundled("workflow/hub");
  const storyboard = bundled("workflow/storyboard");
  for (const topic of ["workflow/storyboard", "writing/note"]) assert.ok(pointers(hub).includes(topic), `workflow/hub points to ${topic}`);
  for (const topic of ["workflow/hub", "writing/note"]) assert.ok(pointers(storyboard).includes(topic), `workflow/storyboard points to ${topic}`);
  assert.match(hub, /pal-cli docs workflow\/storyboard/);
  assert.match(storyboard, /pal-cli docs workflow\/hub\b/);
  assert.match(bundled("workflow/hub-tasks"), /survey --view storyboard/);
  assert.match(TEMPLATE, /With `pal-hub\.toml`: lay out the stories before the first hub push \(`pal-cli docs workflow\/hub`\)/);
});

test("the four front doors tell one story in the same words: AGENTS.md block, root help, docs index, workflow/start", (t) => {
  const root = repository(t, { "README.md": "" });
  const block = /<!-- pal:begin -->[\s\S]*?<!-- pal:end -->/.exec(TEMPLATE)![0];
  const doors = { block, help: run(root).stdout, index: run(root, "docs").stdout, start: bundled("workflow/start") };
  for (const [door, text] of Object.entries(doors)) {
    const flat = text.replace(/\s+/g, " ").replace(/`/g, "");
    for (const words of ["beside the code that enforces them", "your briefing and your memory, not your task",
      "decisions --match '<words>'", "pal-cli note <tag>", "pal-cli sdp", "pal-cli context <file:line>", "capture"]) {
      assert.ok(flat.includes(words), `${door} says ${words}`);
    }
    assert.doesNotMatch(flat, /agreed PAL binds|wording the human wrote or edited|on the plate/, door);
  }
  // Value first: each door names what PAL gives before the cycle and the human's part.
  for (const door of [doors.block, doors.help, doors.start]) {
    const flat = door.replace(/\s+/g, " ");
    assert.ok(flat.search(/what PAL gives you/i) < flat.search(/what you give back/i) && flat.search(/what you give back/i) < flat.search(/where the human comes in/i));
    assert.match(flat, /An intent their request states/);
    assert.match(flat, /You are free|YOU ARE FREE/);
  }
});

test("docs index: every topic of 18 §6 in its order, with its summary, and none unwritten", (t) => {
  const root = repository(t, { "README.md": "" });
  const result = run(root, "docs", "--json");
  assert.equal(result.code, 0, result.stderr);
  const json = result.json as Json;
  assert.deepEqual(json.topics.map((topic: Json) => topic.id), [...PUBLIC, ...LANGUAGE_GUIDES, ...PLUGIN_GUIDES], "built-in guides exist before setup");
  assert.ok(json.topics.slice(0, PUBLIC.length).every((topic: Json) => topic.tier === "bundled"));
  assert.equal(json.topics[0].summary, bundled("workflow/start").split("\n")[0]!.replace(/^# workflow\/start: /, ""));
  assert.equal(json.topics.find((topic: Json) => topic.id === "about").summary, "what PAL is, why it exists and what it solves");
  assert.deepEqual(json.unwritten, []);
  const text = run(root, "docs", "index").stdout;
  for (const command of ["status", "context", "decisions", "review", "verify", "approve", "capture"]) assert.match(text, new RegExp(`^[A-Za-z ]* pal-cli ${command}\\b`, "m"));
  assert.match(text, /^ +pal-cli survey +\S[^\n]*\n +pal-cli outline +\S/m);
  // Every topic is two commands from the AGENTS.md block: it names docs topics, which names them all.
  assert.match(text, /^Every topic +pal-cli docs topics/m);
  assert.match(TEMPLATE, /`pal-cli docs topics`/);
  // The purpose, the question table (plan 056: 10 rows and its heading, 12 lines with the blank after it), the three
  // groups of the story, the daily topics and the catalogs: one command a line (two choices are two lines, round 5
  // G33), so it runs past one screen; clarity before line count. 35 lines before the table, 47 with it; the row
  // "Which entries does this path have?" (plan 057/006): 49.
  // The question table gained "Where does a journey lead next?" (plan 057/007): 50; and "Which other systems does it
  // talk to?", the bridges lens, whose NEXT names the bridges topic: 51; and "What are its domains and entities?",
  // the glossary: 52; and "Which decisions belong to a domain?" and "Which decisions involve an entity?", decisions
  // read by the glossary's domains and entities: 54; and "What are its stories; how settled?", the storyboard: 55.
  assert.ok(text.trimEnd().split("\n").length <= 56, `${text.trimEnd().split("\n").length} lines`);
  assert.doesNotMatch(text, /not written yet/);
});

for (const id of MVP) {
  test(`docs ${id} serves the bundled topic`, (t) => {
    const root = repository(t, { "README.md": "" });
    const prefix = ["docs"];
    const result = run(root, ...prefix, id);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trimEnd(), bundled(id).trimEnd());
    assert.deepEqual((run(root, ...prefix, id, "--json").json as Json).topic, { id, tier: "bundled", summary: bundled(id).split("\n")[0]!.slice(`# ${id}: `.length), text: bundled(id) });
  });
}

test("docs lang/<id> serves built-in guides before a source uses the language", (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND, WEB), "backend/app/": "", "frontend/src/": "" });
  const ids = (run(root, "docs", "--json").json as Json).topics.map((topic: Json) => topic.id);
  // The framework plugins that read a TypeScript source's components, unnamed, have their topics listed too, and the
  // template engine one of them needs.
  assert.deepEqual(ids, [...PUBLIC, ...LANGUAGE_GUIDES, ...PLUGIN_GUIDES, "framework/angular", "framework/react", "framework/vue", "tpl-engine/angular", "tpl-engine/jsx", "tpl-engine/vue"]);
  const python = run(root, "docs", "lang/python");
  assert.equal(python.code, 0, python.stderr);
  assert.match(python.stdout, /^# lang\/python/);
  const javascript = run(root, "docs", "lang/javascript");
  assert.equal(javascript.code, 0, javascript.stderr);
  assert.match(javascript.stdout, /Vue `\.vue` files use the same source language ID/);
  assert.equal(run(root, "docs", "lang/vue").code, 2);
});

test("docs: a project topic in pal/skills overrides a bundled one, and adds its own", (t) => {
  const root = repository(t, {
    "pal.toml": toml(BACKEND),
    "backend/app/": "",
    "pal/skills/start.md": "# start: our own start\n\nRead our docs first.\n",
    "pal/skills/our-routers.md": "# our-routers: how our routers are laid out\n\nOne router per resource.\n",
  });
  const topics = (run(root, "docs", "--json").json as Json).topics;
  assert.deepEqual(topics.find((topic: Json) => topic.id === "workflow/start"), { id: "workflow/start", tier: "project", summary: "our own start" });
  assert.deepEqual(topics.at(-1), { id: "our-routers", tier: "project", summary: "how our routers are laid out" });
  assert.equal(run(root, "docs", "start").stdout.trimEnd(), "# workflow/start: our own start\n\nRead our docs first.");
});

test("namespaced overrides win and flat topic aliases still resolve", (t) => {
  const root = repository(t, {
    "pal/skills/procedure-fix.md": "# procedure-fix: legacy repair procedure\n",
    "pal/skills/workflow/fix.md": "# workflow/fix: current repair procedure\n",
  });
  for (const id of ["procedure-fix", "workflow/fix"]) {
    assert.match(run(root, "docs", id).stdout, /current repair procedure/);
  }
  const batch = run(root, "docs", "workflow", "start", "markers", "language", "--json").json as Json;
  assert.deepEqual(batch.topics.map(({ id }: Json) => id), ["workflow/start", "writing/markers", "lang/pal"]);
});

test("docs all joins every topic", (t) => {
  const root = repository(t, { "README.md": "" });
  const result = run(root, "docs", "all");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trimEnd(), [...PUBLIC.map((id) => bundled(id).trimEnd()), ...[...LANGUAGE_GUIDES, ...PLUGIN_GUIDES].map((id) => run(root, "docs", id).stdout.trimEnd())].join("\n\n---\n\n"));
});

test("docs: an unknown topic exits 2 and says which", (t) => {
  const root = repository(t, { "README.md": "" });
  const unknown = run(root, "docs", "nonsense");
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /nonsense/);
  assert.match(unknown.stderr, /pal-cli docs/);
});


test("docs orientation: first contact gets valid selective reading routes without changing the catalog", (t) => {
  const root = repository(t, { "README.md": "" });
  const result = run(root, "docs", "--json").json as Json;
  assert.deepEqual(run(root, "docs", "index", "--json").json, result);
  const route = result.orientation;
  assert.match(route.purpose, /Progressive Agreement Language.*keeps this project's agreed intents beside the code/);
  assert.deepEqual(route.daily, DAILY);
  assert.equal(route.read_first, "workflow/start");
  assert.deepEqual(route.before_authoring, ["writing/decision-or-code", "writing/rungs"]);
  assert.equal(route.workflow, "workflow/start");
  assert.equal(route.first_proof, "workflow/verify");
  assert.deepEqual(route.command_loop.map(({ command }: Json) => command), [
    "pal-cli status <target>", "pal-cli review <target>", "pal-cli verify <target>", "pal-cli capture <paths>", "pal-cli approve <target> --record",
  ]);
  assert.ok(route.command_loop.every((step: Json) => !("mcp" in step)));
  for (const step of route.command_loop) assert.ok(result.topics.some(({ id }: Json) => id === step.topic));
  assert.deepEqual(route.procedures.map((p: Json) => p.topic), ["workflow/greenfield", "workflow/adopt", "workflow/feature", "workflow/fix"]);
  assert.deepEqual(route.languages, []);
  assert.deepEqual(route.available_languages, ["lang/pal", ...LANGUAGE_GUIDES]);
  assert.equal(route.commands, "workflow/cli");
  for (const id of [route.read_first, ...route.before_authoring, route.workflow, ...route.procedures.map((p: Json) => p.topic), route.commands]) {
    const fetched = run(root, "docs", id, "--json");
    assert.equal(fetched.code, 0, id);
    assert.equal((fetched.json as Json).topic.id, id);
  }
  assert.deepEqual(result.topics.map((topic: Json) => topic.id), [...PUBLIC, ...LANGUAGE_GUIDES, ...PLUGIN_GUIDES]);
  const text = run(root, "docs").stdout;
  assert.match(text, /Ask PAL[\s\S]*Tell PAL[\s\S]*Check and close +pal-cli status <target>[\s\S]*Daily topics +pal-cli docs workflow\/start[\s\S]*pal-cli docs workflow[\s\S]*pal-cli docs writing[\s\S]*pal-cli docs lang/);
  assert.doesNotMatch(text, /^TOPIC +TIER +SUMMARY$/m);
  assert.deepEqual((run(root, "docs", "writing", "--json").json as Json).topics.map(({ id }: Json) => id), WRITING);
  assert.deepEqual((run(root, "docs", "lang", "--json").json as Json).topics.map(({ id }: Json) => id), ["lang/pal", ...LANGUAGE_GUIDES]);
});

test("docs orientation: configured language routes and project overrides remain authoritative", (t) => {
  const root = repository(t, {
    "pal.toml": toml(BACKEND, WEB), "backend/app/": "", "frontend/src/": "",
    "pal/skills/start.md": "# start: our project orientation\n\nUse this project's decisions.\n",
    "pal/skills/procedure-fix.md": "# procedure-fix: our fix process\n\nKeep project invariants.\n",
  });
  const result = run(root, "docs", "--json").json as Json;
  assert.equal(result.orientation.reporting, "workflow/reporting");
  assert.deepEqual(result.orientation.languages, ["lang/python", "lang/typescript"]);
  assert.equal(result.topics.find((topic: Json) => topic.id === result.orientation.read_first).tier, "project");
  assert.match(run(root, "docs", result.orientation.read_first).stdout, /our project orientation/);
  assert.match(run(root, "docs", result.orientation.procedures.find((route: Json) => route.topic === "workflow/fix").topic).stdout, /our fix process/);
  for (const language of result.orientation.languages) assert.equal(run(root, "docs", language).code, 0);
  assert.match(run(root, "docs").stdout, /Configured +pal-cli docs lang\/python +\S[^\n]*\n +pal-cli docs lang\/typescript/);
});

test("first-contact and proof guidance match available behavior without expanding the procedures", (t) => {
  const start = bundled("workflow/start");
  assert.match(start, /WHAT PAL GIVES YOU[\s\S]*WHAT YOU GIVE BACK[\s\S]*THE CYCLE[\s\S]*Before +pal-cli status <target>[\s\S]*After +pal-cli verify[\s\S]*WHERE THE HUMAN COMES IN[\s\S]*YOU ARE FREE/);
  const proofs = bundled("writing/proofs");
  assert.match(proofs, /requires proof/);
  assert.match(proofs, /Intent states stay separate from test outcomes/);
  assert.match(proofs, /does not claim that tests ran or passed/);
  const root = repository(t, ACME);
  const check = run(root, "verify", "--design", "--details", "--json").json as Json;
  assert.ok(check.intents.length > 0);
  assert.ok(check.intents.every((intent: Json) => ["stated", "placed"].includes(intent.state)));
  assert.ok(check.intents.some((intent: Json) => intent.coverage !== null));
});


test("plugin list separates preinstalled languages, pins and configured sources", (t) => {
  const empty = repository(t, {});
  const builtins = run(empty, "plugin", "list", "--kind", "lang", "--json").json as Json;
  assert.deepEqual(builtins.plugins.map(({ id, origin, sources }: Json) => [id, origin, sources]), [
    ["javascript", "preinstalled", []], ["pal", "builtin", []], ["python", "preinstalled", []], ["typescript", "preinstalled", []],
  ]);
  const root = repository(t, { "pal.toml": `${toml(BACKEND)}\n[plugins.lang]\nrust = "pal-plugin-lang-test@1.0.0"\n`, "backend/app/": "" });
  const result = run(root, "plugin", "list", "--kind", "lang", "--json");
  assert.equal(result.code, 0, result.stderr);
  const { plugins } = result.json as Json;
  assert.deepEqual(plugins.find(({ id }: Json) => id === "python").sources, ["@backend"]);
  const rust = plugins.find(({ id }: Json) => id === "rust");
  assert.deepEqual([rust.origin, rust.package, rust.version, rust.installation, rust.trust], ["pinned", "pal-plugin-lang-test", "1.0.0", "missing", "untrusted"]);
});

test("plugin show describes PAL itself and a preinstalled language; removed commands are unknown", (t) => {
  const root = repository(t, {});
  const pal = run(root, "plugin", "show", "lang", "pal", "--json").json as Json;
  assert.deepEqual([pal.plugin.origin, pal.plugin.extensions], ["builtin", [".pal"]]);
  assert.match(run(root, "docs", pal.plugin.topic).stdout, /^# lang\/pal:/);
  const python = run(root, "plugin", "show", "lang", "python");
  assert.equal(python.code, 0, python.stderr);
  assert.match(python.stdout, /^lang\/python · preinstalled · @pal-lang\/lang-python@0\.1\.0\n[\s\S]*Extensions: \.py\n[\s\S]*More \(topic\): pal-cli docs lang\/python/);
  assert.equal(run(root, "plugin", "show", "lang", "unknown").code, 2);
  assert.match(run(root, "lsp", "serve", "--help").stdout, /pal-cli lsp serve/);
  for (const removed of [["serve"], ["cap", "list"], ["language", "list"], ["adapter", "add", "x"], ["adapter", "trust", "x"], ["add", "language", "x"]]) {
    assert.equal(run(root, ...removed).code, 2, removed.join(" "));
  }
});

test("no shipped doc names a removed command or pal.toml key: one form for each thing", () => {
  const removed = [/\bpal-cli (?:cap|adapter|language|how-to-skill)\b/, /\bcap (?:add|list|trust|remove)\b/, /\badapter (?:add|trust|trust-provider)\b/,
    /\blanguage (?:list|show)\b/, /\bincoming_references\b/, /pal-cli\/language/, /\[languages\]/, /\[caps\./, /\.pal\/caps\//, /pal-adapter-/, /pal-cap-/,
    /(?:^|[^\w"])language = "/m, /setup\/capabilities/, /how-to-skill/];
  const packages = join(PACKAGE, "..");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", "dist", "test", "conformance", "grammar", "src"].includes(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".md")) files.push(path);
    }
  };
  // In the workspace: every package's docs and the root README. This package alone: its own.
  if (existsSync(join(packages, "plugins"))) {
    walk(packages);
    files.push(join(packages, "..", "README.md"));
    assert.ok(files.some((file) => file.endsWith(join("sdk", "guides", "framework.md"))));
  } else walk(PACKAGE);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of removed) assert.doesNotMatch(text, pattern, `${file} names ${pattern}`);
  }
});

test("docs bridges: its steps run on a two-sided project and print what the topic quotes; its file resolves as it says", (t) => {
  const topic = bundled("bridges");
  const quoted = [...topic.matchAll(/```text\n\$ (pal-cli [^\n]*)\n([\s\S]*?)```/g)].map(([, command, block]) => ({ command: command!, lines: block!.split("\n").filter((line) => line.trim() && line !== "...") }));
  assert.equal(quoted.length, 2, "the lens before the file, then with it");
  const file = /```toml\n([\s\S]*?)```/.exec(topic)![1]!;
  // Before the file: UNDECLARED as the topic quotes it.
  const before = repository(t, BRIDGE_PROJECT);
  const lens = run(before, ...quoted[0]!.command.split(" ").slice(1));
  assert.equal(lens.code, 0, lens.stderr);
  for (const line of quoted[0]!.lines) assert.ok(lens.stdout.split("\n").includes(line), `before the file: ${line}`);
  // The file as the topic writes it: every link resolves, no fault and no problem, and the rows quoted.
  const after = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": file });
  const resolved = run(after, ...quoted[1]!.command.split(" ").slice(1));
  assert.equal(resolved.code, 0, resolved.stderr);
  for (const line of quoted[1]!.lines) assert.ok(resolved.stdout.split("\n").includes(line), `with the file: ${line}`);
  assert.match(resolved.stdout, /Sites matched: 4; 3 resolved to one entry, 1 to sides outside this setup\. Problems: none\./);
  assert.doesNotMatch(resolved.stdout, /^(?:FAULTS|PROBLEMS)/m);
  // within takes a folder as well as a file: the page's link is for the sites under desk/pages.
  assert.match(resolved.stdout, /\n {27}only for the sites in desk\/pages\n {27}matches 1 site:\n {27}desk\/pages\/board\.html:5 {2}fetch GET \{\{ ledger_url \}\}\/entries\n/);
  // Each key of the schema is in the file, and each state of a far side is named in the topic in the words the views print.
  for (const key of ["schema", "name", "about", "reach", "protocol", "from", "to", "to_name", "within"]) assert.match(file, new RegExp(`^${key} = `, "m"), key);
  for (const words of ["in this setup", "known, not resolved", "through the hub, not resolved by this version"]) assert.ok(topic.includes(words), words);
  // The command it gives for an entry's name prints that name.
  assert.match(run(after, "survey", "--section", "entry-points", "runner", "--json").stdout, /"name": "sync"/);
});

