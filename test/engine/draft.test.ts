import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { buildMapping, draftPal, loadWorkspace, type Draft } from "../../src/index.js";
import { BACKEND, offline, repository, toml, WEB, write } from "../repository.js";

const PY = toml({ ...BACKEND, tests: ["backend/tests/**/*.py"] });
const TS = toml({ ...WEB, tests: ["frontend/src/**/*.test.ts"] });

interface Run {
  root: string;
  draft: Draft;
  /** The drafted text of a PAL file, or `undefined` when drafting leaves it alone. */
  pal(path: string): string | undefined;
}

async function drafted(t: TestContext, files: Record<string, string>, paths: string[] = ["."]): Promise<Run> {
  const root = repository(t, files);
  return again(root, paths);
}

async function again(root: string, paths: string[] = ["."]): Promise<Run> {
  const draft = draftPal(buildMapping(await loadWorkspace(root, { install: offline })), paths);
  return { root, draft, pal: (path) => draft.files.find((file) => file.pal === path)?.after };
}

/** Writes the drafted files, then drafts again and returns the conformance and placement codes of the result. */
async function apply(run: Run): Promise<{ second: Run; codes: string[] }> {
  write(run.root, Object.fromEntries(run.draft.files.map((file) => [file.pal, file.after])));
  const mapping = buildMapping(await loadWorkspace(run.root, { install: offline }));
  const codes = mapping.diagnostics.filter((item) => /^E[34]\d\d$/.test(item.code)).map((item) => `${item.code} ${item.file}:${item.line} ${item.message}`);
  return { second: await again(run.root), codes };
}

const lines = (...text: string[]) => `${text.join("\n")}\n`;

