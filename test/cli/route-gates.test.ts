import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, toml, write } from "../repository.js";
import { run as runCli } from "./run.js";

// A new route in a file under a file-level rule ("every endpoint here is for admins"), that does not run the gate the
// file's other routes run: the human's item, not one verify closes. A new route that runs the gate stays the agent's.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const routes = [
  "# pal-intent: apps_admin_only Every endpoint of the apps area is for platform admins only; anyone else gets 403.",
  "from fastapi import APIRouter, Depends",
  "",
  "from app.gates import require_owner",
  "",
  "router = APIRouter(prefix=\"/api/apps\")",
  "",
  "",
  "@router.get(\"/\")",
  "def list_apps(user=Depends(require_owner)):",
  "    return []",
  "",
  "",
  "@router.post(\"/\")",
  "def create_app(user=Depends(require_owner)):",
  "    return {}",
  "",
  "",
  "@router.delete(\"/{app_id}\")",
  "def delete_app(app_id: str, user=Depends(require_owner)):",
  "    return None",
  "",
].join("\n");
const files = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "app/__init__.py": "",
  "app/routes/__init__.py": "",
  "app/gates.py": "from fastapi import Depends, HTTPException\n\n\ndef current_user():\n    return None\n\n\n" +
    "def require_owner(user=Depends(current_user)):\n    # pal-intent: admin_gate Only a platform admin passes; anyone else gets 403.\n" +
    "    if not user or not user.get(\"admin\"):\n        raise HTTPException(status_code=403, detail=\"admins only\")\n    # /pal-intent: admin_gate\n    return user\n",
  "app/routes/apps.py": routes,
  "app/main.py": "from fastapi import FastAPI\n\nfrom app.routes import apps\n\napp = FastAPI()\napp.include_router(apps.router)\n",
  "pal/gates.pal": "...\n\nroutine require_owner(user)\n  !! [admin_gate] Only a platform admin passes; anyone else gets 403.\n",
  "pal/routes/apps.pal": "!! [apps_admin_only]\n   Every endpoint of the apps area is for platform admins only; anyone else gets 403.\n\n...\n",
};

const agreed = (t: Parameters<typeof repository>[0]) => {
  const root = repository(t, files);
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr + recorded.stdout);
  assert.doesNotMatch(run(root, "status", ".").stdout, /Open items/);
  return root;
};
const addRoute = (root: string, params: string) =>
  write(root, { "app/routes/apps.py": `${readFileSync(join(root, "app/routes/apps.py"), "utf8")}\n\n@router.get("/{app_id}/secret")\ndef read_app_secret(${params}):\n    return {"secret": "s"}\n` });

test("a new route that does not run the gate the file's other routes run, under the file's rule, is the human's; verify leaves it open", (t) => {
  const root = agreed(t);
  addRoute(root, "app_id: str");
  const status = run(root, "status", ".").stdout;
  assert.match(status, /read_app_secret \(GET \/api\/apps\/\{app_id\}\/secret\) does not run require_owner and current_user, which the 3 other routes of this file run, under \[apps_admin_only\]: run them, or skipping them is the human's decision/, status);
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Open items: 1 for the human, on [^;]*; 1 for you/, review);
  assert.match(review, /1 code item is the human's to judge \(a skipped gate\)/, review);
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, /Open items: 1 for the human, on [^;]*; none for you/, verify);
});

test("a new route that runs the file's gate stays the agent's and closes on verify", (t) => {
  const root = agreed(t);
  addRoute(root, "app_id: str, user=Depends(require_owner)");
  const status = run(root, "status", ".").stdout;
  assert.doesNotMatch(status, /does not run/, status);
  assert.match(status, /Open items: none for the human; 2 for you/, status);
  assert.match(run(root, "verify", ".").stdout, /Closed 2 open items of yours[\s\S]*Open items: none/);
});
