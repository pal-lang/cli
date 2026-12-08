import { opensSlot, readSlots } from "../parser/slots.js";
import type { MarkerText, ProofCase } from "./contract.js";

const SLUG = "[a-z][a-z0-9_]*";
const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const LOOKS_LIKE = /^\/?pal-(intent|anchor|proof)\b/;
const INTENT = new RegExp(`^pal-intent:\\s+(${SLUG})(:prove(\\{[^}\\s]*\\})?)?(?=\\s|$)(.*)$`);
const COUNT = /^\{(\d*)(,?)(\d*)\}$/;
const OWNER = new RegExp(`^@(workspace|source|module|package(?::[\\w.-]+(?:/[\\w.-]+)*)?|${NAME}(?:\\.${NAME})*)(?=\\s|$)`);
const TARGET = new RegExp(`^->\\s*(&${NAME}|::${NAME}|(?:@${NAME}(?:/${NAME})+::)?${NAME}(?:::${NAME})*(?:\\.${NAME})*)(?=\\s|$)`);
const ANCHOR = new RegExp(`^pal-anchor:\\s+(${NAME})\\s*$`);
const CLOSE = new RegExp(`^/pal-(intent|anchor):\\s+(${NAME})\\s*$`);
const TAG = new RegExp(`^pal-proof:\\s+(${SLUG})/(${SLUG})(?=[\\s,]|$)(.*)$`);
const MORE = new RegExp(`^\\s*,\\s*(${SLUG})/(${SLUG})(?=[\\s,]|$)`);

const GRAMMAR: Record<string, string> = {
  intent: "`pal-intent: <slug>[:prove[{m,n}]] [@owner] [-> target] [{categories: a, b}] [{entities: X, Y}] <text>`, closed by `/pal-intent: <slug>`",
  anchor: "`pal-anchor: <name>`, closed by `/pal-anchor: <name>`",
  proof: "`pal-proof: <slug>/<case> <text>`, or `pal-proof: <slug>/<case>[, <slug>/<case> …]` without text",
};

/**
 * Reads one line of real code as a marker. A marker is the only
 * content of its line; `null` when the line is no marker, and a problem
 * when it starts like one but does not follow the grammar (`E603`). The text
 * is this line's only: `finishScan` joins the continuation lines below it.
 */
export function readMarker(line: string, lineComment: string): MarkerText | { problem: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(lineComment)) return null;
  const body = trimmed.slice(lineComment.length).trim();
  const looks = LOOKS_LIKE.exec(body);
  if (!looks) return null;
  const kind = looks[1] as "intent" | "anchor" | "proof";
  const fault = nameFault(body);
  const malformed = { problem: fault === null
    ? `\`${body}\` is not a valid marker: write ${GRAMMAR[kind]}; slugs and case names are lower snake_case.`
    : `\`${body}\`: ${fault}. The form is ${GRAMMAR[kind]}.` };
  const bare = { prove: false, count: null, owner: null, target: null, text: null, cases: [] };

  const close = CLOSE.exec(body);
  if (close) {
    if (close[1] === "intent" && !new RegExp(`^${SLUG}$`).test(close[2]!)) return malformed;
    return { ...bare, kind: close[1] as "intent" | "anchor", close: true, name: close[2]! };
  }
  const anchor = ANCHOR.exec(body);
  if (anchor) return { ...bare, kind: "anchor", close: false, name: anchor[1]! };

  const intent = INTENT.exec(body);
  if (intent) {
    const count = intent[3] === undefined ? null : readCount(intent[3]);
    if (count === undefined) return malformed;
    let rest = intent[4]!.trim();
    const owner = OWNER.exec(rest);
    if (owner) rest = rest.slice(owner[0].length).trim();
    else if (rest.startsWith("@")) return malformed;
    const target = TARGET.exec(rest);
    if (target) rest = rest.slice(target[0].length).trim();
    else if (rest.startsWith("->")) return malformed;
    // `{categories: …}` and `{entities: …}`, before the text; absent when not written.
    let slots: Pick<MarkerText, "categories" | "entities"> = {};
    if (opensSlot(rest)) {
      const read = readSlots(rest);
      const problem = read.problems[0];
      if (problem) return { problem: `\`${body}\`: ${problem.message.replace(/\.$/, "")}. The form is ${GRAMMAR.intent}.` };
      if (read.categories) slots = { ...slots, categories: read.categories.map(({ name }) => name) };
      if (read.entities) slots = { ...slots, entities: read.entities.map(({ name }) => name) };
      rest = rest.slice(read.end);
    }
    return { ...bare, kind: "intent", close: false, name: intent[1]!, prove: intent[2] !== undefined, count, owner: owner?.[1] ?? null, target: target?.[1] ?? null, ...slots, text: joined(rest) };
  }

  const tag = TAG.exec(body);
  if (tag) {
    const cases: ProofCase[] = [{ slug: tag[1]!, case: tag[2]! }];
    let rest = tag[3]!;
    if (!rest.trimStart().startsWith(",")) return { ...bare, kind: "proof", close: false, name: "", text: joined(rest), cases };
    for (let more = MORE.exec(rest); more; more = MORE.exec(rest)) {
      cases.push({ slug: more[1]!, case: more[2]! });
      rest = rest.slice(more[0].length);
    }
    return rest.trim() === "" ? { ...bare, kind: "proof", close: false, name: "", cases } : malformed;
  }
  return malformed;
}

const LOOSE_TAG = /^pal-proof:\s+([^\s/,]+)\/([^\s,]+)/;
const LOOSE_SLUG = /^\/?pal-intent:\s+([^\s:]+)/;
const WORDISH = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * The one name in a malformed marker that is not lower snake_case, said with its
 * snake_case form: `the case name `fresh-during-request` is not lower snake_case;
 * write `fresh_during_request``. `null` when no single name is at fault.
 */
function nameFault(body: string): string | null {
  const slugOk = (name: string) => new RegExp(`^${SLUG}$`).test(name);
  const said = (what: string, name: string) => {
    if (slugOk(name) || !WORDISH.test(name)) return null;
    const fixed = name.toLowerCase().replace(/-+/g, "_");
    return slugOk(fixed) ? `the ${what} \`${name}\` is not lower snake_case; write \`${fixed}\`` : null;
  };
  const tag = LOOSE_TAG.exec(body);
  if (tag) return slugOk(tag[1]!) ? said("case name", tag[2]!) : said("slug", tag[1]!);
  const intent = LOOSE_SLUG.exec(body);
  return intent ? said("slug", intent[1]!) : null;
}

/** A text with its whitespace runs joined to one space, as PAL compares it; `null` when empty. */
export function joined(text: string): string | null {
  const words = text.trim().replace(/\s+/g, " ");
  return words === "" ? null : words;
}

/** `{m,n}`, `{n}`, `{m,}` or `{,n}` with the bounds PAL gives them; `undefined` when it is no count. */
function readCount(text: string): MarkerText["count"] | undefined {
  const match = COUNT.exec(text);
  if (!match || (match[1] === "" && match[3] === "")) return undefined;
  const [, low = "", comma, high = ""] = match;
  if (!comma) return high === "" ? { min: Number(low), max: Number(low) } : undefined;
  return { min: low === "" ? 1 : Number(low), max: high === "" ? null : Number(high) };
}
