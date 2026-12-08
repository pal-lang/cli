import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import ignore, { type Ignore } from "ignore";

export type Kind = "file" | "dir";

/** The rules of one directory's `.gitignore`, which apply to paths below it. */
interface IgnoreFile {
  dir: string;
  rules: Ignore;
}

/**
 * The repository's files, read by exact name. A path exists only if every
 * segment matches a directory listing exactly, so a case-insensitive file
 * system gives the same answers as a case-sensitive one. Paths are
 * repository-relative and use `/`; `.` is the root. These are the working
 * tree's files; a subclass reads another tree, such as a commit, by
 * overriding `listing` and `read`.
 */
export class RepoFiles {
  readonly root: string;
  readonly #listings = new Map<string, Map<string, Kind>>();
  readonly #ignoreFiles = new Map<string, { text: string; file: IgnoreFile }>();

  constructor(root: string) {
    this.root = root;
  }

  /** A file's content; `null` when it cannot be read. */
  read(path: string): Buffer | null {
    try {
      return readFileSync(join(this.root, path));
    } catch {
      return null;
    }
  }

  /** Reads these files ahead of `read`, where a tree reads faster in one go. */
  prefetch(_paths: readonly string[]): void {}

  kind(path: string): Kind | null {
    if (path === ".") return "dir";
    let dir = ".";
    let kind: Kind | null = "dir";
    for (const segment of path.split("/")) {
      if (kind !== "dir") return null;
      kind = this.#list(dir).get(segment) ?? null;
      dir = dir === "." ? segment : `${dir}/${segment}`;
    }
    return kind;
  }

