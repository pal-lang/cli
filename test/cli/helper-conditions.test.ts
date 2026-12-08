import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadMapping } from "../../src/cli/load.js";
import { helperFacts, mappingFacts } from "../../src/workflows/code-facts.js";
import { helperLines } from "../../src/workflows/portable-evidence.js";
import { changedHelper } from "../../src/workflows/portable-review.js";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// Several intents marked in one function their caller's intent reaches (a helper): the record keeps the helper's
// conditions one entry each (the shape's hash and the text's), so a condition only added or only taken out beside
// theirs is told from one changed in place, and of several of one shape the one that came is quoted. Added or taken out elsewhere: not the human's for the intents marked in it (a new check under a marker of
// its own is that marker's new intent); changed in place: the human's, the condition that came quoted. The caller
// keeps "any difference counts".

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const mark = (slug: string, words: string, line: string) => `  // pal-intent: ${slug} ${words}\n  ${line}\n  // /pal-intent: ${slug}\n`;
const NEEDS = mark("login_needs_params", "a login without app id, redirect or challenge is refused", 'if (!appId || !redirect || !challenge) throw new Refused("missing");');
const UNKNOWN = mark("unknown_app_refused", "a login for an app that is not registered is refused", 'if (!(appId in APPS)) throw new Refused("unknown app");');
const REDIRECT = mark("redirect_on_allow_list", "the redirect must be one the app registered", 'if (!APPS[appId].redirects.includes(redirect)) throw new Refused("redirect");');
const PROMPT = mark("prompt_documented_only", "a login whose prompt is not a documented value is refused", 'if (prompt && !["login", "consent"].includes(prompt)) throw new Refused("prompt");');
const login = (body: string) => 'export class Refused extends Error {}\nconst APPS = { a1: { redirects: ["https://a1.example/cb"] } };\n\n' +
  `export function validateLogin(appId, redirect, challenge, prompt) {\n${body}  return APPS[appId];\n}\n\n` +
  "export function startLogin(appId, redirect, challenge) {\n" +
  mark("login_starts_journey", "a login starts a journey only after its request is checked", "const app = validateLogin(appId, redirect, challenge);") +
  "  return { app, journey: true };\n}\n";
const SIBLINGS = ["login_needs_params", "unknown_app_refused", "redirect_on_allow_list"];

/** Captured from the markers and agreed with the human: no open item. */
function agreed(t: Parameters<typeof repository>[0], body = NEEDS + UNKNOWN + REDIRECT): string {
  const root = repository(t, { "pal.toml": toml, "pal/web/": "", "src/login.js": login(body) });
  capture(root);
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  run(root, "status");
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  return root;
}
function capture(root: string): void {
  const preview = run(root, "capture", "src/login.js").stdout;
  const token = /--snapshot ([0-9a-f]+)/.exec(preview)?.[1];
  assert.ok(token, preview);
  assert.equal(run(root, "capture", "src/login.js", "--apply", "--snapshot", token!).code, 0);
}
const recordText = (root: string) => readFileSync(join(root, "pal/web/.pal-record"), "utf8");
/** review's "Needs human decision" section, and its "Closes on verify" section. */
function sections(root: string): { human: string; agent: string; all: string } {
  const all = run(root, "review", ".").stdout;
  const at = (title: string) => all.indexOf(`\n${title}\n`);
  const [human, agent] = [at("Needs human decision"), at("Closes on verify")];
  const cut = (from: number) => from < 0 ? "" : all.slice(from, [human, agent, at("Next step")].filter((one) => one > from).sort((a, b) => a - b)[0]);
  return { human: cut(human), agent: cut(agent), all };
}

