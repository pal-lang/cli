# views: pictures of the facts PAL holds, as text, a Mermaid diagram, an HTML page or their model

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A view is a projection of facts PAL already holds: no guess, no inferred link; the same commit and
record give the same view, byte for byte. It writes no PAL file or record (a file only with --out).

THE VIEWS (pal-cli survey --view lists them; each screen ends with the commands that go further)
  pal-cli survey --view codebase        each source, its parts and which part uses which; then a
                                        part (app --part core), a folder, a file, a definition
                                        (app/x.py::name): certain calls only
  pal-cli survey --view intents         every intent by what it serves (^^); a path; or '!slug': one
                                        intent and IF ITS WORDS CHANGE --domain, --category,
                                        --entity: those, and what they serve up to the top; html:
                                        outline by domain
  pal-cli survey --view storyboard      the stories (pal/_map.pal) by domain, each with how settled
                                        its decisions are; the features in no story (served, outside
                                        that map, serving nothing); '!slug': one intent in its
                                        stories; listed once a ^^ line exists
  pal-cli survey --view flow /login     how one request travels: its entry (a route path, 'POST /x',
                                        path:line or path::name), the guards it runs first (with the
                                        middleware around it and the path sets that name it), the
                                        handler, what that calls (--depth 1 to 6, 1 by default);
                                        RENDERS and NEXT ENTRIES: its pages and what they, its
                                        redirects and its HTTP requests ask; a call's conditions
  pal-cli survey --view journey /login  where a journey goes, entry by entry: HOPS by step, STOPS
                                        with their place and text as written, LEAVES THE SETUP (the
                                        links a bridge declares to a side outside this setup);
                                        --depth as the flow's NEXT ENTRIES (4 by default, up to 6),
                                        and what lies deeper said with its count
  pal-cli survey --view access          each group of entries (one family, the overview's, split by
                                        the guards it runs first): the guards as written (a constant
                                        argument with its value), the intents in them and on the
                                        file (once a file), the templates and path sets that name
                                        it; middleware apart; checks of what a handler takes counted
  pal-cli survey --view impact <path>::<name>  its callers up to the entries, then BY FILE: per file
                                        its callers, the entries above them and the test functions
                                        that call one; the intents it is marked with or reaches, the
                                        tests (--tests: in the tree too); impact changed: from what
                                        differs from the PAL record (the review's open code items)
  pal-cli survey --view coverage        by part and folder: PAL files, refusals an intent governs,
                                        entries in reach, proofs; templates read
  pal-cli survey --view health          the adoption on one screen, as its commands count it: files
                                        mapped, intents agreed, proofs, open items, problems; one
                                        Next, the first of: map problems (verify), items for you
                                        (status), the human's (review), bridges or glossary,
                                        refusals in files with no PAL file, nothing waits (status)
  Every view takes a route as its target (/x or 'GET /x'); access and coverage also a path
  prefix (/admin: every entry under it); flow, journey, impact and codebase start at the entry's
  handler, a prefix of several gives the command for the first. A flow, journey or impact with no
  target says what to give it; impact names the templates requesting an entry. Intent words are
  whole, once per output. Routes, paths, requests and the journey are what a framework that serves
  HTTP adds (its plugin declares http): an entry of a framework that serves none (a command, a job)
  is named by its place (path:line), its flow says what the call reaches, the access view groups
  its entries by file and kind, and there is no journey.
  A flow deeper than 1 prints a hub (called from 10 or more files) as its row, not its calls, with
  its own flow; "On the way" counts the deciders (code that holds an intent or refuses). A source
  map's intents, which apply to every file of the source, are named once with their file in the
  access view, not before each group. Impact says "and every request, through <middleware>" when
  middleware the framework runs around every request reaches the symbol.
  A bridge (pal-cli docs bridges) is the project's declaration, in pal-bridges.toml, of where an
  address built at run time leads. Its link is a bridge link, by bridge <name>
  (pal-bridges.toml:<line>), never counted as certain: the journey hops through it, also into
  another source; the flow lists its entry under NEXT ENTRIES and a side outside this setup under
  LEAVES THE SETUP; access and impact name the bridge links into an entry. No file: no change.

STATES (each said in words; colour repeats it: red changed or not agreed, yellow to read
again because of it, dim unmapped)
  code       N open items (the review report's), N security notes, N vulnerability notes
  codebase   no PAL file, in a cycle of N files, no test reaches it
  intents    agreed, proposed, 1 case not agreed yet, code changed, no proof case, tested,
             N of M cases tested, served by N, open: for you, open: for the human,
             needs review (the reason is on its link), if changed, outside this filter (plain)
  flow       N refusals, no intent marked (as context's REFUSES; past 4, 3 and "N more"), no intent
             marked (a guard), N calls below, not followed (past the depth)
  access     no guard runs first (yellow under an intent of a whole folder or source), no
             intent marked in its guards; no role column: who a guard lets in is its intents'
  impact     if changed or code changed (the start), needs review (an intent it reaches and
             each link on the way, the reason on it), walk stopped here
  coverage   no PAL file, rank N of 5 by refusals no intent governs (a rank, not a judgement)
  storyboard not broken down, open, proposed, agreed, tested: a story's or a feature's one word

IF ITS WORDS CHANGE (pal-cli survey --view intents '!slug'; nothing is changed or recorded)
  for the human  the intent itself, and each intent that serves it (its words include them)
  for you        its marked code, proof tests, helpers and flow stages recorded against its
                 words, and a marker that repeats its words
  to look at     the code that calls its marked code, up to 3 calls up
  Each row names the rule it stands on. What review says after a real edit: pal-cli review

FORMATS
  --format text      the default: whole, never cut (a list ends with the command that prints it)
  --format mermaid   a flowchart: the state in each label and its colour (a file's: its lines,
                     called from, calls into); at most 60 nodes and 150 links, then a comment
                     says what it left out and the narrower command; a flow's arrows carry each
                     call's path:line; coverage and health have none
  --format html      one page to open in a browser: outline, diagram, details, search; the
                     codebase and intents views hold every level below them (the PAL extension
                     shows the same page beside the code: PAL: Open View); health has none
  --out <file>       write the view to that file instead of printing it (any format)
  --json             the model, schema pal-view/1: nodes, edges, groups, states, notes, limits

LIMITS (a view prints only the sentences that applied to it, one line each, then More: this topic)
  Calls are certain calls only: one matched by name only, outside the project or dispatched at
  run time is counted on its routine, not followed; one in a parameter's default is not counted.
  A receiver of several values (a if c else Manager()) gives its classes' members, not certain; a
  receiver the code writes holds something outside the project (a parameter typed by a
  library's class, cache = {}) makes its call outside the project, not name-only; a written type
  is read as the language writes it (Optional[User] is a User).
  A journey follows the flow's NEXT ENTRIES links from each entry, breadth first, each entry once
  (30 at most): a literal path matched to one entry is certain, also through a name bound once to it
  or a parameter's literal default no call passes, and a route's name written as a literal
  (url_for('home')) when one entry has that name; where several routes of one file match and the
  framework serves the first declared, that one; a path built at run time (a value in it) stops the
  walk there, said with its place and text, unless a bridge declares where it leads (pal-cli docs
  bridges). Pages and entries deeper than its --depth are counted, with the command that walks them.
  A name-only call on a name built-in types also have (get, append), through an object no written
  type describes, is counted apart, and its candidates are listed only with --with-name-only
  (pal-cli calls). Walks stop (3 calls or 64 links for dependency impact, 5 calls up for entries)
  and say so: what a view does not mark is not thereby unaffected. Only ^^ lines are serves links.

RIGHT  pal-cli survey --view flow /checkout before changing a route, then pal-cli context
RIGHT  pal-cli survey --view impact changed after an edit: what the change reaches, then review
WRONG  read an intent or a caller without yellow as safe to change: yellow is what the walks reach
WRONG  cut the text to fit a diagram: the diagram says what it left out; the text holds all
