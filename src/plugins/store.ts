import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { type Kind, KINDS } from "./kinds.js";

/** A plugin package pinned to an exact version in `pal.toml`. */
export interface Pin {
  package: string;
  version: string;
}

/** Installs an npm spec into the store and returns what was installed. */
export type Installer = (spec: string, home: string) => Pin;

/** `$PAL_HOME`, else `~/.pal`: the user-level home of the plugin store. */
export function palHome(): string {
  return process.env["PAL_HOME"] ?? join(homedir(), ".pal");
}

/** `<home>/plugins/<kind>`: the pinned versions of a kind, and its global plugins by id. */
export function kindDir(kind: Kind, home: string): string {
  return join(home, "plugins", kind);
}

/** Where a pinned package lives: `<home>/plugins/<kind>/<package>@<version>/node_modules/<package>`. */
export function pinnedDir(kind: Kind, pin: Pin, home: string): string {
  return join(pinnedStore(kind, pin, home), "node_modules", ...pin.package.split("/"));
}

/**
 * The store folder of a pin, `<home>/plugins/<kind>/<package>@<version>`. The store holds a package once: a package
 * that lists several plugins (`plugins` in its manifest), installed under the kind of one of them, serves the others
 * from there. Where nothing is installed yet, the kind's own folder, where it will be installed.
 */
export function pinnedStore(kind: Kind, pin: Pin, home: string): string {
  const own = join(kindDir(kind, home), `${pin.package}@${pin.version}`);
  if (existsSync(own)) return own;
  for (const other of KINDS) {
    if (other === kind) continue;
    const there = join(kindDir(other, home), `${pin.package}@${pin.version}`);
    const file = join(there, "node_modules", ...pin.package.split("/"), "package.json");
    if (existsSync(file) && listsPlugins(file)) return there;
  }
  return own;
}

/** Whether a package's manifest lists its plugins (`"pal": {"plugins": [...]}`). */
function listsPlugins(file: string): boolean {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { pal?: { plugins?: unknown } };
    return Array.isArray(data.pal?.plugins);
  } catch {
    return false;
  }
}

/** A global, unpublished plugin: `<home>/plugins/<kind>/<id>/`. */
export function globalDir(kind: Kind, id: string, home: string): string {
  return join(kindDir(kind, home), id);
}

