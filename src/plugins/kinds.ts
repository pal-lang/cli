/** The plugin kinds and contract versions, owned by `@pal-lang/sdk`; core adds what it needs to check names. */
export { CONTRACTS, isKind, isPluginPackageName, type Kind, KINDS, officialPackageName, packageName } from "@pal-lang/sdk";
export { FRAMEWORK_CONTRACT } from "@pal-lang/sdk/framework";

/** Lower case, starting with a letter: the id of a plugin, and of a language. */
export const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;

/** The `[[sources]]` key that turns a plugin of each kind on; `null` for a kind that is not per source (`hub`: one per project). */
export const SOURCE_KEYS = { lang: "languages", framework: "frameworks", analyzer: "analyzers", "tpl-engine": "templates", hub: null } as const;
