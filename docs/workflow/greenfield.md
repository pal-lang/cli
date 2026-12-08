# workflow/greenfield: a new project whose first intents are agreed before code

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

With little or no code, the human may want the first decisions agreed before any code: write them
as PAL, then build slice by slice. Asked only to build? Build code first:
pal-cli docs workflow/feature.

1. Create the source folder and register it: pal-cli init --source <alias>=<path>:<language>.
   Configure a test runner: pal-cli docs test-runner. Own instruction file:
   --instruction-file <path>.
2. Agree the smallest first scope with the human. Write its PAL: intents with proof cases where
   a test should prove the behavior, flows only where an order is decided. A PAL file mirrors its
   code file without the extension: pal/<alias>/a/b.pal covers <path>/a/b.py (or .ts, .js).
3. pal-cli verify <pal-dir> --design, then pal-cli status <pal-dir>: its worklist is the build
   plan. Show the human the wording from pal-cli approve <scope>; after their yes, --record.
4. Build each slice: the code where the PAL says, markers with the PAL's text, a proof test per
   case. pal-cli status during; verify --run after (a pass closes your items). Capture is for
   code written first: over scaffolded code it would add flows nobody decided.
   Asked to build before the human agreed? Build and verify with the PAL left proposed, and bring
   the wording and your open questions with the report.

The PAL is a proposal: where the code shows it wrong, correct it and say so.

EXAMPLE. A notes app; PAL in pal/notes/titles.pal:

```pal
routine clean_title(raw)
  !! [keep_title] a title is stored as typed, minus surrounding spaces
     ?? [spaces] leading and trailing spaces are removed, inner spaces kept
```

```text
$ pal-cli init --yes --source notes=notes:python
...
SOURCES
  @notes   python   notes      tests notes/tests/**/*.py
...
$ pal-cli status pal/notes
...
      - intent_unplaced - Place pal-intent: keep_title a title is stored as typed, minus surrounding
        spaces above the code that enforces it.
...
```

After agreement, notes/titles.py and its proof test in notes/tests/test_titles.py:

```python
def clean_title(raw: str) -> str:
    # pal-intent: keep_title a title is stored as typed, minus surrounding spaces
    return raw.strip()
```

```text
$ pal-cli verify pal/notes --run
...
  Proof: [keep_title] has a proof case (1 proof test) - 1 passed
...
  Closed 2 open items of yours: the map agrees with the code and the proof tests passed.
...
```

Report: "Titles are now saved as typed, minus outer spaces, as agreed; the spacing test passes.
Next scope: editing a note."

RIGHT  agree the first scope's wording, then build it slice by slice
WRONG  write PAL for every function before any code exists
