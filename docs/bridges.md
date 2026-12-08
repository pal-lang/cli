# bridges: declare where an address built from a configured value leads, in pal-bridges.toml

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A bridge is the project's own declaration, in pal-bridges.toml beside pal.toml, that an address one
source writes leads to another side: a source of this setup, or a system outside it. PAL resolves
what is declared and guesses nothing: an address no bridge names stays "built at run time".

WHEN TO WRITE ONE
  A journey's STOPS or a flow's "not followed" row says "built at run time" for an address that
  starts with a configured value (f"{settings.ledger_url}/entries", {{ ledger_url }}/entries,
  settings.payments_url). Or one source requests another's entries by literal paths (a frontend's
  axios.get("/api/todos"): from = "/api/{rest...}", to = "/api/{rest...}"). Or you are asked which
  other systems the application talks to. Without the file every command prints what it did before.

HOW, FROM WHAT PAL PRINTS
  1. pal-cli survey --section bridges: UNDECLARED lists the sites built at run time, by the value
     each starts with as written, with a count and a place.
  2. Read each place (pal-cli context <path>:<line>) and the setting behind the value. Name the far
     side: a source of pal.toml by its alias, or a system outside it as a [[sides]] table. Where the
     code cannot say which system it is, ask the human (below).
  3. Write pal-bridges.toml: a [[bridges]] table per calling source and far side, a
     [[bridges.links]] table per address, the value in braces exactly as UNDECLARED prints it.
  4. pal-cli survey --section bridges again: each link, the sites it matches and what each reaches,
     PROBLEMS first. Then the walk: pal-cli survey --view journey <route path>

```text
$ pal-cli survey --section bridges
...
UNDECLARED  6 sites built at run time (none is declared), by the value each starts with as written
  desk: 6 sites
    2 sites start with settings.ledger_url: first at desk/main.py:18
    1 site starts with ledger_url: at desk/pages/board.html:5
    1 site starts with settings.mailer_url: at desk/main.py:42
    1 site starts with settings.payments_url: at desk/main.py:36
    1 site starts with settings.runner_url: at desk/main.py:30
```

THE FILE (schema 1, every key; an unknown key is a fault)
```toml
schema = 1

[[sides]]                      # a system outside this setup
name = "payments"              # lower snake_case, not a source's alias
about = "the payment provider" # optional: words for a human, printed as written
reach = "none"                 # "none": known, not resolved; "hub": through the hub

[[bridges]]
name = "desk_to_ledger"        # lower snake_case, unique
protocol = "http"              # any text: printed as written, never interpreted
from = "desk"                  # the source whose code or pages write the address
to = "ledger"                  # a source of pal.toml, or a side's name
about = "the desk reads and posts entries"   # optional

[[bridges.links]]
from = "{settings.ledger_url}/entries/{entry_id}"   # the address as the site writes it
to = "/v1/entries/{entry_id}"                       # as the far side spells it
within = ["desk/main.py"]                           # optional: files or folders of the source

[[bridges.links]]
from = "{settings.ledger_url}/entries"
to_name = "create_entry"                            # instead of to: the far entry's name

[[bridges.links]]
from = "{ledger_url}/entries"                       # a page's fetch: {{ ledger_url }}/entries
to = "/v1/entries"
within = ["desk/pages"]                             # a folder: every site in the files under it

[[bridges]]
name = "desk_to_payments"
protocol = "http"
from = "desk"
to = "payments"

[[bridges.links]]
from = "{settings.payments_url}"                    # the whole address is one value
```

```text
$ pal-cli survey --section bridges
...
      pal-bridges.toml:15  {settings.ledger_url}/entries/{entry_id}
                           to the address /v1/entries/{entry_id}
                           only for the sites in desk/main.py
                           matches 1 site:
                           desk/main.py:18  http GET f"{settings.ledger_url}/entries/{entry_id}"
                             reaches GET /v1/entries/{entry_id} at ledger/main.py:11
...
```

THE PATTERN
  from     a base first, optional: {text} before any /, the value the site starts with as written
           (spaces aside); alone ({settings.payments_url}) it is the whole address. Without a base,
           from is a literal path (/api/items/{id}) that reaches no entry of its own source
  then     segments between /: text matches the same text; {name} one whole segment, carried;
           {name...} the rest, last only. No query (?) or fragment (#)
  to       a path from /: the names from carried go where it names them, and the result is matched
           to the far source's entries as a literal path is; one entry resolves the link
  to_name  the far entry's name, of any kind (a route, a command, a job); nothing is carried
  within   optional: a list of files or folders of the calling source (["desk/main.py"],
           ["desk/pages"]); the link is then for the sites in them only
  A base holding quotes goes in a TOML literal string: from = '{build_address("x", 2)}'.

TO OR TO_NAME (one of them when the far side is a source, never both; optional for a side)
  to_name when the far source serves no HTTP (a command, a job: it has no addressed entries, so a
  name is the only way) or when its addresses may change: a name survives that. to when from carries
  a value into the far address. An entry's name: pal-cli survey --section entry-points <source>
  --json, each entry's name field.

THE FAR SIDE, IN THE WORDS EVERY VIEW PRINTS
  in this setup        a source of pal.toml: the site resolves to its entry, a journey walks on
  known, not resolved  a [[sides]] table with reach = "none": printed, never resolved
  through the hub, not resolved by this version: reach = "hub", printed the same way, no network
  The hub is meant to be a shared service where the teams of separate projects connect their
  setups, so that a link to another team's system can be resolved against what that team publishes.
  Today reach = "hub" only records that the side is reached that way: PAL prints the side and
  stops; nothing is sent anywhere.
  A resolved link is a bridge link, by bridge <name> (pal-bridges.toml:<line>), never counted as
  certain; a journey lists the links to sides under LEAVES THE SETUP.

KEEP IT TRUE
  After a change to entries, their names or the addresses the code writes, run
  pal-cli survey --section bridges and mend each PROBLEMS row: a link nothing matches is corrected
  or removed, never left; a site two links match is resolved by neither. FAULTS are the file's own,
  by line: a fault stops no command; its bridge is listed as written, its links not resolved.
  To try a file first: PAL_BRIDGES=<file> pal-cli survey --section bridges (every command reads it).

ASK THE HUMAN ONLY WHAT THE CODE CANNOT SAY
  Write bridges yourself: they are configuration, with no agreement step. When the code cannot say
  which system an address belongs to, ask in one message, in business words, never PAL or code terms
  unless asked: "The sign-in page sends people to another system here: is that the identity provider
  we use, and is its code part of this project?" A system they name as outside the project is a
  [[sides]] table with reach = "none".

LIMITS
  PAL reads files only: no network call, no value read from settings or the environment.
  A side outside this setup is never resolved; the hub is not part of this version.
  A source with no routes (a frontend, a command-line program) has its sites read once a bridge
  names it as from; then UNDECLARED lists them too.
  A site is a request through a library the language plugin lists as http (httpx, axios), a
  redirect, a page's form, link or fetch; a global function in code (fetch in a .js file) is none.
  UNDECLARED's "built another way" (joined with +, chosen by a condition, a value inside a segment):
  no bridge can name them; they stay built at run time.

RIGHT  read UNDECLARED, write each link with the value as printed, then run the lens again
RIGHT  a system the human names as outside the project: a [[sides]] table with reach = "none"
WRONG  guess a far side from a value's name, or leave a link that PROBLEMS says nothing matches
