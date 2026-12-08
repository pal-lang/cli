# workflow/verify: check a scope's intents against the code, run their proof tests, close yours

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli verify <scope> checks that the code and the markers agree with PAL and lists the proof
tests (the tests tagged to the scope's intents); --run runs them. Once the map agrees (and the tests
pass where they ran), it closes your open items and says what is left for the human.

THREE USES
  pal-cli verify <scope>               the map, and which proof tests apply. Closes your items
                                       with no proof test, and all of them where no runner is set.
  pal-cli verify <scope> --run         after the cycle: run those tests; a pass closes your items,
                                       a failure keeps them open.
  pal-cli verify <pal-file> --design   PAL written before code (pal-cli docs workflow/greenfield):
                                       names not created yet are warnings (W201); --run needs code.

```text
$ pal-cli verify src/pricing.js
verify: src/pricing.js

Summary
  Map: agrees with the code
  Proof: [coupon_floor] has a proof case (2 proof tests)
...
Proof test plan
  planned, last run failed: 1 test
    src/pricing.test.js:6  coupon needs fifty dollars
      coupon_floor/threshold
      --run executes (in .):
        node --test '--test-name-pattern=^coupon needs fifty dollars$' --test-reporter=junit src/pricing.test.js
...
$ pal-cli verify src/pricing.js --run
Running 2 proof tests...
verify: src/pricing.js --run

Summary
  Map: agrees with the code
  Proof: [coupon_floor] has a proof case (2 proof tests) - 1 passed - 1 not passed (below)
...
Proof test results
  failed: 1 test
    src/pricing.test.js:6  coupon needs fifty dollars
      coupon_floor/threshold
      Expected values to be strictly equal:
      3600 !== 4000

Next step
  This run covered the proof tests of src/pricing.js only: the change may break others too.
  Run (all of them): pal-cli verify . --run
...
  Then: pal-cli verify src/pricing.js --run
```

READ THE RESULT
  "Map: agrees with the code"   markers, flows and tags agree with PAL. Whether the code does what
                                an intent says is for you to read in the governed code.
  planned                       selected, not run
  missing, skipped, failed,     each needs its own next step; none is a pass. A result belongs to
    stale                         the saved files it ran on, so an edit makes it stale.
  a scoped pass                 covers the proof cases only: run the project's suite for the rest
  Not agreed yet: [slug]        an intent the human has not agreed; --require-agreed fails (CI)
  Agreement (--require-agreed)  with the flag only: whether every intent in scope is agreed
  Proof coverage                no proof case: a count, optional; a case no test is tagged to: a gap
  "Nothing of yours was closed"  what this run closed: a count in the Next step, or why nothing
  "PAL maps N of M code files"  its checks speak for those files only
  Elsewhere in the workspace: 1 map problem (E204), not part of this scope.
    See (them): pal-cli verify  a scoped verify counts the map problems outside its scope; its
                                verdict, exit code and what it closes speak for the scope only
  "... do not touch: pal-cli    map problems close nothing in their scope; your items are in other
    verify <files>"               files, and that verify of those files alone can close them

PROOFS ARE REPRESENTATIVE. A proof case ties an intent to a test that shows it; PAL is not a map of
every test. An intent with no proof case is a count, "(optional: proofs are representative)". Which
intents deserve one is the project's choice: access, money, data loss, what the human asked proven.

FLAGS  --code E204 shows one diagnostic code (the verdict and exit status still cover the scope).
--require-code fails when a source has no scanned code; --details, --files, --offset and --limit
page large scopes. Exit 0 passed, 1 failed, 2 not computed. Runner setup: pal-cli docs test-runner

RIGHT  run verify --run on the scope, fix the failure, run it again, then report
WRONG  read a targeted pass as an application-wide test result
