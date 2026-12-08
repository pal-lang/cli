import type { Mapping } from "../engine/mapping.js";
import { WIDTH } from "../cli/render.js";

/**
 * A proof test as every command prints it (docs workflow/reading): `tests/test_roles.py:139  TestRoleService::test_x`,
 * its file and line, two spaces, then its name as the language plugin names the unit (the class and name a runner
 * knows). The line is the test's own first line when the plugin knows the unit, else the `pal-proof:` tag's line.
 */
export function testPlace(mapping: Mapping, file: string, test: string, tagLine?: number): string {
  return `${file}:${testLine(mapping, file, test) ?? tagLine ?? 1}  ${test}`;
}

/** The first line of the test unit (or test group) `test` names in `file`; `null` when the plugin knows none. */
export function testLine(mapping: Mapping, file: string, test: string): number | null {
  const scan = mapping.catalog.get(file)?.scan;
  const unit = scan?.testUnits.find(({ id }) => id === test) ?? scan?.testGroups?.find(({ id }) => id === test);
  return unit?.range.start.line ?? null;
}

/** The rule's name and the case's, the way a test target names them: `rule/case`. */
export function proofName(slug: string, name: string): string {
  return `${slug}/${name}`;
}

/**
 * A test place on its line after `lead`, then `tail`; a line that would pass the width breaks after the location: the
 * test's name on the next line, two columns in from the line's own indent, so it reads as the place's. A name that
 * still passes the width there stays whole on its line (one unbreakable token alone on its line, at its own place in
 * the hierarchy); it is never pulled back to the place's column. `offset`: columns before `lead` the caller adds (a
 * label's indent). `split`: the block's form (placeSplits), so every row of a block breaks when one does.
 */
export function placeLines(lead: string, place: string, tail = "", offset = 0, split: Split = 0): string[] {
  const whole = `${lead}${place}${tail}`;
  const gap = place.indexOf("  ");
  if ((!split && !placeSplits(lead, place, tail, offset)) || gap < 0) return [whole];
  return [`${lead}${place.slice(0, gap)}`, `${" ".repeat(/^ */.exec(lead)![0].length + 2)}${place.slice(gap + 2)}${tail}`];
}

/** 0: the place and the name on one line; 1: the name on the next line, two in from the place. */
export type Split = 0 | 1;

/**
 * How a test place is laid out (see Split). The rows of one block take one form: the caller passes the largest of its
 * rows' forms to every row, so when one name goes under its place every name does.
 */
export function placeSplits(lead: string, place: string, tail = "", offset = 0): Split {
  return place.includes("  ") && offset + [...`${lead}${place}${tail}`].length > WIDTH ? 1 : 0;
}
