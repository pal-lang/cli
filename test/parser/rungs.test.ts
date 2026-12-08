import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, type Declaration, type Item, type Rung } from "../../src/index.js";

function rungs(source: string): Record<string, Rung> {
  const result = parse(source);
  assert.deepEqual(result.diagnostics, []);
  const out: Record<string, Rung> = {};
  const walk = (items: Item[] | null) => {
    for (const item of items ?? []) {
      if ("rung" in item) {
        out[(item as Declaration).qualifiedName] = item.rung;
        walk(item.body);
      }
    }
  };
  walk(result.file.items);
  return out;
}

test("each row of the rung table (10 §2)", () => {
  assert.deepEqual(
    rungs(`routine one(x)
  !! [rule] text
  return x|a|b

routine two(x)
  !! [rule] text
  return x|a|...

routine three(x)
  return x|a|b

routine four(x)
  return x|&a|::b(x)|...|c

routine five(x)
  !! [rule] text

routine five_open(x)
  !! [rule] text
  ...

routine six(x)

routine six_open(x)
  ...
`),
    { one: "rung-1", two: "rung-2", three: "rung-3", four: "rung-4", five: "rung-5", five_open: "rung-5", six: "rung-6", six_open: "rung-6" },
  );
});

test("own intents count wherever they attach; nested declarations keep theirs", () => {
  assert.deepEqual(
    rungs(`routine stage_line_intent(request)
  return request
    | attach_trace_id
    !! [auth_first] authentication runs first
    | authenticate
    | ...

routine directed(user)
  !! user.created_at [timestamp] a value that is not a timestamp is rejected
  return user.created_at|save

routine on_omission(x)
  !! [no_logs] nothing logged here
  ...
  return x|a

class Service
  !! [rule] a class-level rule
  routine inner(x)
    return x|a
  ...

routine outer(x)
  routine helper(y)
    !! [rule] text
  return x|helper
`),
    {
      stage_line_intent: "rung-2",
      directed: "rung-1",
      on_omission: "rung-2",
      Service: "rung-5",
      "Service.inner": "rung-3",
      outer: "rung-3",
      "outer.helper": "rung-5",
    },
  );
});

test("an open slot in an argument or an input counts as `...`", () => {
  assert.deepEqual(rungs("routine a(x)\n  return x|f(...)\n\nroutine b(x)\n  return ...|f\n"), { a: "rung-4", b: "rung-4" });
});

test("file-level statements get a rung for the file; a file without them has none", () => {
  assert.equal(parse("!! [entry] the worker starts here\nget_args|validate|run_worker\n").file.rung, "rung-1");
  assert.equal(parse("get_args|...|run_worker\n").file.rung, "rung-4");
  assert.equal(parse("!! [rule] text\nroutine f()\n").file.rung, null);
});
