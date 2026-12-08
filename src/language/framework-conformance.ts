/**
 * The conformance kit of the framework contract: one `node:test` test per shared case. A plugin gives a small project
 * per case (`<sources>/<case id>/`: its code under `app/`, its tests under `tests/`); core maps it with the plugin as
 * the source's only framework and checks what the case expects, by handler names, never by a framework's own labels. A
 * case needs what its `requires` names: entries (the spec's `queries`), the spec's `http` facet and its fields,
 * component formats or readers, or what the plugin reports (names, guards, guard kinds: a plugin that gives no source
 * for such a case skips it). A components case maps its project with the plugin's readers on and no framework named,
 * as a source that does not name the plugin sees them. Every entries case also checks the kit's own rules: entry kinds
 * of the contract's set, labels that say something, no warning, and for a plugin without `http`, no HTTP part on any
 * entry and no word of the web in the text core prints for it.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ENTRY_KINDS, FRAMEWORK_FIXTURES, type EntryCandidate, type FrameworkFixture, type FrameworkProject, type FrameworkRequirement, type FrameworkSpec } from "@pal-lang/sdk/framework";
import { givenNeeds } from "../plugins/regions.js";
import { frameworkFromSpec } from "../plugins/framework.js";
import { loadWorkspace } from "../engine/workspace.js";
import { buildMapping, type Mapping } from "../engine/mapping.js";
import { entryPoints, errorReturns, guardsOf, type EntryPoint } from "../engine/entry-points.js";
import { entryOf, matchPath, templateFacts } from "../engine/templates.js";
import { testsReaching } from "../engine/test-reach.js";
import { refLinks } from "../engine/ref-graph.js";

export { FRAMEWORK_FIXTURES, type FrameworkFixture };

/** The source alias and folder of a case's project. */
const ALIAS = "app";

/** What the spec must have for a case that requires it; the rest of the requirements are what the plugin reports. */
const IN_SPEC: Partial<Record<FrameworkRequirement, (spec: FrameworkSpec) => boolean>> = {
  entries: (spec) => Object.keys(spec.queries ?? {}).length > 0,
  formats: (spec) => (spec.components?.length ?? 0) > 0,
  readers: (spec) => (spec.nativeComponents?.length ?? 0) > 0,
  http: (spec) => spec.http !== undefined,
  pathParameter: (spec) => spec.http?.pathParameter !== undefined,
  requestMembers: (spec) => spec.http?.requestMembers !== undefined,
  matchOrder: (spec) => spec.http?.matchOrder !== undefined,
  redirects: (spec) => spec.http?.redirects !== undefined,
  refusals: (spec) => spec.http?.refusals !== undefined,
};

/** Why a case is skipped, by the requirement the plugin does not meet. */
const MISSING: Record<FrameworkRequirement, string> = {
  entries: "the plugin states no entries: it has no queries",
  formats: "the plugin contributes no component format",
  readers: "the plugin contributes no component reader",
  http: "the plugin declares no http: it serves no HTTP",
  pathParameter: "its http facet has no pathParameter",
  requestMembers: "its http facet has no requestMembers",
  matchOrder: "its http facet has no matchOrder",
  redirects: "its http facet has no redirects",
  refusals: "its http facet has no refusals",
  names: "no source for it in the plugin's conformance folder: it reports no names",
  guards: "no source for it in the plugin's conformance folder: it reports no guards",
  "guard kinds": "no source for it in the plugin's conformance folder: it reports no guard with a kind",
};

/**
 * The words of the web: what a source with no HTTP framework is never told. "link" is not one: a certain link between
 * two files is PAL's own word.
 */
const WEB = /\b(urls?|routes?|routed|paths?|path segments?|requests?|requested|pages?|routers?|forms?|redirects?|journeys?|http)\b/i;

/** The contract 1 fields of an entry, which contract 2 puts under `http`. */
const OLD_FIELDS = ["method", "path", "pathPrefix", "wraps"];

/** Whether a symbol id names `name`: the routine itself, or a member of that name (`Model.check_size`). */
const names = (id: string, name: string): boolean => id === name || id.endsWith(`.${name}`);
const last = (id: string): string => id.slice(id.lastIndexOf(".") + 1);

