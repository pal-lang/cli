import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { applyDelta, assemble, canonicalJson, deltaOf, itemDigests, itemsOf, noteKey, notesOf, type Snapshot, type SnapshotNote, snapshotDigest } from "@pal-lang/sdk/hub";
import { pluginTrust } from "../../src/cli/plugins.js";
import { hubPush, hubStatus } from "../../src/hub/commands.js";
import { tooLarge } from "../../src/hub/snapshot.js";
import { readHubSettings } from "../../src/hub/settings.js";
import { checkContract, type PluginPackage, readManifest } from "../../src/plugins/manifest.js";
import { BRIDGE_PROJECT, BRIDGES_TOML } from "../bridge-fixture.js";
import { STORYBOARD } from "../storyboard-fixture.js";
import { stubPlugin, stubSettings } from "../hub-fixture.js";
import { BACKEND, ENV, git, repository, toml } from "../repository.js";
import { unwrap } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const HERE = dirname(fileURLToPath(import.meta.url));
const MAIN = join(HERE, "..", "..", "src", "cli", "main.js");
/** The sources as written (the tests run from `dist/test/cli`). */
const SRC = join(HERE, "..", "..", "..", "src");
const SDK_SRC = join(HERE, "..", "..", "..", "..", "sdk", "src");

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The bridge project with decisions, a marked place, a code note and a test: what the snapshot may and may not carry. */
const LEDGER_PAL = `!! [entries_listed] the ledger lists every entry it holds
   ?? [empty_ledger] an empty ledger lists nothing
!! [entry_amounts] an entry's amount is a whole number of cents
`;
const LEDGER_CODE = `from fastapi import FastAPI

app = FastAPI()


# pal-intent: entries_listed
@app.get("/v1/entries", name="list_entries")
def list_entries():
    secret_marker_line = "kept in the code"
    return []


@app.get("/v1/entries/{entry_id}", name="read_entry")
def read_entry(entry_id: int):
    return {"id": entry_id}


# pal-note: [entry_amounts] amounts arrive as cents from the desk
@app.post("/v1/entries", name="create_entry")
def create_entry(amount: int):
    return {"amount": amount}
`;
const PROJECT: Record<string, string> = {
  ...BRIDGE_PROJECT,
  "pal/ledger/_map.pal": LEDGER_PAL,
  "ledger/main.py": LEDGER_CODE,
  "pal-bridges.toml": BRIDGES_TOML,
  ".gitignore": ".pal/\n",
};

/** A project with the stub hub, its hub kept in `hubDir`; trusted when `trust`. */
async function hubProject(t: TestContext, options: { extra?: string; trust?: boolean; token?: boolean; files?: Record<string, string>; base?: Record<string, string> } = {}) {
  const root = repository(t, { ...(options.base ?? PROJECT), ...options.files });
  const hubDir = temp(t, "pal-stub-hub-");
  const home = temp(t, "pal-home-");
  stubPlugin(root);
  writeFileSync(join(root, "pal-hub.toml"), stubSettings(hubDir, options.extra));
  if (options.token !== false) writeFileSync(join(root, ".pal", "hub.toml"), "token = \"t-123\"\n");
  const env = { ...ENV, PAL_HOME: home, PAL_HUB: "", PAL_HUB_URL: "", PAL_HUB_TOKEN: "" };
  if (options.trust !== false) assert.equal((await pluginTrust(root, "hub", "stub", { home, cwd: root })).exitCode, 0);
  const calls = () => existsSync(join(hubDir, "calls.log")) ? readFileSync(join(hubDir, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line).call as string) : [];
  const hub = () => JSON.parse(readFileSync(join(hubDir, "hub.json"), "utf8")) as Json;
  return { root, home, env, hubDir, calls, hub, options: { root, cwd: root, home, env } };
}

/** The CLI in a child process, with this environment; the output as printed. */
function cli(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const spawned = spawnSync(process.execPath, [MAIN, ...args], { cwd, env, encoding: "utf8" });
  return { code: spawned.status, stdout: unwrap(spawned.stdout), stderr: unwrap(spawned.stderr) };
}

// ---- The snapshot's items: one sum, two halves ----------------------------------------------------------------------

/** A snapshot of `n` decisions with every kind of item. */
function sample(n: number, seed = 1): Snapshot {
  const intents = Array.from({ length: n }, (_, i) => ({
    slug: `d${(i * 7 + seed) % (n + 3)}_${i}`, words: `decision ${i} of seed ${seed}`, storyLevel: "decision", inStory: false, stories: [], standing: "agreed",
    agreement: { digest: `a${i}`, waiting: false }, states: ["agreed"], rollup: null, serves: [], parts: [], categories: [], through: [], domains: [], entities: [],
    cases: [{ name: "c", words: "a case", tested: i % 2 === 0, agreed: true }], open: { human: 0, agent: i % 3 }, enforced: { markers: 1, tests: 0 }, notes: [], reopens: [],
  }));
  const base = {
    schema: "pal-hub-snapshot/1", project: { name: "p", agreement: false }, health: { errors: 0, warnings: 0 },
    glossary: { domains: [{ name: "billing", title: "Billing", description: "" }], categories: [], entities: [] },
    intents, notes: [{ tag: "x", words: "a note", decision: null }, { tag: "x", words: "a second note", decision: null }],
    bridges: [{ name: "b", protocol: "http", from: "a", to: "c", about: "", reaches: [] }], entries: [{ key: "a:route:GET /x", source: "a", kind: "route", method: "GET", address: "/x", name: null }],
  } as unknown as Snapshot;
  const meta = { source: { commit: null, branch: null, dirty: false }, built: { at: "2026-01-01T00:00:00.000Z", cli: "0.0.0" } } as unknown as Snapshot["meta"];
  return { ...base, digest: snapshotDigest(base), meta } as Snapshot;
}

