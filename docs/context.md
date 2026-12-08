# context: what governs this spot

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli context <target> gives everything PAL knows about one spot, in one call.
Run it before you edit code PAL covers; each intent it lists is one your change keeps true.

TARGETS  a file | file:line | a range file:a-b | a symbol | a PAL file | '!slug' | a template a
         template engine plugin reads (or a line of one)
         --brief: the same sections without the PAL body (its signature line stays), the CODE
           lines, the code under each FLOW stage and YOURS. An intent at the spot keeps one line
           of its words (cut at a word, with an ellipsis), where it is marked and its cases;
           SERVES is one line per chain. RELIES ON, REFUSES and CHECKS stay in full; CALLS,
           CALLERS, ENTRIES, TESTS and TYPED USES keep their counts line and List steps (a
           briefing past 120 lines names --brief under TARGET)
         --details: also how much of the routine's shape PAL fixes, and how to add an intent
           here; CALLS, CALLERS, ENTRIES and TESTS list up to 30 rows each (else 12, 8, 8, 8)
Pass several targets for separate bundles in one call. JSON puts them in results; unmarked_refusals
(each with its kind) sits beside unmarked_raises for one release, and each unmarked_checks item has
kind (its refusal's) and kinds (its source's). This topic is ASCII: the output's middle dot is shown
as -, its curly quotes as straight ones, its ellipsis as three dots.

```text
$ pal-cli context app/export.py:20
context: app/export.py:20

TARGET  app/export.py:20   in render_todos_csv
PAL     pal/backend/export.pal:1
...
INTENTS at this line  [csv_formula] marked, 1/1 cases tested
                        "a title starting with =, +, - or @ gets a leading apostrophe"
                        marked at app/export.py:20-21
                        operators  app/tests/test_export.py:17  test_csv_prefixes_formula_titles
        same routine  [csv_shape] marked, 1/1 cases tested
                        "columns are id,title,completed and rows keep the supplied order"
                        marked at app/export.py:16
                        rows  app/tests/test_export.py:11  test_csv_columns_and_supplied_order
SERVES  [csv_formula] serves no other intent
        [csv_shape] serves no other intent
FLOW    none: no PAL flow here; the written calls are under CALLS
IN FLOW pal/backend/main.pal:2   export_todos   stage 1
CALLS   2 calls: 1 certain, 1 outside the project; the certain and name-only ones in written
        order (certain: the code says which symbol; name-only: only the name matches)
          app/export.py:21  csv_safe_title  app/export.py:8  certain
        outside the project: 1 call (csv.writer 1)
        List (every call, with its PAL stages): pal-cli calls app/export.py::render_todos_csv
CALLERS 3 users: 1 in code (1 file), 2 in tests (1 file)
        (static references: calls, passed names, entries; a name dispatched at run time is not seen)
          app/main.py:31  export_todos  certain
        List (every user in tests): pal-cli refs app/export.py::render_todos_csv --up all --tests
ENTRIES reached from 1 entry, at most 5 calls away
          GET  /todos/export.csv  app/main.py:29  2 calls  export_todos
        See (how the request travels): pal-cli survey --view flow app/main.py:29
TESTS   2 test functions call it directly
        tagged as proof: 2 (of [csv_formula], [csv_shape])
          app/tests/test_export.py:11  test_csv_columns_and_supplied_order
              proof of [csv_shape] case [rows]
...
CODE    app/export.py:14-23 (all of render_todos_csv)
...
          > 20          if title.lstrip().startswith(("=", "+", "-", "@")):
...
NOTES   none at this line; 1 elsewhere in this file
        List: pal-cli note --scope app/export.py
WORK    none
NEXT    See (an intent here in full): pal-cli decisions '!csv_formula'
        Open (a proof test of [csv_formula]): pal-cli context app/tests/test_export.py:17
...
```

SECTION   READ IT AS
TARGET    what you asked for; the routine it is in (a test as Class::name); an anchor inside one
NOTE      one line target on a code line that no marker governs, in a routine where one does:
          which intent governs which lines there, and how to move the marker if this line is its
PAL       the covering declaration, verbatim (a line without ... is complete); a file: each one;
          none: no PAL file covers the code, then a See step to pal-cli survey for the file
ADD       where no intent is marked yet: how to write one here, in this project's comment syntax
MARKED    an intent target ('!slug'): where its marker puts it in the code
PROVES    a test target: the intent and case each of its proof tags names
DECIDES   a route file: per routine, the intents its own calls reach
INTENTS   every governing intent, nearest first: at this line (its marked lines hold the line; at
          these lines for a range they overlap it), same routine, module, source app/, workspace;
          each with its state (2/2 cases tested; 1 case not agreed yet), where it is marked and each
          proof case's tests; a source-wide intent from other files is one row: where it is
          written, where it applies and how many files mark it
FILED UNDER the domains of the intents above, with their intents ("via an intent it serves" when
          only an intent it serves files it; not with --brief); an intent's slots follow its [slug]
ENTITY    the target is, or holds, an entity's symbol: the entity, how many intents involve it, List
FLOW      each stage: state, the call's lines in its own file, stage kind, and the code it calls
          (code: app/x.py::name (defined at app/x.py:3)); > marks the target; a key line says what
          each state and kind means; none: no PAL flow (the written calls are under CALLS)