interface Mapped { root: string; mapping: Mapping; entries: EntryPoint[]; refined: EntryCandidate[] }

/** The kit's identity of each spec it maps: what the adapter its readers join is kept by. */
const kitIds = new WeakMap<FrameworkSpec, string>();
let kitSpecs = 0;

/**
 * A case's project, copied to a temporary folder and mapped with the plugin as its source's only framework; for a
 * components case, with its readers on and no framework named, each file of its format given an empty PAL mirror.
 */
async function mapped(spec: FrameworkSpec, folder: string, languages: readonly string[], components = false, needs?: Readonly<Record<string, unknown>>): Promise<Mapped> {
  const root = mkdtempSync(join(tmpdir(), "pal-framework-kit-"));
  cpSync(folder, root, { recursive: true });
  mkdirSync(join(root, "pal"), { recursive: true });
  if (components) {
    const extensions = new Set((spec.components ?? []).flatMap((format) => format.extensions));
    for (const file of filesUnder(join(root, ALIAS))) {
      if (!extensions.has(extname(file))) continue;
      const mirror = join(root, "pal", `${relative(join(root, ALIAS), file)}.pal`);
      mkdirSync(dirname(mirror), { recursive: true });
      writeFileSync(mirror, "");
    }
  }
  writeFileSync(join(root, "pal.toml"), [`[[sources]]`, `alias = "${ALIAS}"`, `pal = "pal"`, `path = "${ALIAS}"`, `languages = ${JSON.stringify(languages)}`, `tests = ["tests/**/*"]`, `templates = []`, ""].join("\n"));
  const refined: EntryCandidate[] = [];
  const refine = spec.refine;
  // What the plugin's refine returns, as it returns it: the kit checks it before core resolves it.
  const watched: FrameworkSpec = refine ? { ...spec, refine: (entries: readonly EntryCandidate[], project: FrameworkProject) => { const out = refine.call(spec, entries, project); refined.push(...out); return out; } } : spec;
  if (!kitIds.has(spec)) kitIds.set(spec, `conformance#${++kitSpecs}`);
  const identity = kitIds.get(spec)!;
  const made = frameworkFromSpec("conformance", { name: "conformance", version: "0.0.0", dir: root, kind: "framework", ids: ["conformance"], contract: 2, for: [...languages] }, watched, identity);
  assert.ok(!("code" in made), `the spec: ${"code" in made ? made.detail : ""}`);
  // The plugins it needs, given as specs: its readers are told they are there, and an engine's region reader is given.
  const framework = needs && Object.keys(needs).length ? { ...made, identity: `${identity}+needs:${Object.keys(needs).sort().join(",")}`, needed: givenNeeds(needs) } : made;
  const workspace = await loadWorkspace(root, components ? { contributors: [framework] } : {});
  assert.deepEqual(workspace.diagnostics.map((one) => one.message), [], "the case's project loads");
  if (components) {
    assert.equal(workspace.frameworks, undefined, "readers alone name no framework for the source");
    return { root, mapping: buildMapping(workspace), entries: [], refined };
  }
  workspace.frameworks = new Map([[ALIAS, [framework]]]);
  const mapping = buildMapping(workspace);
  const { entries, warnings } = entryPoints(mapping);
  assert.deepEqual(warnings.map((one) => `${one.file}:${one.line}: ${one.message}`), [], "no warning on the case's entries");
  return { root, mapping, entries, refined };
}

/** The one entry whose handler is `name`, or fails saying what was found. */
function entryOf1(entries: readonly EntryPoint[], name: string, what: string): EntryPoint {
  const found = entries.filter((entry) => entry.handler && names(entry.handler.id, name));
  assert.equal(found.length, 1, `${what}: one entry handled by ${name}; found ${found.length} among ${entries.map((entry) => `${entry.kind} ${entry.label} (${entry.handler?.id ?? "-"})`).join(", ") || "none"}`);
  return found[0]!;
}

