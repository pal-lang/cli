import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, toml } from "../repository.js";
import { run as runCli } from "./run.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { httpOf } from "../../src/engine/entry-points.js";

// The web machinery (routes, paths, requests, pages) is a framework's `http` facet: a source whose frameworks declare
// none gets entries in their own terms, and a source with an HTTP framework keeps the words of routes.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const CLI = [
  "import argparse",
  "",
  "from tool.work import sync_items",
  "",
  "",
  "def cmd_sync(args):",
  "    if args.limit < 0:",
  "        raise ValueError(\"limit must not be negative\")",
  "    return sync_items(args.limit)",
  "",
  "",
  "def main():",
  "    parser = argparse.ArgumentParser(prog=\"tool\")",
  "    sub = parser.add_subparsers(dest=\"command\")",
  "    sync = sub.add_parser(\"sync\")",
  "    sync.set_defaults(func=cmd_sync)",
  "    args = parser.parse_args()",
  "    return args.func(args)",
  "",
].join("\n");

const WORK = ["def sync_items(limit):", "    if limit > 100:", "        raise ValueError(\"too many\")", "    return list(range(limit))", ""].join("\n");

const API = [
  "from fastapi import FastAPI",
  "",
  "app = FastAPI()",
  "",
  "",
  "def load(limit):",
  "    if limit > 100:",
  "        raise ValueError(\"too many\")",
  "    return []",
  "",
  "",
  "@app.get(\"/items\")",
  "def list_items():",
  "    return load(10)",
  "",
].join("\n");

const CLI_SOURCE = { alias: "tool", pal: "pal/tool", path: "tool", language: "python", frameworks: ["argparse"], tests: ["tests/**/*.py"] };
const API_SOURCE = { alias: "api", pal: "pal/api", path: "api", language: "python", frameworks: ["fastapi"], templates: [] as string[] };

/** The words of the web: section 2.4's list, as whole words. */
const WEB = /\b(urls?|routes?|routed|paths?|requests?|requested|pages?|routers?)\b/i;

test("httpOf: the frameworks of a source that declare http; argparse declares none, fastapi does", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(CLI_SOURCE, API_SOURCE), "pal/tool/": "", "pal/api/": "",
    "tool/__init__.py": "", "tool/cli.py": CLI, "tool/work.py": WORK, "api/__init__.py": "", "api/main.py": API,
  });
  const mapping = buildMapping(await loadWorkspace(root));
  assert.deepEqual(httpOf(mapping, "tool").map(({ id }) => id), []);
  assert.deepEqual(httpOf(mapping, "api").map(({ id }) => id), ["fastapi"]);
  assert.deepEqual(httpOf(mapping, null).map(({ id }) => id), ["fastapi"]);
});

test("a source with argparse alone: entry-points, access and flow name no URL, route, path, request, page or router", (t) => {
  const root = repository(t, {
    "pal.toml": toml(CLI_SOURCE), "pal/tool/": "", "tool/__init__.py": "", "tool/cli.py": CLI, "tool/work.py": WORK,
    "tests/test_work.py": "from tool.work import sync_items\n\n\ndef test_sync():\n    assert sync_items(1) == [0]\n",
  });
  const entries = run(root, "survey", "--section", "entry-points");
  assert.equal(entries.code, 0, entries.stderr);
  assert.match(entries.stdout, /"no test reaches it": by a certain call \(context on an entry's line lists the proof\s+tests of its intents\)/);
  const access = run(root, "survey", "--view", "access");
  assert.match(access.stdout, /\(a file's entries by kind\), none split\./);
  assert.match(access.stdout, /GROUPS {2}1 group of entries: each family by file and kind, split by the guards that run\s+first/);
  const flow = run(root, "survey", "--view", "flow", "tool/cli.py::cmd_sync");
  assert.match(flow.stdout, /cmd_sync hands the call to sync_items alone/);
  for (const [name, out] of [["entry-points", entries.stdout], ["access", access.stdout], ["flow", flow.stdout]] as const) {
    const said = out.split("\n").filter((line) => WEB.test(line.replace(/\S*\/\S*/g, "")));
    assert.deepEqual(said, [], name);
  }
  // The views list and the overview: no journey, and the flow of a call; the count follows.
  for (const out of [run(root, "survey", "--view").stdout, run(root, "survey").stdout]) {
    assert.match(out, /VIEWS {2}7 {2}/);
    assert.match(out, /\n {2}flow {6}how a call travels from one entry: what runs first, its handler, what it calls in order\n/);
    assert.doesNotMatch(out, /journey/);
  }
  const context = run(root, "context", "tool/cli.py::cmd_sync");
  assert.match(context.stdout, /See \(how it travels from its entry\): pal-cli survey --view flow tool\/cli\.py:15/);
  assert.doesNotMatch(context.stdout, /how the request travels/);
  assert.match(run(root, "survey", "--view", "impact", "tool/work.py::sync_items").stdout, /See \(how it is reached, from sync\)/);
});

test("a workspace with argparse and fastapi: the words of routes for the HTTP source only", (t) => {
  const root = repository(t, {
    "pal.toml": toml(CLI_SOURCE, API_SOURCE), "pal/tool/": "", "pal/api/": "",
    "tool/__init__.py": "", "tool/cli.py": CLI, "tool/work.py": WORK, "api/__init__.py": "", "api/main.py": API,
  });
  const surveyed = run(root, "survey", "--section", "entry-points");
  assert.equal(surveyed.code, 0, surveyed.stderr);
  const [tool, api] = surveyed.stdout.split(/\nsource /).slice(1);
  assert.match(tool!, /^tool\/ /);
  assert.match(tool!, /"no test reaches it": by a certain call \(/);
  assert.doesNotMatch(tool!, /building the URL/);
  assert.match(api!, /^api\/ /);
  assert.match(api!, /"no test reaches it": by its path or a certain call; a test building the URL/);
  assert.match(run(root, "context", "api/main.py::load").stdout, /See \(how the request travels\): /);
  assert.match(run(root, "context", "tool/work.py::sync_items").stdout, /See \(how it travels from its entry\): /);
  // A source that serves HTTP: every view, as before.
  const views = run(root, "survey", "--view").stdout;
  assert.match(views, /VIEWS {2}8 {2}/);
  assert.match(views, /\n {2}flow {6}how one request travels: [^\n]*\n[^\n]*\n {2}journey {3}how a journey goes from one entry to the next/);
  // The access view of the whole workspace has a route family: the sentence and the heading keep the words of paths.
  const access = run(root, "survey", "--view", "access").stdout;
  assert.match(access, /\(a file's routes under their first path segment, or its other entries by kind\)/);
  assert.match(access, /each family by file and first path segment/);
});
