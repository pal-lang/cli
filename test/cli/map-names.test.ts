import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ACME } from "../acme.js";
import { commits, repository, write } from "../repository.js";
import { run } from "./run.js";

// A map's older name, `__init__.pal`, is still read as its folder's map; `pal-cli init --yes` renames it to
// `_map.pal` with every path PAL wrote that names it, and the rename opens no review item.

const OLD = "__init__.pal";
const NEW = "_map.pal";
/** The fixture with every map under the older name. */
const older = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([path, text]) => [path.endsWith(`/${NEW}`) ? path.slice(0, -NEW.length) + OLD : path, text]));
const MAPS = Object.keys(ACME).filter((path) => path.endsWith(`/${NEW}`)).sort();
const STATUS_LINE = `  Run (${MAPS.length} maps have the older name ${OLD}; rename them to ${NEW}): pal-cli init --yes\n`;
const COMMANDS = [["status"], ["review", "."], ["review", ".", "--details"], ["decisions"], ["decisions", "--all"], ["verify", "."], ["outline"], ["context", "backend/app/main.py"]];

/** Each command's output as printed (stdout, stderr, exit code). */
const outputs = (root: string) => COMMANDS.map((args) => {
  const result = run(root, ...args);
  return `$ ${args.join(" ")}\n${result.raw}${result.rawErr}exit ${result.code}\n`;
});
/** The map's name in printed paths, and columns padded to the longest path: the two things the name changes. */
const asRenamed = (text: string) => text.replaceAll(OLD, NEW).replace(/ {2,}/g, "  ");

/** Every file PAL keeps under `pal/` and `.pal/` with its text; caches aside. */
function state(root: string, dir = ""): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    // The command log (.pal/log) records every run, init's included: it is not what init writes.
    if (entry.name === ".git" || entry.name === "cache" || path === ".pal/log" || (!dir && entry.name !== "pal" && entry.name !== ".pal")) continue;
    if (entry.isDirectory()) for (const [file, text] of state(root, path)) files.set(file, text);
    else files.set(path, readFileSync(join(root, path), "utf8"));
  }
  return files;
}

/** ACME with its decisions agreed and its code checked, committed: a project with a record. */
function recorded(t: TestContext, files: Record<string, string>): string {
  const root = repository(t, {});
  commits(root, [files]);
  for (const args of [["init"], ["approve", "."], ["approve", ".", "--record"], ["verify", "."]]) {
    const result = run(root, ...args);
    assert.ok(result.code === 0 || args[0] === "verify", `${args.join(" ")}: ${result.stdout}${result.stderr}`);
  }
  return root;
}

/** A review in progress: a map's intent reworded, the wording referred to the human, a preview of it shown. */
function midReview(root: string, map: string): string {
  const path = `pal/backend/${map}`;
  write(root, { [path]: readFileSync(join(root, path), "utf8").replace("runs in one database transaction", "runs in exactly one database transaction") });
  const details = run(root, "review", ".", "--details").stdout;
  const select = /Select: (w-[0-9a-f]+)/.exec(details)?.[1];
  assert.ok(select, details);
  const referred = run(root, "review", "resolve", ".", "--select", select, "--disposition", "needs-human-review", "--rationale", "does one transaction hold for streamed responses?");
  assert.equal(referred.code, 0, referred.stdout + referred.stderr);
  assert.equal(run(root, "approve", ".").code, 0);
  return select;
}

test("a map under its older name is read as its folder's map: every output as with _map.pal, and one status line", (t) => {
  const current = outputs(recorded(t, ACME));
  const old = outputs(recorded(t, older(ACME)));
  const status = old[0]!;
  assert.ok(status.includes(STATUS_LINE), status);
  assert.ok(STATUS_LINE.length - 1 <= 100);
  assert.deepEqual(old.map((text) => asRenamed(text.replace(STATUS_LINE, ""))), current.map(asRenamed));
  // The line goes with the last older-named map.
  assert.ok(!current[0]!.includes(OLD));
});

