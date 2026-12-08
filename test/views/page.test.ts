import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { pack, unpack } from "../../src/views/html.js";
import { VIEW_SCHEMA, type View, type ViewEdge, type ViewNode } from "../../src/views/model.js";

// Plan 056 (survey views), 004 the HTML file: the page script's pure functions, run without a document (the script
// starts its page only where there is one). The repository has no DOM for tests; the page itself is walked in a
// browser by hand, and its layout rules are pinned here: the columns, the fold at 40 boxes, label wrapping (no text
// past its box), the search, the outline, the what-if colouring.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const SCRIPT = readFileSync(new URL("../../../templates/view/view.js", import.meta.url), "utf8");

/** The script's functions, as the page has them; what they return is copied into this realm (a Set is kept). */
function palView(): Json {
  const sandbox: Json = {};
  runInNewContext(SCRIPT, sandbox);
  const api = sandbox.PalView;
  const plain = (value: unknown) => (value === null || typeof value !== "object" || Object.prototype.toString.call(value) === "[object Set]" ? value : JSON.parse(JSON.stringify(value)));
  return new Proxy(api, { get: (target, key) => (key === "raw" ? target : typeof target[key] === "function" ? (...args: unknown[]) => plain(target[key](...args)) : target[key]) });
}

const node = (id: string, extra: Partial<ViewNode> = {}): ViewNode => ({ id, kind: "file", label: id.slice(id.indexOf(":") + 1), words: null, place: null, group: null,
  states: [], notes: [], facts: {}, open: `pal-cli survey --view codebase ${id.slice(id.indexOf(":") + 1)}`, ...extra });
const edge = (from: string, to: string, extra: Partial<ViewEdge> = {}): ViewEdge => ({ from, to, kind: "uses", states: [], reason: null, count: 1, place: null, ...extra });
const view = (nodes: ViewNode[], edges: ViewEdge[], extra: Partial<View> = {}): View => ({
  schema: VIEW_SCHEMA, name: "codebase", title: "codebase: app", target: "app", level: "folder", question: "q", command: "pal-cli survey --view codebase app", summary: [], legend: [],
  groups: [], nodes, edges, limits: [], omitted: [], next: [], picture: { centre: null, columns: [] },
  around: { left: { heading: "what uses or calls it", end: "to" }, right: { heading: "what it uses or calls", end: "from" } }, ...extra });

const COLOURS = { "N open items": "red", "1 open item": "red", "needs review": "yellow", "if changed": "red", "no PAL file": "dim" };

/** Every box's lines fit inside it, and no two boxes overlap. */
function wellLaidOut(P: Json, layout: Json): void {
  for (const box of layout.boxes) {
    for (const line of box.lines) {
      const width = line.reduce((sum: number, seg: Json) => sum + P.charMeasure(seg.text, seg.cls), 0);
      assert.ok(width <= box.width - 16 + 0.01, `"${line.map((seg: Json) => seg.text).join("")}" is ${width} wide in a box of ${box.width}`);
    }
  }
  for (const [i, a] of layout.boxes.entries()) for (const b of layout.boxes.slice(i + 1)) {
    assert.ok(!(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height), `${a.id} overlaps ${b.id}`);
  }
  for (const box of layout.boxes) assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= layout.width && box.y + box.height <= layout.height, `${box.id} is inside the picture`);
}

