# workflow/status: what is waiting in a scope

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli status <target> lists the work a scope still needs, what changed since the human agreed,
and who the open items are for. Run it before you edit and after.

BLOCK BY BLOCK (a block with nothing to say is left out)
  Summary                    the work in plain words and whose it is (2 invalid proof tags in
                             tests/x.py (E603) for you; 1 item for the human to agree; 3 notes
                             for the human); "Map and code agree" when nothing waits, with the
                             backlog items counted (not required)
  Elsewhere in the workspace: 1 map problem (E102), not part of this scope.
    See (them): pal-cli status   a scoped status: map problems outside its scope, counted; the
                                 whole workspace's status lists them
  Changed since the last     new routines beside intents, changed or moved values, changed
    agreement                conditions (an intent's or its helper's), removed proof tags
  Worklist                   one entry per finding, with the action to take (table below); a
                             file's diagnostics in the one form status, verify and audit share;
                             headed To fix when each is an error in a marker or proof tag
  For the human              the notes in the scope, each kind first: doubts (questions), and
                             notes marked {categories: security} or {categories: vulnerability},
                             each with the command that lists them
  Mapping backlog            code PAL does not map yet, intents with no proof case, unmarked
    (adoption work)          declarations: for an adoption session, not for a fix or a feature
  Next step                  For you: the repair each finding names, then the check; For the
                             human: their items by intent and the command that shows them, and the
                             notes to name in your report ("nothing" when one has nothing open)

```text
$ pal-cli status app/pricing.py
status: app/pricing.py

Summary
  2 implementation steps for you; 1 item for the human to agree

Worklist
  Implementation required
    Intent [bulk_line]
      Location - pal/app/pricing.pal:7
      No previous code assessment
      - intent_unplaced - Place pal-intent: bulk_line ten or more units on one line get 5% off that
        line above the code that enforces it.
        Location: pal/app/pricing.pal:7
      - proof_missing - Write a test in app/**/test_*.py tagged pal-proof: bulk_line/ten ten units
        at 100 cents cost 950 cents, asserting it.
        Location: pal/app/pricing.pal:8

Next step
  For you: 2 implementation steps the map needs (intent_unplaced, proof_missing), listed above
           Then: pal-cli verify app/pricing.py --run
  For the human: 1 item on intent [bulk_line] (new intent)
                 See: pal-cli review app/pricing.py
```
"For the human" is not always a question: an intent their request states is recorded, not asked
(pal-cli docs workflow/start). "For you" items close on your verify at the end, so keep working.

WORK ITEM            WHAT TO DO
  E402 unknown slug    a marker PAL does not know yet: pal-cli capture <file> writes its PAL
  intent_unplaced      place pal-intent: <slug> <text> above the check that enforces it
  marker_stale         marker and PAL differ: PAL right, fix the marker; the code right, capture
  proof_missing        write the proof test the action names
  stage_pending        add, move or reorder the call the action names
  unresolved           create the name where its stage kind says, or respell it in PAL
  decl_missing         implement the declaration, or rename its PAL line if you renamed the code
  signature_mismatch   update the routine line in PAL to the code's parameters, or the code to PAL's
  members_mismatch     add the missing field, enum member or base
  value_mismatch       use PAL's literal
  surface_exceeded     make the symbol private, or add it (or ...) to PAL
  other E-codes        pal-cli docs workflow/errors

TARGET  a file or folder, file:line, a symbol, a PAL file, or '!slug': the smallest that names the
work; no target is the workspace, for orientation. status changed names, in its title, the files
that differ from the record, or says nothing differs. status reads saved files, pal.toml and the
record (the .pal-record files under pal/), not Git. Its one write: status also records the code
baselines it has not seen before (the code of marked routines, as existing behavior), so run it
before you edit. To only read what a change reaches: survey --view impact changed.

RIGHT  pal-cli status app/pricing.py after each edit, then fix what the Worklist lists
WRONG  read the worklist as a fence: callers and helpers outside it may need changes too
