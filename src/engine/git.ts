import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { type Kind, RepoFiles } from "../config/files.js";

/** A file of a commit: its git object id. */
export interface CommitEntry {
  path: string;
  oid: string;
}

/** Runs a read-only git command in `root`; `null` when git is missing or the command fails. */
function git(root: string, args: readonly string[], input?: string): Buffer | null {
  const result = spawnSync("git", args, { cwd: root, input, maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "ignore"] });
  return result.error || result.status !== 0 ? null : result.stdout;
}

/**
 * Commits that touched each file in the last `days` days, by path relative to `root`; `null` when `root` is in
 * no repository or git is missing. Read-only history, for survey's churn signal.
 */
export function fileChurn(root: string, days: number): Map<string, number> | null {
  if (!isRepository(root)) return null;
  const out = git(root, ["log", `--since=${days}.days`, "--relative", "--name-only", "--format=", "--no-renames"]);
  if (out === null) return null;
  const counts = new Map<string, number>();
  for (const line of out.toString("utf8").split("\n")) if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/** Whether `root` is inside a git working tree. */
export function isRepository(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"])?.toString("utf8").trim() === "true";
}

/**
 * Whether Git ignores a path of the project (`git check-ignore`); `false` outside a repository or without git. Read-only.
 */
export function ignoredByGit(root: string, path: string): boolean {
  const result = spawnSync("git", ["check-ignore", "-q", path], { cwd: root, stdio: "ignore" });
  return !result.error && result.status === 0;
}

/** The branch HEAD is on; `null` when detached, outside a repository or without git. Read-only. */
export function currentBranch(root: string): string | null {
  return git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])?.toString("utf8").trim() || null;
}

/** Whether the working tree differs from HEAD (tracked or untracked files); `null` outside a repository. Read-only. */
export function isDirty(root: string): boolean | null {
  const out = git(root, ["status", "--porcelain", "--untracked-files=normal"]);
  return out === null ? null : out.toString("utf8").trim().length > 0;
}

/**
 * The commit sha `ref` names: `"unborn"` when `ref` is `HEAD` of a
 * repository with no commit yet, `null` when it names no commit.
 */
export function resolveCommit(root: string, ref: string): string | "unborn" | null {
  if (ref.startsWith("-")) return null;
  const sha = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])?.toString("utf8").trim();
  if (sha) return sha;
  if (ref === "HEAD" && git(root, ["symbolic-ref", "--quiet", "HEAD"]) !== null) return "unborn";
  return null;
}

/**
 * The files of one commit below `root`, read from git and never checked out
 *. Symbolic links are followed as a checkout's file system
 * follows them; a submodule is an empty directory, as a checkout without
 * `git submodule update` leaves it.
 */
export class CommitFiles extends RepoFiles {
  readonly commit: string;
  readonly entries: readonly CommitEntry[];
  /** Symbolic links by path, with their target as written. */
  readonly links: ReadonlyMap<string, string>;
  /** Files whose content was read from git, for the cache and its tests. */
  readonly fetched = new Set<string>();
  readonly #oids = new Map<string, string>();
  readonly #dirs = new Map<string, Map<string, Kind>>([[".", new Map()]]);
  readonly #contents = new Map<string, Buffer>();

  /** From a known listing, with contents already known; anything else is read from git by its object id. */
  constructor(
    root: string,
    commit: string,
    entries: readonly CommitEntry[],
    dirs: readonly string[] = [],
    contents: ReadonlyMap<string, Buffer> = new Map(),
    links: ReadonlyMap<string, string> = new Map(),
  ) {
    super(root);
    this.commit = commit;
    this.entries = entries;
    this.links = links;
    for (const dir of dirs) this.#add(dir, "dir");
    for (const { path, oid } of entries) {
      this.#oids.set(path, oid);
      this.#add(path, "file");
    }
    for (const [path, content] of contents) this.#contents.set(path, content);
    for (const path of links.keys()) {
      const target = this.#resolve(path);
      const kind = target === null ? null : this.#oids.has(target) ? "file" : this.#dirs.has(target) ? "dir" : null;
      if (kind) this.#add(path, kind, false);
    }
  }