test("the snapshot's items assemble back to the snapshot, its order and digest kept", () => {
  for (const [n, seed] of [[0, 1], [1, 2], [5, 3], [40, 4]] as const) {
    const snapshot = sample(n, seed);
    const back = assemble(itemsOf(snapshot), snapshot.meta);
    assert.equal(canonicalJson(back), canonicalJson(snapshot), `n=${n}`);
    assert.equal(back.digest, snapshot.digest);
  }
});

test("a delta from the hub's items, applied there, gives the new snapshot; a wrong base is refused", () => {
  const before = sample(12, 1);
  const after = sample(13, 1);
  const delta = deltaOf({ digest: before.digest, items: itemDigests(itemsOf(before)) }, after);
  const applied = applyDelta(itemsOf(before), delta);
  assert.ok("snapshot" in applied);
  assert.equal(applied.snapshot.digest, after.digest);
  assert.ok(delta.upserts.length < itemsOf(after).length, "a delta carries only what changed");
  assert.deepEqual(applyDelta(itemsOf(sample(3, 9)), delta), { mismatch: "base" });
});

test("canonical JSON sorts keys at every depth, so the digest does not depend on how the snapshot was written", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } }), "{\"a\":{\"c\":null,\"d\":[2,{\"x\":2,\"y\":1}]},\"b\":1}");
});

// ---- The hub kind in the plugin registry ---------------------------------------------------------------------------

function manifestDir(t: TestContext, pal: Record<string, unknown>): string {
  const dir = temp(t, "pal-hub-plugin-");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pal-plugin-hub-demo", version: "1.0.0", type: "module", main: "index.js", pal }));
  writeFileSync(join(dir, "index.js"), "export default {};\n");
  return dir;
}

test("a hub manifest names no languages, may declare its option keys, and must implement hub contract 1", (t) => {
  const good = readManifest(manifestDir(t, { plugin: 1, kind: "hub", id: "demo", contract: 1, options: ["region"] }));
  assert.ok(!("code" in good), JSON.stringify(good));
  assert.deepEqual((good as Json).options, ["region"]);
  const withFor = readManifest(manifestDir(t, { plugin: 1, kind: "hub", id: "demo", contract: 1, for: ["python"] }));
  assert.equal((withFor as Json).code, "E003");
  assert.match((withFor as Json).detail, /for/);
  const optionsElsewhere = readManifest(manifestDir(t, { plugin: 1, kind: "framework", id: "demo", contract: 2, for: ["python"], options: ["x"] }));
  assert.equal((optionsElsewhere as Json).code, "E003");
  const wrongContract = checkContract(readManifest(manifestDir(t, { plugin: 1, kind: "hub", id: "demo", contract: 2 })) as PluginPackage);
  assert.equal((wrongContract as Json).code, "E003");
  assert.match((wrongContract as Json).detail, /hub contract 2; this `pal-cli` implements contract 1/);
});

// ---- The settings ---------------------------------------------------------------------------------------------------

function settings(t: TestContext, files: Record<string, string>, env: NodeJS.ProcessEnv = {}, git_ = false) {
  const root = repository(t, files);
  if (git_) git(root, "init", "-q");
  return readHubSettings(root, root, (use) => use === "stub" ? ["state", "log"] : null, env);
}

const BASE = "schema = 1\nuse = \"stub\"\nurl = \"https://hub.example.test/p\"\nproject = \"acme\"\n";

test("every fault of the hub settings is named with its file and line, all at once", (t) => {
  const read = settings(t, { "pal-hub.toml": "schema = 1\nuse = \"nope\"\nurl = \"ftp://x\"\nproject = \"Acme Co\"\nplaces = \"yes\"\nnotes = \"some\"\nagreement = 1\ncolour = \"red\"\ntoken = \"t\"\n" });
  assert.equal(read.kind, "faults");
  const lines = (read as Json).faults.map((one: Json) => `${one.file}:${one.line} ${one.text}`);
  assert.deepEqual(lines, [
    "pal-hub.toml:2 No hub plugin `nope`: run pal-cli plugin list --kind hub.",
    "pal-hub.toml:3 The hub address must use https (http only on this machine: localhost, 127.0.0.1 or [::1]).",
    "pal-hub.toml:4 `project` is the hub's name for this project: lower case letters, digits and `-`, 1 to 64 characters.",
    "pal-hub.toml:5 `places` is true or false.",
    "pal-hub.toml:6 `notes` is \"all\", \"alarm\" or \"none\".",
    "pal-hub.toml:7 `agreement` is true or false.",
    "pal-hub.toml:8 Unknown key `colour`: pal-hub.toml holds schema, use, url, project, places, notes, agreement and [options].",
    "pal-hub.toml:9 pal-hub.toml is committed, so it may not hold `token`: move it to .pal/hub.toml or PAL_HUB_TOKEN; if this file was ever committed with it, revoke that token at the hub.",
  ].sort((a, b) => Number(a.split(" ")[0]!.split(":")[1]) - Number(b.split(" ")[0]!.split(":")[1])));
});

test("the hub settings refuse a wrong schema, an unknown option and an address with a password", (t) => {
  assert.match((settings(t, { "pal-hub.toml": "use = \"stub\"\n" }) as Json).faults[0].text, /`schema` is missing/);
  assert.match((settings(t, { "pal-hub.toml": "schema = 2\n" }) as Json).faults[0].text, /this pal-cli reads schema 1/);
  assert.match((settings(t, { "pal-hub.toml": `${BASE}[options]\nregion = "eu"\n` }) as Json).faults[0].text, /takes no option `region`; it takes: state, log/);
  assert.match((settings(t, { "pal-hub.toml": BASE.replace("https://hub.example.test/p", "https://me:pw@hub.example.test/p") }) as Json).faults[0].text, /user, a password/);
  assert.match((settings(t, { "pal-hub.toml": BASE.replace("https://hub.example.test/p", "http://hub.example.test/p") }) as Json).faults[0].text, /must use https/);
  assert.equal(settings(t, { "pal-hub.toml": BASE.replace("https://hub.example.test/p", "http://127.0.0.1:4400/p") }).kind, "ok");
  assert.match((settings(t, { "pal-hub.toml": "schema = 1\nuse = [\n" }) as Json).faults[0].text, /^Not valid TOML/);
});

