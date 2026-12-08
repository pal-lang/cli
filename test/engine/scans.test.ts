import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_CACHE_DIR, loadBase } from "../../src/engine/base.js";
import type { CommitFiles } from "../../src/engine/git.js";
import { buildMapping, type Mapping } from "../../src/engine/mapping.js";
import { CATALOG_FILE, SCAN_DIR, type ScanCache, WorkingScans } from "../../src/engine/scans.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { BACKEND, commits, offline, repository, toml, write } from "../repository.js";

const FILES = {
  ".gitignore": ".pal/\n",
  "pal.toml": toml(BACKEND),
  "pal/backend/orders.pal": "routine place(order)\n  return order|price\n\nroutine price(order)\n",
  "backend/app/orders.py": "def place(order):\n    price(order)\n\ndef price(order): ...\n",
  "backend/app/payments.py": "def charge(amount): ...\n",
};

/** What a mapping says, without where it was read from. */
function facts(mapping: Mapping): string {
  return JSON.stringify({ declarations: mapping.declarations.map(({ node: _node, ...rest }) => rest), references: mapping.references, diagnostics: mapping.diagnostics, catalog: [...mapping.catalog.values()] });
}

/** Files settled long enough for the catalog to vouch for them. */
function settle(root: string, ...paths: string[]): void {
  const old = new Date(Date.now() - 60_000);
  for (const path of paths) utimesSync(join(root, path), old, old);
}

/** The working tree's mapping through its scan cache, and the files scanned for it. */
async function mapped(root: string): Promise<{ mapping: Mapping; scanned: string[] }> {
  const cache = new WorkingScans(root);
  const scanned: string[] = [];
  const counting: ScanCache = {
    get: (path, adapter, test) => cache.get(path, adapter, test),
    put: (path, adapter, test, content, scan) => {
      scanned.push(path);
      cache.put(path, adapter, test, content, scan);
    },
  };
  const mapping = buildMapping(await loadWorkspace(root, { install: offline }), counting);
  cache.save(mapping.catalog.keys());
  return { mapping, scanned };
}

function stored(root: string): string[] {
  const store = join(root, SCAN_DIR);
  return readdirSync(store).flatMap((dir) => readdirSync(join(store, dir))).sort();
}

function project(t: TestContext): string {
  const root = repository(t, FILES);
  settle(root, "backend/app/orders.py", "backend/app/payments.py");
  return root;
}

test("the working tree's scans are stored: a second mapping scans nothing and maps the same; an edited file alone is scanned again", async (t) => {
  const root = project(t);
  const first = await mapped(root);
  assert.deepEqual(first.scanned, ["backend/app/orders.py", "backend/app/payments.py"]);
  assert.equal(facts(first.mapping), facts(buildMapping(await loadWorkspace(root, { install: offline }))), "the same as without a cache");
  const catalog = JSON.parse(readFileSync(join(root, CATALOG_FILE), "utf8")) as { files: Record<string, { blob: string }> };
  assert.deepEqual(Object.keys(catalog.files), ["backend/app/orders.py", "backend/app/payments.py"]);

  const second = await mapped(root);
  assert.deepEqual(second.scanned, []);
  assert.equal(facts(second.mapping), facts(first.mapping));

  write(root, { "backend/app/payments.py": "def charge(amount, currency): ...\n" });
  settle(root, "backend/app/payments.py");
  const third = await mapped(root);
  assert.deepEqual(third.scanned, ["backend/app/payments.py"]);
  assert.equal(stored(root).length, 3, "the earlier scan is kept one run back");
  const earliest = stored(root);

  write(root, { "backend/app/payments.py": "def charge(amount, currency, note): ...\n" });
  settle(root, "backend/app/payments.py");
  assert.deepEqual((await mapped(root)).scanned, ["backend/app/payments.py"]);
  assert.equal(stored(root).length, 3, "the first scan of payments.py is gone: no run can use it");
  assert.equal(stored(root).filter((name) => !earliest.includes(name)).length, 1);
  write(root, { "backend/app/payments.py": "def charge(amount, currency): ...\n" });
  settle(root, "backend/app/payments.py");
  assert.deepEqual((await mapped(root)).scanned, [], "back to the content of one run before: its scan is still there");
});

test("a run that stores a scan deletes what no run can use: another format's scans, stray files, stale base entries", async (t) => {
  const root = project(t);
  await mapped(root);
  const used = stored(root);
  mkdirSync(join(root, SCAN_DIR, "ab"), { recursive: true });
  for (const name of [`${"a".repeat(64)}.json`, `${"b".repeat(64)}.json.gz`, "x.json.gz.123.tmp"]) writeFileSync(join(root, SCAN_DIR, "ab", name), "{}");
  mkdirSync(join(root, BASE_CACHE_DIR), { recursive: true });
  writeFileSync(join(root, BASE_CACHE_DIR, `${"c".repeat(40)}.json`), JSON.stringify({ schema: "pal-base/0", scans: [] }));
  await mapped(root);
  assert.equal(stored(root).length, used.length + 3, "a run that stores nothing and changes no catalog deletes nothing");
  write(root, { "backend/app/payments.py": "def charge(amount, currency): ...\n" });
  settle(root, "backend/app/payments.py");
  await mapped(root);
  assert.deepEqual(stored(root).filter((name) => !used.includes(name)).length, 1, "only the new scan of payments.py is added");
  assert.ok(used.every((name) => stored(root).includes(name)));
  assert.deepEqual(readdirSync(join(root, BASE_CACHE_DIR)), [], "an entry of another format is read by no run");
});