const EXAMPLES: Record<string, string> = {
  "pal.toml": toml({ ...BACKEND, tests: ["backend/tests/**/*.py"] }, { ...WEB, tests: ["frontend/src/**/*.test.ts"] }),
  "backend/app/auth/register.py": `import logging

from supabase import AuthApiError

from app.auth import session
from app.core.errors import RegistrationError
from app.core.mail import issue_token, send_template

logger = logging.getLogger(__name__)


def register(email: str, password: str) -> session.Session:
    email = normalize_email(email)
    # pal-anchor: create_user
    try:
        user = supabase_client.auth.sign_up({"email": email, "password": password})
    # pal-intent: same_error An existing email gets the same error as an invalid email.
    except AuthApiError:
        raise RegistrationError("registration failed")
    # /pal-anchor: create_user
    # pal-anchor: send_verification
    send_template(email, "verify", token=issue_token(user.id))
    logger.info("user registered", extra={"user_id": user.id})
    return session.Session(user=user)


def normalize_email(email: str) -> str:
    # pal-intent: email_normalized lower-case and trimmed; plus-addressing is kept
    return email.strip().lower()


def resend_verification(email: str) -> None: ...
`,
  "backend/app/auth/session.py": "class Session: ...\n",
  "backend/app/core/errors.py": "class RegistrationError(Exception): ...\n",
  "backend/app/core/mail.py": "def send_template(email, template, token): ...\ndef issue_token(user_id): ...\n",
  "backend/app/checkout/pricing.py": `from decimal import Decimal


def total(cart: Cart) -> Decimal:
    # pal-anchor: sum_lines
    amount = sum((line.price * line.quantity for line in cart.lines), Decimal("0"))
    # pal-anchor: apply_discounts
    for coupon in cart.coupons:
        amount -= coupon.amount
    loyalty = _loyalty_for(cart.customer_id)
    # pal-anchor: apply_discounts
    if loyalty.tier == "gold":
        amount -= amount * Decimal("0.10")
    # pal-anchor: clamp_total
    # pal-intent: total_floor:prove{2,4} @total a discount never pushes the total below zero
    amount = max(amount, Decimal("0"))
    return amount.quantize(Decimal("0.01"))


def _loyalty_for(customer_id): ...
`,
  "backend/app/checkout/service.py": `from app.users.emails import verify_email


class CheckoutService:
    def submit_order(self, user: User, cart: Cart) -> Receipt:
        self.validate_cart(cart)
        verify_email(user.email)
        amount = sum(line.amount for line in cart.lines)
        # pal-intent: idempotent_charge @CheckoutService the charge idempotency key is derived from the cart id
        charge = self.charge_card(cart, amount, idempotency_key=f"cart-{cart.id}")
        return self.record_receipt(cart, charge)

    def validate_cart(self, cart): ...
    def charge_card(self, cart, amount, idempotency_key): ...
    def record_receipt(self, cart, charge): ...
`,
  "backend/app/users/emails.py": "def verify_email(email: str): ...\n",
  "backend/app/events/handle.py": `HANDLERS = {}


def handle(event: Event) -> None:
    # pal-anchor: dispatch_handler
    handler = HANDLERS[event.kind]
    handler(event)
    # /pal-anchor: dispatch_handler
`,
  "backend/tests/auth/test_register.py": `# pal-proof: same_error/existing_email registering a taken email fails with RegistrationError "registration failed"
def test_taken_email(): ...


# pal-proof: same_error/invalid_email registering a malformed email fails with the same RegistrationError
def test_malformed_email(): ...
`,
  "frontend/src/checkout/submitCheckout.ts": `import { chargeGateway } from "../payments/gateway";
import { analytics } from "../analytics";

export async function submitCheckout(cart: Cart, token: string): Promise<Receipt> {
  // pal-anchor: validateCart
  if (cart.items.length === 0) {
    throw new EmptyCartError();
  }
  const receipt = await chargeGateway(cart, token);
  analytics.track("checkout.completed", receipt.id);
  // pal-anchor: clearDraft
  // pal-intent: no_card_storage @module raw card numbers never touch localStorage or sessionStorage
  sessionStorage.removeItem("checkout_draft");
  return receipt;
}
`,
  "backend/app/main.py": `# pal-intent: use_supabase Supabase is the only user store and identity provider
from fastapi import FastAPI

import logging

logger = logging.getLogger(__name__)


def create_app(settings: Settings) -> FastAPI:
    # pal-intent: use_fastapi @module FastAPI serves the HTTP API
    app = build_app(settings)
    add_middleware(app)
    include_routers(app)
    add_error_handlers(app)
    return app


async def handle_request(request: Request, call_next) -> Response:
    # pal-intent: request_lifecycle @handle_request every HTTP request passes through handle_request before it reaches a route
    attach_trace_id(request)
    rate_limit(request)
    # pal-intent: auth_before_tenant authentication runs before the workspace check;
    #   both run before any route handler
    user = authenticate(request)
    authorize_workspace(request, user)
    # /pal-intent: auth_before_tenant
    response = await call_next(request)
    logger.info("handled")
    commit_or_rollback(request, response)
    return response


def build_app(settings): ...
def add_middleware(app): ...
def include_routers(app): ...
def add_error_handlers(app): ...
def attach_trace_id(request): ...
def rate_limit(request): ...
def authenticate(request): ...
def authorize_workspace(request, user): ...
def commit_or_rollback(request, response): ...
`,
  "frontend/src/api/client.ts": `import { refreshSession } from "../auth/session";

let accessToken: string | null = null;

export async function request(input: string, init: RequestInit): Promise<ApiResult> {
  const prepared = attachAuth(init);
  let response = await send(input, prepared);
  // pal-anchor: handleUnauthorized
  // pal-intent: no_4xx_retry @request A 401 triggers one refresh and one replay;
  //   other 4xx responses are never retried.
  if (response.status === 401) {
    accessToken = await refreshSession();
    response = await send(input, attachAuth(init, accessToken));
  }
  return unwrapEnvelope(response);
}

export function attachAuth(init: RequestInit, token?: string | null): RequestInit { return init; }
export async function send(input: string, init: RequestInit): Promise<Response> { return fetch(input, init); }
export function unwrapEnvelope(response: Response): ApiResult { return {} as ApiResult; }
`,
  "frontend/src/auth/session.ts": "export async function refreshSession(): Promise<string> { return \"\"; }\n",
  "frontend/src/api/client.test.ts": `// pal-proof: no_4xx_retry/refresh_once a 401 calls refreshSession once and replays the request once
it("refreshes once", () => {});
// pal-proof: no_4xx_retry/no_retry_403 a 403 reaches the caller after exactly one send
it("403", () => {});
// pal-proof: no_4xx_retry/no_retry_422 a 422 reaches the caller after exactly one send
it("422", () => {});
`,
  "frontend/src/payments/gateway.ts": "export async function chargeGateway(cart: Cart, token: string): Promise<Receipt> { return {} as Receipt; }\n",
  "frontend/src/analytics.ts": "export const analytics = { track(name: string, id: string) {} };\n",
};

