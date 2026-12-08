import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { BACKEND, repository, toml } from "../repository.js";

const FILES = {
  "pal.toml": toml(BACKEND),
  "pal/_map.pal": [
    "!! [api_envelope] every response is an envelope",
    "!! build_app [app_built_once] the app is built once",
    "!! [token_storage] tokens live in memory",
    "app = settings|build_app",
    "!! [after_item] governs the next item only",
    "...",
    "",
  ].join("\n"),
  "pal/backend/_map.pal": [
    "!! [use_fastapi] FastAPI serves the HTTP API",
    "",
    "routine handle_request(request)",
    "  !! [request_lifecycle] every request passes through here",
    "  return request|call_next",
    "",
  ].join("\n"),
  "pal/backend/auth/_map.pal": "!! [auth_package] auth rules\n",
  "pal/backend/auth/session/_map.pal": "!! [session_package] session rules\n",
  "pal/backend/auth/session/tokens.pal": "!! [own_intent] the module's own\n",
  "backend/app/main.py": "",
  "backend/app/auth/session/tokens.py": "",
};

async function inherited(path: string, root: string) {
  const file = (await loadWorkspace(root)).files.find((candidate) => candidate.path === path);
  return file!.inherited.map(({ intent, from, level }) => `${level} ${from} ${intent.slug}`);
}

test("a module file inherits the workspace map, the source root map and its package maps, outermost first", async (t) => {
  const root = repository(t, FILES);
  assert.deepEqual(await inherited("pal/backend/auth/session/tokens.pal", root), [
    "workspace pal/_map.pal api_envelope",
    "workspace pal/_map.pal token_storage",
    "source pal/backend/_map.pal use_fastapi",
    "package pal/backend/auth/_map.pal auth_package",
    "package pal/backend/auth/session/_map.pal session_package",
  ]);
});

test("directed intents, intents on a declaration and intents on a later item are not inherited", async (t) => {
  const root = repository(t, FILES);
  assert.deepEqual((await loadWorkspace(root)).diagnostics, []);
  const slugs = (await inherited("pal/backend/auth/session/tokens.pal", root)).map((line) => line.split(" ").at(-1));
  for (const slug of ["app_built_once", "after_item", "request_lifecycle", "own_intent"]) assert.ok(!slugs.includes(slug), slug);
});

test("a map inherits the maps above it, never itself", async (t) => {
  const root = repository(t, FILES);
  assert.deepEqual((await inherited("pal/backend/auth/session/_map.pal", root)).map((line) => line.split(" ").at(-1)), [
    "api_envelope",
    "token_storage",
    "use_fastapi",
    "auth_package",
  ]);
  assert.deepEqual((await inherited("pal/backend/_map.pal", root)).map((line) => line.split(" ").at(-1)), ["api_envelope", "token_storage"]);
  assert.deepEqual(await inherited("pal/_map.pal", root), []);
});

test("pal = \"pal\": the workspace map is inherited once, as the workspace level", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "src", language: "python" }),
    "pal/_map.pal": "!! [one_rule] one rule\n",
    "pal/jobs/_map.pal": "!! [jobs_rule] jobs rule\n",
    "pal/jobs/run.pal": "",
    "src/jobs/run.py": "",
  });
  assert.deepEqual(await inherited("pal/jobs/run.pal", root), ["workspace pal/_map.pal one_rule", "package pal/jobs/_map.pal jobs_rule"]);
});

test("a file outside every PAL root inherits only the workspace map", async (t) => {
  const root = repository(t, { ...FILES, "pal/old/_map.pal": "!! [old_rule] old\n", "pal/old/x.pal": "" });
  assert.deepEqual(await inherited("pal/old/x.pal", root), ["workspace pal/_map.pal api_envelope", "workspace pal/_map.pal token_storage"]);
});
