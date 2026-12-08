import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CommandResult } from "./output.js";

/** Identity of installed CLI runtime and bundled guidance, independent of checkout path. */
export function cliBuildIdentity(root: string): string {
  const hash = createHash("sha256");
  function visit(directory: string, runtimeOnly: boolean): void {
    const entries = readdirSync(join(root, directory), { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const relative = `${directory}/${entry.name}`;
      if (entry.isDirectory()) visit(relative, runtimeOnly);
      else if (entry.isFile() && (!runtimeOnly || entry.name.endsWith(".js"))) {
        const bytes = readFileSync(join(root, relative));
        hash.update(JSON.stringify([relative, bytes.length])).update(bytes);
      }
    }
  }
  visit("dist/src", true);
  for (const directory of ["docs", "sdp", "skills", "templates"]) {
    if (existsSync(join(root, directory))) visit(directory, false);
  }
  return `sha256:${hash.digest("hex")}`;
}

/** The build identity of this running CLI. */
export function installedBuild(): string {
  return cliBuildIdentity(fileURLToPath(new URL("../../../", import.meta.url)));
}

export function cliVersion(version: string): CommandResult {
  const build = installedBuild();
  return {
    command: "version", base: null, fields: { version, build },
    errors: [], warnings: [], stderr: [],
    text: `pal-cli ${version}\nbuild ${build}\n`, exitCode: 0,
  };
}
