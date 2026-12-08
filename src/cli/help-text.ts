/** Help shared by the commands: one wording for targets, and each command's examples and next step. */
export const TARGETS = "the scope: . for the workspace, files or directories, file:line, symbols, PAL files, '!slug' for one intent";

export function examples(lines: readonly string[], next: string): string {
  // The next step in the labels every output uses (docs workflow/reading): `Next:` unless it names its own.
  const labelled = /^(?:Next|Then|Run|Wait|List|See|Open|How|More)(?: \([^)]*\))?: /.test(next);
  // Advice in words is a sentence with no label (G17); a label is followed by a command.
  const [first, ...rest] = next.split("\n");
  const advice = labelled ? next : [`${first!.charAt(0).toUpperCase()}${first!.slice(1).replace(/[.:]?$/, ".")}`, ...rest].join("\n");
  return ["", "Examples:", ...lines.map((line) => `  $ ${line}`), "", advice].join("\n");
}

/**
 * The question table: each question an agent asks, and the whole command that answers it. Written once, printed in
 * root help, the docs index and docs topics (a placeholder in <...> is for help and topics only).
 */
export const QUESTIONS: readonly (readonly [question: string, command: string])[] = [
  ["What was agreed about this?", "pal-cli decisions --match '<words>'"],
  ["What holds at this spot?", "pal-cli context <path>:<line>"],
  ["Who calls or reads this?", "pal-cli refs <path>::<name> --up"],
  ["What does this call, in order?", "pal-cli calls <path>::<name>"],
  ["Which routes pass this gate?", "pal-cli refs <path>::<gate> --up"],
  ["Which tests reach this?", "pal-cli context <path>::<name>"],
  ["Which entries does this path have?", "pal-cli survey --section entry-points <route path>"],
  ["How does one request travel?", "pal-cli survey --view flow <route path>"],
  ["Where does a journey lead next?", "pal-cli survey --view journey <route path>"],
  ["Which other systems does it talk to?", "pal-cli survey --section bridges"],
  ["What does changing this reach?", "pal-cli survey --view impact <path>::<name>"],
  ["What did my change touch?", "pal-cli survey --view impact changed"],
  ["What is this codebase made of?", "pal-cli survey"],
  ["Which part uses which, as a picture?", "pal-cli survey --view codebase"],
  ["What serves what; what would reopen?", "pal-cli survey --view intents"],
  ["What are its stories; how settled?", "pal-cli survey --view storyboard"],
  ["What are its domains and entities?", "pal-cli glossary"],
  ["Which decisions belong to a domain?", "pal-cli decisions --domain <name>"],
  ["Which decisions involve an entity?", "pal-cli decisions --entity <name>"],
];

/** The question table's heading. */
export const BY_QUESTION = "By question";

/** The question table's rows, two in, each command at one column. */
export function questionRows(): string[] {
  return [...QUESTIONS.map(([question, command]) => `  ${question.padEnd(37)}${command}`), `  ${QUESTION_NOTE}`];
}

/** What a `<name>` in the table may be, said once under it (a field is a target as much as a routine). */
export const QUESTION_NOTE = "(<name>: a function, a class, a method or a field as Class.member, or a module-level value)";
