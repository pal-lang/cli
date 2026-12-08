import assert from "node:assert/strict";
import { test } from "node:test";
import { repository } from "../repository.js";
import { run } from "./run.js";

// One word for one thing: a `!!` item is an intent and the `^^` link reads "serves" / "served by". The old words
// (rule, reason, parent decision, because of) must not come back into what pal-cli prints. Lines that quote the
// project's own words or code are the project's, not PAL's: text inside “…”, ‘…’ or backticks, and the lines under
// CODE, are left out of the check.
const OLD = /\b(rule|rules|reason|reasons|parent decision|parent decisions|because of)\b/i;

const project = {
  "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\ntests = ["tests/**/*.py"]\n',
  "app/__init__.py": "",
  "app/witness/__init__.py": 'RELATIVES = {"parent", "sibling", "child", "first_cousin"}\n',
  "app/services/__init__.py": "",
  "app/services/user/__init__.py": "",
  "app/services/user/witness.py": "from app.witness import RELATIVES\n\n\n" +
    "def add_witness(statement, witness, relation):\n" +
    "    # pal-intent: blood_relative_witness A user cannot bring a witness who is a blood relative.\n" +
    "    if relation in RELATIVES:\n" +
    "        raise ValueError(\"A blood relative cannot witness this statement\")\n" +
    "    statement.witnesses.append(witness)\n" +
    "    return statement\n",
  "tests/test_witness.py": "import pytest\nfrom app.services.user.witness import add_witness\n\n\n" +
    "# pal-proof: blood_relative_witness/first_cousin a first cousin is refused\n" +
    "def test_first_cousin_refused():\n    with pytest.raises(ValueError):\n        add_witness(object(), \"w\", \"first_cousin\")\n",
  "pal/app/_map.pal": "!! [community_trust] People must trust the procedures of the system; it has legitimacy checks and boundaries.\n",
  "pal/app/witness/_map.pal": "!! [witness_legitimacy]\n" +
    "   For people to trust a statement, the user brings someone other than a close relative or sibling.\n" +
    "   ^^ [community_trust]\n",
  "pal/app/services/user/witness.pal": "routine add_witness(statement, witness, relation)\n" +
    "  !! [blood_relative_witness] A user cannot bring a witness who is a blood relative.\n" +
    "     ^^ [witness_legitimacy]\n" +
    "     ?? [first_cousin] a first cousin is refused\n",
};

/** The printed lines PAL itself words: colour, quoted project words and the CODE block taken out. */
function palLines(printed: string): string[] {
  const plain = printed.replace(/\x1b\[[0-9;]*m/g, "").replace(/“[^”]*”/g, "“…”").replace(/‘[^’]*’/g, "‘…’").replace(/`[^`\n]*`/g, "`…`");
  const out: string[] = [];
  let code = false;
  for (const line of plain.split("\n")) {
    // CODE lists the project's code until the next label at column 0.
    if (/^CODE\b/.test(line)) { code = true; continue; }
    if (code && /^[A-Z]{2,}/.test(line)) code = false;
    if (!code) out.push(line);
  }
  return out;
}

test("no command calls an intent a rule or the ^^ link a reason, a parent decision or because of", (t) => {
  const root = repository(t, project);
  const forms = [
    ["decisions"],
    ["decisions", "!witness_legitimacy", "--details"],
    ["decisions", "!blood_relative_witness", "--details"],
    ["context", "app/services/user/witness.py:6"],
    ["context", "app/services/user/witness.py:6", "--brief"],
    ["review", "."],
    ["status", "."],
    ["verify", "."],
    ["outline"],
    ["approve", ".", "--wording"],
  ];
  for (const args of forms) {
    const result = run(root, ...args);
    assert.ok(result.raw.trim(), `${args.join(" ")} printed nothing`);
    const found = palLines(`${result.raw}\n${result.rawErr}`).filter((line) => OLD.test(line));
    assert.deepEqual(found, [], `pal-cli ${args.join(" ")}:\n${result.raw}`);
  }
  // The link is said with serves / served by, so the check above reads real output, not an empty one.
  assert.match(run(root, "context", "app/services/user/witness.py:6").raw, /^SERVES  \[blood_relative_witness\] serves, nearest first:$/m);
  assert.match(run(root, "decisions", "!witness_legitimacy", "--details").raw, /^ {4}Served by:$/m);
});