test("a file modified within two seconds is left out of the catalog, so it is read again next time", async (t) => {
  const root = project(t);
  write(root, { "backend/app/payments.py": "def charge(amount): ...\n" });
  await mapped(root);
  const files = () => Object.keys((JSON.parse(readFileSync(join(root, CATALOG_FILE), "utf8")) as { files: object }).files);
  assert.deepEqual(files(), ["backend/app/orders.py"]);
  const again = await mapped(root);
  assert.deepEqual(again.scanned, [], "its content is read and hashed; the stored scan is used");
  settle(root, "backend/app/payments.py");
  await mapped(root);
  assert.deepEqual(files(), ["backend/app/orders.py", "backend/app/payments.py"]);
});

test("a path the cache was not asked about, as when the language server reuses its scan, keeps its catalog entry; a file gone loses it", async (t) => {
  const root = project(t);
  await mapped(root);
  const before = readFileSync(join(root, CATALOG_FILE), "utf8");
  new WorkingScans(root).save(["backend/app/orders.py", "backend/app/payments.py"]);
  assert.equal(readFileSync(join(root, CATALOG_FILE), "utf8"), before);
  new WorkingScans(root).save(["backend/app/orders.py"]);
  assert.deepEqual(Object.keys((JSON.parse(readFileSync(join(root, CATALOG_FILE), "utf8")) as { files: object }).files), ["backend/app/orders.py"]);
});

test("a broken or missing store entry, or a broken catalog, is scanned again", async (t) => {
  const root = project(t);
  const first = await mapped(root);
  writeFileSync(join(root, CATALOG_FILE), "{ not json");
  const [name] = stored(root);
  writeFileSync(join(root, SCAN_DIR, name!.slice(0, 2), name!), "{ not json");
  const again = await mapped(root);
  assert.equal(again.scanned.length, 1);
  assert.equal(facts(again.mapping), facts(first.mapping));
  rmSync(join(root, ".pal"), { recursive: true });
  assert.equal((await mapped(root)).scanned.length, 2);
});

test("a commit's base finds its scans by git's object ids: the working tree shares them, and a new commit scans only its changed files", async (t) => {
  const root = repository(t, {});
  const [first, second] = commits(root, [FILES, { "backend/app/payments.py": "def charge(amount, currency): ...\n" }]);
  const scannedFrom = (mapping: Mapping) => [...(mapping.workspace.tree as CommitFiles).fetched].filter((path) => path.endsWith(".py"));

  const one = await loadBase(root, { ref: first!, install: offline });
  assert.deepEqual(scannedFrom(one.mapping!), ["backend/app/orders.py", "backend/app/payments.py"]);
  const two = await loadBase(root, { ref: second!, install: offline });
  assert.deepEqual(scannedFrom(two.mapping!), ["backend/app/payments.py"], "orders.py is unchanged, so its scan is shared");

  settle(root, "backend/app/orders.py", "backend/app/payments.py");
  assert.deepEqual((await mapped(root)).scanned, [], "the working tree holds the second commit's content");

  rmSync(join(root, SCAN_DIR), { recursive: true });
  const rebuilt = await loadBase(root, { ref: second!, install: offline });
  assert.equal(rebuilt.cached, true);
  assert.deepEqual(scannedFrom(rebuilt.mapping!), ["backend/app/orders.py", "backend/app/payments.py"], "lost scans are read from git and scanned again");
  assert.equal(facts(rebuilt.mapping!), facts(two.mapping!));

  const entry = JSON.parse(readFileSync(join(root, BASE_CACHE_DIR, `${second}.json`), "utf8")) as { scans: unknown };
  assert.ok(Array.isArray(entry.scans) && entry.scans.length === 2, "an entry names its scans; it does not hold them");
});

test("writing a base entry deletes the scans that neither the catalog nor a kept entry uses", async (t) => {
  const root = repository(t, {});
  const [first] = commits(root, [FILES]);
  await loadBase(root, { ref: first!, install: offline });
  const used = stored(root);
  mkdirSync(join(root, SCAN_DIR, "00"), { recursive: true });
  writeFileSync(join(root, SCAN_DIR, "00", `${"0".repeat(64)}.json`), "{}");
  write(root, { "backend/app/payments.py": "def charge(amount, currency): ...\n" });
  settle(root, "backend/app/orders.py", "backend/app/payments.py");
  await mapped(root);
  const [second] = commits(root, [{}]);
  await loadBase(root, { ref: second!, install: offline });
  assert.ok(used.every((name) => stored(root).includes(name)), "the first entry is kept, and its scans with it");
  assert.ok(!stored(root).includes(`${"0".repeat(64)}.json`));
  assert.equal(stored(root).length, 3, "the first commit's two, and the working tree's edited payments.py");
});