  /** Lists `commit` with `git ls-tree`; `null` when git cannot. */
  static list(root: string, commit: string): CommitFiles | null {
    const out = git(root, ["ls-tree", "-r", "-z", commit]);
    if (out === null) return null;
    const entries: CommitEntry[] = [];
    const submodules: string[] = [];
    const links: CommitEntry[] = [];
    for (const line of out.toString("utf8").split("\0")) {
      const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(line);
      if (!match) continue;
      const [, mode, type, oid, path] = match;
      if (type === "commit") submodules.push(path!);
      else if (type === "blob") (mode === "120000" ? links : entries).push({ path: path!, oid: oid! });
    }
    const targets = new CommitFiles(root, commit, links);
    targets.prefetch(links.map(({ path }) => path));
    const written = new Map(links.flatMap(({ path }) => {
      const target = targets.content(path)?.toString("utf8");
      return target === undefined ? [] : [[path, target] as const];
    }));
    return new CommitFiles(root, commit, entries, submodules, new Map(), written);
  }

  /** The listed path a path names once its links are followed; `null` when a link leaves the root or loops. */
  #resolve(path: string): string | null {
    let segments = path.split("/");
    for (let hops = 0, at = 0; at < segments.length; at++) {
      const prefix = segments.slice(0, at + 1).join("/");
      const target = this.links.get(prefix);
      if (target === undefined) continue;
      if (++hops > 40 || target.startsWith("/")) return null;
      const joined = posix.normalize(posix.join(posix.dirname(prefix), target, ...segments.slice(at + 1)));
      if (joined === ".." || joined.startsWith("../")) return null;
      segments = joined === "." ? [] : joined.split("/");
      at = -1;
    }
    return segments.join("/") || ".";
  }

  /** The directories that hold no file: submodules. */
  get emptyDirs(): string[] {
    return [...this.#dirs].filter(([, listing]) => listing.size === 0).map(([dir]) => dir).filter((dir) => dir !== ".");
  }

  override read(path: string): Buffer | null {
    const listed = this.#listed(path);
    if (listed === null) return null;
    if (!this.#contents.has(listed)) this.prefetch([path]);
    return this.#contents.get(listed) ?? null;
  }

  /** Reads every listed file not yet read in one `git cat-file --batch`. */
  override prefetch(paths: readonly string[]): void {
    const wanted = [...new Set(paths.map((path) => this.#listed(path)))].filter((path): path is string => path !== null && !this.#contents.has(path) && this.#oids.has(path));
    if (wanted.length === 0) return;
    const out = git(this.root, ["cat-file", "--batch"], `${wanted.map((path) => this.#oids.get(path)).join("\n")}\n`);
    if (out === null) return;
    const blobs = new Map<string, Buffer>();
    let at = 0;
    while (at < out.length) {
      const newline = out.indexOf(0x0a, at);
      const [oid, type, size] = out.subarray(at, newline).toString("utf8").split(" ");
      at = newline + 1;
      if (type !== "blob") continue;
      const length = Number(size);
      blobs.set(oid!, out.subarray(at, at + length));
      at += length + 1;
    }
    for (const path of wanted) {
      const blob = blobs.get(this.#oids.get(path)!);
      if (blob) {
        this.#contents.set(path, blob);
        this.fetched.add(path);
      }
    }
  }

  /** A listed file's git object id, following links; `null` for anything else. */
  oid(path: string): string | null {
    const listed = this.#listed(path);
    return listed === null ? null : (this.#oids.get(listed) ?? null);
  }

  /** A file's content if it was read; for the cache. */
  content(path: string): Buffer | undefined {
    const listed = this.#listed(path);
    return listed === null ? undefined : this.#contents.get(listed);
  }

  protected override listing(dir: string): Map<string, Kind> {
    const listed = this.links.size === 0 ? dir : this.#resolve(dir);
    return new Map((listed === null ? undefined : this.#dirs.get(listed)) ?? []);
  }

  /** The listed path behind `path`, following links. */
  #listed(path: string): string | null {
    return this.links.size === 0 ? path : this.#resolve(path);
  }

  /** Lists a path in its parent directories; a link's target directory keeps its own listing. */
  #add(path: string, kind: Kind, own = true): void {
    const segments = path.split("/");
    for (let depth = 0; depth < segments.length; depth++) {
      const parent = depth === 0 ? "." : segments.slice(0, depth).join("/");
      const name = segments[depth]!;
      const entry = depth === segments.length - 1 ? kind : "dir";
      let listing = this.#dirs.get(parent);
      if (!listing) this.#dirs.set(parent, (listing = new Map()));
      listing.set(name, entry);
      const full = segments.slice(0, depth + 1).join("/");
      if (entry === "dir" && (own || depth < segments.length - 1) && !this.#dirs.has(full)) this.#dirs.set(full, new Map());
    }
  }
}
