# workflow/hub: keep the project's stories and decisions on a hub and hear back from it

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A hub is an outside service the team keeps this project's stories, features and decisions on.
pal-cli sends it a snapshot and reads its events back, through a hub plugin; nothing else does.

WHAT A HUB GETS
A snapshot: the stories, the features that serve them and the decisions beneath, each with its
slug, words, cases and state; which serves which; the glossary (domains, categories, entities);
counts of marked places and tests; notes (written in PAL files or beside code); and the bridges and
entries of pal-bridges.toml. Never code, file contents or symbol names; file paths and lines only
with places = true. pal-cli hub push --dry-run prints exactly what would go. Each answer to a hub
task carries its words and the name in git's user.name, never an e-mail address. Every request
carries a request id and a correlation id: random labels that name no person and no file.

SETTINGS
pal-hub.toml, committed beside pal.toml, names the plugin, the address and the project:

```toml
schema = 1
use = "http"
url = "https://hub.example.com/pal"
project = "todo-app"
places = false      # true: add each decision's marked files and lines
notes = "all"       # "alarm": only notes filed security or vulnerability
agreement = false   # true: the hub may hold agreement (no pal-cli reads it from there yet)
```
PAL_HUB_URL overrides the address on one machine (or url in .pal/hub.toml); PAL_HUB names another
settings file. A fault in these files stops only pal-cli hub, with each file and line; every other
command reads the project as before.

THE TOKEN. The hub shows it once, when it creates it. pal-cli reads PAL_HUB_TOKEN, else
token = "..." in .pal/hub.toml, a file Git ignores; it refuses that file when Git would commit it,
and a token in pal-hub.toml. The http plugin sends it only in the Authorization header, and no log
keeps it. Leaked: revoke it at the hub and take a new one (pal-cli has no command for this), put it
where the old one was, and start pal-cli hub connect again (a changed token stops it). What it
opens is the decision network the hub holds: the hub never receives code.

TRUST. pal-cli plugin trust hub <id> once on each machine shows the address and what is sent, and
records both. A different address needs the trust again; until then nothing is contacted.

BEFORE THE FIRST PUSH
People on a hub start from the stories; the dry run counts them (THIS SNAPSHOT: N stories, ...).
No story yet: lay them out first (pal-cli docs workflow/storyboard): read the whole project, name
the few stories in pal/_map.pal, hang the features under them, have the human agree them, then push.
A question about a story that is no rule yet goes with it as a note (pal-cli docs writing/note).
Afterwards tell the human, in business words, what the hub now holds and what still waits.

COMMANDS
  pal-cli hub status [--check]   the hub, its trust, the last sync and the outbox; contacts nothing
                                 unless --check asks the hub what it holds
  pal-cli hub push --dry-run     what would be sent and what changed since the last sync
  pal-cli hub push [--out FILE]  sends it now (CI uses this); --out writes it to a file instead
  pal-cli hub connect [--once]   keeps the hub in step while you work; --once syncs, reads what
                                 waits, sends the outbox and ends

A WORKING SESSION
When the project has pal-hub.toml, start pal-cli hub connect in its own terminal first; with one
shell only, run pal-cli hub connect --once after each change instead. Its lines:
  connected, from ...           the channel is open; events after the stored cursor arrive
  synced version N: ...         a save: sent 0.6 s after it, 2 s after a run of saves (10 s at most)
  in step with the hub          nothing to send
  the hub no longer holds ...   it lost the last sync (hub connect --once, hub push say it too)
  not synced: ...               the map has a blocking error; it syncs once that is fixed
  connection lost (...): retrying in N s   waits grow to a minute; the outbox keeps answers
  stopped                       Ctrl-C; a second Ctrl-C ends at once
Only one connect runs per checkout; a second says which process holds it.

FILES
.pal/hub/ is pal-cli's own (never the plugin's): the last sync, the cursor, the outbox, the events
already read and the locks. Losing it costs one whole sync. Commit pal-hub.toml; never .pal/hub.toml
or .pal/hub/. .pal/hub/log/ records, on this machine only, what came from the hub, what was sent,
refused or retried, with ids that join it to the command log (pal-cli docs logs).

RIGHT  pal-cli hub push --dry-run before the first push: read what leaves and how many stories
WRONG  editing files under .pal/hub/ by hand
WRONG  the first push with 0 stories: the hub's people get rules with nothing above them
WRONG  "pushed version 1; I did not run pal-cli hub connect": tool words, not the product
Tasks: pal-cli docs workflow/hub-tasks. More: pal-cli docs setup/plugins, pal-cli docs plugins/hub.
