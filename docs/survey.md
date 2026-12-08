# survey: walk the code from its parts to one file, and what survey leaves to you

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli survey maps each source statically: it reads the code, never runs it. It lists facts
with file and line so you need not rebuild them. Connecting them is your job.

THE WALK (each screen ends with NEXT, or END at a file: where to go from there)
  pal-cli survey              the overview: per source its summary, PARTS, ENTRIES (families of
                              routes by path, what runs first), LENSES, NEXT, VIEWS, and last
                              ADOPTION (what PAL maps yet); a source of at most 12 files with code
                              lists its files; a BRIDGES line when pal-bridges.toml exists
  --part <name>               one part: its entry families and hubs first, its cycle (if any),
                              then its files by folder, ranked by CALLED FROM (control: CALLS
                              INTO), with REACH and more
  pal-cli survey <file>       one file: its place, users, tests, entries, refusals, hubs, PAL;
                              a template: its briefing, as pal-cli context gives it
  --section <name>            one lens across the parts, a screen of it; --limit <n> for more
  --section entry-points /api the entries at that path and under it; 'POST /api/orders' one;
                              refusals counted per entry, --details lists them (and config entries,
                              and the checks of what a handler takes); what a family shares (the
                              path sets naming it, the doc naming most of it) said once a file
  --section test-only         functions and methods only tests call; --section adoption: what PAL
                              maps yet (PAL files, refusals left, intents, slices)
  --section areas <area>      one area whole, by its name as listed (quoted when it holds spaces)
                              or its id; a wrong name lists the near ones, each with its command;
                              the lens lists the areas grown from entries, --shared the others
  --section templates         what the template engines read: totals, links by kind, what matches
                              no entry, several or is built at run time, path sets, the routes
                              nothing requests by a literal path (NOT REQUESTED) and those only a
                              bridge reaches (BY A BRIDGE ONLY), each template
  --section bridges           what pal-bridges.toml declares: each link, the sites it matches and
                              what each reaches, PROBLEMS first; UNDECLARED: the sites built at run
                              time by the value each starts with (pal-cli docs bridges)
  A source or a folder as the path walks that part of the code the same way. --json gives every
  field: refusals (each with its kind) beside each raises list, kept for one release; a count named
  raises counts refusals; refusal_kinds: the kinds each source refuses in. Who calls a symbol you
  found: pal-cli refs <path>::<name> --up; what it calls, in order: pal-cli calls <path>::<name>.
  The same walk as a picture of which part uses which, text, Mermaid or one HTML page to click
  through: pal-cli survey --view codebase (the VIEWS block ends the overview; pal-cli docs views).
  How one request travels, from its route: pal-cli survey --view flow <route path>; where a journey
  goes from one entry to the next: --view journey <route path>; what stands before each entry:
  --view access; what a symbol or your change reaches: --view impact; where the map ends: --view
  coverage. Every view and lens takes the same targets (survey --help, Target forms): a route path,
  with or without its method, names entries; a lens reads the files that declare them.

