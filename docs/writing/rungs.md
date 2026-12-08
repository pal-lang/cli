# writing/rungs: choosing how much shape PAL fixes, rung-1 to rung-6

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli computes a rung for each declaration; you never write one.
Binding is how much of the code's shape PAL fixes, not how important an intent is.

RUNG    OWN INTENTS  FLOW  ...   MEANS                              EXAMPLE
rung-1  yes          yes   no    an intent, every stage, its order  an HTTP client's request
rung-2  yes          yes   yes   an intent and the written stages   register: ...|&create_user|...
rung-3  no           yes   no    the order is the whole decision    bootstrap: create_app
rung-4  no           yes   yes   some stages and their order        submitCheckout
rung-5  yes          no    -     an intent; the structure is open   normalize_email
rung-6  no           no    -     it exists; everything is open      routine revoke(session_id)
Own intents: any intent inside the block, wherever it attaches; inherited ones do not count.

CHOOSE the least binding rung that still records every decision
  only "this exists"                     -> rung-6
  an intent matters, not its structure   -> rung-5
  the order of some stages is decided    -> rung-4, or rung-2 with an intent
  every stage and its order is decided   -> rung-3, or rung-1 with an intent
  core flows (checkout, authentication, billing): rung-1 or rung-2 when their order is decided

IN A SCAFFOLD (greenfield, or a new module)
  start low: declarations and intents; a flow only where an order is decided;
  ... for the rest. A complete flow for every helper is pseudo-code, not decisions.

WHEN DRAFTING (adopt, or code first)
  a function that holds a marker is drafted with its full flow: mark only where a
  decision lives; an intent for the whole file goes at the module head and drafts no flow.
  Loosen a drafted flow with ... in PAL afterwards; pal-cli capture never undoes that.

RIGHT  routine normalize_email(email) -> str          (rung-5: the intent is the decision)
         !! [email_normalized] lower-case and trimmed; plus-addressing is kept
WRONG  routine normalize_email(email) -> str          (rung-3: an incidental call graph)
         return email|trim_spaces|to_lower_case
