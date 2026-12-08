# workflow/without-cli: follow PAL when pal-cli is not available

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Without pal-cli, or while a plugin waits for trust (E006), follow the same cycle by hand,
and say in your report that the checks were manual.

NORMALLY          WITHOUT pal-cli
  context         read the PAL file that covers the code (its mirrored path under pal/<alias>/) and
                  every _map.pal above it; search the code file for pal-intent:
  status          compare the edited PAL with the code: search for each stage name inside the
                  covering function, in order
  verify          check that every slug has a pal-intent: carrying its text, and every ?? case a
                  pal-proof: tag; run those tests
  review          read the diff of the governed code against each intent that governs it; list every
                  changed intent wording for the human
  capture         write the PAL by hand from the markers, copying each marker's text word for word

```text
$ grep -rn "pal-intent:\|pal-proof:" app/export.py app/tests/test_export.py
app/export.py:8:    # pal-intent: csv_shape CSV has id,title,completed columns and rows in supplied order ...
app/export.py:14:        # pal-intent: csv_formula titles whose first non-whitespace character is =, +, -, ...
app/tests/test_export.py:35:# pal-proof: csv_formula/operators spreadsheet-like titles receive a leading ...
```

Agreement is recorded by pal-cli only: treat every changed intent or proof case as a proposal. Show
the human each !! and ?? line's text word for word, as pal-cli approve <scope> would, so what they
agree is what gets recorded later.

RIGHT  read pal/backend/export.pal before changing app/export.py, and keep [csv_formula]
WRONG  skip PAL because the tool is missing, and report the change as verified by PAL
