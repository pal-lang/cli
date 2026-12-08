import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { commandSpans, continuationIndent, WIDTH } from "../../src/cli/render.js";

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");

/** A pal-cli command as typed: `run(root, "refs", ...)` is the top-level refs (`internal refs` is the older form). */
export function run(cwd: string, ...args: string[]) {
  return runRaw(cwd, ...args);
}

/** `--json` emits the full structured result. */
export function runRaw(cwd: string, ...args: string[]): ReturnType<typeof runPublic> {
  return runPublic(cwd, ...args);
}

/**
 * The output with its wrapping undone: a line the renderer broke at the width (cli/render.ts) is joined back to the
 * line it continues, so a test of what is said reads each sentence whole. A line is a continuation when it is
 * indented deeper than the line before and its first word (or command, or location) would not have fitted there.
 * The output's own layout (headings, indentation, the width) is tested on the raw text (render.test.ts).
 */
export function unwrap(text: string): string {
  const out: string[] = [];
  // The line as printed before this one, and the continuation indent of the line its group started with.
  let last = "";
  let hang = -1;
  for (const line of text.split("\n")) {
    const indent = /^ */.exec(line)![0].length;
    const body = line.slice(indent);
    if (out.length && body && indent === hang && last.trim()) {
      // The unit that did not fit: the first word, or a command or location that starts inside it (`(pal-cli …`).
      const word = /^\S+/.exec(body)?.[0].length ?? 0;
      const spans = [...commandSpans(body), ...[...body.matchAll(/(?:@[\w.-]+\/)?(?:[\w.-]+\/)*[\w.-]+\.[A-Za-z]\w*(?::\d+(?:-\d+)?(?::\d+)?|::[\w.[\]:-]+)/g)].map((match) => [match.index, match.index + match[0].length] as [number, number])];
      const reach = Math.max(word, ...spans.filter(([start]) => start < word).map(([, end]) => end));
      // To the end of the word the unit ends in ("--record." after a command).
      const first = reach + (/^\S*/.exec(body.slice(reach))?.[0].length ?? 0);
      if (last.length + 1 + first > WIDTH) {
        out[out.length - 1] = `${out.at(-1)} ${body}`;
        last = line;
        continue;
      }
    }
    out.push(line);
    last = line;
    // A printed line past the width: one an unbreakable command or location made long continues; code does not.
    hang = line.length > WIDTH && !line.includes("pal-cli ") && !/\/\S*$/.test(line) ? -2 : continuationIndent(line);
  }
  return out.join("\n");
}

/** Invoke the CLI exactly as given; `stdout` and `stderr` read with their wrapping undone, `raw` as printed. */
export function runPublic(cwd: string, ...args: string[]): { code: number | null; stdout: string; stderr: string; json: unknown; raw: string; rawErr: string } {
  const spawned = spawnSync(process.execPath, [MAIN, ...args], { cwd, encoding: "utf8" });
  // JSON and the bundled topics (docs, sdp, help) are printed as written: nothing to undo.
  const asWritten = /^\s*[{[]/.test(spawned.stdout) || !args.length || ["docs", "sdp", "--help", "help"].includes(args[0] ?? "") || args.includes("--help");
  const result = { ...spawned, stdout: asWritten ? spawned.stdout : unwrap(spawned.stdout), stderr: unwrap(spawned.stderr) };
  let parsed: unknown = undefined;
  try {
    parsed = JSON.parse(spawned.stdout);
  } catch {
    parsed = undefined;
  }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, json: parsed, raw: spawned.stdout, rawErr: spawned.stderr };
}