test("init renames older-named maps with what PAL wrote naming them: no item opens, a second run changes nothing", (t) => {
  const root = recorded(t, older(ACME));
  const wording = midReview(root, OLD);
  const before = outputs(root);
  const kept = state(root);
  assert.ok([...kept.entries()].some(([path, text]) => path.endsWith(".pal-record") && text.includes(OLD)));

  // Without --yes: listed with the command, nothing renamed or rewritten.
  const preview = run(root, "init");
  assert.equal(preview.code, 0, preview.stderr);
  for (const map of MAPS) assert.match(preview.raw, new RegExp(`\\n {2}${map.slice(0, -NEW.length)}__init__\\.pal +-> ${map}\\n`));
  assert.match(preview.raw, /\n {2}Run \(rename them, and every path PAL wrote that names them\): pal-cli init --yes\n/);
  assert.deepEqual(state(root), kept);

  const applied = run(root, "init", "--yes", "--json");
  assert.equal(applied.code, 0, applied.stderr);
  const fields = applied.json as { older_maps: { renamed: { from: string; to: string }[]; rewritten: { path: string; lines: number }[] } };
  assert.deepEqual(fields.older_maps.renamed.map(({ to }) => to).sort(), MAPS);
  for (const map of MAPS) {
    assert.ok(existsSync(join(root, map)), map);
    assert.ok(!existsSync(join(root, map.slice(0, -NEW.length) + OLD)), map);
  }
  // The record names the maps by their new path only; its other lines are as they were.
  const now = state(root);
  for (const [path, text] of now) if (!path.startsWith(".pal/review-views/")) assert.ok(!text.includes(OLD), `${path} still names ${OLD}`);
  for (const [path, text] of kept) {
    if (!path.endsWith(".pal-record")) continue;
    const lines = (text: string) => new Set(text.split("\n").filter((line) => !line.includes(OLD) && !line.includes(NEW) && !line.startsWith("wording ")));
    assert.deepEqual(lines(now.get(path) ?? ""), lines(text), path);
  }
  assert.deepEqual(fields.older_maps.rewritten.map(({ path }) => path).filter((path) => path.endsWith(".pal-record")).sort(),
    [...kept].filter(([path, text]) => path.endsWith(".pal-record") && text.includes(OLD)).map(([path]) => path).sort());

  // The same items, counts and order: the paths name the new file; the referred wording keeps its question.
  const after = outputs(root);
  const select = /Select: (w-[0-9a-f]+)/.exec(after[2]!)?.[1];
  assert.ok(select);
  assert.deepEqual(after.map((text) => asRenamed(text).replaceAll(select, wording)), before.map((text) => asRenamed(text.replace(STATUS_LINE, ""))));
  assert.match(after[2]!.replace(/\s+/g, " "), /referred to the human: does one transaction hold for streamed responses\?/);
  // The wording previewed before the rename is the one agreed now.
  const agreed = run(root, "approve", ".", "--record");
  assert.equal(agreed.code, 0, agreed.stdout + agreed.stderr);
  assert.match(agreed.stdout, /tx_per_request/);

  const again = state(root);
  const second = run(root, "init", "--yes", "--json");
  assert.equal(second.code, 0, second.stderr);
  assert.equal((second.json as Record<string, unknown>).older_maps, undefined);
  assert.deepEqual(state(root), again);
});

test("both names of a map in one folder are an error naming both files, and init writes nothing", (t) => {
  const root = repository(t, { ...ACME, "pal/backend/__init__.pal": "!! [use_flask] Flask serves the HTTP API\n" });
  const status = run(root, "status");
  assert.equal(status.code, 2);
  assert.match(status.stdout + status.stderr, /E007.*`pal\/backend\/_map\.pal` and `pal\/backend\/__init__\.pal` are both maps of `pal\/backend`/s);
  const kept = state(root);
  const init = run(root, "init", "--yes");
  assert.equal(init.code, 2);
  assert.match(init.stdout + init.stderr, /pal\/backend\/_map\.pal and pal\/backend\/__init__\.pal are both maps of one folder/);
  assert.deepEqual(state(root), kept);
  assert.ok(!existsSync(join(root, "AGENTS.md")));
});
