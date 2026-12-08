/**
 * Cuts that never hide a cut (docs workflow/reading): code is cut after a whole token and ends with ` …`; words a
 * person wrote are cut only where a command says so, at a word boundary, ending with `…`.
 */

/** Code (a line, a call, a route) of at most `max` characters: whole when it fits, else cut after a token, ` …`. */
export function cutCode(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const room = one.slice(0, Math.max(1, max - 2));
  // The last space keeps whole tokens; with none, the last break between a word and a bracket or comma.
  const space = room.lastIndexOf(" ");
  const breaks = [...room.matchAll(/[(,[{/]/g)].map((match) => match.index + 1);
  const at = space > 0 ? space : breaks.length ? breaks.at(-1)! : room.length;
  return `${room.slice(0, at).trimEnd()} …`;
}

/** Words of at most `max` characters: whole when they fit, else cut at the last word boundary before it, `…`. */
export function cutWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, Math.max(1, max - 1));
  const at = room.lastIndexOf(" ");
  return `${(at > 0 ? room.slice(0, at) : room).replace(/[\s,;:.(-]+$/, "")}…`;
}