test("no settings file is `missing`; PAL_HUB names another file; the address and token come from env first", (t) => {
  assert.equal(settings(t, { "pal.toml": "" }).kind, "missing");
  const other = settings(t, { "hubs/staging.toml": BASE }, { PAL_HUB: "hubs/staging.toml" });
  assert.equal(other.kind, "ok");
  assert.equal((other as Json).config.file, "hubs/staging.toml");
  const fromEnv = settings(t, { "pal-hub.toml": BASE, ".pal/hub.toml": "url = \"https://local.example.test/p\"\ntoken = \"file\"\n" }, { PAL_HUB_URL: "https://env.example.test/p", PAL_HUB_TOKEN: "env" });
  assert.equal((fromEnv as Json).config.url, "https://env.example.test/p");
  assert.equal((fromEnv as Json).config.token, "env");
  const fromLocal = settings(t, { "pal-hub.toml": BASE, ".pal/hub.toml": "url = \"https://local.example.test/p\"\ntoken = \"file\"\n" });
  assert.equal((fromLocal as Json).config.url, "https://local.example.test/p");
  assert.equal((fromLocal as Json).config.token, "file");
  assert.match((settings(t, { "pal-hub.toml": BASE, ".pal/hub.toml": "colour = 1\n" }) as Json).faults[0].text, /\.pal\/hub\.toml holds url and token/);
});

test("a fault in the hub settings stops only the hub commands: status and verify read the project as before", async (t) => {
  const root = repository(t, { ...PROJECT });
  const env = { ...ENV, PAL_HOME: temp(t, "pal-home-") };
  const before = { status: cli(root, env, "status"), verify: cli(root, env, "verify") };
  writeFileSync(join(root, "pal-hub.toml"), "schema = 1\nuse = \"nope\"\n");
  assert.deepEqual({ status: cli(root, env, "status"), verify: cli(root, env, "verify") }, before);
  const hub = cli(root, env, "hub", "status");
  assert.equal(hub.code, 1);
  assert.match(hub.stderr, /pal-hub\.toml:2: No hub plugin `nope`/);
});

test("without a settings file the hub commands say so and stop cleanly", async (t) => {
  const root = repository(t, { ...PROJECT });
  const said = cli(root, { ...ENV, PAL_HOME: temp(t, "pal-home-") }, "hub", "status");
  assert.equal(said.code, 0);
  assert.match(said.stdout, /This project names no hub: pal-hub\.toml is missing\./);
});

// ---- Trust ----------------------------------------------------------------------------------------------------------

test("trusting a hub plugin approves its address; a new address needs trust again, and nothing is contacted until then", async (t) => {
  const project = await hubProject(t);
  const ok = await hubStatus(project.options);
  assert.equal(ok.exitCode, 0);
  assert.match(ok.text, /^hub: stub at http:\/\/localhost:4400\/hub, project acme, trusted/);
  writeFileSync(join(project.root, "pal-hub.toml"), readFileSync(join(project.root, "pal-hub.toml"), "utf8").replace("localhost:4400", "127.0.0.1:4401"));
  const pushed = await hubPush(project.options);
  assert.equal(pushed.exitCode, 1);
  assert.match(pushed.stderr.join("\n"), /address/);
  assert.match(pushed.stderr.join("\n"), /pal-cli plugin trust hub stub/);
  assert.deepEqual(project.calls(), []);
});

test("hub status says where the token was read from, never the token", async (t) => {
  const project = await hubProject(t);
  const status = (env: NodeJS.ProcessEnv) => {
    const text = cli(project.root, env, "hub", "status");
    const json = cli(project.root, env, "hub", "status", "--json");
    assert.equal(text.code, 0, text.stderr);
    for (const out of [text.stdout, json.stdout]) assert.doesNotMatch(out, /t-123|t-env-456/, "the token itself is never printed");
    return { text: text.stdout, from: (JSON.parse(json.stdout) as Json).hub.tokenFrom as string | null };
  };
  const fromFile = status(project.env);
  assert.match(fromFile.text, /\n\nTOKEN\n {2}read from \.pal\/hub\.toml \(not committed\)\n/);
  assert.equal(fromFile.from, ".pal/hub.toml");
  const fromEnv = status({ ...project.env, PAL_HUB_TOKEN: "t-env-456" });
  assert.match(fromEnv.text, /\nTOKEN\n {2}read from the environment variable PAL_HUB_TOKEN\n/);
  assert.equal(fromEnv.from, "PAL_HUB_TOKEN");
  rmSync(join(project.root, ".pal", "hub.toml"));
  const none = status(project.env);
  assert.match(none.text, /\nTOKEN\n {2}none: neither PAL_HUB_TOKEN nor \.pal\/hub\.toml holds one\n/);
  assert.equal(none.from, null);
});

