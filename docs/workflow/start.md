# workflow/start: what PAL gives you, what you give back, and the cycle

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

PAL keeps this project's agreed intents beside the code that enforces them, with the notes each
session leaves. It is your briefing and your memory, not your task.

WHAT PAL GIVES YOU
  pal-cli context <file:line>          the intents at a spot you will change, what each serves,
                                       where it is enforced and tested, what runs before it, the
                                       notes
  pal-cli status <target>              what is waiting in a scope
  pal-cli decisions --match '<words>'  any intent by its words
  pal-cli note <tag>                   the notes by tag (pal-cli docs writing/note)
  pal-cli sdp                          practice recipes for where a change goes
  pal-cli refs <path>::<name> --up     who calls it
  pal-cli calls <path>::<name>         what it calls, in order
  pal-cli survey --view intents '!<slug>'  before rewording an intent: what serves it, and what
                                       a change to its words would reopen (pal-cli docs views)
  pal-cli survey --view flow <route path>  how one request travels from its entry, line by line
  pal-cli survey                       where things are: parts, entry families by path, lenses;
                                       --section entry-points <route path> lists one family
A target is a file, file:line, symbol or '!slug'; a scope is the files of the whole change.
A question about one business area or one story: pal-cli glossary (the areas), pal-cli decisions
--domain <name> (its intents), pal-cli survey --view storyboard (the stories; '!<story>' for one).

WHAT YOU GIVE BACK, as comments in the code you build:
  pal-intent: <slug> <the intent in plain words> above the check that enforces it; alone it covers
    ... /pal-intent: <slug>                      the next statement only: close it after a longer
                                                 check
  pal-proof: <slug>/<case> <the example>         above the test that proves it
  pal-note: [doubt] <what may be unintended>     for later sessions; [missing-test] for an intent no
                                                 test shows, a topic tag for a finding elsewhere
pal-cli capture <files and tests> records them: the record the human reads. An intent that serves
an intent already in PAL: ^^ [that_slug] under its !! line. How: pal-cli docs writing/intents

THE CYCLE
  Before   pal-cli status <target>, then pal-cli context <target> for each spot you change.
           Earlier items of yours close on your next verify. The human's: ask, carry on meanwhile.
  During   Write the code, its markers and tests; pal-cli capture <files>, then apply.
           pal-cli status <scope> lists what the change still needs. Changing an agreed intent:
           change its marker text and the code together, capture again.
  After    pal-cli verify <scope> --run (without --run where no test runner is set): once the map
           agrees with the code, and the proof tests pass where they ran, it closes your items and
           says what is left for the human. Tests that cannot run here: name them in your report.
           Run the project's own tests for what you touched too: verify runs only the tagged ones.

WHERE THE HUMAN COMES IN
An intent their request states (their task, plan or answer), new or a change to an agreed one, is
already theirs. Keep their words, record it once the code follows (pal-cli approve <scope>
--record), and name it in your report. Ask, in one message and in business terms, about an intent
nobody asked for (a number, an exception, a default you added) or a change they did not ask for;
not sure which: ask. Record agreement only after they saw the exact wording from
pal-cli approve <scope> and said yes: the same command with --record. The human edited PAL
themselves: make the code follow, then approve . --record.
How (reporting): pal-cli docs workflow/reporting

YOU ARE FREE
PAL is a map, not the territory: a static mapper, not an authority. It runs nothing, reads no
data and judges no meaning (pal-cli docs workflow/boundaries). What it prints are anchor points to
start from; they can be incomplete or wrong, so open the code one points to before you state it
as true. Read the code, think, build, test; where PAL says "not followed", search yourself. An
empty list, a "none" or a zero means PAL traced nothing there: your cue to look. An
address "built at run time" from a configured value: declare where it leads (pal-cli docs bridges).

ONE MORE GUIDE, FOR THESE TASKS
  New or changed intent   pal-cli docs workflow/feature
  Bug fix or refactor     pal-cli docs workflow/fix
  Existing code, no PAL   pal-cli docs workflow/adopt
  New project             pal-cli docs workflow/greenfield
Look up when needed: workflow/review, workflow/cli, setup/commit; every topic, by task:
pal-cli docs topics.

Done means the task works and is tested; a clean status is a check, not the goal.

RIGHT  read context, build, capture, verify the scope, report the behavior
WRONG  stop after each edit to check the item it just created, or ask the human to confirm their own
       intent
