# writing/decision-or-code: does this belong in PAL, or only in the code?

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Decision test: does the change add, remove, or alter a declaration, stage, intent, or
proof case? Yes -> procedure-feature. No -> procedure-fix.

A decision is judged by what breaks when it is lost, not by how small it looks:
would a change that silently violated it be a bug, a breach, or a broken contract? -> PAL.

NON-TRIVIAL: belongs in PAL                     TRIVIAL: stays in real code
  request and message lifecycle order             fields that follow from the domain
  authentication, authorisation, tenancy          helper names, local variables
  error shapes, timeouts, retries, idempotency    private functions, internal classes
  where transactions start and end; caching       framework setup, standard plumbing
  trace propagation, audit events, redaction      imports, boilerplate, unasked types
  integrations, public contracts, flow order      formatting, logging details
  what tests must prove (proof cases)             tests that prove no proof case

SYSTEM-WIDE policies go in the maps (workspace, source root, package);
MODULE decisions go in module PAL files.

A STAGE KIND CHANGE IS A DECISION
  extract &name into a routine, inline a routine, move it out of the file -> PAL change
  refactor inside a stage's code                                          -> code only

UNSURE
  is it critical?        treat it as a decision, record it, and say so: the human removes
                         a line at the gate far more cheaply than they find a buried one
  useful context       write a tagged code note (pal-cli docs writing/note)
  found during a fix     mark it and run pal-cli capture (pal-cli docs workflow/adopt)

RIGHT  "a 403 must never be retried"         -> PAL change: !! [no_4xx_retry] ...
RIGHT  "rename a local variable in send"     -> code only
WRONG  !! [use_loop] iterate over the lines with a for loop   (structure, not a decision)
WRONG  "retry 403 too" handled as code only                   (it alters an intent)
