/**
 * The conformance kit of the `tpl-engine` contract: one `node:test` test per shared fixture. A `template` fixture runs
 * the plugin's `scan`; a `host` fixture runs its queries with a host language plugin's grammar (the preinstalled one of
 * that id); a `region` fixture runs its `readRegion` through `pal-cli`'s mapping, on the source read whole and placed
 * inside a file. Expectations are engine-neutral: names, kinds, methods, path parts and the text of lines.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { TEMPLATE_FIXTURES, type TemplateEngineSpec, type TemplateFixture } from "@pal-lang/sdk/tpl-engine";
import { loadAdapter } from "../plugins/lang.js";
import { readRegion } from "../plugins/regions.js";
import { range as rangeOf } from "./grammar.js";
import { literalText } from "./literals.js";
import { renderCaptures } from "./template-captures.js";

export { TEMPLATE_FIXTURES, type TemplateFixture };

/** The 1-based line of the one line holding `text`, or fails naming the fixture. */
function lineOf(lines: readonly string[], text: string, what: string): number {
  const found = lines.flatMap((line, index) => (line.includes(text) ? [index + 1] : []));
  assert.ok(found.length >= 1, `${what}: no line holds ${JSON.stringify(text)}`);
  return found[0]!;
}

/** Why a region case for a fact an engine's syntax may not have is skipped. */
const REGION_MISSING: Readonly<Record<string, string>> = {
  events: "the engine's syntax writes no event handler",
  members: "the engine reports no member read of a name",
  declarations: "the engine resolves no declaration itself",
  aliases: "the engine reports no other spelling of a name",
};

/** Where an expected use is: the first line holding `at`, at the name's first column on it (else the text's). */
function placeOf(lines: readonly string[], at: string, name: string, what: string): { line: number; col: number } {
  const line = lineOf(lines, at, what);
  const text = lines[line - 1]!;
  const col = text.includes(name) ? text.indexOf(name) : text.indexOf(at);
  return { line, col: col + 1 };
}

/** A region case: the engine's uses, read whole and placed inside a file, against the fixture's. */
function regionCase(spec: TemplateEngineSpec, fixture: TemplateFixture, source: string, path: string): void {
  assert.ok(existsSync(source), `missing conformance source ${source}`);
  const text = readFileSync(source, "utf8");
  const lines = text.split("\n");
  const whole = readRegion(spec, { text, path });
  // The same text placed after two lines and four spaces of a file: every place moves with it, through pal-cli's mapping.
  const before = "\n\n    ";
  const placed = readRegion(spec, { text, path, file: `${before}${text}`, start: before.length });
  const moved = (at: { line: number; col: number }) => ({ line: at.line + 2, col: at.line === 1 ? at.col + 4 : at.col });
  assert.deepEqual(placed.map((one) => [one.position, one.declaration ?? null]), whole.map((one) => [moved(one.position), one.declaration ? moved(one.declaration) : null]),
    `${fixture.id}: the places, read inside a file at a later line and column, are the file's`);
  const order = (a: { line: number; col: number }, b: { line: number; col: number }) => a.line - b.line || a.col - b.col;
  const found = [...whole].sort((a, b) => order(a.position, b.position));
  const want = fixture.expect.bindings ?? [];
  assert.deepEqual(found.map((one) => ({ name: one.name, kind: one.kind ?? "event", ...one.position })),
    want.map((one) => ({ name: one.name, kind: one.kind, ...placeOf(lines, one.at, one.name, fixture.id) })), `${fixture.id}: the uses, names, kinds, lines and columns`);
  for (const use of found) assert.ok(use.label.trim() !== "", `${fixture.id}: ${use.name}: a label says where it stands`);
  want.forEach((one, index) => {
    const use = found[index]!;
    if (one.aliases !== undefined) assert.deepEqual(use.aliases ?? [], one.aliases, `${fixture.id}: ${one.name}: its other spellings`);
    if (one.member !== undefined) assert.equal(use.member ?? null, one.member, `${fixture.id}: ${one.name}: the member it reads`);
    if (one.declared !== undefined) {
      const line = lineOf(lines, one.declared, fixture.id);
      assert.deepEqual(use.declaration ?? null, { line, col: lines[line - 1]!.search(/\S/) + 1 }, `${fixture.id}: ${one.name}: where its declaration starts`);
    }
  });
}