test("the column layout: left band, centre, right band, then the below row; rows in the model's order", () => {
  const P = palView();
  const nodes = [node("folder:app/x", { kind: "folder", label: "app/x/" }), node("part:a/control", { kind: "part", label: "control" }), node("part:a/shared", { kind: "part", label: "shared" }),
    node("file:app/x/b.py", { group: "g:app/x/" }), node("file:app/x/a.py", { group: "g:app/x/", states: ["1 open item"] })];
  const made = view(nodes, [edge("part:a/control", "folder:app/x", { count: 4 }), edge("folder:app/x", "part:a/shared", { count: 2 })], {
    picture: { centre: "folder:app/x", columns: [{ side: "left", heading: "parts that use it", nodes: ["part:a/control"] }, { side: "centre", heading: "this one", nodes: ["folder:app/x"] },
      { side: "right", heading: "parts it uses", nodes: ["part:a/shared"] }, { side: "below", heading: "app/x/", nodes: ["file:app/x/b.py", "file:app/x/a.py"] }] } });
  const layout = P.layoutPicture(made.picture, made, { colours: COLOURS });
  const at = (id: string) => layout.boxes.find((box: Json) => box.id === id);
  assert.ok(at("part:a/control").x < at("folder:app/x").x && at("folder:app/x").x < at("part:a/shared").x, "left, centre, right");
  assert.ok(at("file:app/x/b.py").y > at("folder:app/x").y + at("folder:app/x").height, "the members below");
  assert.ok(at("file:app/x/b.py").y < at("file:app/x/a.py").y, "in the model's order, not by name");
  assert.equal(at("file:app/x/a.py").colour, "red");
  assert.deepEqual(at("file:app/x/a.py").lines[0], [{ text: "a.py", cls: "name" }], "the folder the heading names is left off the path");
  assert.deepEqual(at("file:app/x/a.py").lines.at(-1), [{ text: "1 open item", cls: "st-red" }], "the state in words, with its colour");
  // The two side links are drawn whole, labelled with kind and count, arrows at their `to` end.
  const sides = layout.links.filter((link: Json) => link.bus === undefined);
  assert.deepEqual(sides.map((link: Json) => link.label).sort(), ["uses 2", "uses 4"]);
  assert.ok(sides.every((link: Json) => /^M[\d.]+ [\d.]+ C[\d. ]+$/.test(link.path)), "one curve each");
  assert.deepEqual(layout.headings.map((heading: Json) => heading.lines.map((line: Json) => line.text).join(" ")), ["parts that use it", "parts it uses", "app/x/ (2)"]);
  wellLaidOut(P, layout);
  assert.deepEqual(P.layoutPicture(made.picture, made, { colours: COLOURS }), layout, "the same layout every time");
});

test("a column of more than 40 boxes shows 39 and folds the rest into one box", () => {
  const P = palView();
  assert.deepEqual(P.foldColumn(["a", "b"]), { shown: ["a", "b"], hidden: [] });
  const ids = Array.from({ length: 52 }, (_, index) => `file:app/f${String(index).padStart(2, "0")}.py`);
  assert.equal(P.foldColumn(ids.slice(0, 40)).hidden.length, 0, "40 fit");
  const fold = P.foldColumn(ids);
  assert.equal(fold.shown.length, 39);
  assert.deepEqual(fold.hidden, ids.slice(39));
  const made = view([node("folder:app", { kind: "folder", label: "app/" }), ...ids.map((id) => node(id))], [],
    { picture: { centre: "folder:app", columns: [{ side: "centre", heading: "", nodes: ["folder:app"] }, { side: "below", heading: "app/", nodes: ids }] } });
  const layout = P.layoutPicture(made.picture, made, {});
  const below = layout.boxes.filter((box: Json) => box.side === "below");
  assert.equal(below.length, 40, "at most 40 boxes in a column");
  assert.equal(below.at(-1).id, null);
  assert.equal(below.at(-1).lines[0][0].text, "… 13 more");
  assert.equal(below.at(-1).fold.length, 13);
  assert.deepEqual(layout.columns.find((column: Json) => column.side === "below").hidden, ids.slice(39), "the folded rows, for the outline");
  wellLaidOut(P, layout);
});

