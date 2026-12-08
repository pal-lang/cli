/**
 * The values an intent's words state, read from PAL's own text (the human's wording), never from code: code is read
 * through its lang plugin (`language/literals.ts`). A word may be quoted or end a sentence; a number is written in
 * plain decimals.
 */

/** The numbers an intent's words state, a sentence's full stop after one left out (`200.` is 200). */
export function statedNumbers(text: string): string[] {
  return text.match(/(?<![\w.])\d+(?:\.\d+)?(?!\w|\.\d)/g) ?? [];
}

/**
 * Every number written in an intent's words, a digit run with its fraction, with its place: one that starts a word or
 * stands alone (`200`, `7d`, `2fa`), never the digits inside a name (`Auth0`, `RS256`, `flow_key2`), which state no value.
 */
export function wordNumbers(text: string): { value: string; index: number }[] {
  return [...text.matchAll(/(?<![\p{L}\d_])\d+(?:\.\d+)?/gu)].map((match) => ({ value: match[0], index: match.index! }));
}

/**
 * The digit runs inside names in an intent's words (`0` of `Auth0`, `256` of `RS256`, `2` of `flow_key2`) that state no
 * value: what an earlier reader of the words took for numbers (every digit run) and `wordNumbers` does not. A record
 * written by that reader keeps their hashes as stated values; these let a reader of today set them aside.
 */
export function nameDigits(text: string): string[] {
  const values = new Set(wordNumbers(text).map(({ value }) => value));
  // Every digit run, as that reader took them: the same numbers once no letter or `_` stands before one.
  const every = wordNumbers(text.replace(/[\p{L}_]/gu, " ")).map(({ value }) => value);
  return [...new Set(every)].filter((value) => !values.has(value));
}

/** The numbers in a text read whole, as in code: none followed by a `.` or a letter (`200.` is none). */
export function plainNumbers(text: string): string[] {
  return text.match(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g) ?? [];
}

/**
 * The words of an intent's text that look like code (a value a constant may hold): a token of 3 to 40 word characters,
 * `.`, `/` or `-` with a letter, joined by `_` (`max_len`), letters then digits (`RS256`), or parts joined by `.` or `/`
 * (`todos.csv`).
 */
export function codeLikeWords(text: string): string[] {
  return wordingTokens(text).filter((token) => /[A-Za-z]/.test(token) && /^[\w.\/-]{3,40}$/.test(token) &&
    (/[A-Za-z0-9]_[A-Za-z0-9]/.test(token) || /^[A-Za-z]+\d+$/.test(token) || /\w[./]\w/.test(token)));
}

/** The words of an intent's text, each without the brackets, quotes and punctuation around it (`"RS256",` is `RS256`). */
export function wordingTokens(text: string): string[] {
  return text.split(/\s+/).map((token) => token.replace(/^[("']+|[,;:)"']+$|\.$/g, ""));
}