/** The kit's own rules, on every case: kinds, labels, and for a plugin without `http`, no HTTP part anywhere. */
function ownRules(spec: FrameworkSpec, { entries, refined }: Mapped, id: string): void {
  for (const entry of entries) {
    assert.ok((ENTRY_KINDS as readonly string[]).includes(entry.kind), `${id}: ${entry.label}: \`${entry.kind}\` is no entry kind of the contract (${ENTRY_KINDS.join(", ")})`);
    assert.ok(entry.label.trim().length > 0, `${id}: an entry at ${entry.file}:${entry.range.start.line} has an empty label`);
  }
  for (const candidate of refined) {
    const old = OLD_FIELDS.filter((field) => (candidate as unknown as Record<string, unknown>)[field] !== undefined);
    assert.deepEqual(old, [], `${id}: refine returns ${candidate.label} with ${old.join(", ")} beside it: contract 2 puts them under http`);
    if (spec.http === undefined) assert.equal(candidate.http, undefined, `${id}: refine gives ${candidate.label} an http part, but the plugin declares no http`);
  }
  if (spec.http === undefined) for (const entry of entries) assert.equal(entry.http, undefined, `${id}: ${entry.label} has an http part, but the plugin declares no http`);
}

/** What one case expects, checked on its mapped project. */
function expected(spec: FrameworkSpec, fixture: FrameworkFixture, { mapping, entries }: Mapped): void {
  const { expect, id } = fixture;
  for (const want of expect.entries ?? []) {
    const entry = entryOf1(entries, want.handler, id);
    if (want.name !== undefined) assert.equal(entry.name, want.name, `${id}: the name of the entry handled by ${want.handler}`);
    if (want.guards) assert.deepEqual(guardsOf(entry).map((guard) => last(guard.id)), want.guards, `${id}: the guards ${want.handler} runs first, in order`);
    for (const name of want.guardsElsewhere ?? []) {
      const guard = guardsOf(entry).find((one) => names(one.id, name));
      assert.ok(guard, `${id}: ${want.handler} runs no guard ${name}`);
      assert.notEqual(guard.file, entry.file, `${id}: ${name} is resolved in the file that adds it, not in ${entry.file}`);
    }
    if (want.checks) {
      assert.deepEqual((entry.checks ?? []).map((check) => last(check.id)), want.checks, `${id}: the checks of what ${want.handler} takes`);
      for (const check of entry.checks ?? []) assert.ok(check.kind.trim().length > 0, `${id}: a check's kind is the framework's own word`);
    }
  }
  for (const want of expect.routes ?? []) {
    const entry = entryOf1(entries, want.handler, id);
    assert.ok(entry.http, `${id}: the route handled by ${want.handler} has an http part`);
    if (want.method !== undefined) assert.equal(entry.http.method?.toUpperCase(), want.method.toUpperCase(), `${id}: the method of ${want.handler}`);
    if (want.path !== undefined) assert.equal(entry.http.path, want.path, `${id}: the path of ${want.handler}`);
    if (want.prefixAsName) {
      assert.ok(entry.http.pathPrefix, `${id}: ${want.handler} is mounted at a prefix written as a name: its pathPrefix`);
      assert.equal(entry.http.path, `{${entry.http.pathPrefix}}${want.rest ?? ""}`, `${id}: the path of ${want.handler} is the prefix's name in braces, then the rest`);
    }
  }
  const handlerOf = (key: string): string => last(entryOf(mapping, key)?.handler?.id ?? key);
  for (const want of expect.matches ?? []) {
    const found = matchPath(mapping, ALIAS, want.method ?? null, want.path);
    assert.deepEqual(found.entries.map(handlerOf).sort(), [...want.handlers].sort(), `${id}: the entries ${want.method ?? ""} ${want.path} matches`);
    if (want.over) assert.deepEqual((found.over ?? []).map(handlerOf).sort(), [...want.over].sort(), `${id}: the routes ${want.path}'s first declared was chosen over`);
  }
  for (const want of expect.requests ?? []) {
    const entry = entryOf1(entries, want.handler, id);
    const units = testsReaching(mapping, [entry.handler!]).units.filter((unit) => unit.unit === want.test || (unit.unit.endsWith(want.test) && !/[\p{L}\p{N}_]/u.test(unit.unit[unit.unit.length - want.test.length - 1]!)));
    if (want.reaches) assert.ok(units.some((unit) => unit.request), `${id}: ${want.test} requests the route of ${want.handler} by its path`);
    else assert.deepEqual(units, [], `${id}: ${want.test} requests no route of ${want.handler}`);
  }
  const redirects = templateFacts(mapping).redirects;
  for (const want of expect.redirects ?? []) {
    const found = redirects.filter((one) => one.in !== null && names(one.in, want.in));
    assert.equal(found.length, 1, `${id}: one redirect in ${want.in}; found ${found.length}`);
    const [redirect] = found;
    if (want.built) assert.deepEqual([redirect!.built ?? false, redirect!.entries], [true, []], `${id}: the redirect in ${want.in} is built at run time: counted, not followed`);
    if (want.handler) assert.deepEqual(redirect!.entries.map(handlerOf), [want.handler], `${id}: the redirect in ${want.in} reaches the entry of ${want.handler}`);
  }
  if (expect.refusals) {
    const routines = new Set([...errorReturns(mapping).values()].flat().flatMap((one) => (one.in ? [last(one.in)] : [])));
    for (const name of expect.refusals.in) assert.ok(routines.has(name), `${id}: ${name} returns an error response: a refusal`);
    for (const name of expect.refusals.none) assert.ok(!routines.has(name), `${id}: ${name} returns none the framework writes: no refusal`);
  }
  if (expect.components) components(spec, fixture, mapping);
  for (const want of expect.middleware ?? []) {
    const entry = entryOf1(entries, want.handler, id);
    assert.equal(entry.kind, "middleware", `${id}: ${want.handler} is a middleware entry`);
    assert.equal(entry.http?.wraps, want.wraps, `${id}: what ${want.handler} runs around`);
  }
}