test("labels: a path shortened in the middle, a slug wrapped at its underscores, never wider than the box", () => {
  const P = palView();
  const measure = P.charMeasure;
  const path = "app/services/acct/exchange/very_long_folder_name/exchange_service.py";
  const short = P.shortenMiddle(path, 200, measure, "name");
  assert.ok(measure(short, "name") <= 200, short);
  assert.match(short, /^app.*…\/exchange_service\.py$/, "the start and the whole last part");
  assert.equal(P.shortenMiddle("app/x.py", 200, measure, "name"), "app/x.py", "a path that fits is whole");
  assert.match(P.shortenMiddle("a_name_with_no_slash_at_all_that_is_long", 120, measure, "name"), /^a_name.*….*long$/);
  const lines = P.wrapText("[admin_powers_stay_with_platform_admins]", 200, measure, "name");
  assert.ok(lines.length > 1 && lines.every((line: string) => measure(line, "name") <= 200), lines.join(" | "));
  assert.equal(lines.join(""), "[admin_powers_stay_with_platform_admins]", "wrapped, nothing lost");
  assert.ok(lines.slice(0, -1).every((line: string) => line.endsWith("_")), "broken after an underscore");
  assert.deepEqual(P.wrapText("two words", 400, measure, "st"), ["two words"]);
  const hard = P.wrapText("x".repeat(90), 100, measure, "st");
  assert.ok(hard.every((line: string) => measure(line, "st") <= 100) && hard.join("") === "x".repeat(90), "a word with no break is cut between characters");
  // A symbol: its name first, its file under it; every state in words; the pinned notes counted.
  const box = P.boxLines(node("symbol:app/services/acct/exchange_service.py::ExchangeService.validate_exchange_token", { kind: "symbol",
    label: "app/services/acct/exchange_service.py::ExchangeService.validate_exchange_token", facts: { callers: 3, callees: 7 },
    notes: [{ tag: "doubt", category: null, words: "w", place: "app/x.py:3" }] }), ["no test reaches it", "2 open items"], 234, measure, COLOURS, "");
  assert.equal(box[0][0].cls, "name");
  assert.ok(box.some((line: Json) => line[0].cls === "sub" && /exchange_service\.py$/.test(line[0].text)));
  assert.ok(box.some((line: Json) => line.some((seg: Json) => seg.text === "callers 3 · callees 7")));
  assert.ok(box.some((line: Json) => line.some((seg: Json) => seg.text === "2 open items" && seg.cls === "st-red")));
  assert.ok(box.some((line: Json) => line.some((seg: Json) => seg.text === "1 pinned note")));
  for (const line of box) assert.ok(line.reduce((sum: number, seg: Json) => sum + measure(seg.text, seg.cls), 0) <= 234);
});

test("the search: slug, words, path or symbol name, every word typed; nothing typed filters nothing", () => {
  const P = palView();
  const made = view([node("intent:owner_powers", { kind: "intent", label: "[owner_powers]", words: "Broad powers stay with the owners" }),
    node("symbol:app/gates.py::require_owner", { kind: "symbol", label: "require_owner", place: "app/gates.py:233" }),
    node("file:app/routes/acct.py", { notes: [{ tag: "doubt", category: null, words: "the cookie is not checked", place: "app/routes/acct.py:4" }] })], []);
  const found = (query: string) => [...P.searchMatches(made, query) ?? []].sort();
  assert.deepEqual(found("OWNER"), ["intent:owner_powers", "symbol:app/gates.py::require_owner"], "case does not matter");
  assert.deepEqual(found("broad powers"), ["intent:owner_powers"], "words, each of them");
  assert.deepEqual(found("gates.py"), ["symbol:app/gates.py::require_owner"], "a path");
  assert.deepEqual(found("require_owner"), ["symbol:app/gates.py::require_owner"], "a symbol name");
  assert.deepEqual(found("cookie"), ["file:app/routes/acct.py"], "a pinned note's words");
  assert.deepEqual(found("owner nowhere"), []);
  assert.equal(P.searchMatches(made, "  "), null);
});

