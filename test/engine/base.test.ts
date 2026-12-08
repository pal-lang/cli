import { trustAdapter } from "../repository.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_CACHE_DIR, BASE_CACHE_SIZE, loadBase } from "../../src/engine/base.js";
import { CommitFiles } from "../../src/engine/git.js";
import { buildMapping, type Mapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { BACKEND, commits, ENV, git, offline, repository, store, toml, WEB, write } from "../repository.js";

/** A checkout of `commit` in a directory of its own: what the base mapping must equal. */
function checkout(t: TestContext, root: string, commit: string): string {
  const dir = mkdtempSync(join(tmpdir(), "pal-checkout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync("sh", ["-c", `git archive ${commit} | tar -x -C "${dir}"`], { cwd: root, env: ENV });
  assert.equal(result.status, 0);
  return dir;
}

/** What a mapping says, without where it was read from. */
function facts(mapping: Mapping): string {
  return JSON.stringify({
    files: mapping.workspace.files.map(({ path, role, source, covers, inherited }) => ({ path, role, source, covers, inherited })),
    declarations: mapping.declarations.map(({ node: _node, ...rest }) => rest),
    references: mapping.references,
    diagnostics: mapping.diagnostics,
    catalog: [...mapping.catalog.values()],
  });
}

const PY = (order: string) => `from app.payments import charge

def place(order):
    ${order}

def price(order): ...
`;
const TS = `export function place(order: string) {
  price(order);
  charge(order);
}
export function price(order: string) {}
export function charge(order: string) {}
`;
const PLACE = "routine place(order)\n  return order|price|::charge\n\nroutine price(order)\n";

const STEPS: Record<string, string | null>[] = [
  {
    "pal.toml": toml(BACKEND, WEB),
    ".gitignore": "backend/app/generated/\n",
    "pal/backend/orders.pal": PLACE,
    "backend/app/orders.py": PY("price(order)\n    charge(order)"),
    "backend/app/payments.py": "def charge(amount): ...\n",
    "backend/app/generated/stub.py": "def generated(): ...\n",
    "pal/web/orders.pal": "routine place(order)\n  return order|price|charge\n\nroutine price(order)\n\nroutine charge(order)\n",
    "frontend/src/orders.ts": TS,
  },
  {
    ".gitignore": "frontend/src/legacy/\n",
    "backend/app/orders.py": PY("charge(order)\n    price(order)"),
    "frontend/src/legacy/old.ts": "export function old() {}\n",
    "pal/backend/orders.pal": `${PLACE}\nroutine refund(order)\n`,
  },
  {
    "pal.toml": `[base]\nref = "main"\n\n${toml(BACKEND)}`,
    "pal/web/orders.pal": null,
  },
];

function project(t: TestContext): { root: string; shas: string[] } {
  const root = repository(t, {});
  const shas = commits(root, STEPS);
  return { root, shas };
}

test("the base of each commit equals the mapping of a checkout of that commit, with its own pal.toml and .gitignore", async (t) => {
  const { root, shas } = project(t);
  spawnSync("git", ["add", "--force", "backend/app/generated/stub.py"], { cwd: root, env: ENV });
  write(root, { "backend/app/orders.py": "def place(order): ...\n", "pal/backend/new.pal": "routine x()\n" });
  for (const sha of shas) {
    const base = await loadBase(root, { ref: sha, install: offline });
    assert.equal(base.commit, sha);
    assert.deepEqual(base.diagnostics, []);
    assert.ok(base.mapping);
    const expected = buildMapping(await loadWorkspace(checkout(t, root, sha), { install: offline }));
    assert.equal(facts(base.mapping), facts(expected), `commit ${shas.indexOf(sha) + 1}`);
  }
  const first = await loadBase(root, { ref: shas[0]!, install: offline });
  assert.ok(first.mapping!.references.some((reference) => reference.implementation?.state === "implemented"));
  assert.ok(!first.mapping!.catalog.has("backend/app/generated/stub.py"), "the commit's .gitignore applies");
  const second = await loadBase(root, { ref: shas[1]!, install: offline });
  assert.ok(second.mapping!.catalog.has("backend/app/generated/stub.py"), "the next commit's .gitignore no longer ignores it");
  assert.deepEqual(second.mapping!.diagnostics.map(({ code }) => code), ["E204", "E302"], "the code of that commit, not the working tree's");
  const third = await loadBase(root, { ref: shas[2]!, install: offline });
  assert.deepEqual([...new Set(third.mapping!.workspace.files.map(({ source }) => source))], ["backend"], "the commit's own sources");
});

test("a commit's adapter pins are its own", async (t) => {
  const home = store(t, [{ name: "pal-plugin-lang-rust", version: "1.4.2", languages: ["rust"], extension: ".rs", form: "spec" }]);
  const rust = { alias: "core", pal: "pal/core", path: "core/src", language: "rust" };
  const root = repository(t, {});
  const [sha] = commits(root, [{ "pal.toml": `[plugins.lang]\nrust = "pal-plugin-lang-rust@1.4.2"\n\n${toml(rust)}`, "pal/core/net.pal": "routine connect()\n", "core/src/net.rs": "def connect(): ...\n" }]);
  write(root, { "pal.toml": toml(BACKEND), "backend/app/x.py": "" });
  const pin = { package: "pal-plugin-lang-rust", version: "1.4.2" };
  trustAdapter(root, pin, home);
  const base = await loadBase(root, { ref: sha!, home, install: offline });
  assert.deepEqual(base.mapping!.declarations.map((item) => [item.qualifiedName, item.symbol?.file]), [["connect", "core/src/net.rs"]]);
  const detached = checkout(t, root, sha!);
  trustAdapter(detached, pin, home);
  const expected = buildMapping(await loadWorkspace(detached, { home, install: offline }));
  assert.equal(facts(base.mapping!), facts(expected));
});

test("symbolic links are followed as in a checkout, from git and from the cache", async (t) => {
  const root = repository(t, {});
  git(root, "init", "--quiet", "--initial-branch=main");
  write(root, {
    "pal.toml": toml(BACKEND),
    "pal/backend/alias.pal": "routine place(order)\n",
    "pal/backend/shared/util.pal": "routine helper()\n",
    "backend/app/orders.py": "def place(order): ...\n",
    "backend/lib/util.py": "def helper(): ...\n",
  });
  for (const [link, target] of [["backend/app/alias.py", "orders.py"], ["backend/app/shared", "../lib"], ["backend/app/gone.py", "missing.py"]]) {
    spawnSync("ln", ["-s", target!, join(root, link!)]);
  }
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "links");
  const sha = git(root, "rev-parse", "HEAD");
  const expected = facts(buildMapping(await loadWorkspace(checkout(t, root, sha), { install: offline })));
  const fresh = await loadBase(root, { ref: sha, install: offline });
  assert.deepEqual([...fresh.mapping!.catalog.keys()], ["backend/app/alias.py", "backend/app/orders.py", "backend/app/shared/util.py"]);
  assert.equal(facts(fresh.mapping!), expected);
  const cached = await loadBase(root, { ref: sha, install: offline });
  assert.equal(cached.cached, true);
  assert.equal(facts(cached.mapping!), expected);
});

test("a submodule is an empty directory, as a checkout without `git submodule update` leaves it", (t) => {
  const root = repository(t, {});
  const [sha] = commits(root, [{ "pal.toml": toml(BACKEND), "backend/app/x.py": "" }]);
  git(root, "update-index", "--add", "--cacheinfo", `160000,${sha},backend/app/vendor`);
  git(root, "commit", "--quiet", "--message", "submodule");
  const tree = CommitFiles.list(root, git(root, "rev-parse", "HEAD"))!;
  assert.equal(tree.kind("backend/app/vendor"), "dir");
  assert.deepEqual(tree.walk("backend/app", ".py"), ["backend/app/x.py"]);
  assert.deepEqual(tree.emptyDirs, ["backend/app/vendor"]);
});

/** Every file outside `.git` and `.pal` with its content hash, and the git state. */
function snapshot(root: string): string {
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(join(root, dir)).sort()) {
      const path = dir ? `${dir}/${name}` : name;
      if (path === ".git" || path === ".pal") continue;
      if (statSync(join(root, path)).isDirectory()) visit(path);
      else files.push(`${path} ${createHash("sha256").update(readFileSync(join(root, path))).digest("hex")}`);
    }
  };
  visit("");
  const index = createHash("sha256").update(readFileSync(join(root, ".git", "index"))).digest("hex");
  return [
    ...files,
    `index ${index}`,
    git(root, "--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignored")
      .split("\n")
      .filter((line) => !line.includes(" .pal/"))
      .join("\n"),
    git(root, "for-each-ref"),
    git(root, "stash", "list"),
    git(root, "rev-parse", "HEAD"),
  ].join("\n");
}

