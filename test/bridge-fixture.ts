/**
 * A workspace of three sources and two sides outside it, for the bridges declared in `pal-bridges.toml`:
 *
 *   desk    an application with routes and a page (whose forms post to the desk's own routes); its code calls the
 *           ledger through a configured base
 *           (`f"{settings.ledger_url}/entries/{entry_id}"`), one page's script does too (`{{ ledger_url }}/entries`),
 *           it starts the runner's sync through a configured base, and it reaches two sides outside the setup by
 *           whole values (`settings.payments_url`, `settings.mailer_url`)
 *   ledger  an application whose routes the others reach, under `/v1`, each with a name
 *   runner  a command-line program (serves nothing): commands with names; one command calls the ledger through a
 *           configured base with an HTTP library
 *   payments, mailer  sides outside this setup: one known and not reachable, one reached only through the hub
 *
 * `BRIDGE_PROJECT` is the project without its bridges file; `BRIDGES_TOML` the file that declares every link above.
 */
import { toml } from "./repository.js";

export const DESK_SOURCE = { alias: "desk", pal: "pal/desk", path: "desk", language: "python", frameworks: ["fastapi"], templates: ["jinja"] };
export const LEDGER_SOURCE = { alias: "ledger", pal: "pal/ledger", path: "ledger", language: "python", frameworks: ["fastapi"], templates: [] as string[] };
export const RUNNER_SOURCE = { alias: "runner", pal: "pal/runner", path: "runner", language: "python", frameworks: ["argparse"] };

const DESK_SETTINGS = [
  "class Settings:",
  "    ledger_url = \"http://ledger.internal/v1\"",
  "    runner_url = \"http://runner.internal\"",
  "    payments_url = \"https://payments.example/charge\"",
  "    mailer_url = \"https://mailer.example/send\"",
  "",
  "",
  "settings = Settings()",
  "",
].join("\n");

export const DESK_MAIN = [
  "import httpx",
  "from fastapi import FastAPI, Request",
  "from fastapi.templating import Jinja2Templates",
  "",
  "from desk.settings import settings",
  "",
  "app = FastAPI()",
  "pages = Jinja2Templates(directory=\"desk/pages\")",
  "",
  "",
  "@app.get(\"/board\", name=\"board\")",
  "def board(request: Request):",
  "    return pages.TemplateResponse(request, \"board.html\", {\"ledger_url\": settings.ledger_url})",
  "",
  "",
  "@app.get(\"/desk/entries/{entry_id}\", name=\"show_entry\")",
  "def show_entry(entry_id: int):",
  "    reply = httpx.get(f\"{settings.ledger_url}/entries/{entry_id}\")",
  "    return reply.json()",
  "",
  "",
  "@app.post(\"/desk/entries\", name=\"add_entry\")",
  "def add_entry(amount: int):",
  "    reply = httpx.post(f\"{settings.ledger_url}/entries\", json={\"amount\": amount})",
  "    return reply.json()",
  "",
  "",
  "@app.post(\"/desk/sync\", name=\"start_sync\")",
  "def start_sync():",
  "    httpx.post(f\"{settings.runner_url}/commands/sync\")",
  "    return {\"started\": True}",
  "",
  "",
  "@app.post(\"/desk/pay\", name=\"pay\")",
  "def pay(amount: int):",
  "    reply = httpx.post(settings.payments_url, json={\"amount\": amount})",
  "    return reply.json()",
  "",
  "",
  "@app.post(\"/desk/notify\", name=\"notify\")",
  "def notify(text: str):",
  "    httpx.post(settings.mailer_url, json={\"text\": text})",
  "    return {\"sent\": True}",
  "",
].join("\n");

export const DESK_PAGE = [
  "<h1>Entries</h1>",
  "<ul id=\"entries\"></ul>",
  "<a href=\"/desk/entries/1\">First entry</a>",
  "<script>",
  "  fetch(\"{{ ledger_url }}/entries\")",
  "    .then((reply) => reply.json())",
  "    .then((entries) => { document.getElementById(\"entries\").textContent = entries.length; });",
  "</script>",
  "<form method=\"post\" action=\"/desk/sync\"><button>Sync</button></form>",
  "<form method=\"post\" action=\"/desk/pay\"><button>Pay</button></form>",
  "<form method=\"post\" action=\"/desk/notify\"><button>Notify</button></form>",
  "",
].join("\n");