test("the outline: groups as a tree, an intent under each intent it serves, those on their own last; the search keeps the rows above a match", () => {
  const P = palView();
  const intent = (slug: string, file: string) => node(`intent:${slug}`, { kind: "intent", label: `[${slug}]`, group: `g:${file}` });
  const made = view([intent("top", "pal/a.pal"), intent("mid", "pal/b.pal"), intent("leaf", "pal/b.pal"), intent("both", "pal/b.pal"), intent("other", "pal/a.pal"), intent("alone", "pal/b.pal")],
    [edge("intent:mid", "intent:top", { kind: "serves" }), edge("intent:leaf", "intent:mid", { kind: "serves" }), edge("intent:both", "intent:top", { kind: "serves" }),
      edge("intent:both", "intent:other", { kind: "serves" })], {
      name: "intents", groups: [{ id: "g:pal/a.pal", kind: "file", label: "pal/a.pal", parent: null }, { id: "g:pal/b.pal", kind: "file", label: "pal/b.pal", parent: null }],
      outline: { nest: "serves", alone: "on their own" } });
  const rows = P.outlineRows(made, new Map(), null);
  const said = rows.map((row: Json) => `${"  ".repeat(row.depth)}${row.type === "node" ? row.id.slice(7) : row.type === "group" ? row.id : row.label}${row.also?.length ? ` (also ${row.also.join(",")})` : ""}`);
  assert.deepEqual(said, ["g:pal/a.pal", "  top", "    mid", "      leaf", "    both (also intent:other)", "  other", "    both (also intent:top)", "on their own", "  alone"],
    "pal/b.pal has nothing of its own to list: each of its intents stands under one it serves, or on its own");
  const closed = P.outlineRows(made, new Map([["n|intent:top", false]]), null);
  assert.ok(!closed.some((row: Json) => row.id === "intent:mid"), "a closed row hides what is under it");
  const searched = P.outlineRows(made, new Map([["n|intent:top", false]]), new Set(["intent:leaf"]));
  assert.deepEqual(searched.map((row: Json) => row.id), ["g:pal/a.pal", "intent:top", "intent:mid", "intent:leaf"], "a match and the rows above it, open");
});

test("the what-if: its rows colour the nodes and links they name, each with its reason; off, the state now", () => {
  const P = palView();
  const rows = [
    { owner: "for the human", rule: "wording", node: "intent:x", link: null, reason: "its new words wait", adds: ["if changed"], linkAdds: [] },
    { owner: "for the human", rule: "serves", node: "intent:s", link: { from: "intent:s", to: "intent:x", kind: "serves" }, reason: "its words include x's", adds: ["needs review"], linkAdds: ["needs review"] },
    { owner: "for you", rule: "record", node: "place:app/x.py:3", link: { from: "intent:x", to: "place:app/x.py:3", kind: "marked" }, reason: "read again", adds: ["needs review"], linkAdds: ["needs review"] },
    { owner: "to look at", rule: "dependents", node: "place:app/y.py:9", link: { from: "place:app/y.py:9", to: "intent:x", kind: "calls" }, reason: "calls it", adds: [], linkAdds: ["needs review"] },
  ];
  const own = view([node("intent:x", { kind: "intent", states: ["agreed", "if changed"] }), node("intent:s", { kind: "intent", states: ["agreed", "needs review"] }),
    node("place:app/x.py:3", { kind: "symbol", states: ["needs review"] }), node("place:app/y.py:9", { kind: "symbol", states: ["needs review"] })],
  [edge("intent:s", "intent:x", { kind: "serves", states: ["needs review"], reason: "its words include x's" }), edge("intent:x", "place:app/x.py:3", { kind: "marked", states: ["needs review"], reason: "read again" }),
    edge("place:app/y.py:9", "intent:x", { kind: "calls", states: ["needs review"], reason: "calls it" })], { name: "intents", whatIf: rows as never });
  const ownNode = (id: string) => own.nodes.find((one) => one.id === id)!;
  // Off: each node's state now (the what-if's own states taken away); a state it had before stays.
  assert.deepEqual(P.statesNow(ownNode("intent:x"), own), ["agreed"]);
  assert.deepEqual(P.statesNow(ownNode("intent:s"), own), ["agreed"]);
  assert.deepEqual(P.statesNow(ownNode("place:app/y.py:9"), own), ["needs review"], "yellow already, so the what-if added nothing");
  assert.deepEqual(P.shownLink(own.edges[0], own, null), { states: [], reason: null });
  // On, from another level that holds the same intents (the forest): the rows' states come back, with their reasons.
  const active = { command: own.command, rows, marks: P.raw.whatIfMarks(rows), centre: "intent:x", label: "[x]" };
  const forest = view([node("intent:x", { kind: "intent", states: ["agreed"] }), node("intent:s", { kind: "intent", states: ["agreed"] }), node("intent:q", { kind: "intent", states: ["agreed"] })],
    [edge("intent:s", "intent:x", { kind: "serves" })], { name: "intents" });
  const shown = (id: string) => P.shownStates(forest.nodes.find((one) => one.id === id), forest, active);
  assert.deepEqual(shown("intent:x"), ["agreed", "if changed"]);
  assert.deepEqual(shown("intent:s"), ["agreed", "needs review"]);
  assert.deepEqual(shown("intent:q"), ["agreed"], "a row the what-if does not hold is not coloured");
  assert.equal(P.strongest(COLOURS, shown("intent:s")), "yellow");
  assert.deepEqual(P.shownLink(forest.edges[0], forest, active), { states: ["needs review"], reason: "its words include x's" });
  assert.deepEqual(P.shownStates(ownNode("place:app/x.py:3"), own, active), ["needs review"]);
});

