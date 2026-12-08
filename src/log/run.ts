/**
 * The command log: every pal-cli run in a PAL project leaves one file under `.pal/log/<UTC day>/<rid>.jsonl` with two
 * lines, `begin` (what was typed, and the ids) before the command does anything, and `end` (what was printed, how it
 * ended, how long it took) when the process exits. A file with a `begin` and no `end` is a run that was killed.
 * Local only; off with `PAL_LOG=0` or `.pal/log.json`. Logging never fails, slows or changes a command: every step
 * sits inside `try`, the first failure turns logging off for the run and is counted in `.pal/log/errors.json`, and
 * nothing about logging is printed.
 */
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { findRoot } from "../cli/root.js";
import { bind, type Binding, readFlows } from "./flows.js";
import { newRid, setCurrentTrace, type Trace } from "./ids.js";
import { Captured, captureWhenOpened, type StreamRecord } from "./capture.js";
import { appendRecord, capsOf, COMMAND_LOG, dayOf, isoOf, LOG_SCHEMA, logging, noteError, prune, startFile } from "./writer.js";

/** How long the prune after a run may take; the next run continues what is left. */
export const PRUNE_BUDGET_MS = 20;

/** The names of the environment variables a record lists when set (never their values). */
const NAMED = (name: string) => name.startsWith("PAL_") || name === "NO_COLOR" || name === "CI";

export interface Run {
  /** The run's ids (also `currentTrace()`). */
  readonly trace: Trace;
  /**
   * Binds the correlation and writes `begin`. `valueOptions` names every option that takes a value (`--root`,
   * `--note`), so the words of the command are read as the parser reads them.
   */
  begin(valueOptions: ReadonlySet<string>): Promise<void>;
  /** The command's own name as the parser resolved it (`hub task`), and whether `--json` was given. */
  command(name: string, json: boolean): void;
}

/** The value of an option in `argv` (`--root x` or `--root=x`); the last one given wins, as the parser does. */
export function optionValue(argv: readonly string[], name: string): string | null {
  let value: string | null = null;
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at]!;
    if (word === "--") break;
    if (word === name && at + 1 < argv.length) value = argv[++at]!;
    else if (word.startsWith(`${name}=`)) value = word.slice(name.length + 1);
  }
  return value;
}

/** The words of a command line that are not options or option values. */
export function commandWords(argv: readonly string[], valueOptions: ReadonlySet<string>): string[] {
  const words: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at]!;
    if (word === "--") {
      words.push(...argv.slice(at + 1));
      break;
    }
    if (word.startsWith("-") && word.length > 1) {
      if (!word.includes("=") && valueOptions.has(word)) at++;
      continue;
    }
    words.push(word);
  }
  return words;
}

/** Why a run's output is not kept: `lsp serve` speaks the editor protocol for hours; `log` would keep earlier logs. */
function skipped(words: readonly string[]): "protocol" | "log command" | null {
  if (words[0] === "lsp" && words[1] === "serve") return "protocol";
  if (words[0] === "log") return "log command";
  return null;
}

const GLOBAL_VALUES = new Set(["--root", "--for"]);

/**
 * Starts the run: the one call `main.ts` makes first. Puts the pass-through wrapper on both streams and the hook that
 * writes `end` at exit. Writes nothing yet: `begin` writes the first line.
 */
export function startRun(argv: readonly string[], env: NodeJS.ProcessEnv, cli: string, cwd = process.cwd()): Run {
  const rid = newRid();
  const trace: Trace = { rid, corr: rid, corrBy: "own", parent: null };
  setCurrentTrace(trace);
  const inert: Run = { trace, begin: async () => {}, command: () => {} };
  if (env["PAL_LOG"] === "0") return inert;
  try {
    return new CommandRun(argv, env, cli, cwd, trace);
  } catch {
    return inert;
  }
}

