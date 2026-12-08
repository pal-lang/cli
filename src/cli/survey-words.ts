/**
 * The words survey and the codebase view share for parts, their ranks, the direct measures and a cycle, so the same
 * fact reads the same in both. Generic: they name the file graph's facts, never a language's.
 */
import type { LoopStep, SurveyPart } from "../engine/survey.js";
import type { RefusalKind } from "../language/contract.js";

type Role = SurveyPart["role"];

/** Each part by the measure that puts a file there: what it reaches and what reaches it, no more. */
export const PART_WORDS: Record<Role, string> = {
  control: "reaches much of the code, little reaches it",
  core: "reaches much and much reaches it",
  shared: "much reaches it, it reaches little",
  periphery: "reaches little, little reaches it",
  isolated: "no certain link either way",
};

/** What a part is and is not, in one line. */
export const PART_IS = "part: where a file sits in the links between files, not how much it matters to the business";

/** The files in no part, for what they are: nothing in them links (an import that names one names its folder). */
export const NONE_WORDS = "files with no code of their own (no definition and no import in them)";

/** The direct measures and reach, a line each, as the part screen's key gives them. */
export const MEASURE_WORDS = [
  "called from: other files whose code calls or names its code, resolved to one definition",
  "calls into: other files its code calls or names, the same way; neither counts a test",
  "reach, reached by: other files it reaches, and that reach it, directly or through others",
  "re-exports: names a file imports from other files that other files import through it; in core and shared, those files rank it",
] as const;

/** What ranks a part's files, as the order line ends: which file comes first. */
export const PART_RANK: Record<Role, string> = {
  control: "the file that calls into the most files first, ties by path",
  core: "the file called from the most files first, ties by path",
  shared: "the file called from the most files first, ties by path",
  periphery: "the longest file first, ties by path",
  isolated: "the longest file first, ties by path",
};

/** The rank of a part in a few words, for the overview's key files. */
export const PART_MEASURE: Record<Role, string> = {
  control: "calls into the most files", core: "called from the most files", shared: "called from the most files",
  periphery: "most lines", isolated: "most lines",
};

/** What a part's files go by when a cycle gives them one reach. */
export const RANK_BY: Record<Role, string> = {
  control: "how many files they call into", core: "how many files they are called from", shared: "how many files they are called from",
  periphery: "their lines", isolated: "their lines",
};

/** A file's direct measures in a row, the part's own first. */
export function measureCells(role: Role | null, file: { called_from: number; calls_into: number; reexports?: { names: number; from: number; through: number } }): string[] {
  // A facade's calls are credited to the files that define what it passes on: its own links are said instead.
  const facade = file.reexports ? [`re-exports ${file.reexports.names} ${file.reexports.names === 1 ? "name" : "names"} from ${file.reexports.from} ${file.reexports.from === 1 ? "file" : "files"}; ${file.reexports.through} ${file.reexports.through === 1 ? "file imports" : "files import"} through it`] : [];
  if (role === "control") return [`calls into ${file.calls_into} ${file.calls_into === 1 ? "file" : "files"}`, `called from ${file.called_from}`, ...facade];
  return [`called from ${file.called_from} ${file.called_from === 1 ? "file" : "files"}`, `calls into ${file.calls_into}`, ...facade];
}

/** One step of a loop: `app/a.py:12 imports app/b.py`, and `(inside a function)` for an import that runs when called. */
export function loopLine(step: LoopStep, path: (file: string) => string): string {
  return `${path(step.file)}:${step.line} ${step.kind === "import" ? "imports" : step.kind === "call" ? "calls into" : "uses"} ${path(step.to)}${step.inside ? " (inside a function)" : ""}`;
}

/**
 * A cycle where its numbers are: its size, that its files share one reach and why, how the files are ranked
 * instead, then its shortest loop a step a line. `whole` when the cycle is the whole part.
 */
export function cycleLines(cycle: { size: number; reach: number; reachedBy: number; loop: readonly LoopStep[] }, whole: boolean, rank: string,
  path: (file: string) => string): string[] {
  const who = whole ? `the ${cycle.size} files of this part are one cycle` : `${cycle.size} of its files are one cycle`;
  return [
    `${who}: each reaches every other, so they share one reach (${cycle.reach} other files) and one reached by (${cycle.reachedBy}). Reach cannot rank them; ${whole ? "they go" : "the part's files go"} by ${rank}.`,
    ...loopLines(cycle.loop, path),
  ];
}

/** A loop under its heading, a step a line; what `uses` means when a step is one. */
export function loopLines(loop: readonly LoopStep[], path: (file: string) => string, through = ""): string[] {
  const uses = loop.some((step) => step.kind === "use") ? " (uses: names it otherwise, as a value, a type or a base)" : "";
  return [`Its shortest loop${through}, ${loop.length} files (of equally short loops, the first by path at each step)${uses}:`,
    // Four in, past where the heading's own wrapped words would go: a step is never read as their continuation.
    ...loop.map((step) => `    ${loopLine(step, path)}`)];
}

/**
 * What a decider is, one definition for the area lens, the flow view and the docs: code that holds an intent (a marker
 * over its lines) or refuses (a refusal in its own body).
 */
export const DECIDER_IS = "a decider is a function, method or class that holds an intent (marked over its lines) or refuses (in its own body)";

/**
 * How a refusal of each kind is said on its row, where a source refuses in more than one way (a language that raises
 * and returns error values, a project's declared refusals): the code's own statement stays as written beside it.
 */
export const REFUSAL_KIND_WORDS: Readonly<Record<RefusalKind, string>> = {
  raise: "raises", value: "returns an error value", abort: "aborts", response: "returns an error response",
};
