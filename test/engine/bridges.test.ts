import assert from "node:assert/strict";
import { test } from "node:test";
import { carriedNames, parseFrom, parseTo, patternText, type Parsed } from "../../src/engine/bridge-pattern.js";
import { parseBridges } from "../../src/engine/bridges.js";

// The pattern a side spells an address with, and the file that declares bridges: every rule and fault, with its line.

const pattern = (parsed: Parsed) => {
  assert.ok("pattern" in parsed, "fault" in parsed ? parsed.fault : "");
  return parsed.pattern;
};
const fault = (parsed: Parsed) => {
  assert.ok("fault" in parsed, `expected a fault, parsed ${JSON.stringify(parsed)}`);
  return parsed.fault;
};

test("from: a base in braces kept whole, spaces removed, then literal segments, one segment and the rest by name", () => {
  assert.deepEqual(pattern(parseFrom("{settings.ledger_url}/entries/{entry_id}")), {
    base: "settings.ledger_url", segments: [{ kind: "text", text: "entries" }, { kind: "one", name: "entry_id" }],
  });
  assert.deepEqual(pattern(parseFrom("{ base_url }/files/{rest...}")), { base: "base_url", segments: [{ kind: "text", text: "files" }, { kind: "rest", name: "rest" }] });
  assert.deepEqual(pattern(parseFrom("{authorize_url}")), { base: "authorize_url", segments: [] });
  assert.deepEqual(pattern(parseFrom("{get_jwks_url()}")), { base: "get_jwks_url()", segments: [] });
  assert.deepEqual(pattern(parseFrom("{urls[\"a\"]}/x")), { base: "urls[\"a\"]", segments: [{ kind: "text", text: "x" }] });
  // Without a base: a literal address from /.
  assert.deepEqual(pattern(parseFrom("/api/items/{id}")), { base: null, segments: [{ kind: "text", text: "api" }, { kind: "text", text: "items" }, { kind: "one", name: "id" }] });
  // A trailing / is a last empty segment; / alone is one empty segment.
  assert.deepEqual(pattern(parseFrom("/items/")).segments, [{ kind: "text", text: "items" }, { kind: "text", text: "" }]);
  assert.deepEqual(pattern(parseFrom("/")).segments, [{ kind: "text", text: "" }]);
  assert.deepEqual(pattern(parseFrom("{base}/")).segments, [{ kind: "text", text: "" }]);
  assert.deepEqual(carriedNames(pattern(parseFrom("{b}/{a}/x/{c...}"))), ["a", "c"]);
  assert.equal(patternText(pattern(parseFrom("{ settings . base }/items/{id}/{more...}"))), "{settings.base}/items/{id}/{more...}");
});

