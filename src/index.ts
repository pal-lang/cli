export const PACKAGE_NAME = "@pal-lang/cli";

export { CODES, type Code, type Diagnostic } from "./model/codes.js";
export { parse } from "./parser/parser.js";
export { format, meaning, type FormatResult } from "./parser/format.js";
export type * from "./parser/ast.js";
export { loadConfig, type Config, type ConfigResult, type Position, type Source } from "./config/config.js";
export type { LanguageAdapter } from "./language/contract.js";
export { PREINSTALLED, type LoadOptions, type Pin } from "./plugins/lang.js";
export { loadWorkspace, type Role, type Workspace, type WorkspaceFile, type WorkspaceOptions } from "./engine/workspace.js";
export type { RepoFiles } from "./config/files.js";
export { moduleIntents, type InheritedIntent, type Level } from "./engine/inheritance.js";
export { buildCatalog, type Catalog, type CatalogFile } from "./engine/catalog.js";
export type { MappedDeclaration, SymbolRef } from "./engine/declarations.js";
export type { Implementation, PendingReason, ReferenceRole, ReferenceState, ResolvedReference, Target } from "./engine/resolve.js";
export type { SiteRef } from "./engine/refs.js";
export { buildMapping, type Mapping, type MappingIndex, type PalFileContext } from "./engine/mapping.js";
export { callSites, listCalls, type CallSite, type ListedCall } from "./engine/calls.js";
export { resolveTarget, type Target as CommandTarget } from "./engine/targets.js";
export { checkMapping, type CheckedIntent, type CheckResult } from "./engine/check.js";
export { statusOf, type StatusResult } from "./engine/status.js";
export { contextBundle, type ContextBundle, type ContextFlow, type ContextIntent, type ContextLevel, type ContextStage } from "./engine/context.js";
export { survey, type SurveyScope, type SurveySource } from "./engine/survey.js";
export { entryPoints, type EntryPoint, type EntryPoints, type EntryWarning } from "./engine/entry-points.js";
export { outline, outlineCode, type CodeOutlineFile, type OutlineDecl, type OutlineFile, type OutlineIntent, type OutlineSource } from "./engine/outline.js";
export { draftPal, type Draft, type DraftedFile, type SkippedIntent, type SkipReason } from "./engine/draft.js";
export { BASE_CACHE_DIR, loadBase, type Base, type BaseOptions } from "./engine/base.js";
export type { Finding, OrphanedAnchor } from "./engine/conformance.js";
export {
  governingIntents,
  type CandidateSpan,
  type EnforcementPoint,
  type GoverningIntent,
  type GovernedSpan,
  type IntentLocation,
  type IntentMapping,
  type IntentState,
  type MappedIntent,
  type MissingProof,
  type StaleMarker,
  type TaggedTest,
} from "./engine/intents.js";
export {
  buildWorklist,
  type CodeLocation,
  type ImplementKind,
  type PalChange,
  type PalLocation,
  type ReviewKind,
  type StageInfo,
  type StageTarget,
  type WorkItem,
  type Worklist,
} from "./engine/worklist.js";
export { docMentions, matchRoutes, templateFacts, type DocMention, type PathLink, type RenderFact, type TemplateFact, type TemplateFacts } from "./engine/templates.js";
