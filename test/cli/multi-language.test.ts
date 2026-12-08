import assert from "node:assert/strict";
import { test } from "node:test";
import { repository } from "../repository.js";
import { run } from "./run.js";

type Json = Record<string, any>;

const config = (languages: string, extra = "") => [
  "[[sources]]",
  'alias = "app"',
  'pal = "pal/app"',
  'path = "app"',
  languages,
  'tests = ["tests/**/*.py"]',
  extra,
].join("\n");

const files = {
  "pal/app/_map.pal": "",
  "pal/app/static/widget.js.pal": "routine load()\n",
  "app/__init__.py": "",
  "app/store.py": "class Repo:\n    def get(self, key):\n        return key\n\n\ndef read(repo):\n    return repo.get(1)\n",
  "app/static/widget.js": "export function load(cache) {\n  return cache.get('x');\n}\n",
  "app/templates/page.html": "<p>{{ title }}</p>\n",
};

test("one source maps one directory in several languages: each file is read by its own language", (t) => {
  const root = repository(t, { ...files, "pal.toml": config('languages = ["python", "javascript"]') });
  const survey = JSON.parse(run(root, "survey", "--json").stdout).sources as Json[];
  assert.equal(survey.length, 1);
  assert.deepEqual(survey[0]!.languages, ["python", "javascript"]);
  assert.equal(survey[0]!.totals.files, 3, "store.py, __init__.py and widget.js; the template has no language here");
  assert.match(run(root, "survey").stdout, /source app\/ · python, javascript/);
  const outline = run(root, "outline").stdout;
  assert.match(outline, /widget\.js\.pal +covers \S*static\/widget\.js/);
  // The JavaScript mirror covers its file: no covering error, and the routine maps to the JavaScript function.
  const verify = run(root, "verify", ".", "--design", "--json");
  assert.equal(verify.code, 0, verify.stdout + verify.stderr);
  assert.doesNotMatch(verify.stdout, /E203|E208/);
  // A JavaScript `cache.get` is never a name-only caller of the Python method Repo.get; a Python `repo.get` is.
  const refs = JSON.parse(run(root, "refs", "@app/store::Repo.get", "--up", "10", "--json").stdout) as Json;
  const callers = JSON.stringify(refs);
  assert.match(callers, /store\.py/);
  assert.doesNotMatch(callers, /widget\.js/);
});

test("[sources.extensions] gives an extension to a listed language, and the config keys are checked", (t) => {
  const older = repository(t, { ...files, "pal.toml": config('language = "python"') });
  assert.match(run(older, "status").stderr, /`language` in \[\[sources\]\] 1 is now `languages = \["python"\]`\. Run `pal-cli init` to rewrite pal\.toml, or change the key by hand\./);
  const none = repository(t, { ...files, "pal.toml": config('languages = []') });
  assert.match(run(none, "status").stderr + run(none, "status").stdout, /`languages` in \[\[sources\]\] 1 must name at least one language/);
  const other = repository(t, { ...files, "pal.toml": config('languages = ["python"]', 'extensions = { html = "jinja" }') });
  assert.match(run(other, "status").stderr + run(other, "status").stdout, /`html` in `extensions` in \[\[sources\]\] 1 must name one of the source's languages \(`python`\)/);
  // A plain extension given to JavaScript is scanned as JavaScript.
  const given = repository(t, { ...files, "app/static/legacy.es": "export function old() {}\n",
    "pal.toml": config('languages = ["python", "javascript"]', 'extensions = { es = "javascript" }') });
  const survey = JSON.parse(run(given, "survey", "--json").stdout).sources as Json[];
  assert.equal(survey[0]!.totals.files, 4);
});