test("building a base changes no file outside .pal/ and no git state", async (t) => {
  const { root, shas } = project(t);
  write(root, { "backend/app/orders.py": "def place(order): ...\n", "notes.txt": "untracked\n" });
  git(root, "add", "backend/app/orders.py");
  const before = snapshot(root);
  for (const ref of [...shas, "HEAD", "main~1"]) await loadBase(root, { ref, install: offline });
  assert.equal(snapshot(root), before);
});

test("a second base of the same commit reads the cache: nothing is read from git, and the mapping is the same", async (t) => {
  const { root, shas } = project(t);
  const fresh = await loadBase(root, { ref: shas[1]!, install: offline });
  assert.equal(fresh.cached, false);
  assert.ok((fresh.mapping!.workspace.tree as CommitFiles).fetched.size > 0);
  const cached = await loadBase(root, { ref: shas[1]!, install: offline });
  assert.equal(cached.cached, true);
  assert.equal((cached.mapping!.workspace.tree as CommitFiles).fetched.size, 0, "no file content read from git, so nothing scanned");
  assert.equal(facts(cached.mapping!), facts(fresh.mapping!));

  const file = join(root, BASE_CACHE_DIR, `${shas[1]}.json`);
  const entry = JSON.parse(readFileSync(file, "utf8")) as { palCli: string; texts: Record<string, string> };
  writeFileSync(file, JSON.stringify({ ...entry, palCli: "0.0.0-other" }));
  assert.equal((await loadBase(root, { ref: shas[1]!, install: offline })).cached, false, "another pal-cli version is rebuilt");
  assert.equal((await loadBase(root, { ref: shas[1]!, install: offline })).cached, true, "and written again");
  writeFileSync(file, JSON.stringify({ ...entry, texts: { ...entry.texts, "pal.toml": "changed" } }));
  assert.equal((await loadBase(root, { ref: shas[1]!, install: offline })).cached, false, "an entry whose pal.toml does not match its key is rebuilt");
  writeFileSync(file, "{ not json");
  const rebuilt = await loadBase(root, { ref: shas[1]!, install: offline });
  assert.equal(rebuilt.cached, false);
  assert.equal(facts(rebuilt.mapping!), facts(fresh.mapping!));
});

