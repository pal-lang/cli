# writing/flows: input, order, stage lines, arguments; the five stage kinds at a glance

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A flow states which stages run, and in which order: input|stage|stage.
Each stage is a real name; its spelling (stage kind) says where its code lives.
PAL states order and presence only, never that a stage uses another's result.

  return email|normalize_email|&create_user(password)|&send_verification|...
         input local stage     anchored, with argument anchored            open stage

KIND      WRITTEN                       THE CODE IS                          IMPLEMENTED WHEN
anchored  &create_user                  a region of this routine,            the anchor is inside
                                        marked pal-anchor: create_user       the mapped function
local     normalize_email               defined in this file; a sibling      a call with that name
                                        method; a callable parameter
shared    ::verify_email                defined outside this file            a call that is a ref
scoped    user_service::check_username  in a named module, class, routine    a call that is a ref
member    user.save                     a field or method of a value         a call with that text
What each kind is in your language: pal-cli docs lang/<id>
Each kind in full: pal-cli docs writing/stage-anchored, pal-cli docs writing/stage-local,
pal-cli docs writing/stage-shared, pal-cli docs writing/stage-scoped,
pal-cli docs writing/stage-member

INPUT
  a value (email, order)             not checked
  a routine or anchor (&load|...)    checked like the first stage
  ... (...|dispatch(store))          the implementation chooses the starting value

RULES
  - a bare name is always a local stage; there is no neutral spelling
  - & and a leading :: touch the name; never on arguments, types, or defaults (E118)
  - . follows a value, :: follows a definition (E207)
  - never write the receiver: charge_card, not self.charge_card
  - arguments g(k): plain references, literals, labels, or ...; not checked; never a call (E103)
  - a pending stage is missing, out_of_order, or anchor_elsewhere (pal-cli review says which)
  - a call syntax cannot see (dispatch table, getattr, event): an anchored stage around it
  - branches and loops are not in flows: a decided failure path is an intent

STAGE LINES: the same flow over several lines
  return request
    | attach_trace_id
    !! [auth_before_tenant] authentication runs before the workspace check
    | authenticate | authorize_workspace        (the intent governs this stage line)
    | ...
  - every stage line starts with |, all at one indentation; no line ends with | (E112)
  - an open input may stand alone: `...` with stage lines below it starts the flow

RIGHT  return cart|validate_cart|::verify_email(user)|...|charge_card|record_payment
WRONG  return cart|self.validate_cart|verify_email(user)|...   (receiver; verify_email lives
       in another file, so it is ::verify_email)
WRONG  return email|normalize_email(clean(email))|...          (nested call: E103)
