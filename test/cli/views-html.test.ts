import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { runInNewContext } from "node:vm";
import { PAGE_CAP, unpack } from "../../src/views/html.js";
import { validate, type View } from "../../src/views/model.js";
import { git, repository } from "../repository.js";
import { viewsFixture, WITNESS } from "../views-fixture.js";
import { run } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// Plan 056 (survey views), 004: `survey --view <name> --format html [--out <file>]`, one self-contained page holding the
// view and every level below it.

/** A fixture with its intents agreed and recorded, and the baselines status records. */
function recorded(t: TestContext, files: Record<string, string>): string {
  const root = repository(t, files);
  git(root, "init", "-q");
  assert.equal(run(root, "approve", ".").code, 0);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  return root;
}

function page(root: string, ...args: string[]): string {
  const result = run(root, "survey", "--view", ...args, "--format", "html");
  assert.equal(result.code, 0, `${args.join(" ")}\n${result.stderr}`);
  return result.raw;
}

/** The page's embedded data: its JSON, the levels read back, and the page less its data. */
function data(html: string): { json: Json; levels: View[]; rest: string } {
  const open = '<script id="pal-view-data" type="application/json">';
  const start = html.indexOf(open);
  const end = html.indexOf("</script>", start);
  assert.ok(start > 0 && end > start, "the data element");
  const json = JSON.parse(html.slice(start + open.length, end));
  return { json, levels: unpack(json.table, json.levels) as View[], rest: html.slice(0, start) + html.slice(end) };
}

/** Every file of a folder, by path, with its bytes: to show that nothing changed. */
function files(root: string): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === ".git" || (name === ".pal" && dir === root)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path); else out.push(`${relative(root, path)} ${readFileSync(path, "utf8").length}`);
    }
  };
  walk(root);
  return out.join("\n");
}