test("an untrusted hub plugin stops only the hub commands, with a hub's own reason", async (t) => {
  const project = await hubProject(t, { trust: false });
  const said = cli(project.root, project.env, "hub", "push");
  assert.equal(said.code, 1);
  assert.match(said.stderr, /a hub plugin reaches only the hub's address/);
  assert.match(said.stderr, /Only the hub commands wait for it/);
  const verify = cli(project.root, project.env, "verify");
  assert.doesNotMatch(`${verify.stdout}\n${verify.stderr}`, /E006|hub\/stub/);
  assert.deepEqual(project.calls(), []);
});

test("a token in a tracked .pal/hub.toml is refused; one without a token stops before any contact, with the fix", async (t) => {
  const project = await hubProject(t, { token: false });
  const pushed = await hubPush(project.options);
  assert.equal(pushed.exitCode, 1);
  assert.match(pushed.stderr.join("\n"), /No token for the hub: put `token = "…"` in \.pal\/hub\.toml or set PAL_HUB_TOKEN/);
  assert.deepEqual(project.calls(), []);
  writeFileSync(join(project.root, ".gitignore"), "");
  git(project.root, "init", "-q");
  writeFileSync(join(project.root, ".pal", "hub.toml"), "token = \"t-123\"\n");
  const tracked = await hubPush(project.options);
  assert.equal(tracked.exitCode, 1);
  assert.match(tracked.stderr.join("\n"), /Git/);
  assert.deepEqual(project.calls(), []);
});

// ---- What the snapshot holds and what it never holds ----------------------------------------------------------------

async function snapshotOut(t: TestContext, extra = "", files: Record<string, string> = {}, base?: Record<string, string>): Promise<{ text: string; json: Json; project: Awaited<ReturnType<typeof hubProject>> }> {
  const project = await hubProject(t, { extra, files, ...(base ? { base } : {}) });
  const out = join(temp(t, "pal-out-"), "snapshot.json");
  const written = await hubPush({ ...project.options, out });
  assert.equal(written.exitCode, 0, written.stderr.join("\n"));
  assert.deepEqual(project.calls(), [], "--out contacts nothing");
  const text = readFileSync(out, "utf8");
  return { text, json: JSON.parse(text), project };
}

/** Every line of the fixture's code, trimmed, of 12 characters or more: none may be in the snapshot. */
const CODE_LINES = Object.entries(PROJECT).filter(([path]) => /\.(py|html)$/.test(path))
  .flatMap(([, text]) => text.split("\n").map((line) => line.trim()).filter((line) => line.length >= 12));
/**
 * Handler names of the fixture's entries. A route name pal-bridges.toml writes itself (`to_name = "create_entry"`) is
 * the bridge as declared, which is sent; the same word as a handler is not looked for.
 */
const HANDLERS = ["def list_entries", "\"list_entries\"", "\"read_entry\"", "\"create_entry\"", "\"show_entry\"", "cmd_sync", "cmd_report", "Jinja2Templates", "TemplateResponse"]
  .filter((name) => !BRIDGES_TOML.includes(name));
const PATHS = Object.keys(PROJECT).filter((path) => /\.(py|html)$/.test(path));
const NEVER = [...CODE_LINES, ...HANDLERS, ...PATHS, "secret_marker_line", tmpdir()];

/** The ledger's PAL with a note in the block of `entries_listed`: its PAL path is never sent without places = true. */
const LEDGER_NOTED = LEDGER_PAL.replace("   ?? [empty_ledger]", "   # pal-note: [open-question] Paging is not decided.\n   ?? [empty_ledger]");

test("the snapshot carries decisions, cases, notes, bridges and entries, and no code, symbol, file or path", async (t) => {
  const { text, json } = await snapshotOut(t, "", { "pal/ledger/_map.pal": LEDGER_NOTED });
  assert.deepEqual(json.intents.find((one: Json) => one.slug === "entries_listed").notes, [{ tags: ["open-question"], categories: [], entities: [], words: "Paging is not decided.", written: "pal" }]);
  assert.ok(!text.includes("pal/ledger"), "no PAL path");
  assert.equal(json.schema, "pal-hub-snapshot/1");
  const listed = json.intents.find((one: Json) => one.slug === "entries_listed");
  assert.equal(listed.words, "the ledger lists every entry it holds");
  assert.deepEqual(listed.cases.map((one: Json) => one.name), ["empty_ledger"]);
  assert.equal(listed.enforced.markers, 1);
  const notes = [...json.notes, ...json.intents.flatMap((one: Json) => one.notes)];
  assert.ok(notes.some((note: Json) => /amounts arrive as cents/.test(note.words)), JSON.stringify(notes));
  assert.ok(json.bridges.some((one: Json) => one.name === "desk_to_ledger"), JSON.stringify(json.bridges));
  assert.ok(json.entries.some((one: Json) => one.address === "/v1/entries"), JSON.stringify(json.entries));
  assert.equal(listed.places, undefined);
  for (const word of NEVER) assert.ok(!text.includes(word), `the snapshot holds ${word}`);
});

test("places = true adds each decision's marked places, and only paths and lines", async (t) => {
  const { text, json } = await snapshotOut(t, "places = true");
  const listed = json.intents.find((one: Json) => one.slug === "entries_listed");
  assert.match(listed.places.pal, /^pal\/ledger\/_map\.pal:1$/);
  assert.ok(listed.places.code.some((place: string) => /^ledger\/main\.py:\d+$/.test(place)), JSON.stringify(listed.places));
  for (const word of [...CODE_LINES, ...HANDLERS, tmpdir()]) assert.ok(!text.includes(word), `the snapshot holds ${word}`);
});

test("notes = \"none\" sends no code note", async (t) => {
  const { text } = await snapshotOut(t, "notes = \"none\"");
  assert.ok(!text.includes("amounts arrive as cents"));
});

test("the same project in two folders makes the same digest", async (t) => {
  const one = await snapshotOut(t);
  const two = await snapshotOut(t);
  assert.notEqual(one.project.root, two.project.root);
  assert.equal(one.json.digest, two.json.digest);
});

// ---- Notes: where each is written, its domains, its key -------------------------------------------------------------

const sha16 = (value: unknown) => createHash("sha256").update(canonicalJson(value), "utf8").digest("hex").slice(0, 16);

test("noteKey: a loose note keeps today's key; the place and the domains are not hashed, written is; a pinned one ends @slug", () => {
  const note: SnapshotNote = { tags: ["entry-amounts"], categories: [], entities: [], words: "amounts arrive as cents" };
  // The rule before notes had keys of their own: the sha256 of the canonical JSON of the whole loose note.
  assert.equal(noteKey(note, null), `note:${sha16(note)}`);
  assert.equal(noteKey({ ...note, place: "ledger/main.py:18" }, null), noteKey(note, null));
  assert.equal(noteKey({ ...note, domains: ["money"] }, null), noteKey(note, null));
  assert.notEqual(noteKey({ ...note, written: "pal" }, null), noteKey(note, null));
  assert.equal(noteKey({ ...note, written: "pal" }, null), `note:${sha16({ ...note, written: "pal" })}`);
  assert.equal(noteKey(note, "checkout"), `${noteKey(note, null)}@checkout`);
  const base = sample(2, 1);
  const snapshot = { ...base, notes: [note], intents: base.intents.map((one) => ({ ...one, notes: [note, note] })) } as Snapshot;
  const placed = notesOf(snapshot);
  const [a, b] = snapshot.intents.map((one) => one.slug);
  assert.deepEqual(placed.map((one) => one.key), [`${noteKey(note, a!)}`, `${noteKey(note, a!)}#2`, `${noteKey(note, b!)}`, `${noteKey(note, b!)}#2`, noteKey(note, null)]);
  assert.deepEqual(placed.map((one) => one.on?.slug ?? null), [a, a, b, b, null]);
  assert.ok(itemsOf(snapshot).some((one) => one.key === noteKey(note, null)), "a loose note's item key is its noteKey");
});

/** The storyboard with a note of each kind: on a story, on a feature, beside a decision's code, at the top of a PAL file. */
const STORY_NOTE = "   # pal-note: [doubt] {categories: payments} Guest checkout is not in this story yet.\n   #   The business has not said whether a guest may pay.";
const STORIES_NOTED: Record<string, string> = {
  ...STORYBOARD,
  "pal/_map.pal": STORYBOARD["pal/_map.pal"].replace("pays for it once.\n", `pays for it once.\n${STORY_NOTE}\n`)
    .replace("only they can use.\n", "only they can use.\n   # pal-note: [open-question] Who may close an account is not decided.\n"),
  "pal/backend/_map.pal": `${STORYBOARD["pal/backend/_map.pal"]}   # pal-note: [open-question] Partial payments are not decided.\n`,
  "pal/backend/shop/orders.pal": `# pal-note: [shop-wide] {entities: Cart} The shop keeps no stock count.\n${STORYBOARD["pal/backend/shop/orders.pal"]}`,
  "backend/app/shop/orders.py": STORYBOARD["backend/app/shop/orders.py"].replace("    if order.get(\"paid\"):\n",
    "    if order.get(\"paid\"):\n        # pal-note: [missing-test] {categories: accounts, payments} no test pays twice for one account\n"),
};

test("notesOf: each note with its key, the intent it is pinned to and that intent's level, in the snapshot's order", async (t) => {
  const { json } = await snapshotOut(t, "", {}, STORIES_NOTED);
  const placed = notesOf(json as Snapshot);
  assert.deepEqual(placed.map(({ on, note }) => [on?.slug ?? null, on?.level ?? null, note.tags[0]]), [
    ["buy_what_i_need", "story", "doubt"],
    ["checkout", "feature", "open-question"],
    ["paid_once", "decision", "missing-test"],
    ["keep_my_account", "story", "open-question"],
    [null, null, "shop-wide"],
  ]);
  const order = (json.intents as Json[]).map((one) => one.slug);
  const at = (slug: string | null) => (slug === null ? order.length : order.indexOf(slug));
  assert.deepEqual(placed.map(({ on }) => at(on?.slug ?? null)), placed.map(({ on }) => at(on?.slug ?? null)).sort((x, y) => x - y), "the snapshot's order");
  assert.equal(new Set(placed.map(({ key }) => key)).size, placed.length, "every key is unique");
  assert.match(placed[0]!.key, /^note:[0-9a-f]{16}@buy_what_i_need$/);
  assert.match(placed[4]!.key, /^note:[0-9a-f]{16}$/);
});

test("a note says where it is written and its own domains, each only when it has one", async (t) => {
  const { text, json } = await snapshotOut(t, "", {}, STORIES_NOTED);
  const notesOn = (slug: string) => (json.intents as Json[]).find((one) => one.slug === slug).notes;
  assert.deepEqual(notesOn("buy_what_i_need"), [{ tags: ["doubt"], categories: ["payments"], entities: [], written: "pal", domains: ["money"],
    words: "Guest checkout is not in this story yet. The business has not said whether a guest may pay." }]);
  // A story filed in a domain, its note writing no category: the note has no domains (a note inherits nothing).
  assert.deepEqual(notesOn("keep_my_account"), [{ tags: ["open-question"], categories: [], entities: [], written: "pal", words: "Who may close an account is not decided." }]);
  // A code note: no `written`; its domains in the glossary's order (shop, money, people), not the order it writes.
  assert.deepEqual(notesOn("paid_once"), [{ tags: ["missing-test"], categories: ["accounts", "payments"], entities: [], domains: ["money", "people"], words: "no test pays twice for one account" }]);
  assert.deepEqual(json.notes, [{ tags: ["shop-wide"], categories: [], entities: ["Cart"], written: "pal", words: "The shop keeps no stock count." }]);
  const noteTexts = [...(json.notes as Json[]), ...(json.intents as Json[]).flatMap((one) => one.notes)].map((note) => JSON.stringify(note));
  assert.ok(noteTexts.every((one) => !one.includes("\"domains\":[]")), "no empty domains inside a note");
  assert.ok(!text.includes("pal/_map.pal") && !text.includes("orders.py"), "no path without places = true");
});

test("the notes setting chooses PAL-file notes as any; places = true sends a PAL-file note's place", async (t) => {
  const none = await snapshotOut(t, "notes = \"none\"", {}, STORIES_NOTED);
  assert.deepEqual(notesOf(none.json as Snapshot), []);
  const alarmed = { ...STORIES_NOTED, "pal/_map.pal": STORIES_NOTED["pal/_map.pal"]!.replace("Who may close", "{categories: security} Who may close") };
  const alarm = await snapshotOut(t, "notes = \"alarm\"", {}, alarmed);
  assert.deepEqual(notesOf(alarm.json as Snapshot).map(({ on, note }) => [on?.slug, note.written, note.categories]), [["keep_my_account", "pal", ["security"]]]);
  const placed = await snapshotOut(t, "places = true", {}, STORIES_NOTED);
  assert.deepEqual(notesOf(placed.json as Snapshot).map(({ note }) => note.place), ["pal/_map.pal:3", "pal/backend/_map.pal:4", "backend/app/shop/orders.py:12", "pal/_map.pal:8", "pal/backend/shop/orders.pal:1"]);
});

test("items: a snapshot with notes of every kind round-trips; a note added to a story puts one item, the story's", async (t) => {
  const before = (await snapshotOut(t, "", {}, STORYBOARD)).json as Snapshot;
  const after = (await snapshotOut(t, "", {}, { ...STORYBOARD, "pal/_map.pal": STORIES_NOTED["pal/_map.pal"]!.replace(/\n {3}# pal-note: \[open-question\][^\n]*/, "") })).json as Snapshot;
  const full = (await snapshotOut(t, "", {}, STORIES_NOTED)).json as Snapshot;
  const back = assemble(itemsOf(full), full.meta);
  assert.equal(canonicalJson(back), canonicalJson(full));
  const delta = deltaOf({ digest: before.digest, items: itemDigests(itemsOf(before)) }, after);
  assert.deepEqual(delta.upserts.map((one) => one.key), ["intent:buy_what_i_need"]);
  assert.deepEqual(delta.deletes, []);
  const applied = applyDelta(itemsOf(before), delta);
  assert.ok("snapshot" in applied && applied.snapshot.digest === after.digest);
});

test("upgrade: after a sync whose note keys hashed the place, the first push sends the new keys as a delta, then nothing", async (t) => {
  // A loose note whose category a domain lists, with places = true: its key loses the place and the note gains `domains`.
  const files = { "pal/_categories.pal": "[ledger_rules] Ledger rules\n   How entries are kept.\n", "pal/_domains.pal": "[books] Books\n   The ledger.\n   - ledger_rules\n",
    "ledger/main.py": LEDGER_CODE.replace("[entry_amounts]", "[entry_amounts] {categories: ledger_rules}") };
  const project = await hubProject(t, { extra: "places = true", files });
  assert.equal((await hubPush(project.options)).exitCode, 0);
  // What a build before these keys synced: the note without `domains`, keyed over the whole note, place included.
  const now = JSON.parse(readFileSync(join(project.root, ".pal/hub/synced.json"), "utf8")) as Json;
  const snapshot = project.hub().last as Snapshot;
  const { domains: _domains, ...oldNote } = snapshot.notes[0]!;
  const { digest: _d, meta: _m, ...rest } = { ...snapshot, notes: [oldNote] };
  const old = { ...rest, digest: snapshotDigest(rest), meta: snapshot.meta } as Snapshot;
  const oldKey = `note:${sha16(oldNote)}`;
  const newKey = noteKey(snapshot.notes[0]!, null);
  assert.notEqual(oldKey, newKey);
  const oldItems = itemsOf(old).map((one) => (one.key === newKey ? { ...one, key: oldKey } : one.key === "order" ? { ...one, value: { ...(one.value as Json), notes: [oldKey] } } : one))
    .map((one) => ({ key: one.key, digest: sha16(one.value) }));
  const items = Object.fromEntries(oldItems.map((one) => [one.key, one.digest]));
  writeFileSync(join(project.root, ".pal/hub/synced.json"), JSON.stringify({ ...now, digest: old.digest, items }));
  writeFileSync(join(project.hubDir, "hub.json"), JSON.stringify({ ...project.hub(), digest: old.digest, items }));
  const first = await hubPush(project.options);
  assert.match(first.text, /^Pushed version 2: .*\(delta\)\./);
  const hub = project.hub();
  assert.equal(hub.digest, snapshot.digest);
  assert.ok(newKey in hub.items && !(oldKey in hub.items), JSON.stringify(Object.keys(hub.items)));
  assert.equal(JSON.parse(readFileSync(join(project.root, ".pal/hub/synced.json"), "utf8")).digest, snapshot.digest);
  assert.match((await hubPush(project.options)).text, /^Nothing changed since version 2\./);
});

test("the dry run counts notes by the level of their intent, only when a note is sent; what is sent says notes", async (t) => {
  const noted = await hubProject(t, { base: STORIES_NOTED });
  const dry = await hubPush({ ...noted.options, dryRun: true });
  assert.match(dry.text, /\n {2}5 notes: 2 on a story, 1 on a feature, 1 on a decision, 1 on no intent\n/);
  assert.deepEqual((dry.fields as Json).dryRun.counts.notes, { story: 2, feature: 1, decision: 1, none: 1 });
  const plain = await hubProject(t, { base: STORYBOARD });
  const without = await hubPush({ ...plain.options, dryRun: true });
  assert.doesNotMatch(without.text, /\bnotes?:/);
  assert.equal((without.fields as Json).dryRun.counts.notes, undefined);
  const { sendsWords } = await import("../../src/hub/session.js");
  assert.match(sendsWords({ notes: "all", places: false })[0]!, /; the words of notes \(notes = "all"\);/);
  assert.match(sendsWords({ notes: "alarm", places: false })[0]!, /; the words of notes filed security or vulnerability \(notes = "alarm"\);/);
  assert.match(sendsWords({ notes: "none", places: false })[0]!, /; no words of notes \(notes = "none"\);/);
});

// ---- No story yet: the dry run and the push say so and point to the storyboard ---------------------------------------

const NO_STORY_LINE = "  no story is written yet (a story is an intent in pal/_map.pal that others serve)";
const PUSH_LINE = "No story is written yet. How: pal-cli docs workflow/storyboard";

test("intents and no story: the dry run says so and names the storyboard, before the first push only until a sync; the push says so too", async (t) => {
  const project = await hubProject(t);
  const dry = await hubPush({ ...project.options, dryRun: true });
  const lines = dry.text.split("\n");
  assert.equal(lines[lines.indexOf("THIS SNAPSHOT") + 2], NO_STORY_LINE, "under the intents line");
  assert.match(dry.text, /\nNext step\n {2}How \(name this project's stories before the first push\): pal-cli docs workflow\/storyboard\n {2}Run \(sends it\): pal-cli hub push\n$/);
  assert.equal((dry.fields as Json).dryRun.counts.levels.story, 0);
  assert.deepEqual(Object.keys((dry.fields as Json).dryRun).sort(), ["bytes", "changes", "counts", "digest", "ms", "pending"], "the JSON gains only what the push would send");
  const pushed = await hubPush(project.options);
  assert.equal(pushed.exitCode, 0, "it never refuses");
  assert.equal(pushed.text, `Pushed version 1: 2 intents (whole).\n${PUSH_LINE}\n`);
  assert.deepEqual(Object.keys((pushed.fields as Json).push).sort(), ["counts", "digest", "sent", "unchanged", "url", "version"]);
  assert.equal((await hubPush(project.options)).text, `Nothing changed since version 1.\n${PUSH_LINE}\n`, "every push with intents and no story");
  const again = await hubPush({ ...project.options, dryRun: true });
  assert.match(again.text, /\nSINCE THE LAST SYNC \(version 1\)\n {2}nothing to send\n/);
  assert.match(again.text, /\nNext step\n {2}How \(name this project's stories\): pal-cli docs workflow\/storyboard\n {2}Run \(sends it\): pal-cli hub push\n$/);
  const out = await hubPush({ ...project.options, out: "snap.json" });
  assert.doesNotMatch(out.text, /story/, "--out is not touched");
});

test("a project with a story, or with no intent, prints none of it", async (t) => {
  const stories = await hubProject(t, { base: STORYBOARD });
  const empty = await hubProject(t, { base: { "pal.toml": toml(BACKEND), "pal/_map.pal": "", "pal/backend/_map.pal": "", "backend/app/main.py": "def main():\n    return 1\n", ".gitignore": ".pal/\n" } });
  for (const project of [stories, empty]) {
    const dry = await hubPush({ ...project.options, dryRun: true });
    const pushed = await hubPush(project.options);
    assert.equal(pushed.exitCode, 0, pushed.stderr.join("\n"));
    for (const text of [dry.text, pushed.text, (await hubPush(project.options)).text, (await hubPush({ ...project.options, dryRun: true })).text])
      assert.doesNotMatch(text, /no story|No story|workflow\/storyboard/);
  }
});

test("the too-large sentence counts intents", () => {
  const big = sample(2);
  const heavy = { ...big, notes: [{ ...big.notes[0]!, words: "x".repeat(6 * 1024 * 1024) }] } as Snapshot;
  assert.match(tooLarge(heavy) ?? "", /over the 5 MB a hub takes: 2 intents, 1 notes, 1 entries, 1 bridges\./);
  assert.equal(tooLarge(big), null);
});

// ---- status and push against the stub -------------------------------------------------------------------------------

test("a new intent that serves another: the dry run counts every item the push sends, the other intents its link changes too", async (t) => {
  const project = await hubProject(t, { base: STORYBOARD });
  assert.equal((await hubPush(project.options)).exitCode, 0);
  writeFileSync(join(project.root, "pal/backend/shop/_map.pal"), `${STORYBOARD["pal/backend/shop/_map.pal"]}\n!! [cart_saved]\n   The cart is still there the next day.\n   ^^ [cart_kept]\n`);
  const dry = await hubPush({ ...project.options, dryRun: true });
  const pending = (dry.fields as Json).dryRun.pending;
  assert.deepEqual(pending.intents.added, ["cart_saved"]);
  assert.ok(pending.intents.changed.includes("cart_kept"), JSON.stringify(pending));
  assert.ok(pending.items > 2, "more than the one intent added");
  const said = /\n {2}the push sends (\d+ items: [^\n]*)\n/.exec(dry.text)?.[1];
  assert.ok(said, dry.text);
  const pushed = await hubPush(project.options);
  assert.equal(pushed.text.split("\n")[0], `Pushed version 2: 10 intents; sent ${said} (delta).`);
  assert.equal(project.hub().lastSent, pending.items);
});

test("push sends the whole first, then a delta, then nothing; status tells what was synced", async (t) => {
  const project = await hubProject(t);
  const first = await hubPush(project.options);
  assert.equal(first.exitCode, 0, first.stderr.join("\n"));
  assert.match(first.text, /^Pushed version 1: 2 intents \(whole\)\./);
  assert.match((await hubPush(project.options)).text, /^Nothing changed since version 1\./);
  writeFileSync(join(project.root, "pal/ledger/_map.pal"), LEDGER_PAL.replace("every entry it holds", "every entry it keeps"));
  const dry = await hubPush({ ...project.options, dryRun: true });
  // The dry run counts the items the push sends, by the same delta: here the intent and the project summary.
  assert.match(dry.text, /\nSINCE THE LAST SYNC \(version 1\)\n {2}the push sends 1 item: 1 intent changed\n {2}changed: entries_listed \(reworded\)\n/);
  assert.match(dry.text, /Nothing was sent\./);
  const second = await hubPush(project.options);
  assert.match(second.text, /^Pushed version 2: 2 intents; sent 1 item: 1 intent changed \(delta\)\./);
  assert.equal(project.hub().lastSent, (dry.fields as Json).dryRun.pending.items, "the dry run counts what the push sent");
  assert.equal(project.hub().version, 2);
  assert.equal(project.hub().last.intents.find((one: Json) => one.slug === "entries_listed").words, "the ledger lists every entry it keeps");
  const status = await hubStatus({ ...project.options, check: true });
  assert.match(status.text, /LAST SYNC\n {2}version 2, 2 intents, at (\d{4}-\d\d-\d\d )?\d\d:\d\d:\d\d\n/);
  assert.match(status.text, /THE HUB SAYS\n {2}project acme/);
  assert.match(status.text, /the same as the last sync/);
  assert.deepEqual(project.calls(), ["check", "sync", "check", "sync", "check", "sync", "check"]);
  const json = cli(project.root, project.env, "hub", "status", "--json");
  assert.equal((JSON.parse(json.stdout) as Json).command, "hub status");
});

test("a refused token stops push with the hub's fix and leaves the last sync as it was", async (t) => {
  const project = await hubProject(t);
  assert.equal((await hubPush(project.options)).exitCode, 0);
  const state = project.hub();
  writeFileSync(join(project.hubDir, "hub.json"), JSON.stringify({ ...state, refuse: "unauthorized" }));
  const refused = await hubPush(project.options);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr.join("\n"), /the hub refused the token/);
  assert.match(refused.stderr.join("\n"), /Put the project's current token/);
  assert.equal(JSON.parse(readFileSync(join(project.root, ".pal/hub/synced.json"), "utf8")).version, 1);
});

test("push holds no lock after it ends, and a dry run writes nothing under .pal/hub", async (t) => {
  const project = await hubProject(t);
  await hubPush({ ...project.options, dryRun: true });
  assert.ok(!existsSync(join(project.root, ".pal/hub/synced.json")));
  await hubPush(project.options);
  assert.ok(!readdirSync(join(project.root, ".pal/hub")).some((name) => name.endsWith(".lock")));
});

// ---- Core has no network code and contacts nothing by itself --------------------------------------------------------

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
  });
}

test("core's sources and the SDK's import no network module and call no network API", () => {
  const banned = [/from "(?:node:)?(?:http|https|http2|net|tls|dgram)"/, /\bundici\b/, /from "ws"/, /\bfetch\(/, /new WebSocket\b/, /\bEventSource\b/, /import\("(?:node:)?(?:http|https|net|tls)"\)/];
  const files = [...sourceFiles(SRC), ...(existsSync(SDK_SRC) ? sourceFiles(SDK_SRC) : [])];
  assert.ok(files.length > 50);
  const found = files.flatMap((file) => {
    // Comments may name an API (a doc on what a script's `fetch(...)` is); only code counts.
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    return banned.filter((pattern) => pattern.test(text)).map((pattern) => `${file}: ${pattern}`);
  });
  assert.deepEqual(found, []);
});

/** A module loaded before the CLI that records any network use to a file and refuses it. */
const NO_NETWORK = `
import { appendFileSync } from "node:fs";
import http from "node:http"; import https from "node:https"; import net from "node:net"; import tls from "node:tls";
const log = process.env.PAL_TEST_NETWORK_LOG;
const refuse = (what) => (...args) => { appendFileSync(log, what + "\\n"); throw new Error("network refused in this test: " + what); };
globalThis.fetch = refuse("fetch");
http.request = refuse("http.request"); http.get = refuse("http.get"); https.request = refuse("https.request"); https.get = refuse("https.get");
net.connect = refuse("net.connect"); net.createConnection = refuse("net.createConnection"); tls.connect = refuse("tls.connect");
globalThis.WebSocket = class { constructor() { refuse("WebSocket")(); } };
`;

test("no command but the hub's contacts anything, and hub connect --once reaches only the hub plugin", async (t) => {
  const project = await hubProject(t);
  const dir = temp(t, "pal-no-network-");
  const preload = join(dir, "no-network.mjs");
  writeFileSync(preload, NO_NETWORK);
  const log = join(dir, "network.log");
  writeFileSync(log, "");
  const env = { ...project.env, NODE_OPTIONS: `--import ${preload}`, PAL_TEST_NETWORK_LOG: log };
  for (const args of [["status"], ["verify"], ["decisions"], ["context", "ledger/main.py"], ["glossary"], ["fmt", "--check"], ["survey"], ["hub", "status"], ["hub", "push", "--dry-run"]]) {
    const ran = cli(project.root, env, ...args);
    assert.ok(ran.code !== null && ran.code < 2, `${args.join(" ")}: ${ran.stderr}`);
  }
  assert.deepEqual(project.calls(), []);
  const once = cli(project.root, env, "hub", "connect", "--once");
  assert.equal(once.code, 0, once.stderr);
  assert.equal(readFileSync(log, "utf8"), "");
  assert.ok(project.calls().length > 0);
  assert.ok(project.calls().every((call) => ["check", "sync", "open", "send"].includes(call)));
});

test("what is sent names the person's name on task answers, never an e-mail address", async () => {
  const { sendsWords } = await import("../../src/hub/session.js");
  const [sends] = sendsWords({ notes: "none", places: false });
  assert.match(sends ?? "", /each answer you give to a hub task, with its words and the name in git's user\.name \(never an e-mail address\)/);
});