test("the picture of a focus: its level's own when the page holds it, else its links in this level", () => {
  const P = palView();
  const forest = view([node("intent:x", { kind: "intent", open: "pal-cli survey --view intents '!x'" }), node("intent:s", { kind: "intent", open: "pal-cli survey --view intents '!s'" })],
    [edge("intent:s", "intent:x", { kind: "serves" })], { name: "intents", around: { left: { heading: "what it serves", end: "from" }, right: { heading: "what serves it", end: "to" } } });
  const one = view([node("intent:x", { kind: "intent" })], [], { name: "intents", command: "pal-cli survey --view intents '!x'", picture: { centre: "intent:x", columns: [{ side: "centre", heading: "", nodes: ["intent:x"] }] } });
  const levels = new Map([[forest.command, forest], [one.command, one]]);
  assert.equal(P.pictureFor(forest, "intent:x", levels).level.command, one.command);
  const around = P.pictureFor(forest, "intent:s", levels);
  assert.equal(around.level.command, forest.command);
  assert.deepEqual(around.picture.columns.map((column: Json) => [column.side, column.heading, column.nodes]), [["left", "what it serves", ["intent:x"]], ["centre", "", ["intent:s"]]]);
  assert.deepEqual(P.pictureFor(forest, null, levels).picture, forest.picture, "no focus: the level's own picture");
});

test("in the editor's panel: an intent's slug for Show in Decisions; where the page was, taken back after a reload while it still holds it", () => {
  const P = palView();
  assert.equal(P.intentSlug(node("intent:orders_need_value", { kind: "intent" })), "orders_need_value");
  assert.equal(P.intentSlug(node("file:app/x.py")), null, "only an intent has one");
  const forest = view([node("intent:x", { kind: "intent", open: "pal-cli survey --view intents '!x'" }), node("intent:s", { kind: "intent" })], [],
    { name: "intents", command: "pal-cli survey --view intents", picture: { centre: null, columns: [] } });
  const one = view([node("intent:x", { kind: "intent" }), node("file:app/x.py")], [], { name: "intents", command: "pal-cli survey --view intents '!x'",
    picture: { centre: "intent:x", columns: [{ side: "centre", heading: "", nodes: ["intent:x"] }] } });
  const levels = new Map([[forest.command, forest], [one.command, one]]);
  const commands = (back: Json) => back.trail.map((step: Json) => [step.level.command, step.focus]);
  const kept = P.restoredTrail(forest, levels, [forest.command, one.command], "file:app/x.py");
  assert.deepEqual(commands(kept), [[forest.command, null], [one.command, "file:app/x.py"]]);
  assert.equal(kept.focusKept, true);
  const gone = P.restoredTrail(forest, levels, [forest.command, one.command], "file:app/gone.py");
  assert.deepEqual(commands(gone), [[forest.command, null], [one.command, "intent:x"]], "a focus no longer there: the level's own centre");
  assert.equal(gone.focusKept, false);
  const missing = P.restoredTrail(forest, levels, [forest.command, "pal-cli survey --view intents '!gone'", one.command], "file:app/x.py");
  assert.deepEqual(commands(missing), [[forest.command, null]], "a level the page no longer holds ends the trail there; its focus is not in the first level");
  assert.equal(missing.focusKept, false);
  assert.deepEqual(commands(P.restoredTrail(forest, levels, [forest.command, "pal-cli survey --view intents '!gone'"], "intent:x")), [[forest.command, "intent:x"]],
    "a focus the level kept still holds stays");
  assert.deepEqual(commands(P.restoredTrail(forest, levels, undefined, null)), [[forest.command, null]], "nothing saved: the page as it opens");
  assert.deepEqual(commands(P.restoredTrail(forest, levels, [forest.command], "intent:s")), [[forest.command, "intent:s"]]);
});

