# workflow/boundaries: what PAL is, where its picture ends, and what is yours there

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

PAL is a static map of decisions and of the code that enforces and proves them. It lists
what it can trace and says where its reach ends. Reading, judging and testing are yours.

WHAT PAL GIVES YOU (facts, each with a file and line)
  Intents    each !! intent, its ?? proof cases, where it is declared, whether the human agreed it
  Links      pal-intent: where code enforces an intent, pal-proof: the test for a case, pal-anchor:
             a stage
  Reach      callers and helpers found by static reference; refusals no marker governs
  Change     code, helpers and proof tests edited since they were last agreed or reviewed
  Limits     a note at the spot where it stops: "not followed", "no marker governs it", "name-only"

WHERE PAL STOPS, AND WHAT YOU DO THERE
  Run or interpret code           read the code; run the tests (verify --run runs your configured
                                  one)
  Read data (roles, grants,       name the deciding check and the rows or settings it reads in
    settings in a database)         the intent's wording; "who may see X" is then a question for
                                    the data
  Follow calls made by name       a route table, a policy ability ("update"), a query scope, a
    or by a framework               decorator, an event: search for that name yourself; "0 users" is
                                    not "unused"
  Link languages or sources       a frontend's request to its backend route, an address built
                                    from a configured value: find where it leads, then declare
                                    it in pal-bridges.toml (pal-cli docs bridges)
  Judge meaning                   whether code does what an intent's words say, whether a test's
                                    assertions prove its case, whether two intents conflict
  Find copies of a value          a reworded intent's old number is searched as plain text in the
                                    sources' folders (templates too), the tests and the README;
                                    search the rest
  Decide                          a decision is the human's; PAL holds the words they agreed
  Know who typed a line           approve --record holds agreement; PAL cannot tell whether the
                                    human asked or said yes, so record only when they did

READ ITS OUTPUT AS A LIST, NOT A VERDICT
  "Map and code agree"           the map and the markers agree. Not: the code works.
  "Callers that rely on it"      these call the enforcing code. Open each and check it.
  An empty list, "none"          PAL traced nothing here. Not: nothing exists. Search before you
                                 conclude.
  "proved"                       the linked test passed on its last run. Not: every path is tested.
  "agreed"                       the human accepted the wording. Not: the wording matches the code.

WHAT REVIEW SEES AND MISSES
  Review reopens an intent when one of these changes:
  - its marked lines, or the rest of the routine they are in;
  - a helper that code calls;
  - a value bound at module level that the code reads by name (LIMIT = 5, an allow list), in its
    file or imported by name (such a change is the human's);
  - one of its proof tests.
  An intent owned by a class (@Class) covers the whole class. Review does not follow these: a value
  only a helper reads; attributes; class fields; what a call that builds a value returns; a
  condition written inside a query string (WHERE id = ? AND owner_id = ?), which no bundled
  language plugin reports. Nor does it follow a constant that PHP code reads: the PHP plugin reports
  no reads of a plain name.
  It also misses an edit the intent depends on some other way (a store that writes the data it
  checks): read the callers status names. Some changes stay open for the human: a changed value
  the intent states (200 to 300), and a changed condition (in a helper up to three calls away
  too). So does a new route under an intent marked over its file, when it skips a gate the file's
  other routes run. A closed item stays closed until its code changes. To reopen one by hand, give
  its slug:
  pal-cli review reopen '!<slug>' (pal-cli review reopen --help).

WHEN PAL'S PICTURE IS INCOMPLETE
  That is expected, not a defect to report to the human. Do the part PAL cannot: search and read.
  Then leave what you found for the next session: a marker where an intent is enforced, or a
  pal-note: with [doubt], [missing-test] or a topic tag where something needs a second look
  (pal-cli docs writing/note). Report a PAL problem only when a fact it printed is wrong.

RIGHT  context says a by-name call is not followed; you search for the name and read what it reaches
WRONG  tell the human "PAL does not show who may see this page" in place of reading the check
       yourself
