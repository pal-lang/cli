# workflow/feature: add or change an intent with its code

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A feature adds, changes or removes an intent, a proof case or a flow. Build it code
first; PAL is captured from the markers. Record what the human asked for; ask about the rest.

CODE FIRST (the default)
  1. Before: pal-cli status <file>, pal-cli context <file:line>: the intents already at that spot.
     Who calls the code you change: pal-cli refs <path>::<name> --up; what it calls, in order:
     pal-cli calls <path>::<name>.
     Where new code goes: pal-cli sdp lists practice recipes (structure, conventions, a
     framework's).
  2. Write the code and one proof test (a test tagged pal-proof) per example. Its marker goes
     above its check. A check of more than one statement is closed with /pal-intent: <slug>
     (alone, a marker covers the next statement only). The two forms:
       pal-intent: <slug> <the intent in plain words> (the human's own sentence when they gave one)
       pal-proof: <slug>/<case> <one checkable example> (above the test that asserts it)
  3. pal-cli capture <code and test files>, then its --apply line: the PAL is written from them.
     Changing an agreed intent: edit its marker text with the code, capture again. Removing one:
     delete its markers, tags and !! block. Serving an intent in PAL: add ^^ [the nearest such slug]
     under its !! line. Name the story the new intent serves, when the project keeps a storyboard
     (pal-cli docs workflow/storyboard).
  4. pal-cli status <files> until no findings. Changed parameters (signature_mismatch):
     update the routine line in PAL to match the code and name the change in your report.
  5. pal-cli verify <files> --run (without --run where no test runner is set): it closes your
     own items once the map agrees and says what is left for the human (tests that cannot run
     here: name them in your report).
  6. Agreement, once, at the end:
     - the task states the intent: it is the human's already. Keep their sentence as its text,
       then pal-cli approve '!<slug>' --record, and name it in your report.
     - you added something (a number, an exception, a default for an open edge, a new intent): keep
       it out of their sentence. Give it its own intent or a pal-note: [doubt], show its exact
       wording (pal-cli approve <scope> --wording) in one message with your default; after their
       yes, the same with --record.
     - approve <scope> names a change under the intent waiting for the human: they answer it, then
       --record.

DESIGN FIRST (when the human wants to agree before any code, or the intent itself is unclear)
  Write the !! intent and its ?? cases in the PAL file by hand: under the routine the code goes in
  (in a file of top-level intents, beside them). Then run pal-cli fmt and verify <pal file>
  --design, and ask. Then build: status names the marker and the proof tests to write.

EXAMPLE. Task: "ten or more units of one line get 5% off". Code in app/pricing.py and its test:
```python
    # pal-intent: bulk_line ten or more units on one line get 5% off that line
    if quantity >= 10:
        total = total - total * 5 // 100

# pal-proof: bulk_line/ten ten units at 100 cents cost 950 cents
def test_ten_units_get_bulk_discount():
    assert line_total(100, 10) == 950
```
```text
$ pal-cli capture app/pricing.py app/tests/test_pricing.py
...
  PAL files: 1 proposed - 0 written - 0 skipped intents
...
    +routine line_total(price_cents, quantity)
    +  !! [bulk_line] ten or more units on one line get 5% off that line
    +     ?? [ten] ten units at 100 cents cost 950 cents

Next step
  Read the PAL diff above, then apply it.
  Run (apply it):
    pal-cli capture app/pricing.py app/tests/test_pricing.py --apply --snapshot f369da2d7a5844ae8395b337efc3eb1fa875927abd5f168e03281d923da3ae0a
$ pal-cli verify app/pricing.py --run
...
  Proof: [bulk_line] has a proof case (1 proof test) - 1 passed
...
$ pal-cli approve '!bulk_line' --record
...
  Recorded agreement for 1 intent(s): [bulk_line].
...
```
Report: "Lines of ten or more units now cost 5% less, as you asked; its test passes."
The task did not say whether exactly ten counts: you chose "ten or more", so you say so in the
report.
RIGHT  record the intent the task states; ask, once at the end, only about the edge you decided
       yourself
WRONG  ask the human to confirm their own request, or record a limit they never mentioned