export function templateConformance(spec: TemplateEngineSpec, options: { sources: string | URL; extension: string; hosts: Readonly<Record<string, string>> }): void {
  const dir = (typeof options.sources === "string" ? options.sources : fileURLToPath(options.sources)).replace(/\/$/, "");
  describe("conformance: tpl-engine", () => {
    const extensions = spec.extensions ?? [];
    const regions = typeof spec.readRegion === "function";
    it("the spec: extensions with the dot and a scan function, or a region reader; queries by host language", () => {
      assert.ok(spec.readRegion === undefined || regions, "readRegion(text, path), when given, a function");
      assert.ok(Array.isArray(extensions) && extensions.every((one) => /^\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(one)), "extensions with the dot");
      assert.ok(extensions.length > 0 || regions, "extensions, or readRegion: an engine with neither reads nothing");
      if (extensions.length) assert.equal(typeof spec.scan, "function", "scan(path, text)");
      assert.ok(spec.queries === undefined || (typeof spec.queries === "object" && spec.queries !== null), "queries by host language id");
    });
    for (const fixture of TEMPLATE_FIXTURES) {
      if (fixture.on === "region") {
        // A case for an engine that reads regions; one for a fact of a syntax an engine may not have (events, members of
        // a name, declarations it resolves, other spellings): skipped, with why, when it gives no source.
        const source = `${dir}/${fixture.id}${options.extension}`;
        if (!regions) {
          it.skip(`${fixture.id}: ${fixture.about} (the engine reads no region: no readRegion)`);
          continue;
        }
        if (fixture.requires !== "regions" && !existsSync(source)) {
          it.skip(`${fixture.id}: ${fixture.about} (no source for it: ${REGION_MISSING[fixture.requires!] ?? fixture.requires})`);
          continue;
        }
        it(`${fixture.id}: ${fixture.about}`, () => regionCase(spec, fixture, source, `${fixture.id}${options.extension}`));
        continue;
      }
      if (fixture.on === "template" && !extensions.length) {
        it.skip(`${fixture.id}: ${fixture.about} (the engine states no extension: it reads no template file, only regions)`);
        continue;
      }
      if (fixture.on === "template") {
        // A case for what an engine may not have (requests by an entry's name, the value a request starts with):
        // skipped, with why, when it gives no source.
        if (fixture.requires !== undefined && !existsSync(`${dir}/${fixture.id}${options.extension}`)) {
          it.skip(`${fixture.id}: ${fixture.about} (no source for it: ${fixture.requires === "names" ? "the engine writes no request by an entry's name" : "the plugin reports no value a request starts with"})`);
          continue;
        }
        it(`${fixture.id}: ${fixture.about}`, () => {
          const path = `${dir}/${fixture.id}${options.extension}`;
          assert.ok(existsSync(path), `missing conformance source ${path}`);
          const text = readFileSync(path, "utf8");
          const lines = text.split("\n");
          const scan = spec.scan!(`${fixture.id}${options.extension}`, text);
          if (fixture.expect.pulls) {
            assert.deepEqual(scan.pulls.map((pull) => ({ name: pull.name, line: pull.line })),
              fixture.expect.pulls.map((pull) => ({ name: pull.name, line: lineOf(lines, pull.at, fixture.id) })), `${fixture.id}: the pulls, names and lines`);
            for (const pull of scan.pulls) assert.match(pull.kind, /^[a-z][a-z-]*$/, `${fixture.id}: a pull's kind is the engine's own word`);
          }
          if (fixture.expect.requests) {
            assert.deepEqual(scan.requests.map((request) => ({ kind: request.kind, method: request.method, parts: request.parts, line: request.line })),
              fixture.expect.requests.map((request) => ({ kind: request.kind, method: request.method, parts: request.parts, line: lineOf(lines, request.at, fixture.id) })), `${fixture.id}: the requests`);
            // A request written by an entry's name: the name, as the fixture gives it (`null`: written by none).
            fixture.expect.requests.forEach((request, index) => {
              if (request.name !== undefined) assert.equal(scan.requests[index]!.name ?? null, request.name, `${fixture.id}: ${request.at}: the entry's name it is written with`);
            });
            // The value a request starts with, as written, and the segments after it (`null`: none reported).
            fixture.expect.requests.forEach((request, index) => {
              if (request.based === undefined) return;
              const based = scan.requests[index]!.based;
              assert.deepEqual(based ? { base: based.base, parts: [...based.parts] } : null, request.based, `${fixture.id}: ${request.at}: the value it starts with`);
            });
            fixture.expect.requests.forEach((request, index) => {
              if (!request.conditions) return;
              const found = scan.requests[index]!.conditions;
              assert.equal(found.length, request.conditions.length, `${fixture.id}: ${request.at}: the conditions around it`);
              request.conditions.forEach((condition, at) => assert.ok(found[at]!.text.includes(condition), `${fixture.id}: ${request.at}: condition ${at + 1} holds ${condition}: ${found[at]!.text}`));
              for (const condition of found) assert.ok(condition.line >= 1 && condition.line <= scan.requests[index]!.line, `${fixture.id}: a condition's line is at or above its request`);
            });
          }
        });
        continue;
      }
      for (const [language, extension] of Object.entries(options.hosts)) {
        it(`${fixture.id} (${language}): ${fixture.about}`, async () => {
          const query = spec.queries?.[language];
          assert.ok(query !== undefined, `no ${language} queries`);
          const text = query instanceof URL ? readFileSync(fileURLToPath(query), "utf8") : String(query);
          const adapter = await loadAdapter(language, {});
          assert.ok(!("code" in adapter), `the ${language} language plugin: ${"code" in adapter ? adapter.detail : ""}`);
          const path = `${dir}/${fixture.id}${extension}`;
          assert.ok(existsSync(path), `missing conformance source ${path}`);
          const source = readFileSync(path, "utf8");
          const lines = source.split("\n");
          const grammar = adapter.grammarFor?.(`x${extension}`);
          assert.ok(grammar, `the ${language} plugin gives a grammar for ${extension}`);
          const tree = grammar.parse(source);
          const matches = grammar.query(text).matches(tree.rootNode).map((match) => ({
            captures: match.captures.map(({ name, node }) => ({ name, node: { name, text: node.text, range: rangeOf(node), start: node.startIndex, end: node.endIndex } })),
          }));
          tree.delete();
          const { renders, roots } = renderCaptures(matches, adapter);
          if (fixture.expect.roots) assert.deepEqual(roots.map((one) => one.dir), fixture.expect.roots, `${fixture.id}: the roots`);
          if (fixture.expect.renders) {
            assert.deepEqual(renders.map((render) => ({ name: render.name, line: render.node.range.start.line })),
              fixture.expect.renders.map((render) => ({ name: render.name, line: lineOf(lines, render.at, fixture.id) })), `${fixture.id}: the renders`);
            fixture.expect.renders.forEach((render, index) => {
              // A name handed to the template may be captured too (core keeps it when it holds a path): only paths count here.
              // A literal's text as the host language plugin reads it (`stringLiteral`), as core reads it.
              if (render.paths) assert.deepEqual(renders[index]!.paths.map((one) => literalText(adapter, one.text) ?? one.text).filter((one) => one.startsWith("/")), render.paths, `${fixture.id}: the paths handed to ${render.name}`);
            });
          }
        });
      }
    }
  });
}