/** Runs `npm install` of one spec into a fresh work directory under `parent`, without install scripts. */
function npmInstall(spec: string, parent: string): { work: string; name: string; version: string } {
  mkdirSync(parent, { recursive: true });
  const work = mkdtempSync(join(parent, ".install-"));
  try {
    writeFileSync(join(work, "package.json"), `${JSON.stringify({ private: true })}\n`);
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    execFileSync(npm, ["install", "--ignore-scripts", "--install-links", "--no-audit", "--no-fund", "--save-exact", "--loglevel=error", spec], {
      cwd: work,
      stdio: ["ignore", "ignore", "pipe"],
      shell: process.platform === "win32",
    });
    const dependencies = (JSON.parse(readFileSync(join(work, "package.json"), "utf8")) as { dependencies?: Record<string, string> }).dependencies ?? {};
    const name = Object.keys(dependencies)[0];
    if (name === undefined) throw new Error(`npm installed nothing for ${spec}`);
    const { version } = JSON.parse(readFileSync(join(work, "node_modules", ...name.split("/"), "package.json"), "utf8")) as { version: string };
    return { work, name, version };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

/** Installs one registry package with npm into the kind's store, without running install scripts; each version is kept once. */
export function npmInstaller(kind: Kind): Installer {
  return (spec, home) => {
    const store = kindDir(kind, home);
    const { work, name, version } = npmInstall(spec, store);
    try {
      const target = join(store, `${name}@${version}`);
      if (!existsSync(target)) {
        mkdirSync(dirname(target), { recursive: true });
        renameSync(work, target);
      }
      return { package: name, version };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };
}

/** Unpacks a folder or tarball into a plugin folder; returns the package's name and version. */
export type Unpacker = (spec: string, home: string, target: string) => Pin;

/**
 * Unpacks a folder or tarball with npm (no install scripts) into `target`, replacing what was there: the package's
 * own files, with its dependencies in `target/node_modules/`, as a local plugin folder holds them.
 */
export function npmUnpacker(): Unpacker {
  return (spec, home, target) => {
    const { work, name, version } = npmInstall(spec, join(home, "plugins"));
    try {
      const modules = join(work, "node_modules");
      rmSync(target, { recursive: true, force: true });
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(modules, ...name.split("/")), target, { recursive: true, verbatimSymlinks: true });
      for (const entry of readdirSync(modules)) {
        if (entry.startsWith(".")) continue;
        const scoped = entry.startsWith("@") ? readdirSync(join(modules, entry)).map((inner) => `${entry}/${inner}`) : [entry];
        for (const dependency of scoped) {
          if (dependency === name) continue;
          cpSync(join(modules, ...dependency.split("/")), join(target, "node_modules", ...dependency.split("/")), { recursive: true, verbatimSymlinks: true });
        }
      }
      return { package: name, version };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };
}

/**
 * The hash of a plugin folder's files: every file and link below it, by relative path and content, its
 * dependencies in `node_modules` and hidden files included. Left out: `.git` (a plugin may not import from it) and
 * npm's own `.package-lock.json` (metadata that names a temporary folder). Anything that can run counts, so a
 * changed file changes the hash, and trust must be given again. Each entry is length-prefixed, so no two folders
 * share a hash.
 */
export function filesHash(dir: string): string {
  const hash = createHash("sha256");
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(current, entry.name);
      const name = Buffer.from(relative(dir, path).split(sep).join("/"));
      const add = (type: string, content: Buffer) => hash.update(`${type} ${name.length} `).update(name).update(` ${content.length} `).update(content);
      if (entry.isDirectory()) {
        if (entry.name !== ".git") visit(path);
      } else if (entry.isSymbolicLink()) {
        add("link", Buffer.from(readlinkSync(path)));
      } else if (entry.isFile() && entry.name !== ".package-lock.json") {
        add("file", readFileSync(path));
      }
    }
  };
  visit(dir);
  return hash.digest("hex");
}

function projectKey(root: string): string {
  return createHash("sha256").update(realpathSync(root)).digest("hex");
}

/**
 * What was trusted: an exact pin with the hash of its installed files, or the hash of a local or global plugin's
 * files; for an analyzer, also the program it runs (a preinstalled analyzer records only that); for a hub, the address
 * the project approved (a preinstalled hub plugin records only that).
 */
export type TrustRecord = ({ pin: Pin; hash: string } | { hash: string } | { preinstalled: true }) & { command?: readonly string[]; address?: string };

/** Where a trusted plugin came from: each origin of one id has its own record, so trusting one never revokes another. */
export type TrustOrigin = "local" | "pinned" | "global" | "preinstalled";

function recordPath(root: string, kind: Kind, id: string, origin: TrustOrigin, home: string): string {
  return join(home, "trusted-plugins", projectKey(root), kind, `${id}.${origin}`);
}

export function readTrust(root: string, kind: Kind, id: string, origin: TrustOrigin, home: string): TrustRecord | null {
  try {
    const data = JSON.parse(readFileSync(recordPath(root, kind, id, origin, home), "utf8")) as Partial<{ pin: Pin; hash: string; preinstalled: true; command: unknown; address: unknown }>;
    const command = {
      ...(Array.isArray(data.command) && data.command.every((part) => typeof part === "string") ? { command: data.command as string[] } : {}),
      ...(typeof data.address === "string" ? { address: data.address } : {}),
    };
    if (data.pin && typeof data.pin.package === "string" && typeof data.pin.version === "string") {
      // A pin trusted before its files were hashed is trusted no more: its installed copy could have changed.
      return typeof data.hash === "string" ? { pin: data.pin, hash: data.hash, ...command } : null;
    }
    if (typeof data.hash === "string") return { hash: data.hash, ...command };
    if (data.preinstalled === true) return { preinstalled: true, ...command };
  } catch {
    // No record, or one that cannot be read: not trusted.
  }
  return null;
}

/** The trust record of this pin for `<kind>/<id>`, when it names this exact version; its files hash is checked by the caller. */
export function pinTrust(root: string, kind: Kind, id: string, pin: Pin, home: string): { pin: Pin; hash: string } | null {
  const record = readTrust(root, kind, id, "pinned", home);
  return record !== null && "pin" in record && record.pin.package === pin.package && record.pin.version === pin.version ? record : null;
}

/** Records trust in this project for `<kind>/<id>` from one origin. */
export function writeTrust(root: string, kind: Kind, id: string, origin: TrustOrigin, record: TrustRecord, home = palHome()): void {
  const path = recordPath(root, kind, id, origin, home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}