test("a fourth check under a marker of its own: no item for the human on the three beside it; the caller keeps its own, quoting the new check; the new intent is the human's", (t) => {
  const root = agreed(t);
  assert.match(recordText(root), /^fn \.\/login\.js validateLogin [0-9a-f]{16} conds=\[[0-9a-f]{8}\.[0-9a-f]{4},[0-9a-f]{8}\.[0-9a-f]{4},[0-9a-f]{8}\.[0-9a-f]{4}\]$/m, "three condition entries, one per check");
  write(root, { "src/login.js": login(NEEDS + PROMPT + UNKNOWN + REDIRECT) });
  capture(root);
  const { human, agent, all } = sections(root);
  for (const slug of SIBLINGS) {
    assert.doesNotMatch(human, new RegExp(`\\[${slug}\\]`), all);
    assert.match(agent, new RegExp(`\\[${slug}\\]`), all);
  }
  assert.doesNotMatch(all, /condition changed since its last review/);
  assert.match(human, /Intent \[prompt_documented_only\][^\n]*not agreed yet/);
  assert.match(human, /Dependency impact · \[login_starts_journey\] validateLogin · its conditions changed since its last review, now `prompt && !\["login", "consent"\]\.includes\(prompt\)`: what \[login_starts_journey\] allows may have changed \(the human's to judge\)/);
  assert.match(all, /Open items: 2 for the human, on intents \[prompt_documented_only\] \(new intent\) and \[login_starts_journey\]/);
});

test("a check beside the others changed in place: the human's for each intent marked in the function and for the caller, each quoting the changed check", (t) => {
  const root = agreed(t);
  write(root, { "src/login.js": login(NEEDS + UNKNOWN.replace("!(appId in APPS)", "!(appId in APPS) || APPS[appId].paused") + REDIRECT) });
  const { human, all } = sections(root);
  const now = "`!(appId in APPS) || APPS[appId].paused`";
  for (const slug of SIBLINGS) assert.match(human, new RegExp(`Intent \\[${slug}\\][\\s\\S]*?condition changed since its last review, now ${now.replace(/[()|[\].]/g, "\\$&")} \\(the human's to judge\\)`), all);
  // Never the function's first condition, which did not change.
  assert.doesNotMatch(all, /now `!appId \|\| !redirect \|\| !challenge`/);
  assert.match(human, /Dependency impact · \[login_starts_journey\] validateLogin · its conditions changed since its last review, now `!\(appId in APPS\) \|\| APPS\[appId\]\.paused`/);
  assert.match(all, /Open items: 4 for the human/);
});

test("a check with no marker taken out of the function: not the human's for the intents marked in it; the caller's item says one was taken out", (t) => {
  const extra = '  if (prompt === "none") throw new Refused("silent");\n';
  const root = agreed(t, NEEDS + extra + UNKNOWN + REDIRECT);
  write(root, { "src/login.js": login(NEEDS + UNKNOWN + REDIRECT) });
  const { human, agent, all } = sections(root);
  for (const slug of SIBLINGS) assert.doesNotMatch(human, new RegExp(`Intent \\[${slug}\\]`), all);
  assert.match(agent, /\[unknown_app_refused\]/, all);
  assert.match(human, /Dependency impact · \[login_starts_journey\] validateLogin · its conditions changed since its last review: one taken out: what \[login_starts_journey\] allows may have changed \(the human's to judge\)/, all);
});

test("a helper line written with one fingerprint of its conditions is read quietly while its code is as recorded, and written as the list on the next write", async (t) => {
  const root = agreed(t);
  const loaded = await loadMapping({ root, cwd: root });
  assert.ok("mapping" in loaded);
  const file = [...loaded.mapping.catalog.keys()].find((path) => path.endsWith("login.js"))!;
  const id = loaded.mapping.catalog.get(file)!.scan.symbols.find((symbol) => symbol.id.endsWith("validateLogin"))!.id;
  const { print } = helperFacts(helperLines(loaded.mapping, file, id), new Set(), file, mappingFacts(loaded.mapping));
  // The line as a record from before the list wrote it.
  writeFileSync(join(root, "pal/web/.pal-record"), recordText(root).replace(/^(fn \.\/login\.js validateLogin [0-9a-f]{16}) conds=\S+$/m, `$1 conds=${print}`));
  assert.match(recordText(root), /^fn \.\/login\.js validateLogin [0-9a-f]{16} conds=#[0-9a-f]{8}$/m);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  assert.doesNotMatch(run(root, "review", ".").stdout, /Needs human decision|condition/);
  // A write elsewhere: the helper's line takes the list, nothing opened.
  write(root, { "src/login.js": readFileSync(join(root, "src/login.js"), "utf8").replace("return { app, journey: true };", "return { app, journey: true, at: 0 };") });
  assert.match(run(root, "verify", ".").stdout, /Closed/);
  assert.match(recordText(root), /^fn \.\/login\.js validateLogin [0-9a-f]{16} conds=\[[0-9a-f]{8}\.[0-9a-f]{4},[0-9a-f]{8}\.[0-9a-f]{4},[0-9a-f]{8}\.[0-9a-f]{4}\]$/m);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
});

test("a helper line with one fingerprint whose conditions changed since: the human's, nothing quoted that the record cannot tell", (t) => {
  const root = agreed(t);
  writeFileSync(join(root, "pal/web/.pal-record"), recordText(root).replace(/^(fn \.\/login\.js validateLogin [0-9a-f]{16}) conds=\S+$/m, "$1 conds=#00000000"));
  write(root, { "src/login.js": login(NEEDS + PROMPT + UNKNOWN + REDIRECT) });
  capture(root);
  const { human, all } = sections(root);
  // Which condition came is not known: the intents marked in it say only that one changed.
  for (const slug of SIBLINGS) assert.match(human, new RegExp(`Intent \\[${slug}\\][\\s\\S]*?condition changed since its last review \\(the human's to judge\\)`), all);
  assert.doesNotMatch(all, /condition changed since its last review, now/);
});

// Unmarked checks of one shape written several times (`!appId` twice, `!redirect` once): the record keeps each with
// its text's hash, a repeated text once with its count.
const APP = '  if (!appId) throw new Refused("app");\n';
const REDIRECTED = '  if (!redirect) throw new Refused("redirect");\n';
const APP_AGAIN = '  if (!appId) throw new Refused("app again");\n';
const REPEATS = NEEDS + APP + REDIRECTED + APP_AGAIN + UNKNOWN + REDIRECT;
const callerItem = (human: string) => /Dependency impact · \[login_starts_journey\] validateLogin · its conditions changed since its last review([^\n]*?): what/.exec(human.replace(/\n\s+/g, " "))?.[1];

test("a record written by this build reads back equal, repeated entries (*N) too: no item, and a write keeps the line as it was", (t) => {
  const root = agreed(t, REPEATS);
  const line = /^fn \.\/login\.js validateLogin .*$/m.exec(recordText(root))?.[0];
  assert.match(line ?? "", /conds=\[[^\]]*[0-9a-f]{8}\.[0-9a-f]{4}\*2[^\]]*\]/, "the check written twice is one entry with its count");
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  assert.doesNotMatch(run(root, "review", ".").stdout, /Needs human decision|condition/);
  // A write elsewhere reads the line back and writes it again: the same bytes.
  write(root, { "src/login.js": readFileSync(join(root, "src/login.js"), "utf8").replace("return { app, journey: true };", "return { app, journey: true, at: 0 };") });
  assert.match(run(root, "verify", ".").stdout, /Closed/);
  assert.equal(/^fn \.\/login\.js validateLogin .*$/m.exec(recordText(root))?.[0], line);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
});

test("checks of a repeated shape: one more of a new shape and one more of a shape already there are counted by their repeats, and only those two are quoted", (t) => {
  const root = agreed(t, REPEATS);
  const NEW_SHAPE = '  if (prompt && !["login", "consent"].includes(prompt)) throw new Refused("prompt");\n';
  const SAME_SHAPE = '  if (!challenge) throw new Refused("challenge");\n';
  write(root, { "src/login.js": login(NEEDS + APP + NEW_SHAPE + REDIRECTED + SAME_SHAPE + APP_AGAIN + UNKNOWN + REDIRECT) });
  const { human, agent, all } = sections(root);
  // Exactly the two that came, in the code's order: not `!appId` or `!redirect`, of the same shape as `!challenge`.
  assert.equal(callerItem(human), ', now `prompt && !["login", "consent"].includes(prompt)`, `!challenge`', all);
  for (const slug of SIBLINGS) assert.match(agent, new RegExp(`\\[${slug}\\]`), all);
  assert.doesNotMatch(all, /taken out|the record does not say/);
});

test("a check written once more, its text the same as one recorded: the quote is that text, which a copy of it now is", (t) => {
  const root = agreed(t, REPEATS);
  write(root, { "src/login.js": login(NEEDS + APP + REDIRECTED + APP_AGAIN + '  if (!appId) throw new Refused("app, third");\n' + UNKNOWN + REDIRECT) });
  const { human, all } = sections(root);
  // Three `!appId` now where two were recorded: one came. Its copies are the same text, so which one is not needed.
  assert.equal(callerItem(human), ", now `!appId`", all);
});

test("a list of shapes alone (before the texts were kept): read quietly while the code is as recorded and rewritten on the next write; one more of a repeated shape says the record cannot tell which", (t) => {
  const root = agreed(t, REPEATS);
  const shapesOnly = (text: string) => text.replace(/^(fn \.\/login\.js validateLogin [0-9a-f]{16} conds=)\[([^\]]*)\]/m,
    (_all, head: string, list: string) => `${head}[${list.replace(/\.[0-9a-f]{4}/g, "")}]`);
  const written = recordText(root);
  writeFileSync(join(root, "pal/web/.pal-record"), shapesOnly(written));
  assert.doesNotMatch(recordText(root), /validateLogin [^\n]*\.[0-9a-f]{4}/);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  // That status rewrote it as this build writes it.
  assert.equal(recordText(root), written);
  writeFileSync(join(root, "pal/web/.pal-record"), shapesOnly(written));
  write(root, { "src/login.js": login(NEEDS + APP + REDIRECTED + '  if (!challenge) throw new Refused("challenge");\n' + APP_AGAIN + UNKNOWN + REDIRECT) });
  const { human, all } = sections(root);
  assert.equal(callerItem(human), ", now `!appId`, `!redirect`, ... (which one of these came, the record does not say)", all);
});

test("today's facts not in the list form (as a cache from an earlier build held them) are never read as a list of none: no condition counted as taken out", () => {
  const key = JSON.stringify(["impact", "/p/src/login.js", "validateLogin", "login_starts_journey"]);
  const entry = (conds: unknown) => { const wording = JSON.stringify({ code: "#0123456789abcdef", conds }); return { key, wording, digest: wording }; };
  const changed = changedHelper({ key, before: entry(["2804bcfa.26f1", "2804bcfa.29cc", "9df68fd6.3237"]), after: entry("#12345678") });
  assert.ok(changed?.whole, JSON.stringify(changed));
  assert.equal(changed.gone, undefined);
});
