import { BACKEND, toml, WEB } from "./repository.js";

// Chapter 12: Acme's PAL as the chapter writes it, with code carrying its markers as 06.1, 08 §4.3, 09 §3 and 13 §8 show them.

export const ACME: Record<string, string> = {
  "pal.toml": toml(
    { ...BACKEND, bootstrap: "backend/app/main.py", tests: ["backend/tests/**/*.py"] },
    { ...WEB, tests: ["frontend/src/**/*.test.ts"] },
  ),
  "pal/_map.pal": `!! [api_envelope] every API response body is {data, error, trace_id}
!! [token_storage] the access token lives in memory only; the refresh token is an HttpOnly cookie
!! [cross_tenant_403:prove]
   A request for another workspace's data fails closed with HTTP 403.
   ?? [foreign_read] reading an order of another workspace returns 403 and no data
   ?? [foreign_write] updating an order of another workspace returns 403 and changes nothing
`,
  "pal/backend/_map.pal": `!! [use_fastapi] FastAPI serves the HTTP API
!! [use_supabase] Supabase is the only user store and identity provider
!! [tx_per_request] each request runs in one database transaction; an unhandled error rolls it back
!! [no_secret_logs] passwords, tokens, and card data never reach logs

routine create_app(settings) -> FastAPI
  return settings|build_app|add_middleware|include_routers|add_error_handlers

routine handle_request(request, call_next) -> Response
  !! [request_lifecycle] every HTTP request passes through handle_request before it reaches a route
  return request
    | attach_trace_id
    | rate_limit
    !! [auth_before_tenant]
       authentication runs before the workspace check;
       both run before any route handler
    | authenticate | authorize_workspace
    | call_next
    | ...
    | commit_or_rollback

...
`,
  "pal/backend/core/errors.pal": `routine handle_error(error) -> Response
  !! [generic_5xx] a 5xx response carries the trace_id and a generic message, never the exception text
  return error|log_with_trace|to_envelope

...
`,
  "pal/backend/auth/register.pal": `routine register(email, password) -> Session
  !! [same_error]
     An existing email gets the same error as an invalid email.
     ?? [existing_email] registering a taken email fails with RegistrationError "registration failed"
     ?? [invalid_email] registering a malformed email fails with the same RegistrationError
  return email|normalize_email|&create_user(password)|&send_verification|...

routine normalize_email(email) -> str
  !! [email_normalized] lower-case and trimmed; plus-addressing is kept

...
`,
  "pal/backend/auth/login.pal": `routine login(email, password) -> Session
  !! [lockout] five failed attempts within 15 minutes lock the account for 15 minutes
  return email|::normalize_email|check_lockout|check_password(password)|session::create

...
`,
  "pal/backend/auth/routes.pal": `routine post_register(body) -> Response
  !! [register_route] served at POST /auth/register
  return body|::register|::to_envelope

routine post_login(body) -> Response
  !! [login_route] served at POST /auth/login
  return body|::login|::to_envelope

...
`,
  "pal/backend/checkout/_map.pal": "!! [money_decimal] money amounts are Decimal, never float\n",
  "pal/backend/checkout/service.pal": `class CheckoutService
  !! [idempotent_charge] the charge idempotency key is derived from the cart id
  routine submit_order(user, cart) -> Receipt
    return cart|validate_cart|...|charge_card|record_receipt
  ...
`,
  "pal/backend/checkout/pricing.pal": `routine total(cart) -> Decimal
  !! [total_floor:prove{2,4}] a discount never pushes the total below zero
  return cart|&sum_lines|&apply_discounts|&clamp_total|...
`,
  "pal/web/_map.pal": `!! [use_react] React renders the UI; TanStack Query owns server state
!! [protected_routes] every route under /app requires a session and sends anonymous users to /login

...
`,
  "pal/web/api/client.pal": `routine request(input, init) -> ApiResult
  !! [no_4xx_retry]
     A 401 triggers one refresh and one replay; other 4xx responses are never retried.
     ?? [refresh_once] a 401 calls refreshSession once and replays the request once
     ?? [no_retry_403] a 403 reaches the caller after exactly one send
     ?? [no_retry_422] a 422 reaches the caller after exactly one send
  return input
    | attachAuth(init)
    | send
    | &handleUnauthorized
    | unwrapEnvelope

...
`,
  "pal/web/checkout/submitCheckout.pal": `!! [no_card_storage] raw card numbers never touch localStorage or sessionStorage

routine submitCheckout(cart, token) -> Receipt
  return cart|&validateCart|::chargeGateway(token)|...|&clearDraft
`,

  "backend/app/main.py": `from fastapi import FastAPI


def create_app(settings):
    # pal-intent: use_fastapi @module FastAPI serves the HTTP API
    app = build_app(settings)
    add_middleware(app)
    include_routers(app)
    add_error_handlers(app)
    return app


# pal-intent: request_lifecycle every HTTP request passes through handle_request before it reaches a route
def handle_request(request, call_next):
    request = attach_trace_id(request)
    rate_limit(request)
    # pal-intent: auth_before_tenant authentication runs before the workspace check;
    #   both run before any route handler
    authenticate(request)
    authorize_workspace(request)
    # /pal-intent: auth_before_tenant
    response = call_next(request)
    commit_or_rollback(request)
    return response


def build_app(settings):
    return FastAPI()


def add_middleware(app): ...
def include_routers(app): ...
def add_error_handlers(app): ...
def attach_trace_id(request): ...
def rate_limit(request): ...
def authenticate(request): ...


def authorize_workspace(request):
    # pal-intent: cross_tenant_403:prove @workspace A request for another workspace's data fails closed with HTTP 403.
    if request.workspace_id != request.user.workspace_id:
        raise Forbidden()


# pal-intent: tx_per_request @module each request runs in one database transaction; an unhandled error rolls it back
def commit_or_rollback(request): ...
`,
  "backend/app/core/errors.py": `import logging

logger = logging.getLogger(__name__)


def handle_error(error):
    logged = log_with_trace(error)
    # pal-intent: generic_5xx a 5xx response carries the trace_id and a generic message, never the exception text
    message = "internal error"
    return to_envelope(logged, message)


def log_with_trace(error):
    # pal-intent: no_secret_logs @source passwords, tokens, and card data never reach logs
    logger.error("request failed")
    return error


def to_envelope(value, error=None):
    # pal-intent: api_envelope @workspace every API response body is {data, error, trace_id}
    return {"data": value, "error": error, "trace_id": None}


class RegistrationError(Exception): ...
`,
  "backend/app/auth/register.py": `from supabase import AuthApiError

from app.auth import session
from app.core.errors import RegistrationError


def register(email: str, password: str) -> session.Session:
    email = normalize_email(email)
    # pal-anchor: create_user
    try:
        # pal-intent: use_supabase @source Supabase is the only user store and identity provider
        user = supabase_client.auth.sign_up({"email": email, "password": password})
    # pal-intent: same_error An existing email gets the same error as an invalid email.
    except AuthApiError:
        raise RegistrationError("registration failed")
    # /pal-anchor: create_user
    # pal-anchor: send_verification
    send_verification_email(user)
    return session.Session(user=user)


def normalize_email(email: str) -> str:
    # pal-intent: email_normalized lower-case and trimmed; plus-addressing is kept
    return email.strip().lower()
`,
  "backend/app/auth/session.py": `class Session: ...


def create(user):
    return Session()
`,
  "backend/app/auth/login.py": `from app.auth import session
from app.auth.register import normalize_email


def login(email, password):
    email = normalize_email(email)
    check_lockout(email)
    user = check_password(email, password)
    return session.create(user)


def check_lockout(email):
    # pal-intent: lockout @login five failed attempts within 15 minutes lock the account for 15 minutes
    if failures(email) >= 5:
        raise LockedOut()


def check_password(email, password): ...
`,
  "backend/app/auth/routes.py": `from app.auth.login import login
from app.auth.register import register
from app.core.errors import to_envelope


# pal-intent: register_route served at POST /auth/register
def post_register(body):
    return to_envelope(register(body.email, body.password))


# pal-intent: login_route served at POST /auth/login
def post_login(body):
    return to_envelope(login(body.email, body.password))
`,
  "backend/app/checkout/__init__.py": "",
  "backend/app/checkout/service.py": `class CheckoutService:
    def submit_order(self, user, cart):
        self.validate_cart(cart)
        amount = cart.total()
        # pal-intent: idempotent_charge @CheckoutService the charge idempotency key is derived from the cart id
        charge = self.charge_card(cart, amount, idempotency_key=f"charge-{cart.id}")
        return self.record_receipt(user, cart, charge)

    def validate_cart(self, cart): ...
    def charge_card(self, cart, amount, idempotency_key): ...
    def record_receipt(self, user, cart, charge): ...
`,
  "backend/app/checkout/pricing.py": `from decimal import Decimal


def total(cart) -> Decimal:
    # pal-anchor: sum_lines
    subtotal = sum((line.price * line.qty for line in cart.lines), Decimal(0))
    # pal-anchor: apply_discounts
    discount = cart.discount or Decimal(0)
    # pal-anchor: clamp_total
    # pal-intent: total_floor:prove{2,4} @total a discount never pushes the total below zero
    result = max(subtotal - discount, Decimal(0))
    # pal-intent: money_decimal @package money amounts are Decimal, never float
    return result
`,
  "backend/tests/auth/test_register.py": `# pal-proof: same_error/existing_email registering a taken email fails with
#   RegistrationError "registration failed"
def test_taken_email_gets_generic_error(supabase_stub): ...


# pal-proof: same_error/invalid_email registering a malformed email fails with the same RegistrationError
def test_malformed_email_gets_same_error(supabase_stub): ...
`,
  "backend/tests/test_pricing.py": `# pal-proof: total_floor/discount_larger_than_total
def test_discount_larger_than_total_gives_zero(): ...


# pal-proof: total_floor/exact_zero_allowed
def test_discount_equal_to_total_gives_zero(): ...
`,
  "backend/tests/test_tenancy.py": `# pal-proof: cross_tenant_403/foreign_read reading an order of another workspace returns 403 and no data
def test_foreign_read(): ...


# pal-proof: cross_tenant_403/foreign_write updating an order of another workspace returns 403 and changes nothing
def test_foreign_write(): ...
`,

  "frontend/src/main.ts": `// pal-intent: use_react @source React renders the UI; TanStack Query owns server state
export const root = createRoot(document.body);
`,
  "frontend/src/app/routes.ts": `export function guard(session: Session | null) {
  // pal-intent: protected_routes @source every route under /app requires a session and sends anonymous users to /login
  if (session === null) return redirect("/login");
  return null;
}
`,
  "frontend/src/api/client.ts": `// pal-intent: token_storage @workspace the access token lives in memory only; the refresh token is an HttpOnly cookie
let accessToken: string | null = null;

export async function request(input: string, init: RequestInit): Promise<ApiResult> {
  let response = await send(input, attachAuth(init, accessToken));
  // pal-anchor: handleUnauthorized
  // pal-intent: no_4xx_retry @request A 401 triggers one refresh and one replay;
  //   other 4xx responses are never retried.
  if (response.status === 401) {
    accessToken = await refreshSession();
    response = await send(input, attachAuth(init, accessToken));
  }
  return unwrapEnvelope(response);
}

function attachAuth(init: RequestInit, token: string | null): RequestInit { return init; }
function send(input: string, init: RequestInit): Promise<Response> { return fetch(input, init); }
function unwrapEnvelope(response: Response): ApiResult { return response as ApiResult; }
function refreshSession(): Promise<string> { return Promise.resolve(""); }
`,
  "frontend/src/api/client.test.ts": `// pal-proof: no_4xx_retry/refresh_once a 401 calls refreshSession once and replays the request once
it("refreshes once and replays once on 401", async () => {});

// pal-proof: no_4xx_retry/no_retry_403 a 403 reaches the caller after exactly one send
// pal-proof: no_4xx_retry/no_retry_422 a 422 reaches the caller after exactly one send
it.each([403, 422])("returns %i to the caller without retry", async (status) => {});
`,
  "frontend/src/payments/gateway.ts": "export async function chargeGateway(cart: Cart, token: string): Promise<Receipt> { return {} as Receipt; }\n",
  "frontend/src/checkout/submitCheckout.ts": `import { chargeGateway } from "../payments/gateway";

export async function submitCheckout(cart: Cart, token: string): Promise<Receipt> {
  // pal-anchor: validateCart
  if (cart.lines.length === 0) {
    throw new Error("empty cart");
  }
  const receipt = await chargeGateway(cart, token);
  // pal-anchor: clearDraft
  // pal-intent: no_card_storage @module raw card numbers never touch localStorage or sessionStorage
  draftStore.clear();
  return receipt;
}
`,
};
