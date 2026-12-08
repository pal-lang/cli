import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { RepoFiles } from "../config/files.js";
import { pluginPins, loadConfig, PROJECT_RECORD_FILE } from "../config/config.js";
import { ignoredDirectories } from "../plugins/lang.js";

/** The tooling directories the project's language adapters declare (`.venv`, `node_modules`): skipped. */
function toolingDirectories(root: string): Set<string> {
  const config = loadConfig(root).config;
  return config ? ignoredDirectories(config.sources.map(({ language }) => language), pluginPins(config).lang, root) : new Set();
}

/** Hash visible saved files and explicitly named inputs, excluding local PAL state and the languages' tooling output. */
export function workspaceFingerprint(root: string, inputs: readonly string[] = [], within?: (path: string) => boolean): string {
  const tree = new RepoFiles(root);
  const ignored = toolingDirectories(root);
  const paths = new Set(tree.walk(".", "", (path) => basename(path).startsWith(".pal") || ignored.has(basename(path)) || lstatSync(join(root, path)).isSymbolicLink())
    // PAL never runs, so its files cannot change a test's outcome: a PAL edit or fmt keeps the evidence.
    // Nor do prose documents (a plan note, a README): editing them keeps the evidence too.
    // Nor do backups and copies of a file (x.bak, x.orig, x~, pal-record.before.json): they are not inputs a test reads.
    .filter((path) => path !== PROJECT_RECORD_FILE && !/(^|\/)pal-record[^/]*\.json$/.test(path) && !/(^|\/)\.pal-record$/.test(path) && !path.endsWith(".pal") &&
      !/\.(md|markdown|rst|txt|log|out|bak|orig|old|swp|tmp)$|~$|\.(before|after|backup|copy)\.[^/]+$/i.test(path) && (!within || within(path))));
  for (const input of inputs) paths.add(input);
  const hash = createHash("sha256");
  for (const path of [...paths].sort()) {
    const file = join(root, path);
    if (!statSync(file).isFile()) throw new Error(`Verification input ${path} must be a readable file.`);
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}
