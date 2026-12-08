import { toml } from "./repository.js";

// Plan 056 (survey views), 003 the view model: a source large enough for survey's parts (more than 12 files with
// code), two intents serving a third that is marked nowhere, a proof case with its test, a doubt, a note in category
// security, and a raise. `features` sets how many feature folders (each a models, service and routes file).

const cap = (name: string) => `${name[0]!.toUpperCase()}${name.slice(1)}`;

export function viewsFixture(features: readonly string[] = ["orders", "users", "billing", "audit"]): Record<string, string> {
  const files: Record<string, string> = {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", tests: ["tests/**/*.py"] }),
    "app/__init__.py": "",
    "app/util/__init__.py": "",
    "app/util/errors.py": "def to_envelope(error):\n    return {\"error\": error}\n",
    "app/util/clock.py": "def now():\n    return 0\n",
  };
  for (const name of features) {
    files[`app/${name}/__init__.py`] = "";
    files[`app/${name}/models.py`] = `class ${cap(name)}:\n    pass\n`;
    const marker = name === "orders" ? "    # pal-intent: orders_need_value An order needs a value; without one it is refused.\n"
      : name === "users" ? "    # pal-intent: users_need_value A user needs a value; without one it is refused.\n" : "";
    const note = name === "orders" ? "    # pal-note: [doubt] a value of zero passes this check\n"
      : name === "billing" ? "    # pal-note: [doubt] {categories: security} the amount is never compared with the order\n" : "";
    files[`app/${name}/service.py`] = `from app.util.errors import to_envelope\nfrom app.util.clock import now\nfrom app.${name}.models import ${cap(name)}\n\n\n` +
      `def handle(value):\n${marker}    if value is None:\n        raise ValueError("${name} needs a value")\n${note}    return to_envelope(now()) or ${cap(name)}()\n`;
    files[`app/${name}/routes.py`] = `from app.${name}.service import handle\n\n\ndef route(value):\n    return handle(value)\n`;
  }
  files["app/main.py"] = `${features.map((name) => `from app.${name}.routes import route as ${name}_route`).join("\n")}\n\n\ndef main():\n    return [${features.map((name) => `${name}_route(1)`).join(", ")}]\n`;
  files["tests/__init__.py"] = "";
  files["tests/test_orders.py"] = "import pytest\nfrom app.orders.service import handle\n\n\n# pal-proof: orders_need_value/missing an order with no value is refused\ndef test_missing():\n    with pytest.raises(ValueError):\n        handle(None)\n";
  files["pal/_map.pal"] = "!! [orders_are_checked] Every order and every user is checked before it is kept.\n";
  if (features.includes("orders")) files["pal/orders/service.pal"] = "routine handle(value)\n  !! [orders_need_value] An order needs a value; without one it is refused.\n     ^^ [orders_are_checked]\n     ?? [missing] an order with no value is refused\n";
  if (features.includes("users")) files["pal/users/service.pal"] = "routine handle(value)\n  !! [users_need_value] A user needs a value; without one it is refused.\n     ^^ [orders_are_checked]\n";
  return files;
}

/** The case added after the record, so only a case waits: `1 case not agreed yet`, not `proposed`. */
export const ADDED_CASE = { "pal/users/service.pal": "routine handle(value)\n  !! [users_need_value] A user needs a value; without one it is refused.\n     ^^ [orders_are_checked]\n     ?? [empty] a user with no value is refused\n" };

// The what-if: [blood_relative_witness] is marked in add_witness, which calls the helper is_relative and is called by
// file_statement (marked with [statement_needs_witness], which serves it); its case has a tagged test.
export const WITNESS: Record<string, string> = {
  "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\ntests = ["tests/**/*.py"]\n',
  "app/__init__.py": "",
  "app/services/__init__.py": "",
  "app/services/user/__init__.py": "",
  "app/witness/__init__.py": "RELATIVES = {\"parent\", \"sibling\", \"child\", \"first_cousin\"}\n\n\ndef is_relative(relation):\n    return relation in RELATIVES\n",
  "app/services/user/witness.py": "from app.witness import is_relative\n\n\ndef add_witness(statement, witness, relation):\n" +
    "    # pal-intent: blood_relative_witness A user cannot bring a witness who is a blood relative.\n" +
    "    if is_relative(relation):\n        raise ValueError(\"A blood relative cannot witness this statement\")\n" +
    "    statement.witnesses.append(witness)\n    return statement\n",
  "app/services/user/statement.py": "from app.services.user.witness import add_witness\n\n\ndef file_statement(statement, witness, relation):\n" +
    "    # pal-intent: statement_needs_witness A statement is filed only with a witness.\n    if witness is None:\n        raise ValueError(\"A statement needs a witness\")\n" +
    "    return add_witness(statement, witness, relation)\n",
  "tests/test_witness.py": "import pytest\nfrom app.services.user.witness import add_witness\n\n\n" +
    "# pal-proof: blood_relative_witness/first_cousin a first cousin is refused\ndef test_first_cousin_refused():\n" +
    "    with pytest.raises(ValueError):\n        add_witness(object(), \"w\", \"first_cousin\")\n",
  "pal/app/_map.pal": "!! [community_trust] People must trust the procedures of the system.\n",
  "pal/app/witness/_map.pal": "!! [witness_legitimacy]\n   For people to trust a statement, the user brings someone other than a close relative.\n   ^^ [community_trust]\n",
  "pal/app/services/user/witness.pal": "routine add_witness(statement, witness, relation)\n" +
    "  !! [blood_relative_witness] A user cannot bring a witness who is a blood relative.\n     ^^ [witness_legitimacy]\n" +
    "     ?? [first_cousin] a first cousin is refused\n",
  "pal/app/services/user/statement.pal": "routine file_statement(statement, witness, relation)\n" +
    "  !! [statement_needs_witness] A statement is filed only with a witness.\n     ^^ [blood_relative_witness]\n",
};