test("from: each fault in one sentence", () => {
  assert.match(fault(parseFrom("{settings.ledger_url/entries")), /a brace that is not closed/);
  assert.match(fault(parseFrom("/entries/{id")), /a brace that is not closed/);
  assert.match(fault(parseFrom("/entries/id}")), /a brace that is not closed/);
  assert.match(fault(parseFrom("/files/{rest...}/x")), /a rest name comes last/);
  assert.match(fault(parseFrom("/items?page=1")), /a query or a fragment/);
  assert.match(fault(parseFrom("{base}/items#top")), /a query or a fragment/);
  assert.match(fault(parseFrom("/v{n}/items")), /a placeholder in braces takes a whole segment/);
  assert.match(fault(parseFrom("/items//x")), /an empty segment/);
  assert.match(fault(parseFrom("/{id}/{id}")), /uses the name `id` twice/);
  assert.match(fault(parseFrom("/{a-b}")), /a placeholder's name/);
  assert.match(fault(parseFrom("{}/items")), /empty base/);
  assert.match(fault(parseFrom("{base}items")), /after the base in braces comes \//);
  assert.match(fault(parseFrom("items/{id}")), /starts with neither \/ nor a base/);
  assert.match(fault(parseFrom("  ")), /`from` is empty/);
});

test("to: from /, with only the names from carries; a name from carries and to leaves out is dropped", () => {
  const from = pattern(parseFrom("{base}/entries/{entry_id}/{part...}"));
  assert.deepEqual(pattern(parseTo("/v1/entries/{entry_id}/{part...}", from)).segments.map((one) => one.kind), ["text", "text", "one", "rest"]);
  assert.deepEqual(pattern(parseTo("/v1/entries/{entry_id}", from)), { base: null, segments: [{ kind: "text", text: "v1" }, { kind: "text", text: "entries" }, { kind: "one", name: "entry_id" }] });
  assert.match(fault(parseTo("v1/entries", from)), /does not start with \//);
  assert.match(fault(parseTo("{base}/entries", from)), /does not start with \//);
  assert.match(fault(parseTo("/v1/entries/{id}", from)), /uses `\{id\}`, which `from` does not carry/);
  assert.match(fault(parseTo("/v1/entries?x=1", from)), /a query or a fragment/);
});

const SOURCES = [{ alias: "desk", path: "desk" }, { alias: "ledger", path: "ledger" }, { alias: "runner", path: "tools/runner" }];

/** The faults of a file, as `line: text`. */
const faults = (text: string) => parseBridges(text, SOURCES).faults.map((one) => `${one.line}: ${one.text}`);

test("a valid file: sides, bridges and links read with their lines; the far side's state", () => {
  const read = parseBridges([
    "schema = 1", "", "[[sides]]", "name = \"payments\"", "about = \"the payment provider\"", "reach = \"none\"", "",
    "[[sides]]", "name = \"mailer\"", "reach = \"hub\"", "",
    "[[bridges]]", "name = \"desk_to_ledger\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"", "",
    "[[bridges.links]]", "from = \"{settings.ledger_url}/entries/{id}\"", "to = \"/v1/entries/{id}\"", "within = [\"desk/pages\", \"desk/app.py\"]", "",
    "[[bridges.links]]", "from = \"{settings.ledger_url}/entries\"", "to_name = \"create_entry\"", "",
    "[[bridges]]", "name = \"desk_to_payments\"", "protocol = \"anything\"", "from = \"desk\"", "to = \"payments\"", "about = \"charges\"", "",
    "[[bridges.links]]", "from = \"{settings.payments_url}\"", "",
    "[[bridges]]", "name = \"desk_to_mailer\"", "protocol = \"queue\"", "from = \"desk\"", "to = \"mailer\"", "",
    "[[bridges.links]]", "from = \"{settings.mailer_url}\"", "to = \"/send\"", "",
  ].join("\n"), SOURCES);
  assert.deepEqual(read.faults, []);
  assert.deepEqual(read.sides.map((one) => [one.name, one.line, one.reach, one.about]), [["payments", 3, "none", "the payment provider"], ["mailer", 8, "hub", null]]);
  assert.deepEqual(read.bridges.map((one) => [one.name, one.line, one.protocol, one.from, one.to, one.reach, one.faulty]), [
    ["desk_to_ledger", 12, "http", "desk", "ledger", "setup", false],
    ["desk_to_payments", 27, "anything", "desk", "payments", "none", false],
    ["desk_to_mailer", 37, "queue", "desk", "mailer", "hub", false],
  ]);
  const [first, second] = read.bridges[0]!.links;
  assert.deepEqual([first!.line, first!.within, first!.toPattern?.segments.length, first!.toName], [18, ["desk/pages", "desk/app.py"], 3, null]);
  assert.deepEqual([second!.line, second!.to, second!.toName], [23, null, "create_entry"]);
  assert.equal(read.bridges[1]!.links[0]!.fromPattern?.base, "settings.payments_url");
});

test("each fault of the file, with its line", () => {
  // Not valid TOML: one fault at the line the reader stopped on, nothing read.
  assert.deepEqual(faults("schema = 1\n\n[[bridges]\nname = \"x\"\n").map((one) => one.split(":")[0]), ["3"]);
  assert.match(faults("schema = 1\n\n[[bridges]\nname = \"x\"\n")[0]!, /^3: Not valid TOML: .*; nothing in the file is read\.$/);
  // The schema: missing, or another number.
  assert.deepEqual(faults("[[sides]]\nname = \"a\"\nreach = \"none\"\n"), ["1: `schema` is missing: this pal-cli reads schema 1, written first as `schema = 1`; nothing in the file is read."]);
  assert.deepEqual(faults("# a comment\nschema = 2\n"), ["2: `schema = 2`: this pal-cli reads schema 1; nothing in the file is read."]);
  // Unknown keys, at every level.
  const unknown = faults([
    "schema = 1", "owner = \"me\"", "", "[[sides]]", "name = \"payments\"", "reach = \"none\"", "kind = \"x\"", "",
    "[[bridges]]", "name = \"b\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"", "speed = 1", "",
    "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"", "method = \"GET\"", "",
  ].join("\n"));
  assert.deepEqual(unknown.map((one) => one.replace(/: .*/s, "")), ["2", "7", "14", "19"]);
  assert.match(unknown[0]!, /Unknown key `owner`/);
  assert.match(unknown[1]!, /Unknown key `kind` in side `payments`/);
  assert.match(unknown[2]!, /Unknown key `speed` in bridge `b`/);
  assert.match(unknown[3]!, /Unknown key `method` in link 1 of bridge `b`/);
  // Names: not lower snake_case, used twice; a side named as a source.
  assert.deepEqual(faults([
    "schema = 1", "[[sides]]", "name = \"Pay\"", "reach = \"none\"", "[[sides]]", "name = \"mail\"", "reach = \"hub\"", "[[sides]]", "name = \"mail\"", "reach = \"hub\"",
    "[[sides]]", "name = \"desk\"", "reach = \"none\"",
    "[[bridges]]", "name = \"one\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"", "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"",
    "[[bridges]]", "name = \"one\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"", "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"",
    "[[bridges]]", "name = \"Two-x\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"", "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"",
  ].join("\n")), [
    "3: The side name `Pay` must be lower snake_case, starting with a letter.",
    "9: The side name `mail` is used twice: each side is declared once.",
    "12: The side `desk` is a source of pal.toml: a side is outside this setup; a bridge names a source by its alias in `to`.",
    "23: The bridge name `one` is used twice: each bridge is declared once.",
    "31: The bridge name `Two-x` must be lower snake_case, starting with a letter.",
  ]);
  // A side's reach: missing, or not one of the two.
  assert.deepEqual(faults("schema = 1\n[[sides]]\nname = \"a\"\n[[sides]]\nname = \"b\"\nreach = \"far\"\n"), [
    "2: side `a` has no `reach`: \"none\" (known, not reachable from here) or \"hub\" (reachable only through the hub).",
    "6: `reach` of side `b` is \"far\": write \"none\" (known, not reachable from here) or \"hub\" (only through the hub).",
  ]);
  // from not a source; to neither a source nor a side; a bridge without links; required keys.
  assert.deepEqual(faults([
    "schema = 1", "[[sides]]", "name = \"payments\"", "reach = \"none\"",
    "[[bridges]]", "name = \"a\"", "protocol = \"http\"", "from = \"payments\"", "to = \"ledger\"", "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"",
    "[[bridges]]", "name = \"b\"", "protocol = \"http\"", "from = \"desk\"", "to = \"nowhere\"", "[[bridges.links]]", "from = \"/a\"",
    "[[bridges]]", "name = \"c\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"",
    "[[bridges]]", "name = \"d\"", "protocol = \"\"", "from = \"desk\"", "[[bridges.links]]", "from = \"/a\"",
  ].join("\n")), [
    "8: `from = \"payments\"` of bridge `a` names no source of pal.toml: the sources are `desk`, `ledger`, `runner`.",
    "17: `to = \"nowhere\"` of bridge `b` names neither a source (`desk`, `ledger`, `runner`) nor a side (`payments`).",
    "20: bridge `c` has no links: add a [[bridges.links]] table under it, with `from` and the far end.",
    "25: bridge `d` has no `to`: the side it reaches: a source alias of pal.toml or a [[sides]] name.",
    "27: `protocol` of bridge `d` must be non-empty text: a plain reference such as \"http\", printed as written.",
  ]);
  // A link's far end: both, or neither when the far side is a source (neither is allowed for a side).
  assert.deepEqual(faults([
    "schema = 1", "[[sides]]", "name = \"payments\"", "reach = \"none\"",
    "[[bridges]]", "name = \"a\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"",
    "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"", "to_name = \"read\"",
    "[[bridges.links]]", "from = \"/b\"",
    "[[bridges]]", "name = \"b\"", "protocol = \"http\"", "from = \"desk\"", "to = \"payments\"",
    "[[bridges.links]]", "from = \"{settings.payments_url}\"",
    "[[bridges.links]]", "from = \"{x}\"", "to_name = \"\"",
  ].join("\n")), [
    "13: link 1 of bridge `a` has both `to` and `to_name`: the far end is one of them, the address or the entry's name.",
    "14: link 2 of bridge `a` has neither `to` nor `to_name`: `ledger` is a source of this setup, so the far end is needed (the address as it spells it, or its entry's name).",
    "25: `to_name` of link 2 of bridge `b` must be non-empty text: the far entry's name, as its framework gives it.",
  ]);
  // Pattern faults, at the key's line: braces not closed, a rest name not last, a query, to not from /, a name not carried.
  assert.deepEqual(faults([
    "schema = 1", "[[bridges]]", "name = \"a\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"",
    "[[bridges.links]]", "from = \"{settings.ledger_url/entries\"", "to = \"/v1/entries\"",
    "[[bridges.links]]", "from = \"/files/{rest...}/x\"", "to = \"/files\"",
    "[[bridges.links]]", "from = \"/items?page=1\"", "to = \"/items\"",
    "[[bridges.links]]", "from = \"/items/{id}\"", "to = \"items/{id}\"",
    "[[bridges.links]]", "from = \"/items/{id}\"", "to = \"/v1/items/{item}\"",
  ].join("\n")), [
    "8: `from` of link 1 of bridge `a`: `{settings.ledger_url/entries` has a brace that is not closed.",
    "11: `from` of link 2 of bridge `a`: `/files/{rest...}/x` has `{rest...}` before its last segment: a rest name comes last.",
    "14: `from` of link 3 of bridge `a`: `/items?page=1` holds a query or a fragment (? or #): a pattern is the address up to them.",
    "18: `to` of link 4 of bridge `a`: `to = \"items/{id}\"` does not start with /: it is the address as the far side spells it, from /.",
    "21: `to` of link 5 of bridge `a`: `to = \"/v1/items/{item}\"` uses `{item}`, which `from` does not carry.",
  ]);
  // within: a file or folder of the calling source, inside the repository.
  assert.deepEqual(faults([
    "schema = 1", "[[bridges]]", "name = \"a\"", "protocol = \"http\"", "from = \"runner\"", "to = \"ledger\"",
    "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"", "within = [\"tools/runner/jobs\", \"desk/pages\"]",
    "[[bridges.links]]", "from = \"/b\"", "to = \"/b\"", "within = [\"/etc\"]",
  ].join("\n")), [
    "10: `within` of link 1 of bridge `a` holds `desk/pages`, which is outside `runner` (tools/runner/).",
    "14: `within` of link 2 of bridge `a` holds `/etc`: a file or folder inside the repository, relative to its root.",
  ]);
});

test("a fault in one bridge leaves the other bridges read: the faulty one is kept as written and marked", () => {
  const read = parseBridges([
    "schema = 1",
    "[[bridges]]", "name = \"broken\"", "protocol = \"http\"", "from = \"nowhere\"", "to = \"ledger\"", "[[bridges.links]]", "from = \"/a\"", "to = \"/a\"",
    "[[bridges]]", "name = \"good\"", "protocol = \"http\"", "from = \"desk\"", "to = \"ledger\"", "[[bridges.links]]", "from = \"{base}/a/{id}\"", "to = \"/a/{id}\"",
  ].join("\n"), SOURCES);
  assert.deepEqual(read.faults.map((one) => one.line), [5]);
  assert.deepEqual(read.bridges.map((one) => [one.name, one.faulty, one.links.length]), [["broken", true, 1], ["good", false, 1]]);
  assert.equal(read.bridges[1]!.links[0]!.fromPattern?.base, "base");
});
