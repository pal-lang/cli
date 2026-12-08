import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LANG_CONTRACT } from "../src/language/contract.js";
import { filesHash, writeTrust } from "../src/plugins/store.js";

/** What must stop before a test's repositories are removed (a language server it started), by test. */
export const stopsBefore = new WeakMap<TestContext, (() => Promise<void>)[]>();

/** A temporary repository with these files; a path ending in `/` is an empty directory. Removed after the test. */
export function repository(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pal-repo-"));
  // After hooks run in the order they were registered, so this one runs before the shutdown of a language server the
  // test started here: those servers are stopped first (a server left writing its .pal/ cache made the removal throw,
  // which skipped the shutdown and left the server, and the test run, alive). The retries cover a last write.
  t.after(async () => {
    for (const stop of stopsBefore.get(t) ?? []) await stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  for (const [path, text] of Object.entries(files)) {
    if (path.endsWith("/")) {
      mkdirSync(join(root, path), { recursive: true });
      continue;
    }
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** Git without the user's configuration, and with a fixed identity. */
export const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull,
  GIT_AUTHOR_NAME: "PAL test",
  GIT_AUTHOR_EMAIL: "test@pal.invalid",
  GIT_COMMITTER_NAME: "PAL test",
  GIT_COMMITTER_EMAIL: "test@pal.invalid",
};

export function git(root: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: ENV });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes these files; `null` removes one. */
export function write(root: string, files: Record<string, string | null>): void {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) rmSync(join(root, path), { force: true });
    else {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  }
}

/** Commits each step's files in turn and returns the commit shas. */
export function commits(root: string, steps: Record<string, string | null>[]): string[] {
  git(root, "init", "--quiet", "--initial-branch=main");
  return steps.map((files, index) => {
    write(root, files);
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--allow-empty", "--message", `step ${index + 1}`);
    return git(root, "rev-parse", "HEAD");
  });
}

/** `pal.toml` with one `[[sources]]` table per entry. */
export function toml(...sources: Record<string, string | string[]>[]): string {
  return sources
    .map((source) =>
      ["[[sources]]", ...Object.entries(source).map(([key, value]) => key === "language" ? `languages = ${JSON.stringify([value])}` : `${key} = ${JSON.stringify(value)}`)].join("\n"),
    )
    .join("\n\n")
    .concat("\n");
}

export const BACKEND = { alias: "backend", pal: "pal/backend", path: "backend/app", language: "python" };
export const WEB = { alias: "web", pal: "pal/web", path: "frontend/src", language: "typescript" };

/** An installer for tests that never reaches npm. */
export const offline = (): never => {
  throw new Error("offline in tests");
};

export interface FakeAdapter {
  name: string;
  version: string;
  contract?: number;
  languages: string[];
  /** The extension the adapter's module candidates use. */
  extension: string;
  /** `spec`: the default export is an `AdapterSpec` over the Python grammar, with one query; else a factory that cannot scan. */
  form?: "factory" | "spec";
}

/** The Python grammar the preinstalled adapter ships, for spec-form test adapters. */
export const PYTHON_GRAMMAR = fileURLToPath(new URL("../../grammar/python.wasm", import.meta.resolve("@pal-lang/lang-python")));

/** Writes a minimal adapter package: its declaration, and a plain JavaScript factory or spec. */
export function adapterPackage(dir: string, adapter: FakeAdapter): void {
  mkdirSync(dir, { recursive: true });
  const manifest = { name: adapter.name, version: adapter.version, type: "module", exports: "./index.js", pal: { plugin: 1, kind: "lang", id: adapter.languages[0], contract: adapter.contract ?? LANG_CONTRACT, languages: adapter.languages } };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest)}\n`);
  if (adapter.form === "spec") {
    writeFileSync(
      join(dir, "index.js"),
      `export default ${JSON.stringify(adapter.languages)}.map((languageId) => ({
  languageId,
  fileExtensions: [${JSON.stringify(adapter.extension)}],
  lineComment: "#",
  grammar: ${JSON.stringify(PYTHON_GRAMMAR)},
  queries: "(function_definition name: (identifier) @name) @definition.function",
  layout: { blocks: ["module", "block"], clauses: [] },
  moduleFiles: ["{path}${adapter.extension}"],
  topic: "# lang/" + languageId,
}));\n`,
    );
    return;
  }
  writeFileSync(
    join(dir, "index.js"),
    `export default async () => ${JSON.stringify(adapter.languages)}.map((languageId) => ({
  languageId,
  fileExtensions: [${JSON.stringify(adapter.extension)}],
  lineComment: "//",
  features: [],
  receivers: [],
  moduleCandidates: (path) => [path + ${JSON.stringify(adapter.extension)}],
  importCandidates: () => [],
  builtins: [],
  scan: () => { throw new Error("not scanned in these tests"); },
  languageTopic: () => "# lang/" + languageId,
}));\n`,
  );
}

/** A temporary adapter store holding these packages, laid out as `pal-cli` installs them. */
export function store(t: TestContext, adapters: FakeAdapter[]): string {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const adapter of adapters) adapterPackage(join(home, "plugins", "lang", `${adapter.name}@${adapter.version}`, "node_modules", adapter.name), adapter);
  return home;
}

/**
 * Trusts a pinned language plugin in this project, its id taken from a `pal-plugin-lang-<id>` package name, by the
 * hash of what the store installed for it; a pin not installed yet is trusted by the files `installs` will make.
 */
export function trustAdapter(root: string, pin: { package: string; version: string }, home: string, installs?: FakeAdapter): void {
  const modules = join(home, "plugins", "lang", `${pin.package}@${pin.version}`, "node_modules");
  let hash = "not installed";
  if (existsSync(modules)) hash = filesHash(modules);
  else if (installs) {
    const scratch = mkdtempSync(join(tmpdir(), "pal-package-"));
    adapterPackage(join(scratch, "node_modules", pin.package), installs);
    hash = filesHash(join(scratch, "node_modules"));
    rmSync(scratch, { recursive: true, force: true });
  }
  writeTrust(root, "lang", pin.package.replace(/^pal-(?:adapter|plugin-lang)-/, ""), "pinned", { pin, hash }, home);
}

/** The record files a project holds (`.pal-record` under its PAL folders), as repository paths, sorted. */
export function recordPaths(root: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    let names: import("node:fs").Dirent[];
    try { names = readdirSync(join(root, folder), { withFileTypes: true }); } catch { return; }
    for (const item of names) {
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory() && item.name !== ".pal" && item.name !== ".git" && item.name !== "node_modules") walk(path);
      else if (item.name === ".pal-record") found.push(path);
    }
  };
  walk("");
  return found.sort();
}
/** Every record line of a project, its files in order: what tests read instead of one record file. */
export function recordOnDisk(root: string): string {
  return recordPaths(root).map((path) => readFileSync(join(root, path), "utf8")).join("");
}