test("the page writes no inline style attribute and no inline handler: the editor's panel allows only its own nonced style and script", () => {
  assert.doesNotMatch(SCRIPT, /style=\\"/, "a style is set on the element (CSSOM), never written as an attribute");
  assert.doesNotMatch(SCRIPT, /\son[a-z]+=\\"/, "no onclick= and the like: events are listened for");
  assert.match(SCRIPT, /typeof global\.acquireVsCodeApi === "function"/, "the host is told apart by acquireVsCodeApi alone");
});

test("packing: values met twice are written once and read back as they were; the same levels give the same bytes", () => {
  const shared = { id: "file:app/x.py", label: "app/x.py", words: "a long enough sentence to be shared" };
  const levels = [{ nodes: [shared, { ...shared }], words: "a long enough sentence to be shared" }, { nodes: [shared], other: "short" }];
  const packed = pack(levels);
  assert.ok(packed.table.length >= 1);
  assert.ok(JSON.stringify(packed).length < JSON.stringify(levels).length);
  assert.deepEqual(unpack(packed.table, packed.value), levels);
  assert.equal(JSON.stringify(pack(levels)), JSON.stringify(packed));
  const P = palView();
  assert.deepEqual(P.unpack({ table: packed.table, levels: packed.value }), levels, "the page reads it back the same");
});

test("text colours keep a contrast of at least 4.5:1 on the surfaces they sit on, in the light and the dark theme", () => {
  const css = readFileSync(new URL("../../../templates/view/view.css", import.meta.url), "utf8");
  const tokens = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((match) => [match[1]!, match[2]!.toLowerCase()]));
  const light = tokens(css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {"))));
  const darkBlock = css.slice(css.indexOf(':root[data-theme="dark"] {'));
  const dark = tokens(darkBlock.slice(0, darkBlock.indexOf("}")));
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
  // Each text token on each surface it is drawn on: the page, the panes, the boxes, a red or yellow box.
  const pairs: [string, string][] = [["text", "bg"], ["text", "panel"], ["text", "box"], ["text", "red-bg"], ["text", "yellow-bg"], ["muted", "bg"], ["muted", "panel"], ["muted", "box"],
    ["muted", "red-bg"], ["muted", "yellow-bg"], ["muted", "code-bg"], ["red", "bg"], ["red", "box"], ["red", "red-bg"], ["red", "panel"], ["yellow", "bg"], ["yellow", "box"], ["yellow", "yellow-bg"],
    ["yellow", "red-bg"], ["yellow", "panel"], ["accent", "bg"], ["accent", "panel"], ["accent", "box"], ["dim", "bg"], ["dim", "box"], ["dim", "panel"]];
  for (const [theme, colours] of [["light", light], ["dark", dark]] as const) {
    for (const [fore, back] of pairs) {
      assert.ok(colours[fore] && colours[back], `${theme}: --${fore} and --${back} are defined`);
      const ratio = contrast(colours[fore]!, colours[back]!);
      assert.ok(ratio >= 4.5, `${theme}: --${fore} on --${back} is ${ratio.toFixed(2)}:1`);
    }
  }
});