/** Every file under a folder, as paths. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * A components case: the routines found in the files of the plugin's format (code files of the source, each covered by
 * its PAL mirror), and the uses components write, reaching `refs` of the routine they name.
 */
function components(spec: FrameworkSpec, fixture: FrameworkFixture, mapping: Mapping): void {
  const { id } = fixture;
  const want = fixture.expect.components!;
  const extensions = new Set((spec.components ?? []).flatMap((format) => format.extensions));
  const formatted = [...mapping.catalog.values()].filter((file) => file.source === ALIAS && extensions.has(extname(file.path)));
  if (want.symbols) {
    assert.ok(formatted.length > 0, `${id}: no code file of the plugin's format in the source; the files read: ${[...mapping.catalog.keys()].join(", ")}`);
    for (const file of formatted) {
      const mirror = mapping.workspace.files.find((one) => one.covers === file.path);
      assert.ok(mirror, `${id}: ${file.path} is covered by its PAL mirror pal/${relative(ALIAS, file.path)}.pal`);
    }
    const found = formatted.flatMap((file) => file.scan.symbols.map((symbol) => symbol.name));
    for (const name of want.symbols) assert.ok(found.includes(name), `${id}: ${name} is a routine of a file of the format; found ${found.join(", ") || "none"}`);
  }
  const where = want.symbols ? formatted : [...mapping.catalog.values()].filter((file) => file.source === ALIAS);
  for (const use of want.uses ?? []) {
    const targets = where.flatMap((file) => file.scan.symbols.filter((symbol) => symbol.name === use.symbol).map((symbol) => ({ file: file.path, id: symbol.id })));
    assert.equal(targets.length, 1, `${id}: one routine ${use.symbol}; found ${targets.length}`);
    const sites = refLinks(mapping, targets[0]!, "up").flatMap((link) => link.sites);
    assert.ok(sites.some((site) => site.kind === use.kind), `${id}: refs of ${use.symbol} list a use of kind ${use.kind}; found ${sites.map((site) => `${site.kind} at ${site.file}:${site.line}`).join(", ") || "none"}`);
  }
}

/**
 * The text core prints for the project: the overview, the views list, the entry-points lens, the access view and the
 * flow view of its first entry.
 */