IN FLOW   PAL flows that use the target as a stage (code callers: CALLERS)
CALLS     a routine's calls by kind, which add up: certain and name-only ones in written order (the
          call's place, what it calls, where that is defined; name-only with its candidates and
          receiver); then by name those on a name built-in types also have (candidates: pal-cli
          calls ... --with-name-only), outside the project (a library, the language's own, or a
          receiver the code writes holds one: Optional[User] is a User) and not resolved, with what
          PAL knows; calls in its signature, not counted; a class: what its methods use
CALLERS   who uses it, counted in code and in tests apart (a class: its name's and its methods'
          users, once per site; users only by a name built-in types also have counted apart): up
          to 8 rows (a class: 5, and 5 in ENTRIES and TESTS), code first (tests only when no code
          uses it), each its place, user and intents; List runs pal-cli refs ... --up all --code,
          --tests or --with-name-only
ENTRIES   the framework entries a walk up certain callers meets, at most 5 calls up, nearest
          first (guard: run before its handler, else the handler's name); See: the nearest's flow
TESTS     the test functions that call it directly (tagged as proof first, with their cases), then
          the test files that reach it within 3 certain calls, the measure survey counts by
RENDERS   the templates a routine renders, in its own body or within 4 certain calls (via the
          routines on the way), each with its place; a path handed to the template with its entry;
          REDIRECT: where it redirects, a literal path with the entry it matches (also through a
          name bound once to it), else not followed; an HTTP request its code sends is one too;
          a site a declared bridge matches: the entry it reaches, by bridge <name> and its line
BRIDGE    a routine of a source with no routes: each site that calls out to another side, matched
          by a declared bridge, with the bridge and what it reaches (pal-cli docs bridges)
BRIDGED   on an entry's handler: the bridge links into its entry, each site with its calling
          source and the bridge, never counted as certain; then the step to the bridges lens
TEST ONLY on an entry's handler: the routines of the files its file imports that only tests call,
          by file, with the refs step (as survey --section test-only counts them)
TYPED USES a class or type: how many places name it as a type, by file (pal-cli refs ... --typed);
          then a step to who reads one of its fields (pal-cli refs <path>::<Class>.<field> --up)
COVERS    a line in no routine, or a whole file, that an intent's marker holds: per intent, the
          routines its marked lines hold in line order, each with the entry it handles and the
          guards that run first as written (12 rows, then the List steps); then the access view
MARKERS   pal-intent: markers written here that capture has not turned into PAL yet
USED BY   for a file, or code no PAL file covers: the intents marked around its uses in other files
SERVES    what each intent here serves: the intents its ^^ line names, then what they serve,
          nearest first; an intent here that serves none says so
RELIES ON intents of the code the target calls (up to 3 calls deep): it inherits them, so keep
          each true when you change how it uses that code; where that code is defined and where
          the intent is marked in it, when the two differ
RUNS FIRST what the framework runs before this handler (a route's guards), and the intents marked
          there
REFUSES   places here that refuse, which no intent's marker governs: an intent to map, or a check of
          no business weight; a reason every row shares is said once, above them
CHECKS    calls here into code that refuses (a role gate, a limit), on lines no marker governs:
          each call, what refuses and its path:line, then that refusal as written
UNMARKED  top-level calls like the marked ones (a policy file's other declarations), with no marker
CODE      the lines around the target (5 before, 9 after, inside its routine; a range: the whole
          range, even past its routine), the target marked >, and a See step for the whole routine
WORK      worklist items that touch the target (for you), and what waits for the human on an
          intent here (a case not agreed yet) with the command that shows it
PLACING   a practice recipe for the framework this code's source names (pal-cli sdp <id>)
NEXT      an intent here in full, its proof test (a test: the intent it proves), then impact's view
YOURS     where the briefing ends: what PAL traced, and that the rest is yours to read
NOTES     each [tag], its words in curly single quotes, where; else how many the file holds
INDIRECTLY AFFECTED INTENTS  each intent whose code reaches this routine, the calls between, then
          its proof tests and the command that runs them (or that it has no proof case)

A template: RENDERED (by which render in code, the entries reaching it with what runs first, the
links into those entries with the conditions around them; a dotted name a condition holds that code
writes, as "written at path:line", matched by name, never certain), PULLS IN, PULLED IN, REQUESTS
(each as written, with the entry its literal path and method match, or a bridge link, its handler,
what runs first and the intents marked there; else why none), LOADS (the scripts and stylesheets
it loads by a literal path, each with the one file of the source that ends with it and whether a
plugin reads it), ALSO (the requests of what it pulls in, counted).
A file without PAL still gets the intents that govern it: run context on helper files too.
context answers "what governs this spot"; decisions answers "what is decided for this scope, and
is it agreed": pal-cli docs workflow/decisions. As a picture: pal-cli docs views.

RIGHT  read INTENTS before editing, then keep each intent's marker with the code it marks
WRONG  changing the formula check in app/export.py without reading [csv_formula]
WRONG  searching the repository for intents instead of running pal-cli context
