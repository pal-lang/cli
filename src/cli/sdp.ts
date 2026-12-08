import { verbatim } from "./render.js";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { columns, type CommandResult, stopped } from "./output.js";

// Engineering recipes only. The framework's own development process (plans, phases, markers) is not
// shipped: PAL records decisions, it does not prescribe how a project plans its work.
const RECIPES = fileURLToPath(new URL("../../../sdp/recipes/", import.meta.url));
const TOPIC = /^[a-z][a-z0-9-]*\.md$/;

function directory(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** The recipes by id: the bundled ones, then the project's `.pal/sdp/<topic>.md`, which override or add. */
function recipes(root: string): Map<string, { path: string; origin: "bundled" | "project" }> {
  const topicFiles = (dir: string) => directory(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && TOPIC.test(entry.name) && entry.name !== "index.md")
      .map((entry) => [entry.name.slice(0, -3), join(dir, entry.name)] as const)
    : [];
  const local = directory(join(root, ".pal")) ? topicFiles(join(root, ".pal", "sdp")) : [];
  const paths = new Map<string, { path: string; origin: "bundled" | "project" }>();
  for (const [id, path] of topicFiles(RECIPES)) paths.set(id, { path, origin: "bundled" });
  for (const [id, path] of local) paths.set(id, { path, origin: "project" });
  return paths;
}

/** The recipe ids this project can read (`pal-cli sdp <id>`); empty when the catalog cannot be read. */
export function sdpTopicIds(root: string): Set<string> {
  try {
    return new Set(recipes(root).keys());
  } catch {
    return new Set();
  }
}

export function sdp(topic: string | undefined, root: string): CommandResult {
  try {
    // A project file overrides the recipe of the same name or adds a topic of its own.
    const paths = recipes(root);
    if (topic && topic !== "index" && !paths.has(topic)) return stopped("sdp", [`Unknown SDP topic ${topic}. Run pal-cli sdp to list topics.`]);
    const topics = [...paths].sort(([a], [b]) => a.localeCompare(b, "en")).filter(([id]) => !topic || topic === "index" || id === topic).map(([id, { path, origin }]) => {
      const text = readFileSync(path, "utf8");
      return { id, origin, summary: text.split("\n")[0]!.replace(/^#\s+/, ""), text };
    });
    const base = { command: "sdp", base: null, errors: [], warnings: [], stderr: [], exitCode: 0 as const };
    if (topic && topic !== "index") {
      const found = topics[0]!;
      // Where the recipe comes from, said in words; then what to do with it.
      const origin = found.origin === "bundled" ? "bundled (shipped with pal-cli; a project file .pal/sdp/" + found.id + ".md would override it)" : "project (this project's .pal/sdp/" + found.id + ".md, over any bundled one)";
      return { ...base, fields: { topic: found }, text: `SDP ${found.id} · ${origin}\n\n${verbatim(found.text.trimEnd())}\n\nNext step\n  The project's own instructions come first; this recipe only places a change.\n  List (every recipe): pal-cli sdp\n` };
    }
    return {
      ...base, fields: { topics: topics.map(({ text, ...entry }) => entry), overrides: ".pal/sdp" },
      text: ["Software Development Practices", "Optional recipes for placing a change. PAL requires none of them: the project's own instructions and process come first.",
        "Project topics and overrides live in .pal/sdp/, one Markdown file a topic (structure.md).", "", ...columns([["TOPIC", "ORIGIN", "GUIDANCE"], ...topics.map(({ id, origin, summary }) => [id, origin, summary])]),
        ...(topics.length ? ["", `One topic, ${topics[0]!.id} for example: pal-cli sdp ${topics[0]!.id}`] : [])].join("\n") + "\n",
    };
  } catch (error) {
    return stopped("sdp", [`Could not read SDP guidance: ${error instanceof Error ? error.message : String(error)}`]);
  }
}
