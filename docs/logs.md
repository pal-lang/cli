# logs: what pal-cli records on this machine, and how to read and share it

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli records every command run in this project, and what passes between it and a hub, in local
files. Nothing is sent anywhere, and nothing in them asks anything of you.

WHAT IS RECORDED
  command log  .pal/log/<UTC day>/<request id>.jsonl, one file per pal-cli run: what was typed,
               what pal-cli printed (standard output and error as printed, colour removed), the
               exit code and how long it took. A run killed before it ended has no end record.
  hub log      .pal/hub/log/<UTC day>/<request id>.jsonl, one file per run that touched a hub:
               each event that came in, whole, and what pal-cli did with it; each answer queued;
               what became of each send (sent, refused with the hub's words, kept to retry); each
               sync; each exchange on the wire; the connection's life.
Never in either: a token, the value of an environment variable, an absolute path. A run of
pal-cli log keeps no output of its own.
Logging is on in every PAL project. Off: PAL_LOG=0 (for a shell or one run), or pal-cli log off
(this checkout; pal-cli log on undoes it). Kept 14 days, at most 50 MB (command log) and 20 MB
(hub log); PAL_LOG_DAYS and PAL_LOG_MB set others. A run's output is kept up to 200 KB a stream
(past that, the first 150 KB, the last 50 KB and the whole's SHA-256). Each folder ignores itself
in Git.

TWO IDS
request id (rid)       one per trigger: a pal-cli run, a delivered hub event, an answer's send, a
                       sync, one exchange on the wire. A log file is named by its run's request id.
correlation id (corr)  one per flow: the request id of the request that started it. A task from a
                       hub brings its own; every answer to it, every request made for it and every
                       run while it is in progress carry it, on both sides of the wire.
A run's correlation is bound by the first rule that applies, named in its record (corr_by): named
(hub task <task>), flag (--for <task>), env (PAL_CORRELATION_ID), active (the one task in
progress), own (none: the run starts its own flow). Two tasks in progress: add --for T-12.

READING
  pal-cli log                  on or off, what is kept, counts of records, the newest flows
  pal-cli log --flows          every flow, one line each; --since 2h, 3d or 2026-12-05 narrows
  pal-cli log show <id>        one flow, one line per run in time order (UTC): time, short id (the
                               last 6 characters of its request id), exit, how long, what was
                               typed, then facts from the hub log in hub connect's words (what
                               arrived, what was sent, what the hub recorded or refused, a sync, a
                               retry); a failed run says its failure once. A fact of the whole flow
                               is said once above the lines. <id> is a task's number (T-12), a
                               correlation or request id, its start or its short id. A run's id
                               prints that run whole, with what it printed
  pal-cli log show <id> --output   the flow with what each run printed
--json prints the records as written. These commands count and list; they never say what a
record means.

SHARING
  pal-cli log export [--out DIR] [--since WHEN] [--flow ID]... [--no-output] [--names] [--sqlite]
writes a folder, never inside .pal/: manifest.json (what it holds), timeline.txt (read it first:
the flows of hub tasks and every run's line as log show prints it), commands.jsonl.gz and
hub.jsonl.gz (the records, gzip; a line's whole record by its id), and logs.sqlite with --sqlite.
It prints what the folder holds and sends nothing. Outputs are whole, so it holds the lines of code
context printed; --no-output leaves every printed text out (the sizes stay).
Names: people's names found in named fields (a task's author, its thread, who agreed on the hub,
who answered from here) become person-1, person-2, ... wherever the same words appear, in any
case, as whole words; anything shaped like an e-mail address becomes <e-mail>. The numbering is
kept in .pal/log/names.json, never exported, so two exports agree. Not replaced: a name found in
no named field (a first name alone in a message), business text, slugs, file paths and code
lines. --names keeps names as they are.

RIGHT  pal-cli log export --no-output before sharing outside the team
RIGHT  pal-cli log show T-12 to follow one task from its delivery to its done
WRONG  committing .pal/log/ or .pal/hub/log/: local records, never part of the project
WRONG  reading the log to decide what to do next: it is a record, not guidance

More: pal-cli docs logs/records (every record and field), pal-cli docs workflow/hub-tasks (--for).
