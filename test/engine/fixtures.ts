import type { Mapping, Target } from "../../src/index.js";
import { BACKEND, toml, WEB } from "../repository.js";

/** A Python source with every stage kind, a package, imports under aliases, tests outside `path`, an excluded and an ignored file. */
export const PYTHON: Record<string, string> = {
  "pal.toml": toml({ ...BACKEND, tests: ["backend/tests/**/*.py"], exclude: ["backend/app/migrations/**"] }),
  ".gitignore": "backend/app/vendor/\n",
  "pal/backend/auth/register.pal": `MAX = 3

routine normalize_email(email) -> str

routine register(email: str, password) -> Session
  email = email|normalize_email
  return email|&create_user(password)|::verify_email|emails::send_template|...

routine workspace(id) -> Workspace
  routine validate(ws)
  return id|load|workspace::validate|validate|...

class Registrar(RegistrationError)
  store: Store
  routine submit(form)
    return form|check|&persist|store.add|&elsewhere
  ...

routine signup(service: UserService or PatientService, user, channel: ?)
  return user|service.check_username|channel.send|...

routine cart_total(cart)
  return cart|checkout::pricing::total|@backend/checkout/pricing::total|users::emails::UserService::check_username

routine missing_one(x)
`,
  "pal/backend/checkout/_map.pal": "",
  "pal/backend/jobs/worker.pal": "get_args|validate|&run|::helper|ve\n",
  "backend/app/auth/register.py": `from app.users import emails
from app.users.emails import verify_email as ve
from app.core.errors import RegistrationError

MAX = 3

def normalize_email(email):
    return email.lower()

def register(email, password):
    email = normalize_email(email)
    # pal-anchor: create_user
    user = create(email, password)
    ve(email)
    emails.send_template(email, "verify")
    return user

def workspace(id):
    def validate(ws):
        return ws
    return validate(load(id))

class Registrar(RegistrationError):
    store = None

    def submit(self, form):
        self.check(form)
        # pal-anchor: persist
        self.store.add(form)

    def check(self, form):
        # pal-anchor: elsewhere
        return form

def signup(service, user, channel): ...

def cart_total(cart): ...
`,
  "backend/app/users/__init__.py": "",
  "backend/app/users/emails.py": `def verify_email(email): ...

def send_template(email, name): ...

class UserService:
    def check_username(self, name): ...

class PatientService:
    def other(self): ...
`,
  "backend/app/core/errors.py": "class RegistrationError(Exception): ...\n",
  "backend/app/checkout/__init__.py": "",
  "backend/app/checkout/pricing.py": "def total(cart): ...\n",
  "backend/app/jobs/worker.py": `from app.users.emails import verify_email as ve

def get_args(): ...
def validate(args): ...

args = get_args()
# pal-anchor: run
if validate(args):
    ve(args)
`,
  "backend/app/a.py": "def helper(): ...\n",
  "backend/app/b.py": "def helper(): ...\n",
  "backend/app/migrations/v1.py": "def migrate(): ...\n",
  "backend/app/vendor/lib.py": "def vendored(): ...\n",
  "backend/tests/test_register.py": "def test_ok(): ...\n\ndef helper_in_tests(): ...\n",
};

/** The same PAL shapes over TypeScript: functions, arrow functions, methods, an interface and an enum. */
export const TYPESCRIPT: Record<string, string> = {
  "pal.toml": toml({ ...WEB, tests: ["frontend/src/**/*.test.ts"] }),
  "pal/web/api/client.pal": `routine request(path, body) -> Envelope
  return path|toUrl|::withAuth|&send|...

routine toUrl(path)

class ApiClient
  routine get(path)
    return path|request|...
  ...

data Envelope
  ok: boolean
  ...

enum Status
  OK
  FAILED
`,
  "frontend/src/api/client.ts": `import { withAuth } from "./auth";

export const toUrl = (path: string) => "/api" + path;

export async function request(path: string, body: unknown) {
  const url = withAuth(toUrl(path));
  // pal-anchor: send
  return fetch(url, { body: JSON.stringify(body) });
}

export class ApiClient {
  get(path: string) {
    return request(path, null);
  }
}

export interface Envelope {
  ok: boolean;
}

export enum Status {
  OK,
  FAILED,
}
`,
  "frontend/src/api/auth.ts": "export function withAuth(url: string) { return url; }\n",
  "frontend/src/api/client.test.ts": "test('gets', () => {});\n",
};

export function describeTarget(target: Target): string {
  switch (target.kind) {
    case "declaration":
      return `declaration ${target.id}${target.symbol ? ` = ${target.symbol.file}::${target.symbol.id}` : ""}`;
    case "symbol":
      return `${target.symbolKind} ${target.file}::${target.id}`;
    case "anchor":
      return `anchor ${target.file}#${target.name} in ${target.in ?? "top level"}`;
    case "module":
      return `module ${target.file ?? target.pal}`;
    case "import":
      return `import ${target.local} from ${target.module}`;
    default:
      return `${target.kind} ${target.name}`;
  }
}

/** `<key> <text> <state> -> <targets>` per reference of one PAL file. */
export function references(mapping: Mapping, file: string): string[] {
  return mapping.references
    .filter((reference) => reference.file === file)
    .map((reference) => `${reference.key} ${reference.text} ${reference.state}${reference.targets.length ? ` -> ${reference.targets.map(describeTarget).join(" | ")}` : ""}${reference.hint ? ` (hint ${reference.hint})` : ""}`);
}

/** `<code> <file>:<line>` for the resolution codes. */
export function codes(mapping: Mapping): string[] {
  return mapping.diagnostics.filter(({ code }) => /^E20[2-7]$/.test(code)).map(({ code, file, line }) => `${code} ${file}:${line}`);
}
