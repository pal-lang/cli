# Project instructions

<!-- pal:begin -->
## PAL

PAL (Progressive Agreement Language) is a small map of the decisions this project's business logic
rests on, written for the human first. PAL keeps this project's agreed intents (who may do what,
the limits, what is refused) beside the code that enforces them, with the notes each session
leaves. It is your briefing and your memory, not your task.

Why it exists. An agent writes code cheaply, and what the human loses is the decisions: they sit in
chat history ("never retry on 4xx"), each session rebuilds them by searching and guessing, and a
change lands in two of the three places it was needed. PAL keeps each decision where the human can
read and agree it and where you can load it in one call, pointing at the code that enforces it and
the test that proves it. The human owns the decisions; you build, judge and propose.

How to treat it. PAL is a static mapper, not an authority:
- `pal-cli` reads the code without running it. It has no model inside and judges nothing. What it
  prints (lists, counts, links, each with a file and line) are anchor points: where to start
  reading, and what to read first. They can be incomplete or wrong.
- Before you state a PAL fact as true in a plan, a report, an intent or a story, open the code it
  points to. Say which facts you read in the code and which only PAL listed.
- An empty list, a "none" or a zero means PAL traced nothing there, not that nothing exists: a
  check made in middleware, a call made by name and data in a database are outside its view. Look.
- Read the code for the full picture, most of all when you bring PAL into an existing project:
  read the entries, the middleware around them and each candidate's code before you choose a slice,
  word an intent or name a story. Limits: `pal-cli docs workflow/boundaries`.

Keep this with you. If you have a memory that lasts between sessions (a memory file, project rules,
your own notes), save these there now, in your own words, so you hold them where this file is not
loaded:
- PAL is Progressive Agreement Language: the map of this project's agreed decisions, kept beside
  the code and written for the human first.
- PAL is a static mapper: anchor points, never the final word, and possibly wrong. Read the code
  before you rely on one; an empty list is a cue to look.
- A decision is the human's. Ask in business words; record agreement only after their yes.
- Code first, then markers, `pal-cli capture`, `pal-cli verify`.

What PAL gives you:
- `pal-cli context <file:line>`: the intents at a spot you will change, where each is enforced and
  tested, what runs before it, and the notes left there. `pal-cli status <target>`: what is waiting
  in a scope.
- `pal-cli decisions --match '<words>'`: an intent by its words. `pal-cli note <tag>`: notes by tag.
- `pal-cli sdp`: practice recipes for where a change goes (structure, conventions, FastAPI, Vue).
- `pal-cli refs <path>::<name> --up`: who calls it; `pal-cli calls <path>::<name>`: what it calls,
  in order.

What you give back, as comments in the code you build (code first, then `pal-cli capture <files>`):
- `pal-intent: <slug> <the intent in plain words>` above the check that enforces it. Alone it covers
  the next statement only: close a longer check with `/pal-intent: <slug>` after its last line.
- `pal-proof: <slug>/<case> <example>` above its test; `pal-note: [doubt] ...` for later sessions.
- After: `pal-cli verify <scope>` (`--run` with a test runner) closes your own items; the rest is
  the human's.
- Stories: read the whole project first; a story lives in `pal/_map.pal`
  (`pal-cli docs workflow/storyboard`).

Where the human comes in:
- An intent their request states, new or a change to an agreed one, is already theirs: keep their
  words, record it once the code follows (`pal-cli approve <scope> --record`) and name it in your
  report.
- Ask, in one message, about an intent nobody asked for (a number, an exception, a default you
  added) or a change they did not ask for. Record agreement only after the human has seen the exact
  wording from `pal-cli approve <scope>` and said yes (then the same command with `--record`). Talk
  business with them: the product, the intent, the choice; no slugs or output
  (`pal-cli docs workflow/reporting`).
- An address the code builds from a configured value ("built at run time" in PAL's output): declare
  where it leads in `pal-bridges.toml` yourself, as configuration (`pal-cli docs bridges`). Ask only
  what the code cannot say, in business words ("the sign-in page sends people to another system
  here: is that the identity provider we use, and is its code part of this project?"); a system
  they name as outside the project is a `[[sides]]` table with `reach = "none"`.
- When `pal-cli status` names hub tasks: `pal-cli docs workflow/hub-tasks`.
- With `pal-hub.toml`: lay out the stories before the first hub push (`pal-cli docs workflow/hub`).
- `pal-cli` records the commands run here in `.pal/log/` (local, never sent): `pal-cli docs logs`.

You are free: PAL is a map, not the territory. Read the code, think, build, test; PAL says where its
picture ends, and the code has the last word. Guide: `pal-cli docs workflow/start`; all:
`pal-cli docs topics`.
<!-- pal:end -->

## Project-specific working rules

Add links to this project's structure, verification commands and working conventions.