class CommandRun implements Run {
  readonly trace: Trace;
  readonly #argv: string[];
  readonly #env: NodeJS.ProcessEnv;
  readonly #cli: string;
  readonly #cwd: string;
  readonly #rootArg: string | null;
  readonly #skip: "protocol" | "log command" | null;
  readonly #out: Captured | null;
  readonly #err: Captured | null;
  readonly #started = new Date();
  #root: string;
  #file: string | null = null;
  #begun = false;
  #off = false;
  #ended = false;
  #binding: Binding | null = null;
  #command: string | null = null;
  #json: boolean | null = null;
  #signal: string | null = null;
  #outStream: () => NodeJS.WriteStream | null = () => null;
  #errStream: () => NodeJS.WriteStream | null = () => null;

  constructor(argv: readonly string[], env: NodeJS.ProcessEnv, cli: string, cwd: string, trace: Trace) {
    this.trace = trace;
    this.#argv = [...argv];
    this.#env = env;
    this.#cli = cli;
    this.#cwd = cwd;
    this.#rootArg = optionValue(argv, "--root");
    this.#root = findRoot(cwd, this.#rootArg ?? undefined);
    this.#skip = skipped(commandWords(argv, GLOBAL_VALUES));
    const cap = capsOf(env).streamKb * 1024;
    this.#out = this.#skip ? null : new Captured(cap);
    this.#err = this.#skip ? null : new Captured(cap);
    if (this.#out && this.#err) {
      this.#outStream = captureWhenOpened("stdout", this.#out);
      this.#errStream = captureWhenOpened("stderr", this.#err);
    }
    process.once("exit", (code) => this.#finish(code));
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        this.#signal = signal;
        // Alone, the run ends as the signal would end it; another listener (connect's) decides itself.
        if (process.listenerCount(signal) === 0) {
          this.#finish(null);
          process.kill(process.pid, signal);
        }
      });
    }
  }

  #folder(): string {
    return join(this.#root, COMMAND_LOG);
  }

  #fail(error: unknown): void {
    if (this.#off) return;
    this.#off = true;
    noteError(this.#folder(), error);
  }

  async begin(valueOptions: ReadonlySet<string>): Promise<void> {
    try {
      if (!logging(this.#root, this.#env)) return;
      const words = commandWords(this.#argv, valueOptions);
      const named = words[0] === "hub" && words[1] === "task" && words[2] !== undefined ? words[2] : null;
      let flows = null;
      try {
        flows = await readFlows(this.#root);
      } catch {
        flows = null;
      }
      this.#binding = bind({ rid: this.trace.rid, named, forRef: optionValue(this.#argv, "--for"), env: this.#env, flows, now: new Date() });
      Object.assign(this.trace, { corr: this.#binding.corr, corrBy: this.#binding.corrBy, parent: this.#binding.parent });
      setCurrentTrace(this.trace);
      this.#writeBegin(false);
    } catch (error) {
      this.#fail(error);
    }
  }

  command(name: string, json: boolean): void {
    this.#command = name;
    this.trace.command = name;
    this.#json = json;
  }

  #writeBegin(late: boolean): void {
    const binding = this.#binding;
    const record = {
      v: 1, t: "begin", schema: LOG_SCHEMA, log: "command",
      rid: this.trace.rid, corr: this.trace.corr, corr_by: this.trace.corrBy, parent: this.trace.parent,
      at: isoOf(this.#started), mono: ms(performance.now()), argv: this.#private(this.#argv), cwd: this.#private(relative(this.#root, this.#cwd) || "."),
      cli: this.#cli, node: process.versions.node, platform: process.platform, pid: process.pid, ppid: process.ppid,
      set: Object.keys(this.#env).filter(NAMED).filter((name) => this.#env[name] !== undefined).sort(),
      ...(binding?.flows ? { flows: binding.flows } : {}),
      ...(binding?.forUnknown ? { for_unknown: binding.forUnknown } : {}),
      ...(binding?.envInvalid ? { env_invalid: binding.envInvalid } : {}),
      ...(this.#skip ? { out_skipped: this.#skip } : {}),
      ...(late ? { late: true } : {}),
    };
    this.#file = startFile(this.#folder(), dayOf(this.#started), this.trace.rid, record);
    this.#begun = true;
  }

  #finish(code: number | null): void {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#off) return;
    try {
      if (!this.#begun) {
        // `init` made the project during this run: the file starts now, its first line still `begin`.
        this.#root = findRoot(this.#cwd, this.#rootArg ?? undefined);
        if (!logging(this.#root, this.#env)) return;
        this.#writeBegin(true);
      }
      const now = performance.now();
      const stream = (captured: Captured | null): StreamRecord | null => {
        if (!captured) return null;
        const record = captured.record();
        return { ...record, text: this.#private(record.text), ...(record.tail !== undefined ? { tail: this.#private(record.tail) } : {}) };
      };
      appendRecord(this.#file!, {
        v: 1, t: "end", rid: this.trace.rid, corr: this.trace.corr, at: isoOf(new Date()), mono: ms(now), ms: ms(now),
        exit: code, command: this.#command, json: this.#json ?? this.#argv.includes("--json"),
        // Whether each stream was a terminal; null for a stream the run never opened (asking would open it).
        tty: { out: this.#tty(this.#outStream()), err: this.#tty(this.#errStream()) },
        out: stream(this.#out), err: stream(this.#err), ...(this.#skip ? { out_skipped: this.#skip } : {}),
        argv: this.#private(this.#argv), signal: this.#signal,
      });
      prune(this.#folder(), capsOf(this.#env), { budgetMs: PRUNE_BUDGET_MS });
    } catch (error) {
      this.#fail(error);
    }
  }

  #tty(stream: NodeJS.WriteStream | null): boolean | null {
    return stream ? stream.isTTY === true : null;
  }

  /** Text with the project's absolute path as `.` and the home folder as `~`: a record never holds an absolute path. */
  #private<T extends string | string[]>(value: T): T {
    // Only text that can hold an absolute path is searched (a `/` or a drive letter that starts a word).
    if (!(Array.isArray(value) ? value : [value]).some((text) => /(?:^|[^\w.~-])(?:\/|[A-Za-z]:[\\/])/.test(text))) return value;
    const paths = this.#paths();
    const one = (text: string) => paths.reduce((done, [path, as]) => done.split(path).join(as), text);
    return (Array.isArray(value) ? value.map(one) : one(value)) as T;
  }

  #pathList: [string, string][] | null = null;

  #paths(): [string, string][] {
    if (this.#pathList) return this.#pathList;
    const real = (path: string) => {
      try {
        return realpathSync(path);
      } catch {
        return path;
      }
    };
    // Each path also as it is written through a link to it (macOS: /var is /private/var).
    const links = [homedir(), tmpdir()].map((path) => [path, real(path)] as const).filter(([path, linked]) => path !== linked);
    const forms = (path: string): string[] => [path, real(path), ...links.flatMap(([alias, linked]) =>
      path.startsWith(linked) ? [alias + path.slice(linked.length)] : path.startsWith(alias) ? [linked + path.slice(alias.length)] : [])];
    const inside = relative(this.#root, this.#cwd);
    const cwd = inside && !inside.startsWith("..") ? forms(this.#cwd).map((path) => [path, `./${inside}`] as [string, string]) : [];
    const pairs: [string, string][] = [...forms(this.#root).map((path) => [path, "."] as [string, string]), ...cwd, ...forms(homedir()).map((path) => [path, "~"] as [string, string])];
    // Longest first, so a path inside another is replaced whole; the root `/` is never replaced.
    this.#pathList = [...new Map(pairs.filter(([path]) => path.length > 1)).entries()].sort((a, b) => b[0].length - a[0].length);
    return this.#pathList;
  }
}

function ms(value: number): number {
  return Math.round(value * 10) / 10;
}