async function printed(mapping: Mapping, root: string, entries: readonly EntryPoint[]): Promise<{ what: string; text: string }[]> {
  const { survey } = await import("../cli/survey.js");
  const options = { root, cwd: root, loaded: mapping } as unknown as Parameters<typeof survey>[1];
  const first = entries.find((entry) => entry.handler) ?? entries[0];
  const runs: [string, string | undefined, Record<string, unknown>][] = [
    ["survey", undefined, {}],
    ["survey --view", undefined, { view: true }],
    ["survey --section entry-points", undefined, { section: "entry-points" }],
    ["survey --view access", undefined, { view: "access" }],
    ...(first ? [[`survey --view flow ${first.file}:${first.range.start.line}`, `${first.file}:${first.range.start.line}`, { view: "flow" }] as [string, string, Record<string, unknown>]] : []),
  ];
  const out: { what: string; text: string }[] = [];
  for (const [what, target, extra] of runs) {
    const result = await survey(target, { ...options, ...extra });
    assert.equal(result.exitCode, 0, `${what}: ${result.stderr.join("\n")}`);
    out.push({ what, text: result.text });
  }
  return out;
}

/**
 * Registers the framework contract's conformance tests for a plugin's spec: one per shared case, on the project in
 * `<sources>/<case id>/`, mapped with the preinstalled language plugins of `languages`. `needs`: the specs of the
 * plugins its manifest needs, by `"<kind>/<id>"` (a template engine's default export): its readers are told they are
 * there, and are given a template engine's region reader.
 */
export function frameworkConformance(spec: FrameworkSpec, options: { sources: string | URL; languages: readonly string[]; needs?: Readonly<Record<string, unknown>> }): void {
  const dir = (typeof options.sources === "string" ? options.sources : fileURLToPath(options.sources)).replace(/\/$/, "");
  describe("conformance: framework", () => {
    it("the spec: queries by language id, or component readers; the http facet, when declared, an object", () => {
      const reads = (spec.components?.length ?? 0) > 0 || (spec.nativeComponents?.length ?? 0) > 0;
      assert.ok((typeof spec.queries === "object" && spec.queries !== null) || (spec.queries === undefined && reads), "queries by language id, or component readers (components, nativeComponents)");
      for (const language of Object.keys(spec.queries ?? {})) assert.ok(options.languages.includes(language), `queries for ${language}, a language the kit is not given`);
      assert.ok(spec.http === undefined || (typeof spec.http === "object" && spec.http !== null), "http: an object, or left out");
      for (const field of ["pathParameter", "requestMembers", "matchOrder", "refusals", "redirects"]) {
        assert.equal((spec as unknown as Record<string, unknown>)[field], undefined, `${field} belongs under http (contract 2)`);
      }
    });
    for (const fixture of FRAMEWORK_FIXTURES) {
      const folder = `${dir}/${fixture.id}`;
      const unmet = fixture.requires.find((need) => IN_SPEC[need] ? !IN_SPEC[need]!(spec) : !existsSync(folder));
      if (unmet) {
        it.skip(`${fixture.id}: ${fixture.about} (${MISSING[unmet]})`);
        continue;
      }
      it(`${fixture.id}: ${fixture.about}`, async (t) => {
        assert.ok(existsSync(folder), `missing conformance source ${folder}/`);
        const reading = fixture.requires.includes("formats") || fixture.requires.includes("readers");
        const project = await mapped(spec, folder, options.languages, reading, options.needs);
        t.after(() => rmSync(project.root, { recursive: true, force: true }));
        ownRules(spec, project, fixture.id);
        expected(spec, fixture, project);
      });
    }
    const first = `${dir}/${FRAMEWORK_FIXTURES[0]!.id}`;
    if (spec.http !== undefined) it.skip("no web words for a plugin without http (the plugin declares http)");
    else if (!IN_SPEC.entries!(spec)) it.skip(`no web words for a plugin without http (${MISSING.entries})`);
    else {
      it("a plugin without http: core's overview, views list, entry-points, access and flow name no URL, route, path, request, page or router", async (t) => {
        assert.ok(existsSync(first), `missing conformance source ${first}/`);
        const project = await mapped(spec, first, options.languages);
        t.after(() => rmSync(project.root, { recursive: true, force: true }));
        for (const { what, text } of await printed(project.mapping, project.root, project.entries)) {
          // A word inside a place or a file's path (`tool/cli.py`) is the place's, not the text's; "one HTML page" is the
          // form PAL writes a view in, not a page of the project.
          const said = text.split("\n").filter((line) => WEB.test(line.replace(/\S*\/\S*/g, "").replace(/\bHTML page\b/g, "")));
          assert.deepEqual(said, [], `${what}: lines with a word of the web`);
        }
      });
    }
  });
}
