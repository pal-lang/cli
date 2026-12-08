import { test } from "node:test";
import assert from "node:assert/strict";
import { askProblem, filedBy, filingOf, whyFiled } from "../../src/engine/filing.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { FILING } from "../filing-fixture.js";
import { offline, repository } from "../repository.js";


async function mapped(t: Parameters<typeof repository>[0]) {
  const root = repository(t, FILING);
  return buildMapping(await loadWorkspace(root, { install: offline }));
}

test("filing: own beats through, the nearest intent names each category, a diamond is walked once, domains own or through", async (t) => {
  const mapping = await mapped(t);
  assert.deepEqual(mapping.diagnostics.filter((one) => one.code.startsWith("E")).map((one) => one.code), []);
  const filing = filingOf(mapping);
  const charge = filing.intents.get("charge_once")!;
  // payments is its own, so money_safe's payments is no "through"; audit's audit_trail is.
  assert.deepEqual(charge.categories, ["payments"]);
  assert.deepEqual(charge.through, [{ category: "audit_trail", via: "audit" }]);
  assert.deepEqual(charge.domains, [{ domain: "money", how: "own" }, { domain: "compliance", how: "through" }]);
  const refund = filing.intents.get("refund_logged")!;
  // It serves charge_once and audit, and charge_once serves audit too: audit is met once, nearest first.
  assert.deepEqual(refund.categories, []);
  assert.deepEqual(refund.through, [{ category: "payments", via: "charge_once" }, { category: "audit_trail", via: "audit" }]);
  assert.deepEqual(refund.domains, [{ domain: "money", how: "through" }, { domain: "compliance", how: "through" }]);
  // The same instance each time: read once per mapping.
  assert.equal(filingOf(mapping), filing);
});

test("filing: an entity bound to two classes is found in marked code by a call of one and a typed use of the other; stated wins once", async (t) => {
  const mapping = await mapped(t);
  const filing = filingOf(mapping);
  // Invoice() in charge_once's marked line; Receipt as a type in refund_logged's.
  assert.deepEqual(filing.intents.get("charge_once")!.entities, [{ name: "Bill", how: "code", at: { file: "backend/app/billing/service.py", line: 11 } }]);
  assert.deepEqual(filing.intents.get("refund_logged")!.entities, [{ name: "Ledger", how: "stated" },
    { name: "Bill", how: "code", at: { file: "backend/app/billing/service.py", line: 17 } }]);
  assert.deepEqual(filing.byEntity("Bill"), { stated: [], code: ["charge_once", "refund_logged"], notes: [] });
  assert.deepEqual({ ...filing.byEntity("Ledger"), notes: filing.byEntity("Ledger").notes.map((note) => note.line) }, { stated: ["refund_logged"], code: [], notes: [18] });
  // An entity both written and found in code is reported once, as written.
  const stated = buildMapping(await loadWorkspace(repository(t, { ...FILING, "pal/backend/billing/service.pal": FILING["pal/backend/billing/service.pal"].replace("{entities: Ledger}", "{entities: Ledger, Bill}"),
    "backend/app/billing/service.py": FILING["backend/app/billing/service.py"].replace("{entities: Ledger}", "{entities: Ledger, Bill}") }), { install: offline }));
  assert.deepEqual(filingOf(stated).intents.get("refund_logged")!.entities, [{ name: "Ledger", how: "stated" }, { name: "Bill", how: "stated" }]);
});

test("filing: what a flag lists, why when not by what it writes, and an unknown name with the nearest", async (t) => {
  const mapping = await mapped(t);
  const filing = filingOf(mapping);
  const listed = (ask: { categories?: string[]; domains?: string[]; entities?: string[] }) => {
    const full = { categories: ask.categories ?? [], domains: ask.domains ?? [], entities: ask.entities ?? [] };
    return [...filing.intents.keys()].filter((slug) => filedBy(filing.intents.get(slug), full));
  };
  assert.deepEqual(listed({ categories: ["audit_trail"] }), ["audit", "charge_once", "refund_logged"]);
  assert.deepEqual(listed({ domains: ["money"] }), ["money_safe", "charge_once", "refund_logged"]);
  // Several names of one flag: any of them; different flags: all of them.
  assert.deepEqual(listed({ categories: ["unused", "payments"] }), ["money_safe", "charge_once", "refund_logged"]);
  assert.deepEqual(listed({ domains: ["money"], entities: ["bill"] }), ["charge_once", "refund_logged"]);
  assert.deepEqual(listed({ categories: ["unused"] }), []);
  const ask = { categories: [], domains: ["money"], entities: ["Bill"] };
  assert.deepEqual(whyFiled(filing.intents.get("refund_logged"), ask, mapping.glossary),
    ["through [charge_once] {categories: payments}", "{entities: Bill} named in its marked code at backend/app/billing/service.py:17"]);
  assert.deepEqual(whyFiled(filing.intents.get("money_safe"), { categories: ["payments"], domains: [], entities: [] }, mapping.glossary), []);
  assert.equal(askProblem(mapping.glossary, { categories: [], domains: ["mony"], entities: [] }),
    "--domain mony: no domain of this project has this name. Did you mean `money`?\n  List (every one): pal-cli glossary");
  assert.equal(askProblem(mapping.glossary, { categories: ["payment"], domains: [], entities: ["ledgr"] }),
    "--category payment: no category of this project has this name. Did you mean `payments`?\n  List (every one): pal-cli glossary");
  assert.equal(askProblem(mapping.glossary, { categories: [], domains: [], entities: ["bill"] }), null);
});
