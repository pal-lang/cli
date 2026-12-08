/**
 * One form for a diagnostic, the same in status, verify and audit (docs workflow/reading):
 *
 *   E603  A comment starts like a marker (…) but does not follow the marker grammar.
 *     at tests/test_sso.py:5482  `pal-proof: …`: the case name `a-b` is not lower snake_case; write `a_b`
 *     The form is `pal-proof: <slug>/<case> <text>`, or …
 *     More: pal-cli docs workflow/errors
 *
 * The code's meaning once, each place with what is particular to it, a sentence every place shares once, then where
 * the codes are explained.
 */
import { repoFile } from "../engine/ids.js";
import type { Mapping } from "../engine/mapping.js";
import { CODES, type Code, type Diagnostic, GLOSSARY_CODES, SLOT_CODES } from "../model/codes.js";
import { testPlace } from "../workflows/test-place.js";
import { asWritten } from "./render.js";

export type Located = { code: string; message: Diagnostic["message"]; file?: string | null | undefined; line?: number | undefined };

/** What a place's message says beyond its code's meaning. */
export function diagnosticDetail(diagnostic: Located): string {
  const meaning = CODES[diagnostic.code as Code];
  const message = diagnostic.message.trim();
  return meaning && message.startsWith(meaning) ? message.slice(meaning.length).trim() : message;
}

/** The repair a diagnostic names (`write `a_b``), as `[wrong, right]`; `null` when it names none. */
export function diagnosticRepair(diagnostic: Located): [string, string] | null {
  const match = /`([^`]+)` is not lower snake_case; write `([^`]+)`/.exec(diagnostic.message);
  return match ? [match[1]!, match[2]!] : null;
}

/**
 * The block for some diagnostics, by code in the order given; `indent` before every line, `extra` lines under a
 * place (what PAL knows about it beyond the message).
 */
export function diagnosticBlock(diagnostics: readonly Located[], indent = "", extra: (diagnostic: Located) => string[] = () => []): string[] {
  const codes = [...new Set(diagnostics.map(({ code }) => code))];
  const out: string[] = [];
  for (const code of codes) {
    const group = diagnostics.filter((one) => one.code === code);
    const details = group.map(diagnosticDetail);
    // A last sentence every place shares (the marker form E603 names) is said once, after the places.
    const last = (text: string) => text.split(/(?<=\.) (?=[A-Z])/).at(-1) ?? "";
    const shared = details.length && details.every((detail) => detail.includes(". ") && last(detail) === last(details[0]!)) ? last(details[0]!) : "";
    out.push(`${indent}${code}  ${CODES[code as Code] ?? ""}`.trimEnd());
    group.forEach((diagnostic, index) => {
      const more = extra(diagnostic);
      // A second copy of a valid tag is deleted, not renamed: its rename is not the repair.
      const copy = more.some((line) => line.endsWith("delete this tag"));
      const detail = (shared ? details[index]!.slice(0, -shared.length) : details[index]!).trim().replace(/\.$/, "").replace(copy ? /; write `[^`]+`$/ : /^$/, "");
      const at = diagnostic.file ? `${diagnostic.file}${diagnostic.line ? `:${diagnostic.line}` : ""}` : null;
      out.push(`${indent}  ${at ? `at ${at}` : "(no place)"}${detail ? `  ${written(code, detail)}` : ""}`);
      for (const line of more) out.push(`${indent}     ${line}`);
    });
    if (shared) out.push(`${indent}  ${written(code, shared)}`);
  }
  for (const topic of new Set(codes.map(topicOf))) out.push(`${indent}  More: pal-cli docs ${topic}`);
  return out;
}

/** The docs topic that explains a code: the glossary files' codes and the slots' have their own. */
function topicOf(code: string): string {
  return GLOSSARY_CODES.has(code as Code) || SLOT_CODES.has(code as Code) ? "writing/glossary" : "workflow/errors";
}

/** A glossary file's references (`@backend/todos::Nope`) printed as the file writes them, so the reader finds them there. */
function written(code: string, detail: string): string {
  return GLOSSARY_CODES.has(code as Code) ? detail.replace(/(?<=`)@[^`\s]*::[^`\s]*(?=`)/g, (ref) => asWritten(ref)) : detail;
}

/** A diagnostic's kind in plain words, counted: `2 invalid proof tags`. */
export function diagnosticKind(code: string, diagnostics: readonly Located[]): string {
  const n = diagnostics.length;
  const plural = (one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (code === "E603") {
    const proof = diagnostics.every(({ message }) => /`\/?pal-proof:/.test(message));
    const intent = diagnostics.every(({ message }) => /`\/?pal-intent:/.test(message));
    return proof ? plural("invalid proof tag", "invalid proof tags") : intent ? plural("invalid marker", "invalid markers") : plural("invalid marker or tag", "invalid markers or tags");
  }
  return plural(`${code} finding`, `${code} findings`);
}

/**
 * Under a malformed proof tag: the valid tag of the same case on the same test, when there is one. Then the test is
 * linked to its case by that tag (verify plans and runs it), and this one is a second copy of it.
 */
export function copiedTags(mapping: Mapping): (diagnostic: Located) => string[] {
  return (diagnostic) => {
    const tag = /`pal-proof: ([a-z][a-z0-9_]*)\/([^\s`,]+)/.exec(diagnostic.message);
    const repair = diagnosticRepair(diagnostic);
    if (!tag || !diagnostic.file || !diagnostic.line) return [];
    const name = repair && repair[0] === tag[2] ? repair[1] : tag[2]!;
    const file = repoFile(mapping, diagnostic.file);
    const scan = mapping.catalog.get(file)?.scan;
    const unit = scan?.testUnits.find(({ range }) => range.start.line <= diagnostic.line! && diagnostic.line! <= range.end.line);
    const tagged = mapping.intents.intents.find(({ slug }) => slug === tag[1])?.cases.find((one) => one.name === name)?.tests
      .find((test) => test.file === file && (!unit || test.test === unit.id));
    if (!tagged) return [];
    const misspelt = name !== tag[2] ? `, misspelt (\`${tag[2]}\` for \`${name}\`)` : "";
    return [`a second tag for the same case${misspelt}; the valid tag is at ${file}:${tagged.line} on the same test (verify links and runs the test by that one): delete this tag`];
  };
}

/** The line of the valid tag a malformed proof tag copies (same case, same test); `null` when there is none. */
export function secondCopy(mapping: Mapping): (diagnostic: Located) => number | null {
  const lines = copiedTags(mapping);
  return (diagnostic) => {
    const said = lines(diagnostic)[0];
    const at = said ? /:(\d+) on the same test/.exec(said) : null;
    return at ? Number(at[1]) : null;
  };
}
