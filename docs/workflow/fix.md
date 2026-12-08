# workflow/fix: repair behavior without changing a decision

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A fix changes code, not intents: no intent, proof case or flow changes. When the repair needs one
(a message an intent quotes has a typo), it is a feature: pal-cli docs workflow/feature.

1. Before: pal-cli status <file> and pal-cli context <file:line>: the agreed intents at the spot,
   which the repair keeps. Where the repair goes in the project's structure: pal-cli sdp (recipes).
   Who calls the broken code: pal-cli refs <path>::<name> --up; what it calls, in order:
   pal-cli calls <path>::<name>.
2. During: repair the code and add a regression test; keep each marker with the code it marks.
   pal-cli status <file> after edits.
3. After: pal-cli verify <file> --run closes your items once the map agrees (where no test runner
   is set, leave out --run); report the behavior.

SHAPES OF A FIX
  Rename           no human needed: the PAL routine line, the code and every caller
                   (pal-cli refs <symbol> --up; status names a template handler left on
                   the old name, in a component a framework plugin reads, such as vue's).
  New public       a function existing intents govern is a feature: check they hold for it. A
    function       top-level one needs a PAL routine line or a private name (status:
                   surface_exceeded); one nested in a routine (an app factory's route) needs none.
  Parameters       added or dropped: update the routine line in PAL to match (status:
                   signature_mismatch) and name the change in your report.

EXAMPLE. Task: "SAVE10 is ignored when typed with spaces." The agreed PAL:

```pal
routine order_total(lines, coupon)
  !! [coupon_floor] SAVE10 takes 10% off only orders of at least 5000 cents
     ?? [threshold] 4000 cents pays full price and 5000 cents gets 10% off
  return line_total|...
```

The repair in app/pricing.py, with a new untagged test for spaced input:

```python
    # pal-intent: coupon_floor SAVE10 takes 10% off only orders of at least 5000 cents
    if coupon is not None and coupon.strip() == "SAVE10" and total >= 5000:
        total = total - total // 10
```

```text
$ pal-cli status app/pricing.py
...
  Open items in app/pricing.py: none for the human; 1 for you; no map problems
...
$ pal-cli verify app/pricing.py --run
...
  Closed 1 open item of yours: the map agrees with the code and the proof tests passed.
  Open items in app/pricing.py: none
  Report to the human, including any behavior outside these tests.
```

Report: "SAVE10 now works with surrounding spaces. The 5000-cent minimum is unchanged; the coupon
tests and the new spaced-input test pass." Something odd outside the fix: a pal-note: [doubt]
<what, why> there. No decision changed, so there is no question for the human.

RIGHT  keep the agreed 5000-cent floor and test the failing input
WRONG  edit the intent's text, or lower the floor, so the changed code fits
