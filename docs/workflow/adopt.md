# workflow/adopt: map the decisions an existing codebase already keeps

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Adoption records the decisions the code already enforces, one capability slice at a time.
It adds PAL comments only: no behavior, test or refactor changes (note what you find instead).
PAL is a static mapper: survey gives anchor points, not findings. Read the code behind each one.

1. Survey. pal-cli survey is the overview: parts, entry families, lenses, and ADOPTION (PAL files,
   refusals left, intents, the slices lens); then --part <name>, a file, --section slices or
   --section refusals (pal-cli docs survey). Parts show how files depend on each other, not
   business weight: intents sit where the code refuses, limits or changes state (REFUSALS). Entries
   unknown: name the framework it suggests. Continuing a session: survey --view health.
2. Choose a slice: a capability (sign-in, orders, payments), its files and the entry points they
   serve. pal-cli survey --section areas lists the areas; --section areas <name> opens one (its
   entries, deciders, hubs and files); pal-cli refs follows them. The suggested slices
   (pal-cli survey --section slices) are ordered for mapping from the bottom up, not business
   weight. No slice named ("map the app"): every capability, access and secrets first (sign-in,
   roles, shells, credentials, CSRF), then what the app exists for, then the rest, until WHEN TO
   STOP below says so. Before you fix on a slice, open its entries, the middleware around them and
   its deciders: a rank is a static signal, and a "none" (no guard, no test) is what PAL traced, not
   what runs (pal-cli docs workflow/boundaries).
3. Mark what the code already enforces: an intent whose violation is a bug, a decided order, a
   boundary, a public contract, a security choice. Put pal-intent: on the check that decides. When
   the check is more than one statement (a lookup, then the refusal), close it with
   /pal-intent: <slug> after it. Put pal-proof: on an existing test that proves a case, its text
   what the test asserts (pal-cli docs writing/markers). A shared check (a role gate, a rate
   limit) decides at each call: mark the calls whose arguments say who may do what, or how many,
   not only the helper.
4. pal-cli capture <slice files and tests>, then its --apply line. Read the PAL diff as a decision
   map; move a marker that captured no decision. Then verify <scope> --run (without --run where no
   runner is set) closes your items.
5. Existing behavior is the human's to agree: up to about 25 intents in one message, else one slice
   per message (approve <its files> --wording). After their yes: approve <its files> --record, which
   also records the slice's code as it is today (review: "Agreeing also records N code places").
6. The next slice (steps 2-4), without waiting for the yes. End a session after a whole slice; note
   the slices done and next in AGENTS.md, outside PAL's block. Report: the slices, their intents,
   what is not mapped and why (survey: the refusals left), the doubts. Name the story each mapped
   feature serves, when the project keeps a storyboard (pal-cli docs workflow/storyboard). When a
   slice or a session ends: pal-cli survey --view health (one screen, one next step).

```text
$ pal-cli capture app/pricing.py app/tests/test_pricing.py
...
PAL diff
  pal/app/pricing.pal
    @@ -0,0 +1,6 @@
    +routine order_total(lines, coupon)
    +  !! [coupon_floor] SAVE10 takes 10% off only orders of at least 5000 cents
    +     ?? [threshold] 4000 cents pays full price and 5000 cents gets 10% off
    +  return line_total|...
...
$ pal-cli approve app --record
...
  Recorded agreement for 1 intent(s): [coupon_floor].
  Recorded 5 code places as they are now: a later edit there is reviewed.
...
```

WHEN TO STOP. PAL earns its keep on decisions someone would be upset to see changed silently. Stop a
slice when its remaining code holds none; stop adopting when survey's refusals left carry no
business weight. Unmapped code is normal, survey counts it: an adoption is never "finished at 100%".

DOUBTS. Behavior that may be accidental, inferred or a judgment call: mark it or skip it, and write
pal-note: [doubt] <finding, why> beside it; approve and decisions show it with the intent, so the
human agrees knowingly. A check on a value nothing in the code writes is a doubt, not an intent. An
intent you think a test should prove, and none does: pal-note: [missing-test] <what no test shows>
(proofs are representative: most need none). An intent decided by stored data (roles, grants,
settings) names the check and the data ("... as the item's stored permission rows say"). The doubts
go in one message.

BRIDGES. A journey or flow that stops at an address "built at run time" from a configured value:
declare where it leads in pal-bridges.toml yourself; pal-cli survey --section bridges lists those
sites under UNDECLARED (pal-cli docs bridges). Ask the human only what the code cannot say, in
business words ("the sign-in page sends people to another system here: is that the identity provider
we use, and is its code part of this project?"). A system they name as outside the project is a
[[sides]] table with reach = "none".

Report: "Pricing is mapped: the SAVE10 5000-cent floor, proven by a test. Doubt: rounding."
RIGHT  pick a capability, say why, and mark the intents it already enforces
WRONG  fix a bug or add a test while adopting; leave a pal-note: instead
