# refs: inspect real-code uses and dependencies before changing a symbol

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Use refs before a rename, signature or behavior change to see who may depend on it, then read the
sites. It follows calls and names passed (Depends(auth)) in one source, not constants (MAX); add
starting points with --symbol. Optional Pyright incoming results: pal-cli docs lang/python

START WITH THE QUESTION
  What governs this code?    pal-cli context <symbol>                    intents, callers, tests
  Who uses it directly?      pal-cli refs <symbol> --up                  its callers
  Who uses it, in code only? pal-cli refs <symbol> --up all --code       every caller outside tests
  Where is it a type?        pal-cli refs <symbol> --typed               annotations naming a class
  Who might be affected?     pal-cli refs h <symbol> --up --limit 10     callers, level by level
  What does it depend on?    pal-cli refs <symbol> --down                what it calls
  Where does the chain go?   pal-cli refs h <symbol> --down --limit 10   calls, level by level
  Which calls are written?   pal-cli calls <symbol>                      call sites, stage spelling
  What needs fixing now?     pal-cli status <target>                     worklist and review
  More (calls in full): pal-cli docs calls

pal-cli internal refs and pal-cli internal calls still run, with the same flags and output.

A symbol is a function, class, method, a field as Class.member (--up: who reads it) or a module
value; take it from context, outline --code or a refs result (frontend/api.ts::saveTodo).

HOW TO READ THE RESULT
  Default vertical mode shows direct users (up) and dependencies (down).
  --up n / --down n list up to n on that side: with no number, 30; without the flag, 5;
  zero skips a side; maximum 30, or all for every one. --up or --down alone shows that side only.
  --code lists only the users and dependencies in code files, --tests only those in test files;
  the others are counted beside them (UP (21 of 21 users in code - 76 in tests not shown)).
  --typed lists the places that name a class as a type (an annotation, a caught exception); they
  are never counted as users, only named beside them (42 typed uses: --typed). Alone, only those.
  A class with methods is taken whole: UP (the class and its methods) counts the users of its
  name and the certain users of its methods, each once; DOWN (through its methods) is what its
  methods use. Its own members are neither. Nothing found says what was looked for:
  UP (no users found: no call, passed name or entry names it). An entry's handler also gets
  REQUESTED BY: the templates' forms, links and fetches, redirects and paths handed to templates
  whose literal path names its entry alone, each with its place and the conditions around it; and
  the bridge links a declared bridge matches to it, counted apart from certain links, each with its
  calling source and bridge (pal-cli docs bridges). A command's or a job's handler: BRIDGE LINKS.
  A call on a call's result, service(request).deny(), is two calls: service, and deny on what
  service returns, certain when service's written return type names a class of the source; so
  is a call through a name bound to such a call (client = make_client(); client.find()).
  A call of a class is a call of its constructor too (__init__, constructor, as the language
  plugin names it); a constructor is matched by no name-only call (super().__init__()).
  --certain lists and walks certain links only; the name-only ones are counted on the UP or DOWN
  line, and a List step shows them. Horizontal mode follows one direction breadth-first. --down
  is the default. On a class it walks certain links only, as its counts do, says how many
  name-only matches it left out, and --with-name-only walks them too.
  --limit caps symbols across levels: default 10, maximum 100, or all; 0: totals; raise it if cut.
  A row with more than 6 sites shows its first 3 and how many more; the block's List step adds
  --details, which prints every site. --json includes every site of each displayed symbol.
  Certain: the written name, import alias, receiver or type points to it (a written type, also
  to its subclasses' overrides); a row with one certain site is certain, its name-only sites
  counted beside. Name-only: a member of that name may be the target; read the site.
  A receiver the code writes holds something outside the project (a parameter typed by a
  library's class, cache = {}) makes its call outside the project, not name-only; a written type
  is read as the language writes it (Optional[User] is a User).
  A name-only call on a name built-in types also have (get, append), through an object no written
  type describes, is counted apart, and its candidates are listed only with --with-name-only.
  OPTIONAL PARAMETERS: per parameter with a default, the certain calls from code that pass it
  and those that leave it out (a check that runs only when it is given holds on fewer paths).
  Within one source, test callbacks appear by title even when anonymous (node:test, Vitest, Jest).
  Components (framework plugins vue, react, angular): Vue templates point to script setup names,
  Options API and computed methods and registered components; React JSX values (onClick={save})
  to declarations and imports; Angular literal and same-source templateUrl templates to instance
  members. Read runtime forwarding, inherited members and dynamic templates. Test and component
  sites without a real symbol are terminal origins: open their sites. Other ownerless top-level
  sites and other sources are outside it.

WORK THE CHANGE
  For a signature mismatch: status -> context -> refs up -> inspect affected callers.
  For a refactor: context -> refs up -> edit the symbol and relevant callers together.
  When adopting unfamiliar code: survey -> refs down -> calls for a chosen routine.
  After the cycle, run verify (--run where a runner is set): it closes your items; bring proposed
  wording to the human with approve. Refs reads current code: no review item or Git base changes it.

Dependency impact in review uses certain calls within the same source. It checks up to three
upstream hops and 64 caller links per changed function or method; details show the caller path. An
intent marked in a routine's body is reached by its own calls, not by routines nested in it; context
RELIES ON also follows routines passed by name (Depends(require_csrf)). Editing caller context can
reopen a dependency impact item with unchanged helper code.

RIGHT  inspect direct callers of a renamed function, then read name-only sites before editing
WRONG  assume a capped or empty result proves every caller was handled
