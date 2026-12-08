/**
 * A shop of two route files over one service, for areas and slices: `orders` (list, create, cancel), its family
 * `orders/stats` (two routes reaching only the service, so a slice inside `orders`), and `admin/purge`, which shares
 * the service, pricing and refunds with `orders`. All record through one audit helper (a shared file), and pricing
 * posts to a ledger that forms a cycle with its journal (the core).
 */
import { toml } from "./repository.js";

export const SHOP: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "pal/": "",
  ".gitignore": "build/\n__pycache__/\n",
  "app/__init__.py": "",
  "app/audit.py": "def record(event):\n    return event\n",
  "app/ledger.py": "from . import journal\n\n\ndef post(entry):\n    return journal.write(entry)\n\n\ndef balance():\n    return 0\n",
  "app/journal.py": "def write(entry):\n    from .ledger import balance\n    return balance() + entry\n",
  "app/pricing.py": "from . import audit, ledger\n\n\ndef price(order):\n    audit.record(\"price\")\n    return ledger.post(order)\n",
  "app/refunds.py": "from . import audit\n\n\ndef refund(order):\n    audit.record(\"refund\")\n    if order < 0:\n        raise ValueError(\"no refund\")\n    return order\n",
  "app/orders_service.py": [
    "from . import audit, pricing, refunds", "", "",
    "def list_orders():", "    return []", "", "",
    "def create_order(order):", "    audit.record(\"create\")", "    return pricing.price(order)", "", "",
    "def cancel_order(order):", "    audit.record(\"cancel\")", "    pricing.price(order)", "    return refunds.refund(order)", "",
  ].join("\n"),
  "app/routes_orders.py": [
    "from fastapi import APIRouter", "from . import orders_service", "", "router = APIRouter()", "", "",
    "@router.get(\"/orders/list\")", "def list_route():", "    return orders_service.list_orders()", "", "",
    "@router.post(\"/orders/create\")", "def create_route():", "    return orders_service.create_order(1)", "", "",
    "@router.post(\"/orders/cancel\")", "def cancel_route():", "    return orders_service.cancel_order(1)", "", "",
    "@router.get(\"/orders/stats/daily\")", "def daily():", "    return orders_service.list_orders()", "", "",
    "@router.get(\"/orders/stats/weekly\")", "def weekly():", "    return orders_service.list_orders()", "",
  ].join("\n"),
  "app/routes_admin.py": [
    "from fastapi import APIRouter", "from . import orders_service", "", "router = APIRouter()", "", "",
    "@router.post(\"/admin/purge\")", "def purge(api_token: str):", "    return orders_service.cancel_order(2)", "",
  ].join("\n"),
  // What the interpreter and a build write beside the code: no source, and not the reader's concern.
  "app/__pycache__/pricing.cpython-312.pyc": "compiled\n",
  "app/build/out.txt": "built\n",
  "app/static/site.css": "body {}\n",
  "tests/test_orders.py": "from app import orders_service\n\n\ndef test_create():\n    assert orders_service.create_order(1) == 1\n",
};
