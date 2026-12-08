# writing/intent-rules: the 11 rules agents follow for agreed PAL and its intents

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

These rules apply whichever procedure or path you take, with no exceptions.
Agreed PAL is the authority: when a request conflicts with it, stop and ask the human.

 1  A line without ... is complete: exact names, parameters, stages, order and stage kinds.
    Add nothing public at that level.
 2  A line with ... is open only at that position; everything written around it binds.
 3  ... means implement completely: never pass, TODO, NotImplementedError, or a stub.
 4  Agreed PAL binds. Review every PAL change before agreeing, whoever wrote it.
    Never reword, weaken, re-slug, or delete an intent or its proof cases without the human.
    The code shows agreed PAL wrong: correct structure and report it; change intents,
    proof cases, a flow's stages and order, boundaries, or contracts only once the human
    agrees. Unsure which -> the human's (pal-cli docs workflow/start). Never commit PAL the human
    has not seen.
 5  Stage names are real names (or names you are about to create), spelled with the
    stage kind that says where the code lives. Put the code exactly there.
 6  Before coding, an unresolved stage is a promise (W201).
    After coding, pal-cli verify shows no unresolved reference and no pending stage.
 7  Names are shared: rename a symbol, parameter, stage, or anchor on both sides in one change.
    Moving a stage's code to another kind (extract, inline, move file) is a PAL change;
    within the source, with the flow unchanged, it is structure: change both, report it.
 8  Place every intent: pal-intent: <slug> <text> above the check that enforces it (a longer check:
    close it with /pal-intent: <slug>; a marker alone covers the next statement only),
    with PAL's text word for word. Move markers with their code. PAL's slots
    ({categories: a, b}, {entities: X, Y}) need one marker of the intent that writes them as PAL
    does; the others may leave them out. A category or entity is closed vocabulary: declare it in
    the glossary first.
 9  Prove every proven intent: one proof test per ?? case, asserting it;
    under :prove, also your own cases, tagged without text.
10  Get context before you edit: pal-cli context <file>; honour every governing intent.
11  Reconcile, never isolate: before changing an existing symbol, read every caller.
    Collision -> adapt it everywhere | create a new symbol | change PAL. Choose with the human.

RIGHT  pal-cli context frontend/src/api/client.ts lists [no_4xx_retry]: stop, ask before retrying
       403
WRONG  adding retryOn: [429, 500, 403] to the HTTP client without checking

RIGHT  return input|attachAuth(init)|send             (real functions)
WRONG  return input|prepare_everything|send           (a stage nobody will create)

RIGHT  renaming normalize_email in code and in register.pal in the same change
WRONG  renaming normalize_email in code only

RIGHT  extract the region send_verification into a routine of the same file, change
       &send_verification to send_verification in PAL in the same change, report it
WRONG  extracting the region send_verification and leaving &send_verification in PAL

RIGHT  # pal-intent: same_error An existing email gets the same error as an invalid email.
WRONG  # pal-intent: same_error                        (no text: E404)

RIGHT  check_compatibility has ten callers: adapt all ten, or add check_plugin_compatibility to PAL
WRONG  changing its parameters for one caller and leaving nine broken