test("the chapters' examples draft to the PAL they write, conform, and a second run changes nothing", async (t) => {
  const run = await drafted(t, EXAMPLES);
  assert.deepEqual(run.draft.skipped, []);
  assert.deepEqual(run.draft.diagnostics, []);
  assert.deepEqual(
    run.draft.files.map((file) => [file.pal, file.created]),
    [
      ["pal/backend/auth/register.pal", true],
      ["pal/backend/checkout/pricing.pal", true],
      ["pal/backend/checkout/service.pal", true],
      ["pal/backend/events/handle.pal", true],
      ["pal/backend/main.pal", true],
      ["pal/web/api/client.pal", true],
      ["pal/web/checkout/submitCheckout.pal", true],
    ],
  );
  assert.equal(
    run.pal("pal/backend/auth/register.pal"),
    lines(
      "routine register(email, password) -> Session",
      "  !! [same_error] An existing email gets the same error as an invalid email.",
      "     ?? [existing_email]",
      '        registering a taken email fails with RegistrationError "registration failed"',
      "     ?? [invalid_email] registering a malformed email fails with the same RegistrationError",
      "  return email|normalize_email|&create_user(password)|&send_verification|...",
      "",
      "routine normalize_email(email) -> str",
      "  !! [email_normalized] lower-case and trimmed; plus-addressing is kept",
      "",
      "...",
    ),
  );
  assert.equal(
    run.pal("pal/backend/checkout/pricing.pal"),
    lines("routine total(cart) -> Decimal", "  !! [total_floor:prove{2,4}] a discount never pushes the total below zero", "  return cart|&sum_lines|&apply_discounts|&clamp_total|..."),
  );
  assert.equal(
    run.pal("pal/backend/checkout/service.pal"),
    lines(
      "class CheckoutService",
      "  !! [idempotent_charge] the charge idempotency key is derived from the cart id",
      "  routine submit_order(user, cart) -> Receipt",
      "    return cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt",
      "  ...",
    ),
  );
  assert.equal(run.pal("pal/backend/events/handle.pal"), lines("routine handle(event)", "  event|&dispatch_handler"));
  assert.equal(
    run.pal("pal/backend/main.pal"),
    lines(
      "!! [use_supabase] Supabase is the only user store and identity provider",
      "!! [use_fastapi] FastAPI serves the HTTP API",
      "",
      "routine create_app(settings) -> FastAPI",
      "  return settings|build_app|add_middleware|include_routers|add_error_handlers",
      "",
      "routine handle_request(request, call_next) -> Response",
      "  !! [request_lifecycle] every HTTP request passes through handle_request before it reaches a route",
      "  return request",
      "    | attach_trace_id",
      "    | rate_limit",
      "    !! [auth_before_tenant]",
      "       authentication runs before the workspace check; both run before any route handler",
      "    | authenticate | authorize_workspace",
      "    | call_next",
      "    | ...",
      "    | commit_or_rollback",
      "",
      "...",
    ),
  );
  assert.equal(
    run.pal("pal/web/api/client.pal"),
    lines(
      "routine request(input, init) -> ApiResult",
      "  !! [no_4xx_retry]",
      "     A 401 triggers one refresh and one replay; other 4xx responses are never retried.",
      "     ?? [refresh_once] a 401 calls refreshSession once and replays the request once",
      "     ?? [no_retry_403] a 403 reaches the caller after exactly one send",
      "     ?? [no_retry_422] a 422 reaches the caller after exactly one send",
      "  return input|attachAuth(init)|send|&handleUnauthorized|unwrapEnvelope",
      "",
      "...",
    ),
  );
  assert.equal(
    run.pal("pal/web/checkout/submitCheckout.pal"),
    lines(
      "!! [no_card_storage] raw card numbers never touch localStorage or sessionStorage",
      "",
      "routine submitCheckout(cart, token) -> Receipt",
      "  return cart|&validateCart|::chargeGateway(token)|...|&clearDraft",
    ),
  );

  const { second, codes } = await apply(run);
  assert.deepEqual(codes, []);
  assert.deepEqual(second.draft.files, []);
  assert.deepEqual(second.draft.skipped, []);
});

