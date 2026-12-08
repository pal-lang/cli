/**
 * Hub plugins (contract `hub: 1`): the link to a hub, an outside service a project keeps its decision network on.
 * Loaded through the registry like any plugin; the address it would contact is approved with the plugin, in one trust
 * record. A preinstalled hub plugin's code needs no trust; its address does.
 */
import type { HubSettings, HubSpec, HubTarget } from "@pal-lang/sdk/hub";
import type { PluginPackage, PluginProblem } from "./manifest.js";
import { importMain, loadPlugin, type PluginLoadOptions, prepare, type ResolvedPlugin } from "./registry.js";
import { palHome, readTrust, type TrustOrigin } from "./store.js";

export interface LoadedHub {
  id: string;
  manifest: PluginPackage;
  spec: HubSpec;
  /** Where it was found: its trust record, with the approved address, is per origin. */
  origin: TrustOrigin;
}

function checked(id: string, manifest: PluginPackage, exported: unknown, origin: TrustOrigin): LoadedHub | PluginProblem {
  const spec = exported as Partial<HubSpec> | undefined;
  if (typeof spec !== "object" || spec === null || typeof spec.describe !== "function" || typeof spec.link !== "function") {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\`: its main module's default export needs \`describe\` and \`link\`.` };
  }
  return { id, manifest, spec: spec as HubSpec, origin };
}

/** Loads `hub/<id>`, its code trusted (a preinstalled one always is). */
export async function loadHub(id: string, options: PluginLoadOptions): Promise<LoadedHub | PluginProblem> {
  const found = await loadPlugin("hub", id, options);
  if ("code" in found) return found;
  return checked(id, found.manifest, found.exported, found.found.origin);
}

/** The hub plugin's code, for `plugin trust` only: the person approving it is reviewing it now. */
export async function hubForTrust(found: ResolvedPlugin, options: PluginLoadOptions): Promise<LoadedHub | PluginProblem> {
  const manifest = prepare(found, { ...options, trustedNow: true });
  if ("code" in manifest) return manifest;
  try {
    return checked(found.id, manifest, await importMain(manifest, found, options.home), found.origin);
  } catch (error) {
    return { code: "E003", detail: `\`${manifest.name}@${manifest.version}\` cannot be loaded: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** What the plugin says it would contact, from the settings; a plugin that throws or answers otherwise is a problem. */
export function describeHub(hub: LoadedHub, settings: HubSettings): HubTarget | { problem: string } {
  try {
    const target = hub.spec.describe(settings);
    if (!target || typeof target.address !== "string" || !target.address || !Array.isArray(target.sends) || !target.sends.every((one) => typeof one === "string")) {
      return { problem: `hub/${hub.id}'s describe() gives no address: it needs { address, sends }.` };
    }
    return target;
  } catch (error) {
    return { problem: `hub/${hub.id}'s describe() failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The approved address, when it is still the one the plugin would contact; else why not, with the command that trusts it. */
export function approvedAddress(hub: LoadedHub, target: HubTarget, root: string, home = palHome()): { address: string } | { problem: string; state: "untrusted" | "changed" } {
  const trust = `pal-cli plugin trust hub ${hub.id}`;
  const record = readTrust(root, "hub", hub.id, hub.origin, home);
  if (!record?.address) return { problem: `The hub address ${target.address} is not approved for this project: run ${trust}.`, state: "untrusted" };
  if (record.address !== target.address) return { problem: `The hub address is now ${target.address}, not the approved ${record.address}: review it, then ${trust}.`, state: "changed" };
  return { address: target.address };
}