test("the page is one self-contained document: no external script, style, font, image or request; the same bytes twice", (t) => {
  const root = recorded(t, viewsFixture());
  for (const args of [["codebase"], ["codebase", "app", "--part", "shared"], ["intents"], ["intents", "!orders_need_value"], ["intents", "app/orders"]]) {
    const html = page(root, ...args);
    assert.equal(page(root, ...args), html, `${args.join(" ")}: built twice, the same bytes`);
    assert.match(html, /^<!doctype html>\n<html lang="en">/);
    assert.ok(Buffer.byteLength(html) < PAGE_CAP);
    const { json, levels, rest } = data(html);
    // Outside the model's own text: no address of any kind, no import, no request (a url() names only a marker of the page's own).
    assert.doesNotMatch(rest, /https?:|\/\/[\w.-]+\.[a-z]{2,}|@import|url\((?!#)/i, args.join(" "));
    // The markup's own attributes point inside the page only; the script's one scheme is the editor link to a place.
    const markup = rest.replace(/<script\b[^>]*>[\s\S]*?<\/script>|<style>[\s\S]*?<\/style>/g, "");
    for (const [, attribute, value] of markup.matchAll(/\s(src|href|action|srcset|poster|data)\s*=\s*"([^"]*)"/g)) {
      assert.ok(attribute === "href" && value!.startsWith("#"), `${attribute}="${value}"`);
    }
    assert.deepEqual([...new Set([...rest.matchAll(/[a-z][\w+.-]*:\/\//gi)].map((match) => match[0]))], ["vscode://"]);
    assert.doesNotMatch(rest, /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\s*\(|\bimport\s*\(/, "the script asks for nothing");
    assert.match(rest, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">/);
    assert.equal(json.schema, "pal-view/1");
    assert.equal(json.root, realpathSync(root), "the root, for the editor links");
    // Every level validates as pal-view/1; the first is the model --json prints.
    for (const level of levels) assert.deepEqual(validate(level), [], `${level.command}`);
    const model = (run(root, "survey", "--view", ...args, "--json").json as { view: View }).view;
    assert.deepEqual(levels[0], JSON.parse(JSON.stringify(model)), `${args.join(" ")}: the page's first level is the model`);
    assert.doesNotMatch(html.slice(html.indexOf('type="application/json">')), /<\/script>[\s\S]*<\/script>[\s\S]*<\/script>/, "the data cannot end its element early");
  }
});

test("the codebase page holds every level, the intents page every intent's own level with its what-if", (t) => {
  const root = recorded(t, WITNESS);
  const codebase = data(page(root, "codebase")).levels;
  const levels = new Map(codebase.map((level) => [level.command, level]));
  assert.deepEqual([...new Set(codebase.map((level) => level.level))], ["workspace", "part", "folder", "file"]);
  // Every part, folder group and file the levels show opens a level the page holds.
  for (const level of codebase) {
    for (const node of level.nodes.filter((one) => one.kind === "part" && one.label !== "none")) assert.ok(levels.has(node.open), node.open);
    for (const node of level.nodes.filter((one) => one.kind === "file")) assert.ok(levels.has(node.open), node.open);
    for (const group of level.groups.filter((one) => one.kind === "folder" && one.open)) assert.ok(levels.has(group.open!), group.open);
  }
  // Every code file has its level, a file in no part in its source's own folder too (plan 004 left app/__init__.py out).
  const surveyed = (run(root, "survey", "--json").json as Json).sources[0].files.map((file: Json) => file.file).sort();
  assert.deepEqual(codebase.filter((level) => level.level === "file").map((level) => level.target).sort(), surveyed);
  // A file's level holds its definitions; a definition's own picture is left to its command, as the page says.
  const witness = levels.get("pal-cli survey --view codebase app/services/user/witness.py")!;
  assert.deepEqual(witness.nodes.filter((node) => node.kind === "symbol").map((node) => node.label), ["add_witness"]);
  assert.match(data(page(root, "codebase")).json.notes.join("\n"), /A definition's own picture .* is not in this page; its details give the command that prints it\. For one: pal-cli survey --view codebase app\/services\/user\/statement\.py::file_statement$/);
  const intents = data(page(root, "intents")).levels;
  assert.equal(intents[0]!.level, "forest");
  assert.deepEqual(intents.slice(1).map((level) => level.target).sort(), ["!blood_relative_witness", "!community_trust", "!statement_needs_witness", "!witness_legitimacy"]);
  for (const node of intents[0]!.nodes.filter((one) => one.kind === "intent")) assert.ok(intents.some((level) => level.command === node.open), node.open);
  // The what-if of the intent with markers: a row per node, each with the rule it stands on, by owner.
  const one = intents.find((level) => level.target === "!blood_relative_witness")!;
  const owners = (owner: string) => one.whatIf!.filter((row) => row.owner === owner).map((row) => one.nodes.find((node) => node.id === row.node)!.label);
  assert.deepEqual(owners("for the human"), ["[blood_relative_witness]", "[statement_needs_witness]"]);
  assert.deepEqual(owners("to look at"), ["app/services/user/statement.py::file_statement"]);
  assert.ok(owners("for you").includes("app/services/user/witness.py::add_witness") && owners("for you").includes("test_first_cousin_refused"), owners("for you").join(", "));
  assert.ok(one.whatIf!.every((row) => row.rule.length > 20 && row.reason.length > 10));
  // The page script reads the same levels from the page, and colours a forest row from the what-if.
  const sandbox: Json = {};
  runInNewContext(readFileSync(new URL("../../../templates/view/view.js", import.meta.url), "utf8"), sandbox);
  const P = sandbox.PalView;
  const html = data(page(root, "intents"));
  const read = P.unpack(html.json);
  assert.equal(JSON.stringify(read), JSON.stringify(intents));
  const active = { command: one.command, rows: one.whatIf, marks: P.whatIfMarks(one.whatIf), centre: one.picture.centre };
  const forest = read[0];
  const server = forest.nodes.find((node: Json) => node.id === "intent:statement_needs_witness");
  assert.ok(!P.shownStates(server, forest, null).includes("needs review"));
  assert.ok(P.shownStates(server, forest, active).includes("needs review"));
  // Each level's picture lays out with no text past its box and no two boxes over each other.
  for (const level of read) {
    const layout = P.layoutPicture(level.picture, level, { colours: html.json.colours });
    for (const box of layout.boxes) for (const line of box.lines) assert.ok(line.reduce((sum: number, seg: Json) => sum + P.charMeasure(seg.text, seg.cls), 0) <= box.width - 16 + 0.01, `${level.command}: ${box.id}`);
    for (const [i, a] of layout.boxes.entries()) for (const b of layout.boxes.slice(i + 1)) assert.ok(!(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height), `${level.command}: ${a.id} / ${b.id}`);
  }
});

test("--out writes the bytes stdout would print and says so in one sentence; nothing else is written", (t) => {
  const root = recorded(t, viewsFixture());
  const out = mkdtempSync(join(tmpdir(), "pal-view-out-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const before = files(root);
  const stdout = page(root, "intents");
  const written = run(root, "survey", "--view", "intents", "--format", "html", "--out", join(out, "intents.html"));
  assert.equal(written.code, 0, written.stderr);
  assert.equal(readFileSync(join(out, "intents.html"), "utf8"), stdout);
  assert.equal(written.stdout, `Wrote ${join(out, "intents.html")}: the intents view of the whole workspace as one HTML page: 3 intents, 2 serves links, and each intent's own level with what a change to its words would reopen (3 of them).\n`);
  assert.doesNotMatch(written.stdout, /^\s*(Next|Then|Run|Wait|List|See|Open|How|More|For you|For the human)\b/m, "no instruction label: no command follows");
  const codebase = run(root, "survey", "--view", "codebase", "--format", "html", "--out", join(out, "codebase.html"));
  assert.match(codebase.stdout, /^Wrote \S+codebase\.html: the codebase view of the whole workspace as one HTML page, with every level below it: \d+ parts?, \d+ folders?, \d+ files? and their \d+ definitions?\.\n$/);
  // Text and Mermaid too: the bytes the terminal would get.
  const text = run(root, "survey", "--view", "codebase", "--out", join(out, "codebase.txt"));
  assert.equal(readFileSync(join(out, "codebase.txt"), "utf8"), run(root, "survey", "--view", "codebase").raw);
  assert.equal(text.stdout, `Wrote ${join(out, "codebase.txt")}: the codebase view of the whole workspace as text.\n`);
  assert.equal(files(root), before, "nothing in the project changed");
  // Within the project only where --out names it, relative to where the command runs.
  assert.equal(run(root, "survey", "--view", "intents", "--format", "html", "--out", "views.html").code, 0);
  assert.equal(readFileSync(join(root, "views.html"), "utf8"), stdout);
  // Errors in the one form.
  const both = run(root, "survey", "--view", "intents", "--out", join(out, "x.html"), "--json");
  assert.equal(both.code, 2);
  assert.equal(both.stderr, "--out writes a view's text, Mermaid or HTML; --json prints its model to stdout.\n");
  assert.match(run(root, "survey", "--view", "intents", "--format", "html", "--out", join(out, "missing", "x.html")).stderr, /^error: --out: cannot write \S+x\.html: its folder does not exist\.\n/);
});
