/**
 * `@pal-lang/cli/kit`: the engine a plugin's tests run against, for `@pal-lang/sdk/testing` only. Plugins import their
 * contract from `@pal-lang/sdk`; at run time the factory receives these helpers as its `host`.
 */
export { host } from "./host.js";
export { adapterFromSpec } from "./queries.js";
export { conformance } from "./conformance.js";
export { templateConformance } from "./template-conformance.js";
export { frameworkConformance } from "./framework-conformance.js";
