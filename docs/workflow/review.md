# workflow/review: who closes each open item

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

After the cycle, pal-cli verify <scope> --run (without --run where no test runner is set) closes
your own items and says what is left; pal-cli review <scope> lists every item and why. Only the
human's go to them.

Review groups every open item by who closes it:
  Needs human decision   new, changed or removed wording; referred items; code that changes a stated
                         value or a condition of an intent's code or of a function its code calls
                         (one item per intent), adds to the symbols it lists, drops an intent's
                         marker (or a new method lacks one its siblings hold), or a proof test that
                         lost assertions
  Closes on verify       governed code, any other change in a function it calls, changed tagged
                         tests, moved or renamed markers and proof tags, omission fills
  Blocked by implementation findings   waits for a finding status lists
An intent with both kinds of item appears in both groups, each with its own rows.

LIFECYCLE: each state, what it means, and who moves it on with which command
  proposed             an intent's words with no yes yet: new, captured, or reworded after
                       agreement. Show the human pal-cli approve <scope>; after their yes, --record
  agreed               the human said yes to these exact words. A case added later is "not agreed
                       yet" on its own; rewording the intent makes it proposed again
  stated               written in PAL, no pal-intent: marker in the code yet (E401): you place one
  code changed         agreed, and its code or a helper changed since: its open items say what
  open, for you        Closes on verify: pal-cli verify <scope> --run closes it once the map agrees
                       and its proof tests pass (with no runner set, once the map agrees)
  open, for the human  Needs human decision: after their answer you record it with approve <scope>
                       --record (wording) or review resolve --disposition preserved|fixed (code)
  referred             yours, sent to the human with --disposition needs-human-review: now theirs
  closed               recorded, no longer listed; pal-cli review reopen '!<slug>' if by mistake
"Verified" is no state: verify is the check that closes items (pal-cli docs workflow/verify).

```text
$ pal-cli verify app/pricing.py
...
Next step
  Closed 1 open item of yours: the map agrees with the code.
  Proof tests not run here: name them in your report.
  Open items in app/pricing.py: none
  Report to the human, including any behavior outside these tests.
```

WHAT VERIFY CLOSES
  While a proof test of the scope fails (another intent's too), nothing closes; verify names each
  such test (path:line and its name) and the items it holds. An edit that changes what an intent
  means (a stated value, a condition, a weakened test) is the human's. A changed stated value names
  what the code holds now ("5 (stated in [x]) is now 15 at app/a.py:9"), or the new values with
  their lines, or that it no longer appears: tell the human both values. A changed function recorded
  before PAL kept its conditions "cannot be compared": it is the human's if it holds a condition or
  a stated value, or a number where the intent states one; else it is yours. A condition added
  around an intent's refusal (it now refuses only when that holds) is the human's; a new check
  beside it is yours. In a function several intents are marked in, a check added or taken out away
  from an intent's own marked lines is yours for that intent (a new one under its own marker is a
  new intent), while the intents whose code calls the function are still asked; one changed in place
  is the human's. A condition is one the language plugin reports (an if, elif or while clause; a
  value a function returns with an operator), its values and calls too: a condition inside a query
  string is not read. After an upgrade that moves the record's version, the first status re-reads
  its facts once and says so in one line (no item opens): commit the record files it rewrote.

THE HUMAN'S ITEMS: RECORD OR ASK
  Theirs already: an intent their request states (task, plan, answer) or PAL they edited. Keep their
  words; once the code follows, pal-cli approve <scope> --record, and name it in your report. To
  ask: what you added beyond their words, conflicts, existing behavior you mapped. One message per
  scope, in business terms, with the wording from pal-cli approve <scope>. --record records the
  wording last shown, so after a change, show it again. A request to change an intent is not
  agreement to your wording. Asked once with no answer: list it as proposed in your report. An item
  you cannot settle: review resolve --select <id> --disposition needs-human-review --rationale "<the
  open choice>" (the id is its Select: line in pal-cli review . --details). Once the human answers:
  --select <id> --disposition preserved|fixed (preserved needs its proof tests' current pass), and
  name their answer in your report. By hand: pal-cli docs workflow/cli.

WHAT AN ITEM FOR THE HUMAN SHOWS
  The intent and what changed (wording unchanged; one case added / wording changed / new intent),
  where it is in PAL and the code it governs, each new case with its words and its proof test with
  the last run (path:line  Class::name (last run passed)), and why it is theirs. --details adds The
  intent as it stands: each part with whether the human agreed it.

RIGHT  build, capture, verify the scope once, then bring the human's items in one message
WRONG  bring routine code items, slugs or counts to the human
