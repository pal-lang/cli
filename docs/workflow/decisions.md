# workflow/decisions: the project's intents at a glance, or a scope's in full

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli decisions with no target lists every intent by the file where it is marked: its place
(path:line), [slug] and state, then its words cut to one line (decisions <file> prints them whole).
An intent marked in several files is listed under its PAL file: source-wide, marked in N files.

```text
$ pal-cli decisions
decisions: the whole workspace

Intents
  2 intents in 1 file: 0 proposed, 0 with no proof case, 0 with a doubt beside them
  (in each file: first the intents whose marked code refuses something, with "refuses" on their row;
    then the rest; each group by line)
  backend/app/api/routes/users.py  2 intents
    backend/app/api/routes/users.py:7   [superuser_create]  refuses, tested
      "Only superusers may create a user directly."
    backend/app/api/routes/users.py:14  [open_signup]  tested
      "Anyone may sign up without being signed in."

Next step
  See (one intent in full): pal-cli decisions '!superuser_create'
  See (a file's intents in full): pal-cli decisions backend/app/api/routes/users.py
  List (every intent in full): pal-cli decisions . --all
```

READ A LINE AS
  file:line   where its first marker governs the code; "marked in N more places" when it is
              marked in more of that file; the state goes under the slug when the row is too long
  tested      every case has a proof test (a test tagged pal-proof); "1 of 2 cases tested" when
              some do; "no proof case" when it has no case. Tested is not passed: pal-cli verify
              --run says whether it passed.
  proposed    written or captured, not agreed by the human yet
  doubt       a pal-note: [doubt] sits on its code; decisions <file> shows it
  code changed  its code, or a helper condition it relies on, changed since it was last checked:
              "agreed" is the wording, not the code; pal-cli review '!<slug>' shows what changed
Each state, and who moves an intent or an item on with which command: LIFECYCLE in
pal-cli docs workflow/review.
Inside a file, intents whose marked code refuses come first, then the rest, each by line.
An intent with no marker is listed under its PAL file, "(not marked)"; "served by 2 intents" counts
the intents whose ^^ line names it: they enforce it, so it needs no marker and no test
(pal-cli docs writing/intents).

--match '<words>' keeps the intents whose slug, text or cases hold every word: "who may create
accounts" is pal-cli decisions --match 'may create'. When none holds every word, the intents holding
the most (half or more) are listed, and the first line says so.

--category, --domain and --entity <name> keep the intents filed so, each repeatable (names of one
flag: any of them; different flags: all of them), with a target or --match too. A row then prints
the intent's own slots, and says why under it when only what it serves or its marked code files it:
    app/main.py:90  [auth_required]  tested
      through [account_access] {categories: sign_in}
An unknown name stops with the nearest one; none filed so is one sentence (pal-cli docs
writing/glossary). --json adds categories, entities, domains and through to each filed intent.

IN FULL: a target (a file, a folder, '!<slug>') or --details
  Each intent's exact wording, its PAL file, its proof cases, where it is marked, its doubts.
  agreed     the human approved this exact wording; changing it is theirs
             (pal-cli docs workflow/feature)
  proposed   it still describes the code; bring it to the human before relying on a change to it
  Proof      a case a proof test asserts, not a passing test
  Serves     the chain above it, nearest first; '!<slug>' --details lists the intents that serve it
With no target, --details shows the first ten in full and --all every one.

decisions or context?
  pal-cli context <target>     one spot: its intents with marker and test places, the flow, uses
  pal-cli decisions <scope>    a scope: what is decided and whether it is agreed
--details on a file target adds potential impact: the intents whose code calls into it, then the
uses no intent covers; --json adds call paths. For callers: pal-cli refs <path>::<name> --up
(pal-cli docs refs).

RIGHT  jump from a line to its file:line and read the code there; decisions <file> for the wording
WRONG  read "tested" as a passing test, or the order in a file as a weight