  isIgnoredFile(path: string): boolean {
    return ignored(this.#ancestorRules(path), path);
  }

  /** Read an associated file without following a link outside the source. */
  readAssociated(path: string, sourcePath: string): Buffer | null {
    if (path.split("/").includes(".git")) return null;
    try {
      const source = realpathSync.native(join(this.root, sourcePath));
      const file = realpathSync.native(join(this.root, path));
      if (!file.startsWith(source.endsWith("/") ? source : source + "/") ||
        this.kind(path) !== "file" || ignored(this.#ancestorRules(path), path)) return null;
      return this.read(path);
    } catch {
      return null;
    }
  }

  /**
   * Every file under `dir` whose name ends with one of `extensions`, sorted.
   * `.git` and whatever a `.gitignore` of the repository ignores are skipped,
   * read without git. `skip` leaves out more directories, by path.
   */
  walk(dir: string, extensions: string | readonly string[], skip: (path: string) => boolean = () => false): string[] {
    if (this.kind(dir) !== "dir") return [];
    const endings = typeof extensions === "string" ? [extensions] : extensions;
    const found: string[] = [];
    const visit = (current: string, rules: readonly IgnoreFile[]): void => {
      const own = this.#ignoreFile(current);
      const active = own ? [...rules, own] : rules;
      for (const [name, kind] of this.#list(current)) {
        const path = current === "." ? name : `${current}/${name}`;
        if (name === ".git" || ignored(active, kind === "dir" ? `${path}/` : path) || (kind === "dir" && skip(path))) continue;
        if (kind === "dir") visit(path, active);
        else if (endings.some((ending) => name.endsWith(ending))) found.push(path);
      }
    };
    visit(dir, this.#ancestorRules(dir));
    return found.sort();
  }

  /**
   * Every file under `dir`, sorted, and apart from them what a `.gitignore` ignores: an ignored directory is
   * listed once with a trailing `/` and not entered. `.git` is skipped, and `skip` leaves out more directories.
   */
  walkAll(dir: string, skip: (path: string) => boolean = () => false): { files: string[]; ignored: string[] } {
    const files: string[] = [];
    const ignoredPaths: string[] = [];
    if (this.kind(dir) !== "dir") return { files, ignored: ignoredPaths };
    const visit = (current: string, rules: readonly IgnoreFile[]): void => {
      const own = this.#ignoreFile(current);
      const active = own ? [...rules, own] : rules;
      for (const [name, kind] of this.#list(current)) {
        const path = current === "." ? name : `${current}/${name}`;
        if (name === ".git" || (kind === "dir" && skip(path))) continue;
        if (ignored(active, kind === "dir" ? `${path}/` : path)) ignoredPaths.push(kind === "dir" ? `${path}/` : path);
        else if (kind === "dir") visit(path, active);
        else files.push(path);
      }
    };
    visit(dir, this.#ancestorRules(dir));
    return { files: files.sort(), ignored: ignoredPaths.sort() };
  }

  /** The `.gitignore` rules of the directories above `dir`, outermost first. */
  #ancestorRules(dir: string): IgnoreFile[] {
    if (dir === ".") return [];
    const segments = dir.split("/");
    const rules: IgnoreFile[] = [];
    for (let depth = 0; depth < segments.length; depth++) {
      const own = this.#ignoreFile(depth === 0 ? "." : segments.slice(0, depth).join("/"));
      if (own) rules.push(own);
    }
    return rules;
  }

  #ignoreFile(dir: string): IgnoreFile | null {
    if (this.#list(dir).get(".gitignore") !== "file") return null;
    const text = this.read(dir === "." ? ".gitignore" : `${dir}/.gitignore`)?.toString("utf8");
    if (text === undefined) return null;
    // Compiled once per directory and text: every path asked below it uses the same rules.
    const known = this.#ignoreFiles.get(dir);
    if (known?.text === text) return known.file;
    const file = { dir, rules: ignore().add(text) };
    this.#ignoreFiles.set(dir, { text, file });
    return file;
  }

  #list(dir: string): Map<string, Kind> {
    let listing = this.#listings.get(dir);
    if (!listing) this.#listings.set(dir, (listing = this.listing(dir)));
    return listing;
  }

  /** The entries of one directory by exact name; empty when it cannot be read. */
  protected listing(dir: string): Map<string, Kind> {
    const listing = new Map<string, Kind>();
    let entries: import("node:fs").Dirent[] = [];
    try {
      entries = readdirSync(join(this.root, dir), { withFileTypes: true });
    } catch {
      // An unreadable directory has no entries.
    }
    for (const entry of entries) {
      let kind: Kind | null = entry.isDirectory() ? "dir" : entry.isFile() ? "file" : null;
      if (entry.isSymbolicLink()) {
        try {
          kind = statSync(join(this.root, dir, entry.name)).isDirectory() ? "dir" : "file";
        } catch {
          kind = null;
        }
      }
      if (kind) listing.set(entry.name, kind);
    }
    return listing;
  }
}

/** Whether the innermost `.gitignore` that decides `path` ignores it; a later file's negation re-includes. */
function ignored(rules: readonly IgnoreFile[], path: string): boolean {
  let result = false;
  for (const { dir, rules: file } of rules) {
    const relative = dir === "." ? path : path.slice(dir.length + 1);
    const { ignored: hit, unignored } = file.test(relative);
    if (hit) result = true;
    else if (unignored) result = false;
  }
  return result;
}

/** A path as written in `pal.toml`, normalised; `null` when it leaves the repository. */
export function repoPath(value: string): string | null {
  const slashed = value.replaceAll("\\", "/");
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) return null;
  const normal = posix.normalize(slashed).replace(/\/+$/, "") || ".";
  return normal === ".." || normal.startsWith("../") ? null : normal;
}

/**
 * Whether a `[[sources]] exclude` glob covers a path. `**` also reaches hidden folders (`docs/**` covers
 * `docs/.vitepress/theme.ts`): an exclude means the whole folder, as a reader expects.
 */
export function excludedBy(path: string, glob: string): boolean {
  if (matchesGlob(path, glob)) return true;
  return glob.includes("**") && matchesGlob(path.split("/").map((part) => part.replace(/^\.+(?=.)/, "")).join("/"), glob);
}

/** Answers of `posix.matchesGlob` this run, by glob and path: Node compiles the glob on every call. */
const globAnswers = new Map<string, Map<string, boolean>>();

/** `posix.matchesGlob(path, glob)`, asked once per glob and path in a run. */
export function matchesGlob(path: string, glob: string): boolean {
  let answers = globAnswers.get(glob);
  if (!answers) globAnswers.set(glob, answers = new Map());
  let answer = answers.get(path);
  if (answer === undefined) answers.set(path, answer = posix.matchesGlob(path, glob));
  return answer;
}