test("the bootstrap file drafts into the source root map, a package initialiser into its package map", async (t) => {
  const run = await drafted(t, {
    "pal.toml": toml({ ...BACKEND, bootstrap: "backend/app/main.py" }),
    "backend/app/main.py": "# pal-intent: use_fastapi FastAPI serves the HTTP API\nimport fastapi\n",
    "backend/app/checkout/__init__.py": "# pal-intent: money_decimal money amounts are Decimal, never float\n",
  });
  assert.equal(run.pal("pal/backend/_map.pal"), lines("!! [use_fastapi] FastAPI serves the HTTP API"));
  assert.equal(run.pal("pal/backend/checkout/_map.pal"), lines("!! [money_decimal] money amounts are Decimal, never float"));
});

test("drafted units: the innermost function, its parents, Rule C declarations, @owner, and classes (Python)", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/ledger.py": `class Ledger:
    # pal-intent: append_only entries are never rewritten
    entries: list

    def post(self, entry):
        def apply(item):
            # pal-anchor: store
            self.entries.append(item)

        apply(entry)

    def balance(self) -> int:
        return 0


# pal-intent: rounding half-even rounding for every amount
def round_amount(amount, places=2):
    return round(amount, places)


def audit(*events, **options):
    # pal-intent: audit_trail @summarize every audit ends in one summary line
    return summarize(events)


def summarize(events): ...


def untouched(): ...
`,
  });
  assert.equal(
    run.pal("pal/backend/ledger.pal"),
    lines(
      "class Ledger",
      "  !! [append_only] entries are never rewritten",
      "  routine post(entry)",
      "    routine apply(item)",
      "      item|&store",
      "    entry|apply",
      "  ...",
      "",
      "routine round_amount(amount, places)",
      "  !! [rounding] half-even rounding for every amount",
      "",
      "routine audit(...)",
      "  return summarize",
      "",
      "routine summarize(events)",
      "  !! [audit_trail] every audit ends in one summary line",
      "",
      "...",
    ),
  );
});

test("drafted units in TypeScript: enums list every member, interfaces are protocols, `...rest` is `...`, `Promise<T>` unwraps", async (t) => {
  const run = await drafted(t, {
    "pal.toml": TS,
    "frontend/src/status.ts": `// pal-intent: closed_is_final @Status a closed order never reopens
export enum Status {
  Open = "open",
  Closed = "closed",
}

export interface Store {
  // pal-intent: store_async every store call returns a promise
  save(order: Order): Promise<void>;
}

export function log(message: string, ...rest: unknown[]): void {
  // pal-anchor: emit
  console.log(message, ...rest);
}

export async function load(id: string): Promise<Order> {
  // pal-anchor: fetch_order
  return fetchOrder(id);
}
`,
  });
  assert.equal(
    run.pal("pal/web/status.pal"),
    lines(
      "enum Status",
      "  !! [closed_is_final] a closed order never reopens",
      "  Open",
      "  Closed",
      "",
      "protocol Store",
      "  routine save(order)",
      "    !! [store_async] every store call returns a promise",
      "",
      "routine log(message, ...)",
      "  message|&emit",
      "",
      "routine load(id) -> Order",
      "  return id|&fetch_order",
    ),
  );
});

test("test files are never drafted; their tags only add cases", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/tests/test_x.py": "# pal-anchor: setup\nsetup()\n\n# pal-intent: fast tests run in a second\ndef test_x(): ...\n",
  });
  assert.deepEqual(run.draft.files, []);
});

test("top-level code with an anchor drafts as statements at file level", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/boot.py": `from app.config import load_settings

settings = load_settings()
# pal-anchor: connect
db = connect(settings)
print("ready")
`,
    "backend/app/config.py": "def load_settings(): ...\n",
  });
  assert.equal(run.pal("pal/backend/boot.pal"), lines("::load_settings|&connect|..."));
});

test("stage sites: spellings, calls inside anchors and arguments, private helpers, repeats and collapsed `...` (Python)", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/orders.py": `from app import tax
from app.repo import Repo
from app.users.emails import verify_email


class Orders:
    repo: Repo

    def place(self, order, notify, user):
        # pal-anchor: check
        validate(order)
        _audit(order)
        verify_email(user.email)
        priced = price(order, tax.rate_for(order.region))
        log("priced")
        log("again")
        self.repo.save(priced)
        notify(priced)
        price(order, 0)
        return finish(validate(priced))

    def other(self): ...


def validate(order): ...
def price(order, rate): ...
def finish(result): ...
def _audit(order): ...
`,
    "backend/app/tax.py": "def rate_for(region): ...\n",
    "backend/app/repo.py": "class Repo:\n    def save(self, order): ...\n",
    "backend/app/users/emails.py": "def verify_email(email): ...\n",
  });
  assert.equal(
    run.pal("pal/backend/orders.pal"),
    lines(
      "class Orders",
      "  repo: ...",
      "  routine place(order, notify, user)",
      "    return order",
      "      | &check | ::verify_email(user) | tax::rate_for | price | ... | repo.save | notify | price",
      "      | validate | finish",
      "  ...",
      "",
      "...",
    ),
  );
});

test("member stages only from certain refs: a typed parameter and a field with a written type are stages (the field drafted); an untyped value and a chain are `...` (Python)", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/sessions.py": `from app.repo import Repo


class Sessions:
    store: Repo

    def open(self, repo: Repo, cache, request, user):
        # pal-intent: one_session a user has one open session
        token = request.cookies.get("session")
        cache.get(user)
        repo.save(user)
        self.store.save(token)
        return token
`,
    "backend/app/repo.py": "class Repo:\n    def save(self, item): ...\n    def get(self, key): ...\n",
  });
  assert.equal(
    run.pal("pal/backend/sessions.pal"),
    lines(
      "class Sessions",
      "  store: ...",
      "  routine open(repo: Repo, cache, request, user)",
      "    !! [one_session] a user has one open session",
      "    return user|...|repo.save|store.save",
    ),
  );
});

test("a member stage's value is typed as the language's plugin reads the written type (typeNames): Optional[Repo] is Repo, a union each of its types (Python)", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/sessions.py": `from typing import Optional, Union

from app.repo import Archive, Repo


def keep(repo: Optional[Repo], user):
    # pal-intent: kept a user is kept once
    repo.save(user)
    return user


def file(store: Union[Repo, Archive], user):
    # pal-intent: filed a user is filed once
    store.save(user)
    return user
`,
    "backend/app/repo.py": "class Repo:\n    def save(self, item): ...\n\n\nclass Archive:\n    def save(self, item): ...\n",
  });
  const pal = run.pal("pal/backend/sessions.pal") ?? "";
  assert.match(pal, /^routine keep\(repo: Repo, user\)$/m, "core splits no written type itself: the plugin unwraps Optional[...]");
  assert.match(pal, /^routine file\(store: Repo or Archive, user\)$/m);
});

test("the flow: input by use with ties to the earlier parameter, the first stage as input, arguments, callable parameters, return", async (t) => {
  const run = await drafted(t, {
    "pal.toml": TS,
    "frontend/src/flow.ts": `export function tie(a: string, b: string): void {
  // pal-anchor: both
  join(a, b);
}

export function noInput(): Thing {
  // pal-anchor: make
  const thing = make();
  return finish(thing);
}

export function args(user: User, token: string, next: () => void): void {
  check(user.id);
  next();
  // pal-anchor: charge
  charge(user, token);
}

export function holdsOnly(): void {
  // pal-intent: quiet nothing here is logged
  run();
}

function run(): void {}
export function join(a: string, b: string): void {}
export function make(): Thing { return {} as Thing; }
export function finish(thing: Thing): Thing { return thing; }
export function check(id: string): void {}
export function charge(user: User, token: string): void {}
`,
  });
  assert.equal(
    run.pal("pal/web/flow.pal"),
    lines(
      "routine tie(a, b)",
      "  a|&both(b)",
      "",
      "routine noInput() -> Thing",
      "  return &make|finish",
      "",
      "routine args(user, token, next)",
      "  user|check|next|&charge(token)",
      "",
      "routine holdsOnly()",
      "  !! [quiet] nothing here is logged",
      "",
      "...",
    ),
  );
});

test("intent placement: @owner, the module head, Rule C, stage lines, whole flows, and the innermost routine, class or module (Python)", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/jobs.py": `# pal-intent: idempotent_jobs every job can run twice
import queue


class Worker:
    # pal-intent: one_at_a_time a worker runs one job at a time
    limit = 1

    def run(self, job):
        # pal-intent: logged_start every start is logged
        start(job)
        # pal-intent: retry_then_fail a failing job is retried, then failed
        attempt(job)
        finish(job)
        # /pal-intent: retry_then_fail
        # pal-intent: closes_job @Worker.close a job is always closed
        close(job)


def schedule(job):
    # pal-intent: whole_flow the whole schedule is atomic
    enqueue(job)
    notify(job)
    # /pal-intent: whole_flow


def drain():
    # pal-intent: split the input and the next two stages
    first()
    second()
    third()
    # /pal-intent: split
    # pal-anchor: second_again
    queue.flush()


def start(job): ...
def attempt(job): ...
def finish(job): ...
def close(job): ...
def enqueue(job): ...
def notify(job): ...
def first(): ...
def second(): ...
def third(): ...
`,
  });
  assert.equal(
    run.pal("pal/backend/jobs.pal"),
    lines(
      "!! [idempotent_jobs] every job can run twice",
      "",
      "class Worker",
      "  !! [one_at_a_time] a worker runs one job at a time",
      "  routine run(job)",
      "    job",
      "      !! [logged_start] every start is logged",
      "      | start",
      "      !! [retry_then_fail] a failing job is retried, then failed",
      "      | attempt | finish",
      "      | close",
      "  ...",
      "",
      "routine schedule(job)",
      "  !! [whole_flow] the whole schedule is atomic",
      "  job|enqueue|notify",
      "",
      "routine drain()",
      "  first|second|third|&second_again",
      "",
      "...",
    ),
  );
  assert.deepEqual(
    run.draft.skipped.map(({ slug, reason }) => [slug, reason]),
    [
      ["closes_job", "cannot_place"],
      ["split", "cannot_place"],
    ],
  );
  assert.deepEqual(
    run.draft.diagnostics.map((item) => [item.code, item.file, item.line]),
    [
      ["E405", "backend/app/jobs.py", 16],
      ["E405", "backend/app/jobs.py", 28],
    ],
  );
});

test("intent order, directed intents, stage lines in top-level code, disagreeing markers and cases (TypeScript)", async (t) => {
  const run = await drafted(t, {
    "pal.toml": TS,
    "frontend/src/cart.ts": `import { track } from "./analytics";

export class Cart {
  // pal-intent: single_currency a cart holds one currency
  currency = "EUR";

  add(item: Item, quantity: number): void {
    // pal-intent: positive_quantity -> quantity quantities are positive
    check(quantity);
    // pal-intent: dedupe @Cart.add the same item is merged
    merge(item);
  }

  remove(item: Item): void {
    // pal-intent: dedupe @Cart.add the same item is merged, always
    merge(item);
    // pal-intent: add_logged @Cart.add every add is logged
    merge(item);
  }
}

track("boot");
// pal-intent: warm_once the cache warms once
// pal-anchor: warm
warm();
track("ready");

export function check(quantity: number): void {}
export function merge(item: Item): void {}
function warm(): void {}
`,
    "frontend/src/analytics.ts": "export function track(name: string): void {}\n",
    "frontend/src/cart.test.ts": `// pal-proof: positive_quantity/zero a quantity of zero is refused
it("zero", () => {});
// pal-proof: positive_quantity/agent
it("agent case", () => {});
// pal-proof: positive_quantity/negative a negative quantity is refused
it("negative", () => {});
`,
  });
  assert.equal(
    run.pal("pal/web/cart.pal"),
    lines(
      "class Cart",
      "  !! [single_currency] a cart holds one currency",
      "  routine add(item, quantity)",
      "    !! [add_logged] every add is logged",
      "",
      "    !! quantity [positive_quantity] quantities are positive",
      "                ?? [zero] a quantity of zero is refused",
      "                ?? [negative] a negative quantity is refused",
      "    item|check(quantity)|merge",
      "  routine remove(item)",
      "    item|merge|merge",
      "  ...",
      "",
      "::track",
      "  !! [warm_once] the cache warms once",
      "  | &warm",
      "  | ::track",
      "",
      "...",
    ),
  );
  assert.deepEqual(run.draft.skipped.map(({ slug, reason, marker }) => [slug, reason, marker.line]), [["dedupe", "markers_disagree", 15]]);
  assert.deepEqual(run.draft.diagnostics.map((item) => item.code), ["E404"]);
});

const EXISTING: Record<string, string> = {
  "pal.toml": PY,
  "pal/backend/orders.pal": lines(
    "!! [old_module] module text",
    "",
    "routine place(order) -> Receipt",
    "  !! [priced:prove{1,2}] old text",
    "     ?? [zero] old case text",
    "  return order|validate|...",
    "",
    "class Store",
    "  routine keep(item)",
    "",
    "routine legacy()",
  ),
  "backend/app/orders.py": `def place(order, user):
    # pal-intent: priced:prove{2,3} new text
    total = order.total
    # pal-intent: gone the deleted intent comes back
    count = order.count
    validate(order)
    # pal-intent: fast_path the price is computed once
    price(order)
    return total


class Store:
    def keep(self, item): ...

    def drop(self, item):
        # pal-anchor: discard
        item.close()


def refund(order):
    # pal-anchor: reverse
    order.reverse()


def legacy(): ...
def validate(order): ...
def price(order): ...
def untouched(): ...
`,
  "backend/tests/test_orders.py": `# pal-proof: priced/zero new case text
def test_zero(): ...


# pal-proof: priced/one a new case
def test_one(): ...
`,
};

test("drafting into existing PAL adds and aligns, never deletes or changes a flow or signature, and re-adds a deleted intent", async (t) => {
  const run = await drafted(t, EXISTING);
  assert.equal(
    run.pal("pal/backend/orders.pal"),
    lines(
      "!! [old_module] module text",
      "",
      "routine place(order) -> Receipt",
      "  !! [priced:prove{2,3}] new text",
      "     ?? [zero] new case text",
      "     ?? [one] a new case",
      "",
      "  !! [gone] the deleted intent comes back",
      "  return order|validate|...",
      "",
      "class Store",
      "  routine keep(item)",
      "  routine drop(item)",
      "    item|&discard",
      "",
      "routine legacy()",
      "",
      "routine refund(order)",
      "  order|&reverse",
    ),
  );
  assert.equal(run.draft.files[0]!.created, false);
  assert.deepEqual(
    run.draft.skipped.map(({ slug, reason, marker }) => [slug, reason, marker.file, marker.line]),
    [["fast_path", "existing_flow", "backend/app/orders.py", 7]],
  );
  assert.deepEqual(run.draft.diagnostics, []);

  const { second, codes } = await apply(run);
  assert.deepEqual(second.draft.files, []);
  assert.deepEqual(second.draft.skipped.map((item) => item.slug), ["fast_path"]);
  assert.deepEqual(
    codes.map((item) => item.split(" ").slice(0, 2).join(" ")),
    ["E304 pal/backend/orders.pal:3", "E306 pal/backend/orders.pal:1", "E402 backend/app/orders.py:7", "E401 pal/backend/orders.pal:1"],
    "only what PAL wrote before drafting, and the skipped intent",
  );
});

test("return types: the last segment when the plain lookup finds the same symbol, else as written with `::`; async def as annotated", async (t) => {
  const run = await drafted(t, {
    "pal.toml": PY,
    "backend/app/a/models.py": "class Order: ...\n",
    "backend/app/b/models.py": "class Order: ...\n",
    "backend/app/fetch.py": `from app.a import models


def load(order_id) -> models.Order:
    # pal-anchor: query
    return find(order_id)


async def refresh(order_id) -> models.Order:
    # pal-anchor: query
    return await find(order_id)


def find(order_id): ...
`,
  });
  assert.equal(
    run.pal("pal/backend/fetch.pal"),
    lines("routine load(order_id) -> models::Order", "  return order_id|&query", "", "routine refresh(order_id) -> models::Order", "  return order_id|&query", "", "..."),
  );
});

test("drafting into existing TypeScript PAL; member stages type their value; tags that disagree are E404", async (t) => {
  const run = await drafted(t, {
    "pal.toml": TS,
    "pal/web/users.pal": lines("!! [no_pii_logs] user data never reaches logs", "", "class Users", "  routine invite(user: User)", "    return user|user.notify"),
    "frontend/src/users.ts": `// pal-intent: no_pii_logs user data never reaches any log
export class User {
  notify(): void {}
  greet(): void {}
}

export class Users {
  invite(user: User): User {
    // pal-intent: invite_once a user is invited once
    user.notify();
    return user;
  }

  welcome(user: User | Guest, note: string): void {
    // pal-anchor: compose
    const text = compose(note);
    user.greet(text);
  }
}

export function compose(note: string): string { return note; }
`,
    "frontend/src/users.test.ts": `// pal-proof: invite_once/twice inviting twice sends one mail
it("twice", () => {});
// pal-proof: invite_once/twice inviting twice sends a single mail
it("twice again", () => {});
`,
  });
  assert.equal(
    run.pal("pal/web/users.pal"),
    lines(
      "!! [no_pii_logs] user data never reaches any log",
      "",
      "class Users",
      "  routine invite(user: User)",
      "    !! [invite_once] a user is invited once",
      "    return user|user.notify",
      "  routine welcome(user: User or Guest, note)",
      "    note|&compose|user.greet",
    ),
  );
  assert.deepEqual(run.draft.skipped, []);
  assert.deepEqual(run.draft.diagnostics.map((item) => [item.code, item.file, item.line]), [["E404", "frontend/src/users.test.ts", 3]]);
});

test("top-level code without an anchor is not drafted: its intent markers give module-level intents", async (t) => {
  const run = await drafted(t, {
    "pal.toml": TS,
    "frontend/src/boot.ts": `import { track } from "./analytics";

track("boot");
// pal-intent: tracked_ready readiness is tracked
track("ready");
`,
    "frontend/src/analytics.ts": "export function track(name: string): void {}\n",
  });
  assert.equal(run.pal("pal/web/boot.pal"), lines("!! [tracked_ready] readiness is tracked"));
});
