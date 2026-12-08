import type { Source } from "../config/config.js";
import type { LanguageAdapter } from "../language/contract.js";

/** The adapters of one source's languages, and which of them reads a given file. */
export interface SourceAdapters {
  /** Every loaded adapter of the source, primary first. */
  readonly all: readonly LanguageAdapter[];
  /** Every extension the source scans, with the dot. */
  readonly extensions: readonly string[];
  /** The adapter that reads `path`: the one its extension belongs to, or `null` when none claims it. */
  forPath(path: string): LanguageAdapter | null;
}

/**
 * Each extension belongs to one language: the first listed language whose adapter declares it, unless
 * `[sources.extensions]` gives it to another listed language.
 */
export function sourceAdapters(source: Source, adapterOf: (language: string) => LanguageAdapter | null): SourceAdapters {
  const byLanguage = new Map(source.languages.map((language) => [language, adapterOf(language)] as const));
  const claims = new Map<string, LanguageAdapter>();
  for (const language of source.languages) {
    const adapter = byLanguage.get(language);
    if (adapter) for (const extension of adapter.fileExtensions) if (!claims.has(extension)) claims.set(extension, adapter);
  }
  for (const [extension, language] of Object.entries(source.extensions)) {
    const adapter = byLanguage.get(language);
    if (adapter) claims.set(extension, adapter);
  }
  // Longest first, so `.d.ts`-style compound extensions win over `.ts`.
  const extensions = [...claims.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const all = [...new Set(source.languages.flatMap((language) => byLanguage.get(language) ?? []))];
  return {
    all,
    extensions,
    forPath(path) {
      const extension = extensions.find((candidate) => path.endsWith(candidate));
      return extension === undefined ? null : claims.get(extension)!;
    },
  };
}
