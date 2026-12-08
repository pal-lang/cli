# lang/pal: the three primitives, files and hierarchy, PAL's own words

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

PAL is three primitives inside declarations, in files that mirror the code.
It is not code: no position takes an expression of a programming language, and nothing in it runs.

PRIMITIVES
  !! [slug] text     intent: an agreed decision; ^^ [slug] what it serves, ?? [case] text
                     slots after the [slug]: {categories: a, b} {entities: X, Y}
                     pal-cli docs writing/intents
  a|b|c              flow: the stages run in this order
                     pal-cli docs writing/flows
  ...                omission: this slot is open; implement it completely
                     pal-cli docs writing/omission
  # text             comment: PAL only, never copied; never restates what pal-cli derives
  # pal-note: [tag] text  a note: in an intent's block, on that intent (pal-cli docs writing/note)

PAL'S OWN WORDS (keywords; any other word in their place is E102)
  routine async class data enum protocol return
                     pal-cli docs writing/declarations
  A routine is named behaviour: a def, a function, an arrow function, or a method.
  Which construct implements it is your language's business: pal-cli docs lang/<id>.
  A construct your language lacks (async) still parses and means what it says.

FILES (covering is always the mirrored path; there is no override)
  pal/_map.pal                    workspace map: intents for every source
  pal/<alias>/_map.pal            source root map: stack-wide intents, root flows;
                                  covers the bootstrap file of pal.toml
  pal/<alias>/<dir>/_map.pal      package map: intents for <dir> and below; covers
                                  <dir>/__init__.py, or <dir>/index.ts (.tsx .js .jsx .mjs .cjs)
  pal/<alias>/a/b.pal             module PAL file: covers a/b.py or a/b/__init__.py;
                                  a/b.ts, a/b.tsx, a/b/index.ts(x), then .js, .jsx, .mjs and .cjs
  pal/<alias>/a/b.mjs.pal         exact module mirror; include the source extension when
                                  sibling source files share a name (E208)
  Paths are relative to the source's path. Decisions about two files go in two PAL files.
  A module PAL file whose code does not exist yet: module_missing in pal-cli review.
  A map under its older name __init__.pal is still read; pal-cli init --yes renames it.
  pal/_categories.pal, pal/_domains.pal, pal/_entities.pal: the glossary, never a code file's PAL
                                  file; pal-cli docs writing/glossary

START SMALL
  Write !! [minimum] quantities below one become one, then ?? [zero] zero returns one.
  Put pal-intent: minimum on the enforcing source and pal-proof: minimum/zero on its test.
  For the complete example and when to add structure, see pal-cli docs workflow/examples and
    pal-cli docs writing/rungs.

INHERITANCE
  intents flow down: workspace -> source root -> package -> module;
  only a map's module-level intents are inherited

LAYOUT
  a block is indented deeper than its header; one indentation per block; no tabs (E101)
  no colon after a header (E117); blank lines are ignored; use consistent indentation
  an intent's text and its proof cases may continue on deeper lines

EXPRESSIONS: exactly one of
  reference  user, user.created_at, &create_user(password), ::verify_email, session::create
  flow       email|normalize_email|save
  label      apply_discount(ten percent off)        prose, only as an argument
  literal    "/auth/register", 3, 0.5
  omission   ...
  forbidden (E103): + - * / %, comparisons, and or not, lambdas, subscripts x[0],
  nested calls f(g(x)), interpolation. No if, loops, or try: a decided branch is an intent.

RIGHT  return cart|apply_discount(ten percent off)|...
WRONG  return cart|apply_discount(cart.total * 0.9)|...     (arithmetic: E103)
RIGHT  pal/backend/auth/register.pal covers backend/app/auth/register.py
WRONG  pal/backend/auth.pal for both auth/register.py and auth/login.py   (one PAL file each)
