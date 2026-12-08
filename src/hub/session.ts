/**
 * What every `pal-cli hub` command and `plugin trust hub` start from: the settings read whole, the hub plugin they name
 * loaded, what it says it would contact, and whether the project approved that address. Contacts nothing.
 */
import type { HubSettings, HubTarget } from "@pal-lang/sdk/hub";
import { loadConfig, pluginPins } from "../config/config.js";
import { RepoFiles } from "../config/files.js";
import { CONFIG_FILE } from "../config/config.js";
import { ignoredByGit, isRepository } from "../engine/git.js";
import { approvedAddress, describeHub, hubForTrust, type LoadedHub, loadHub } from "../plugins/hub.js";
import { NO_PINS, resolvePlugin } from "../plugins/registry.js";
import { palHome } from "../plugins/store.js";
import type { PluginPins } from "../plugins/registry.js";
import { type HubConfig, type HubFault, HUB_LOCAL_FILE, readHubSettings, TRACKED_TOKEN } from "./settings.js";

/** What leaves the machine, in core's words: printed by `plugin trust hub` and `hub push --dry-run`. */
export function sendsWords(config: Pick<HubConfig, "notes" | "places">): string[] {
  const notes = config.notes === "all" ? "the words of notes (notes = \"all\")" : config.notes === "alarm" ? "the words of notes filed security or vulnerability (notes = \"alarm\")" : "no words of notes (notes = \"none\")";
  return [
    `Sends: the name of this project; each agreed or proposed decision's slug and words; its cases; which decisions serve which; categories, domains and entities with their descriptions; each decision's state and counts of marked places and tests; ${notes}; the bridges declared in pal-bridges.toml and the addresses and kinds of the project's entries; and each answer you give to a hub task, with its words and the name in git's user.name (never an e-mail address).`,
    `Does not send: code, file contents, symbol names${config.places ? "" : ", file paths and line numbers"}${config.places ? ". Sends file paths and line numbers of PAL and marked code (places = true)" : ""}.`,
  ];
}

export type HubContext =
  | { kind: "missing"; file: string }
  | { kind: "faults"; faults: HubFault[] }
  | { kind: "problem"; config: HubConfig | null; problem: string }
  | { kind: "ready"; config: HubConfig; hub: LoadedHub; settings: HubSettings; target: HubTarget; trust: { address: string } | { problem: string; state: "untrusted" | "changed" } };

export interface HubContextOptions {
  root: string;
  cwd: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** `plugin trust hub` only: loads the plugin's code before its trust is recorded (the person is reviewing it now). */
  forTrust?: boolean;
}

/** The project's plugin pins, or none when there is no `pal.toml` or it has a fault (only `pal-cli hub` reads this). */
function pinsOf(root: string): PluginPins {
  const tree = new RepoFiles(root);
  if (tree.kind(CONFIG_FILE) !== "file") return NO_PINS;
  return pluginPins(loadConfig(root, tree).config);
}

/** The hub settings, the plugin they name and its target; nothing is contacted and no file is written. */
export async function hubContext(options: HubContextOptions): Promise<HubContext> {
  const home = options.home ?? palHome();
  const env = options.env ?? process.env;
  const pins = pinsOf(options.root);
  const context = { root: options.root, pins, home };
  const read = readHubSettings(options.root, options.cwd, (use) => {
    const found = resolvePlugin("hub", use, context);
    if (found === null) return null;
    return found.manifest !== null && !("code" in found.manifest) ? found.manifest.options ?? [] : [];
  }, env);
  if (read.kind !== "ok") return read;
  const config = read.config;
  // The token's file must be one Git ignores, in a Git checkout.
  if (config.local && isRepository(options.root) && !ignoredByGit(options.root, HUB_LOCAL_FILE)) return { kind: "problem", config, problem: TRACKED_TOKEN };
  const found = options.forTrust ? resolvePlugin("hub", config.use, context) : null;
  const hub = found ? await hubForTrust(found, context) : await loadHub(config.use, context);
  if ("code" in hub) return { kind: "problem", config, problem: `${hub.code} ${hub.detail}` };
  const settings: HubSettings = { url: config.url, project: config.project, token: config.token, options: config.options };
  const target = describeHub(hub, settings);
  if ("problem" in target) return { kind: "problem", config, problem: target.problem };
  return { kind: "ready", config, hub, settings, target, trust: approvedAddress(hub, target, options.root, home) };
}
