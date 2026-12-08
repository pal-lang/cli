import { BACKEND, toml } from "./repository.js";

/**
 * A small billing service: two intents at the top, one serving both (a diamond with the next), one serving the first
 * and the second top intent directly; an entity bound to two classes, one entity with no code.
 */
export const FILING = {
  "pal.toml": toml(BACKEND),
  "pal/_categories.pal": "[payments] Payments\n   Money taken from a customer.\n\n[audit_trail]\n   What is kept to explain a change later.\n\n[unused]\n   Nothing files here.\n",
  "pal/_domains.pal": "[money] Money\n   What the business takes and gives back.\n   - payments\n   - unused\n\n[compliance] Compliance\n   What an auditor asks for.\n   - audit_trail\n",
  "pal/_entities.pal": "[Bill] = @backend/billing/service::Invoice, @backend/billing/service::Receipt\n   What a customer is asked to pay.\n\n[Ledger]\n   The books.\n",
  "backend/app/billing/__init__.py": "",
  "backend/app/billing/service.py": [
    "class Invoice:",
    "    pass",
    "",
    "",
    "class Receipt:",
    "    pass",
    "",
    "",
    "def charge(amount):",
    "    # pal-intent: charge_once {categories: payments} a payment is charged once",
    "    invoice = Invoice()",
    "    return invoice",
    "",
    "",
    "def refund(receipt):",
    "    # pal-intent: refund_logged {entities: Ledger} a refund is logged",
    "    kept: Receipt = receipt",
    "    # pal-note: [ledger] {categories: payments} {entities: Ledger} the ledger row is written after the refund",
    "    return kept",
    "",
  ].join("\n"),
  "pal/backend/billing/service.pal": [
    "!! [money_safe] {categories: payments} money moves safely",
    "",
    "!! [audit] {categories: audit_trail} every change can be explained later",
    "",
    "routine charge(amount)",
    "  !! [charge_once] {categories: payments} a payment is charged once",
    "     ^^ [money_safe, audit]",
    "routine refund(receipt)",
    "  !! [refund_logged] {entities: Ledger} a refund is logged",
    "     ^^ [charge_once, audit]",
    "...",
    "",
  ].join("\n"),
};
