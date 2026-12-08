# workflow/cli: command and flag reference

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

The daily commands in cycle order, with the flags the workflow uses, then the by-hand forms.
pal-cli <command> --help gives every flag.

BEFORE AND DURING THE CYCLE
  status [target...]                    work the change still needs, problems, open items
  context <target...> [--brief|--details]   the intents at one spot (pal-cli docs context)
  decisions [target...] [--match <words>|--details|--all]   every intent at a glance, or in full
  capture <paths...> [--apply --snapshot <token>]   PAL from your markers and code
AFTER THE CYCLE
  verify [target...] [--run] [--design] [--code <code>]   intents against the code; closes yours
  review [target...] [--details]        open items by who closes them
  approve <target...> [--wording]       the exact wording for the human
  approve <target...> --record          record it: the request states it, or after their yes
EXPLORE
  survey [path...] [--part]             the overview: parts and lenses; then a part, a file, a lens
  outline [path...] [--code|--details]  the PAL tree (rungs: --details), or the code's symbol tree
  refs <symbol>                         callers and dependencies (pal-cli docs refs)
  calls <symbol>                        written calls in source order (pal-cli docs calls)
  note [tag...]                         the notes sessions left, by tag (pal-cli docs writing/note)
  fmt [paths...] [--check]              PAL file layout
SETUP AND PR
  init [--yes] [--source <alias=path:language>] [--instruction-file <path>]
  docs [topic...]   sdp [topic]   plugin list|show|add|trust|remove   (pal-cli docs setup/plugins)
  audit --base <ref> [target...]        PR comparison against a Git commit
                                        (pal-cli docs workflow/audit)
  log [--flows]   log show <id>   log export   log off|on   the local logs (pal-cli docs logs)

REFERENCE: BY HAND, IN SCRIPTS, IN THE EDITOR (the cycle above does not need them)
  review resolve <target...> --select <id> --disposition <kind> [--rationale <text>]
    one item by hand: a code item's id is its Select: line in review --details, and the resolve
    commands review and approve print carry it whole (a wording item has none: approve agrees
    it); --all [--except <id>] for a group. Kinds:
    preserved (the code keeps the intent), fixed (your change restored it), needs-human-review
    (refer a wording or code item to the human; --rationale is your question). A function several
    intents call is recorded once, so its item closes under every intent that calls it; resolve then
    names each item it closed (only the selected ones: its one line, as before):
```text
$ pal-cli review resolve '!superuser_create' --select c-5547de7194d6 --disposition preserved
Closed 2 item(s):
  Only superusers may create a user directly. [superuser_create] - Dependency impact -
    app/users.py:12
Also closed, as the same record holds them:
  Anyone may sign up without being signed in. [open_signup] - Dependency impact - app/users.py:12
...
```
  approve preview [--select <key>] and approve record <review-name>: the named form the editor uses.
  review reopen '!slug': open a closed item again.

TARGETS  a path, file:line, a symbol, or quoted '!slug' ('!slug/case' for verify). Several targets
of one change go in one call. No target reads the workspace; write . to select it on purpose for a
write. changed alone previews open work.

SNAPSHOTS. capture --apply takes the --snapshot its preview printed; approve --record records the
wording last shown for its scope. If either changed since, preview again.
--json prints the structured report (pal/1) of any command. A workspace report of over 300 items is
compact ("encoding": "string-table": numbers in items index report.strings); give a path or '!slug'
for plain JSON. Exit 0 ok, 1 failed check, 2 could not compute or refused a write. status and
review always exit 0 (they list); verify is the check that fails. PAL_TIMING=1 in the environment
prints one line per phase to stderr (start, walk, read cache, parse, graph, rules, render): ms,
work.

RIGHT  pass the snapshot from the preview you inspected
WRONG  reuse a snapshot after the files changed
