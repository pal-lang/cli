import { test } from "node:test";
import assert from "node:assert/strict";
import { commandSpans } from "../../src/cli/render.js";
import { QUESTION_NOTE } from "../../src/cli/help-text.js";
import { git, repository, toml } from "../repository.js";
import { run } from "./run.js";

// Plan 056 (survey views), 006 section 4, third closing trial: a line in no routine that a file-level intent's marker
// holds lists what the intent covers (COVERS); decisions on such an intent says it; a field is a refs target, said
// under the question table and stepped to from context on a class.

const routes = (count: number) => [
  "from fastapi import APIRouter, Depends",
  "",
  "from app.gates import require_owner",
  "",
  "# pal-intent: orders_admin_only Every orders endpoint is for admins only; anyone else gets 403.",
  "router = APIRouter()",
  "",
  ...Array.from({ length: count }, (_, index) => [`@router.get("/orders/${index}")`, `def order_${index}(user=Depends(require_owner)):`, "    return []", ""]).flat(),
  "# /pal-intent: orders_admin_only",
  "",
].join("\n");

const files = (count: number): Record<string, string> => ({
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"] }),
  "app/__init__.py": "",
  "app/gates.py": "def require_owner(token: str = \"\"):\n    return token\n",
  "app/models.py": "class Order:\n    amount: int = 0\n    note: str = \"\"\n\n\ndef total(order: Order):\n    return order.amount\n",
  "app/routes.py": routes(count),
  "app/main.py": "from fastapi import FastAPI\n\nfrom app.routes import router\n\napp = FastAPI()\napp.include_router(router)\n",
  "pal/routes.pal": "!! [orders_admin_only] Every orders endpoint is for admins only; anyone else gets 403.\n\n...\n",
});

const words = (command: string): string[] => [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);
function commandsIn(output: string): string[] {
  const found = new Set<string>();
  for (const line of output.split("\n")) {
    const spans = commandSpans(line);
    if (spans.length) found.add(line.slice(spans.at(-1)![0]).trim());
  }
  return [...found];
}

/** The span the marker governs, as decisions prints it. */
function span(root: string): [number, number] {
  const marked = /Marked at: app\/routes\.py:(\d+)-(\d+)/.exec(run(root, "decisions", "!orders_admin_only").stdout);
  assert.ok(marked, "the marker governs a range");
  return [Number(marked[1]), Number(marked[2])];
}

test("COVERS: a line in no routine under a file-level marker lists its routines, their entries and guards; the steps run", (t) => {
  const root = repository(t, files(3));
  const [start, end] = span(root);
  const out = run(root, "context", `app/routes.py:${start}`).stdout;
  assert.match(out, new RegExp(`\\nCOVERS {2}\\[orders_admin_only\\] marked over app/routes\\.py:${start}-${end}: 3 routines and 3 entries in lines ${start}-${end}\\n`));
  assert.match(out, /\n {10}app\/routes\.py:8 {2}order_0\n {12}entry GET \/orders\/0 · runs first: require_owner\n/);
  assert.match(out, /\n {8}See \(which guard and intents stand before these entries\): pal-cli survey --view access app\/routes\.py\n/);
  for (const command of commandsIn(out).filter((one) => /survey|outline/.test(one))) assert.equal(run(root, ...words(command)).code, 0, command);
  // A whole file says the same.
  assert.match(run(root, "context", "app/routes.py").stdout, /\nCOVERS {2}\[orders_admin_only\] marked over app\/routes\.py:/);
  // A line inside a routine is that routine's own context: no COVERS.
  assert.doesNotMatch(run(root, "context", "app/routes.py:13").stdout, /\nCOVERS /);
  // decisions on the intent: what its range covers, and the step to that list.
  const decisions = run(root, "decisions", "!orders_admin_only").stdout;
  assert.match(decisions, new RegExp(`\\n {6}app/routes\\.py:${start}-${end} covers 3 routines, 3 entries\\n {6}See \\(what it covers\\): pal-cli context app/routes\\.py:${start}\\n`));
});

test("COVERS lists 12 routines, then the commands that list every entry and every routine, and they do", (t) => {
  const root = repository(t, files(14));
  const [start] = span(root);
  const out = run(root, "context", `app/routes.py:${start}`).stdout;
  assert.match(out, /: 14 routines and 14 entries in lines /);
  assert.equal(out.match(/^ {10}app\/routes\.py:\d+ {2}order_\d+$/gm)?.length, 12);
  assert.match(out, /\n {8}List \(every entry of this file, with what runs first\): pal-cli survey app\/routes\.py --section entry-points\n {8}List \(every routine of this file\): pal-cli outline app\/routes\.py --code\n/);
  assert.match(run(root, "survey", "app/routes.py", "--section", "entry-points").stdout, /GET \/orders\/13/);
  assert.match(run(root, "outline", "app/routes.py", "--code").stdout, /order_13/);
});

test("a field is a refs target: said under the question table, and context on a class steps to who reads one", (t) => {
  const root = repository(t, files(1));
  git(root, "init", "-q");
  for (const args of [[], ["docs"], ["docs", "topics"]]) assert.ok(run(root, ...args).raw.includes(QUESTION_NOTE), args.join(" "));
  assert.match(run(root).raw, /\n {2}Who calls or reads this\? +pal-cli refs <path>::<name> --up\n/);
  const order = run(root, "context", "app/models.py::Order").stdout;
  assert.match(order, /\n {8}See \(who reads one of its 2 fields, amount for example\): pal-cli refs app\/models\.py::Order\.amount --up\n/);
  const refs = run(root, "refs", "app/models.py::Order.amount", "--up");
  assert.equal(refs.code, 0);
  assert.match(refs.stdout, /app\/models\.py::total/);
  // No field with a user: no step.
  assert.doesNotMatch(run(root, "context", "app/gates.py::require_owner").stdout, /who reads one of its/);
});
