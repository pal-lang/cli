# workflow/audit: compare a PR with its base commit

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli audit --base <ref> [target] compares saved PAL and code with a Git
commit, read-only. Use it for PR review and CI; daily work uses status.

```text
$ pal-cli audit --base HEAD~1 app/export.py
audit: app/export.py against HEAD~1 (c53a0a6)

Summary
  Changed since HEAD~1 (c53a0a6), uncommitted and untracked files included: 4 files
    code PAL maps:    app/export.py
    tests:            app/tests/test_export.py
    PAL files (.pal): pal/backend/export.pal
    PAL record files (the agreement record): pal/backend/.pal-record
  To implement: 0 - For the human to review: 3 - Errors: 0
  PAL maps 2 of 3 code files: its checks speak only for those, the rest is yours to read.
    See (an overview of every code file, by part): pal-cli survey
  1 test file scanned

For the human to review
  A marked line changed
    app/export.py:14-23   governed span of [csv_shape]
    Confirm [csv_shape] still holds by running its proof test:
      app/tests/test_export.py:11  test_csv_columns_and_supplied_order
    For you (before the human looks): pal-cli verify '!csv_shape' --run
  A marked line changed
    app/export.py:20-21   enforcement point of [csv_formula]
    Confirm [csv_formula] still holds by running its proof test:
      app/tests/test_export.py:17  test_csv_prefixes_formula_titles
    For you (before the human looks): pal-cli verify '!csv_formula' --run
...

PAL changes
  pal/backend/export.pal:5   render_todos_csv - intent [csv_formula]
    What changed: [csv_formula]: the words changed; a case's words changed: [operators]
    The changed PAL lines (+ now, - before):
...
      + 5      !! [csv_formula] a title starting with =, +, - or @ gets a leading apostrophe
      + 6         ?? [operators] a title starting with =, +, - or @ gets an apostrophe

Next step
  For the human: 3 items to review (listed above, under For the human to review)
                 See (what still waits for the human's agreement in PAL's record):
                   pal-cli review app/export.py
  More (commands and flags): pal-cli docs workflow/cli
```

HEADINGS (audit prints the words; JSON's kind field holds the code beside each)
  A marked line changed                               span_changed
  A value an intent's code reads changed              dependency_impact
  An anchor lost its stage                            anchor_orphaned
  A flow stage is not in the code yet                 stage_pending
  A stage names nothing in the code                   unresolved
  A PAL declaration has no code                       decl_missing
  A PAL file has no code file                         module_missing
  A routine's parameters differ from PAL              signature_mismatch
  A member PAL names is missing                       members_mismatch
  A value differs from PAL                            value_mismatch
  Code outside what PAL declares                      surface_exceeded
  An intent has no marker in the code                 intent_unplaced
  A marker's words differ from PAL                    marker_stale
  A case has no proof test                            proof_missing
  An intent's words or a declaration changed in PAL   changed

Audit reads the base from Git without checking it out. It neither reads nor writes the PAL record,
and closes nothing; it exits 0 whatever it finds (verify is the check that fails). Daily commands
never read Git. It reads the scans .pal/cache holds and scans only the files no stored scan has,
writing nothing; with no cache (a CI checkout) it scans both. --details adds each item in full.
--by-intent groups indirect effects by intent. --files groups the items, and the errors, by file.
A flag that adds nothing here says so. E005: the ref names no commit. W001: no Git here.

IN CI
  pal-cli verify --run, then pal-cli audit --base origin/main --json; post the review and PAL
  change items on the PR. A PAL change needs the human who owns the decision, not a code reviewer.

RIGHT  pal-cli audit --base origin/main in a PR check
WRONG  run audit during the cycle instead of status