export const LEDGER_MAIN = [
  "from fastapi import FastAPI",
  "",
  "app = FastAPI()",
  "",
  "",
  "@app.get(\"/v1/entries\", name=\"list_entries\")",
  "def list_entries():",
  "    return []",
  "",
  "",
  "@app.get(\"/v1/entries/{entry_id}\", name=\"read_entry\")",
  "def read_entry(entry_id: int):",
  "    return {\"id\": entry_id}",
  "",
  "",
  "@app.post(\"/v1/entries\", name=\"create_entry\")",
  "def create_entry(amount: int):",
  "    return {\"amount\": amount}",
  "",
].join("\n");

const RUNNER_SETTINGS = [
  "class Settings:",
  "    ledger_url = \"http://ledger.internal/v1\"",
  "",
  "",
  "settings = Settings()",
  "",
].join("\n");

export const RUNNER_CLI = [
  "import argparse",
  "",
  "import httpx",
  "",
  "from runner.settings import settings",
  "",
  "",
  "def cmd_sync(args):",
  "    reply = httpx.get(f\"{settings.ledger_url}/entries\")",
  "    return len(reply.json())",
  "",
  "",
  "def cmd_report(args):",
  "    print(\"report\")",
  "    return 0",
  "",
  "",
  "def main():",
  "    parser = argparse.ArgumentParser(prog=\"runner\")",
  "    sub = parser.add_subparsers(dest=\"command\")",
  "    sync = sub.add_parser(\"sync\")",
  "    sync.set_defaults(func=cmd_sync)",
  "    report = sub.add_parser(\"report\")",
  "    report.set_defaults(func=cmd_report)",
  "    args = parser.parse_args()",
  "    return args.func(args)",
  "",
  "",
  "if __name__ == \"__main__\":",
  "    main()",
  "",
].join("\n");

/** The project without its bridges file. */
export const BRIDGE_PROJECT: Record<string, string> = {
  "pal.toml": toml(DESK_SOURCE, LEDGER_SOURCE, RUNNER_SOURCE),
  "pal/desk/": "", "pal/ledger/": "", "pal/runner/": "",
  "desk/__init__.py": "", "desk/settings.py": DESK_SETTINGS, "desk/main.py": DESK_MAIN, "desk/pages/board.html": DESK_PAGE,
  "ledger/__init__.py": "", "ledger/main.py": LEDGER_MAIN,
  "runner/__init__.py": "", "runner/settings.py": RUNNER_SETTINGS, "runner/cli.py": RUNNER_CLI,
};

/** The bridges file of the project: every link the code above writes, and the two sides outside the setup. */
export const BRIDGES_TOML = `schema = 1

[[sides]]
name = "payments"
about = "the payment provider"
reach = "none"

[[sides]]
name = "mailer"
about = "the team's mail service"
reach = "hub"

[[bridges]]
name = "desk_to_ledger"
protocol = "http"
from = "desk"
to = "ledger"
about = "the desk reads and posts entries"

[[bridges.links]]
from = "{settings.ledger_url}/entries/{entry_id}"
to = "/v1/entries/{entry_id}"

[[bridges.links]]
from = "{settings.ledger_url}/entries"
to_name = "create_entry"

[[bridges.links]]
from = "{ledger_url}/entries"
to = "/v1/entries"
within = ["desk/pages"]

[[bridges]]
name = "desk_to_runner"
protocol = "http"
from = "desk"
to = "runner"
about = "the desk starts the runner's sync"

[[bridges.links]]
from = "{settings.runner_url}/commands/sync"
to_name = "sync"

[[bridges]]
name = "runner_to_ledger"
protocol = "http"
from = "runner"
to = "ledger"

[[bridges.links]]
from = "{settings.ledger_url}/entries"
to = "/v1/entries"

[[bridges]]
name = "desk_to_payments"
protocol = "http"
from = "desk"
to = "payments"
about = "charges a card"

[[bridges.links]]
from = "{settings.payments_url}"

[[bridges]]
name = "desk_to_mailer"
protocol = "http"
from = "desk"
to = "mailer"

[[bridges.links]]
from = "{settings.mailer_url}"
`;