test("the cache keeps the most recently used entries", async (t) => {
  const { root, shas } = project(t);
  const dir = join(root, BASE_CACHE_DIR);
  mkdirSync(dir, { recursive: true });
  const old = new Date(Date.now() - 3_600_000);
  await loadBase(root, { ref: shas[1]!, install: offline });
  const { schema, palCli } = JSON.parse(readFileSync(join(dir, `${shas[1]}.json`), "utf8")) as { schema: string; palCli: string };
  for (let index = 0; index < BASE_CACHE_SIZE + 2; index++) {
    const path = join(dir, `${String(index).padStart(40, "0")}.json`);
    writeFileSync(path, JSON.stringify({ schema, palCli, scans: [] }));
    utimesSync(path, old, old);
  }
  await loadBase(root, { ref: shas[0]!, install: offline });
  const kept = readdirSync(dir).filter((name) => name.endsWith(".json"));
  assert.equal(kept.length, BASE_CACHE_SIZE);
  assert.ok(kept.includes(`${shas[0]}.json`));
});

test("E005: an explicit ref that names no commit", async (t) => {
  const { root } = project(t);
  for (const ref of ["nope", "-x", "main~9"]) {
    const base = await loadBase(root, { ref, install: offline });
    assert.equal(base.mapping, null);
    assert.deepEqual(base.diagnostics.map(({ code, file }) => [code, file]), [["E005", undefined]], ref);
    assert.match(base.diagnostics[0]!.message, /names no commit/);
  }
});

test("legacy base configuration does not select an audit ref", async (t) => {
  const { root, shas } = project(t);
  write(root, { "pal.toml": `[base]\nref = "missing"\n\n${toml(BACKEND)}` });
  const head = await loadBase(root, { install: offline });
  assert.deepEqual([head.ref, head.commit], ["HEAD", shas[2]]);
});

test("W001 without git; an empty base before the first commit and for a commit without pal.toml", async (t) => {
  const plain = repository(t, { "pal.toml": toml(BACKEND), "backend/app/x.py": "" });
  const none = await loadBase(plain, { install: offline });
  assert.deepEqual([none.commit, none.mapping, none.diagnostics.map(({ code }) => code)], [null, null, ["W001"]]);

  const unborn = repository(t, { "pal.toml": toml(BACKEND), "backend/app/x.py": "" });
  git(unborn, "init", "--quiet", "--initial-branch=main");
  const fresh = await loadBase(unborn, { install: offline });
  assert.deepEqual([fresh.commit, fresh.mapping, fresh.diagnostics], [null, null, []]);

  const adopted = repository(t, {});
  const [before] = commits(adopted, [{ "backend/app/x.py": "def x(): ...\n" }, { "pal.toml": toml(BACKEND), "pal/backend/x.pal": "routine x()\n" }]);
  const early = await loadBase(adopted, { ref: before!, install: offline });
  assert.deepEqual([early.commit, early.mapping, early.diagnostics], [before, null, []]);
});