PARTS (where a file sits in the links between files, by its REACH; not business weight)
  control  reaches much, little reaches it (most entry points sit here); ranked by CALLS INTO
  core     reaches much and much reaches it (a cycle, when there is one); ranked by CALLED FROM
  shared   much reaches it, it reaches little; ranked by CALLED FROM
  periphery reaches little, little reaches it; by lines. isolated: no certain link either way.
           none: files with no code of their own (no definition, no import)
  A cycle gives each of its files the same REACH, so reach ranks nothing there: the part screen
  says so once, with the cycle's shortest loop (path:line imports, calls into or uses); a file in
  a cycle gives the shortest loop through it. What the business decides sits where the code
  refuses (REFUSALS), in any part.
  LENSES   entry-points, refusals, untested, unreferenced, not-followed, hubs (the most caller files
           first, as --json; --by entries: the most entries reaching each first, a helper reached
           only through public routines of its file named under the first listed (the same layout:
           long names alone on their line, the counts under them); --refusing: those that refuse or
           hold intents; under a row, its own refusals and intents), test-only, areas, slices (the
           suggested order, only here), structure (cycles, levels as counts; --limit lists each
           level's files): a row each, counted. A file that passes on names it imports says
           "re-exports N names from M files; K files import through it" and ranks by K.

ENTRY POINTS, AND WHAT AN HTTP FRAMEWORK ADDS (pal-cli docs plugins/framework)
  A framework plugin reports what the framework calls by itself: routes, middleware, hooks, jobs,
  tools, commands, each with its handler, the guards it runs first and, when the framework gives
  one, its name. Routes, paths, requests, pages and journeys are what a framework that serves HTTP
  adds (its plugin declares http; FastAPI's does): a route's method and path, the tests, templates,
  redirects and code that request it, families by first path segment, route order, the flow's
  NEXT ENTRIES. A source whose frameworks serve no HTTP (argparse: a command-line program) is told
  of entries by kind and place, reached by certain calls only: no route, path, request or page.

TEMPLATES AND LITERAL PATHS (pal-cli docs plugins/tpl-engine; Jinja is preinstalled)
  A template a template engine plugin reads is read, not "not read": what renders it (a render in
  code naming it literally, under the folder the code gives its loader), what it pulls in
  (extends, include, import) and its requests (a form's action, a link, a script's fetch) with the
  conditions written around them, printed, never evaluated. A request, a redirect or a path a render
  hands its template links to an entry only when its literal path and method match one entry (a
  whole-segment value matches a parameter); several: candidates, none certain, unless they are
  routes of one file its framework serves in the order declared (its plugin says so): then the
  first declared, "declared before" the others; a path or a name
  built at run time is counted and placed, not followed. A request or a redirect written by a
  route's name as a literal (url_for('home') in Jinja, a redirect to request.url_for("home"))
  links to the entries the framework gives that name: one is certain, several are candidates,
  none "names no entry" (NO ENTRY HAS THE NAME). An entry's row says what it renders
  (within 4 certain calls), the module-level sets of path literals that hold its path ("named in";
  what the code does with a set is not said) and the text files no plugin reads that name it
  ("mentioned in": plain text, the file naming the most of its family's entries first, with a
  count); "nothing of this source requests it" when no template, redirect or code names its path
  as a literal (tests apart). A path written through a name bound once to it, or through a
  parameter whose literal default no call passes, is followed as the literal; one that
  starts with a value is built at run time, listed with its text as written (a bridge can declare
  where it leads: pal-cli docs bridges). An HTTP request the
  code sends to a literal path (a call through a library the language plugin lists as http, by a
  method's name) is a link too. A template's scripts and stylesheets loaded by a literal path are
  its loads. pal-cli context <template> opens one.

AREAS AND SLICES
  An area: the entries of one handler file or route family and the files their handlers reach along
  certain calls (and calls by a name only one method has), up to a shared or core file (its uses);
  the core and each shared file are an area each. Its hubs: the routines (called, or run by the
  framework; a property read is none) the most of its entries reach, wherever defined (one call into
  a shared or core file), ties: fewer certain callers. Its deciders (a decider holds an intent or
  refuses, as the flow view counts them): those of that walk, holding intents first, then by entries
  reaching them; six shown as "6 of N", every one with --limit or --json. Its files go by how many
  of its entries reach them, its own first; its routes say where the rest of their family is.
  SUGGESTED FIRST SLICES orders the areas for mapping (for adopting PAL, not for finding places):
  the most names with a sensitive word first (counted, five named), as the adopt guide maps sign-in,
  roles and secrets first; then risk signals, small and tested, refusals, files calling in. A slice
  inside a larger one is listed under it; the shared files and the core are counted apart, not
  ranked.

COLUMNS
  USED BY        files that import it, call it with certainty, or name its path in a string
  TESTS          test files that reach it within --depth certain calls (default 3), helpers at no
                 extra depth; a route by its literal path (not through a test's own app mounting
                 its router at another prefix, nor by the route's name)
  REFUSALS       where the code refuses (raise or throw, or a kind its language plugin states);
                 --section refusals (raises: its old name) adds the entries reaching it (by its
                 routine, or a guard they run first) and the tests holding its message or a class
                 one refusal names; "returns an error": an error response the framework plugin knows
  EFFECT CALLS   <library> @<first line> +<more lines>: calls into a library or global the
                 language plugin lists; '-' means none of those, not "no imports".
  RUNS FIRST     what the framework runs before the handler (dependencies, guards); a check of
                 what the handler takes (its framework plugin's kind: a body validator) is
                 counted on the entry, not a guard; a check inside the handler's body is code
  CALLED FROM    other files whose code calls or names its code (certain; tests not counted);
                 CALLS INTO: other files its code calls or names. A file's tests: "called by test"
                 call its code; "requested by test" only request a route it handles or guards
  REACH          other files a file reaches, directly or through others; REACHED BY: other files
                 that reach it (certain links; a file does not count itself)
  MAY BE CALLED BY  what decorates it, a string, data, an outside base class, or the language

COUNTS
  Entry counts: runs first for N entries (access); entries reaching a refusal within --depth calls;
  entries reaching a symbol within 5 calls (hubs ENTRIES, the impact view). Callers: in code.
  Middleware the framework runs around every request (its plugin says so) is no count: a row it
  reaches says "and every request, through <middleware>". An entry no test reaches names the
  tests that call what its handler calls, the most particular first.
  Every count is of certain links: an import, or a call PAL resolves to one definition. An
  import links to the file that defines what it imports (a module through its folder's own file,
  pkg/mod, links to the module; the folder's file only for what it defines or when bound whole).
  A call on an object PAL cannot type matches by name only: it is counted nowhere, but it
  keeps a symbol out of UNREFERENCED; one on a name built-in types also have (get, append) is not
  in a file's tests by name either. pal-cli refs <file>::<name> --with-name-only lists every kind.
  NOT SCANNED: files no language plugin of the source reads, gitignored folders once; the folders
  a plugin names as its tools' caches (Python's __pycache__) are left out.

WHAT SURVEY DOES NOT MAP: FILL IT IN YOURSELF
  How sources connect. Each source is mapped on its own, as its own project: a frontend's
  axios.get("/api/todos") is not linked to the backend route that serves it (a template's request,
  in its own source, is). Match its request paths to the backend's ENTRY POINTS yourself, then
  declare the link in pal-bridges.toml, and the views follow it (pal-cli docs bridges).
  What happens only at run time: values in config or the environment, which branch runs, objects
  built by a registry, a container or reflection, plugins loaded by name; permissions held in data
  (roles, per-item grants): where they are checked, never who passes. Guard clauses inside a
  handler: code to read, not RUNS FIRST. A refusal returned through the project's own routine
  (return error_page(...)), or a permission call throwing in a library, is not seen: name the
  routine in [survey] refusals. What the code means: what the business decides, risk, why a piece
  exists. REFUSALS and the slices point at where the code refuses; deciding which refusals are
  intents is yours and the human's. A goal or a keyword: survey takes no search terms. Search the
  code for the words of your task, then use survey's rows and pal-cli refs to see what each hit
  touches. Whether code works: TESTS is static reach, not coverage; a pass needs verify --run.

RIGHT  read ENTRY POINTS of the backend and the frontend's request calls, then declare a bridge
WRONG  expect survey to say which frontend screen calls which route
WRONG  read "-" under EFFECT CALLS as "calls no library"
