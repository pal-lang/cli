import { BACKEND, toml } from "./repository.js";

/**
 * A small shop with stories: two written in the workspace map (one broken down into two features in two files, one
 * with nothing under it yet), a map intent with a marker that stands alone, a decision serving both features (a
 * diamond), and a feature written beside its code that serves no story. Three domains: the first story is told in two.
 */
export const STORYBOARD = {
  "pal.toml": toml(BACKEND),
  "pal/_categories.pal": "[orders] Orders\n   What a customer asks for and receives.\n\n[payments] Payments\n   Money taken from a customer.\n\n[accounts] Accounts\n   Who a customer is.\n",
  "pal/_domains.pal": "[shop] Shop\n   Buying.\n   - orders\n\n[money] Money\n   What the business takes and gives back.\n   - payments\n\n[people] People\n   The customers.\n   - accounts\n",
  "pal/_entities.pal": "[Cart]\n   What a customer is about to buy.\n",
  "pal/_map.pal": [
    "!! [buy_what_i_need] {categories: orders} {entities: Cart}",
    "   A customer buys what they need and pays for it once.",
    "",
    "!! [keep_my_account] {categories: accounts}",
    "   A customer keeps one account that only they can use.",
    "",
    "!! [site_up] the site answers a health check",
    "",
  ].join("\n"),
  "pal/backend/_map.pal": "!! [checkout]\n   Paying for the cart takes the money once.\n   ^^ [buy_what_i_need]\n",
  "pal/backend/shop/_map.pal": "!! [cart_kept]\n   The cart keeps what the customer chose.\n   ^^ [buy_what_i_need]\n",
  "pal/backend/billing/_map.pal": "!! [refunds_handled]\n   A refund is given back and recorded.\n",
  "backend/app/__init__.py": "",
  "backend/app/shop/__init__.py": "",
  "backend/app/billing/__init__.py": "",
  "backend/app/health.py": [
    "def health():",
    "    # pal-intent: site_up @workspace the site answers a health check",
    "    return \"ok\"",
    "",
  ].join("\n"),
  "backend/app/shop/orders.py": [
    "def add_to_cart(cart, item):",
    "    # pal-intent: cart_item_once an item is in the cart at most once",
    "    if item in cart:",
    "        return cart",
    "    cart.append(item)",
    "    return cart",
    "",
    "",
    "def pay(order):",
    "    # pal-intent: paid_once {categories: payments} an order is paid at most once",
    "    if order.get(\"paid\"):",
    "        raise ValueError(\"paid\")",
    "    order[\"paid\"] = True",
    "",
  ].join("\n"),
  "backend/app/billing/service.py": [
    "def refund(order):",
    "    # pal-intent: refund_logged a refund is logged",
    "    print(\"refund\", order)",
    "",
  ].join("\n"),
  "pal/backend/shop/orders.pal": [
    "routine add_to_cart(cart, item)",
    "  !! [cart_item_once] an item is in the cart at most once",
    "     ^^ [cart_kept]",
    "routine pay(order)",
    "  !! [paid_once] {categories: payments} an order is paid at most once",
    "     ^^ [checkout, cart_kept]",
    "",
  ].join("\n"),
  "pal/backend/billing/service.pal": [
    "routine refund(order)",
    "  !! [refund_logged] a refund is logged",
    "     ^^ [refunds_handled]",
    "",
  ].join("\n"),
};
