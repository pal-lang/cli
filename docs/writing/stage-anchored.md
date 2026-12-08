# writing/stage-anchored: &name, a region of this routine; what to anchor; forms, dynamic calls

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

An anchored stage is a region of its routine's own body: &name in the flow, pal-anchor: name in
code. Anchor the regions you would name when saying what the routine does, so the flow reads as its
design.

WHAT TO ANCHOR: a region is a stage when all three hold
  1 one thing     a guard, a lookup and its check, a selection, a write; one name says it
  2 not a stage   no certain call to public code of the source is the whole region
  3 it matters    an intent is enforced in it; its place among the stages is a decision;
                  or it is a call pal-cli cannot see as a stage: dynamic (a dispatch table,
                  getattr, an event), or name-only (a name-only candidate in decisions)
LEAVE AS ...
  logging, formatting, building a response, reshaping data; every block merely being one
  a routine that is one region: its intents already say what it does
  calls inside an anchor are no stages: end the anchor before a stage the flow must show
  an anchor is a marker: its function is drafted with its full flow (pal-cli docs workflow/adopt)

NAME  what the region achieves, in the code's style: throttle, check_password, not block_2
FORMS (spans as for every marker: pal-cli docs writing/markers)
  single     pal-anchor: name                       the next statement, clause, or block
  explicit   pal-anchor: name ... /pal-anchor: name the lines between, in one block
  parts      the same pal-anchor: name again        one stage in parts, in source order
  a name belongs to one function: its markers there are parts of one anchor; the same name
  in another function, or in top-level code too, is E602. Anchors may nest

ANCHOR OR ROUTINE
  anchor    a few lines that only make sense in place; adopting code; a dynamic call
  routine   reused by another flow; its own intents or flow; more than three parts

CODE
```python
def login(store, email, password):
    # pal-anchor: throttle
    if store.attempts.recent(email) >= 5:
        raise TooManyAttempts()
    # pal-anchor: check_password
    user = store.users.find(email)
    # pal-intent: same_error an unknown email and a wrong password get the same error
    if user is None or not verify(password, user.hash):
        raise LoginFailed()
    # /pal-anchor: check_password
    store.log.info("login", email)
    return create_session(store, user)
```
PAL (pal-cli capture writes it)
```pal
routine login(store, email, password)
  !! [same_error] an unknown email and a wrong password get the same error
  return store|&throttle(email)|&check_password(password)|...|create_session
```

An anchor in another routine (E303): name the helper this routine calls for the step,
or give inline code its own anchor here and update the PAL stage; keep the other anchor.

RIGHT  pal-anchor: throttle around the rate limit that must run before the password check
WRONG  pal-anchor: make_session around create_session(store, user)   (a stage already)
WRONG  pal-anchor: block_2                         (names where it is, not what it achieves)
WRONG  an anchor around every block of the routine (the flow becomes a copy of the code)
