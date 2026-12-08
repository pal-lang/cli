# writing/stage-shared: ::name, defined outside this file; ambiguity

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A shared stage is ::name: its code is in another file of the same source, which one is
the code's choice. Use it for code reused across files: helpers, services, other modules.

CHOOSE IT (design first: where will the code live?)
  in another file of this source, imported or not   ::name
  in this file, even if another file has one too     name
                                                     (pal-cli docs writing/stage-local)
  the file is the decision, or ::name is ambiguous   scope::name
                                                     (pal-cli docs writing/stage-scoped)

RESOLVES TO
  1 a name the covered file imports
  2 else a PAL declaration of another file, or a symbol of the source outside this file
  a name defined only in the covered file never resolves as ::name: write it bare
  two equally good matches: E205; write the scoped name (user_service::check_username)

IMPLEMENTED WHEN
  a call in the mapped function that is a ref to the resolved symbol, after the previous
  stage: verify_email(...) after an import, emails.verify_email(...), or an alias's call.
  A call to another function with the same name does not count.

STATES (pal-cli verify, pal-cli review)
  unresolved      nothing outside the file has the name: a promise (W201) before coding;
                  then create it in another file, or import it (the hint names name or &name)
  stage_pending   not called, or out of order; the item lists the symbol's signature and
                  its callers, so you see how others call it

SYNTAX
  ::name only: one name, no more :: or . segments
  touches the name; on an input, a stage, or a directed target; never an argument (E118)

PAL (covers users/register.py)
```pal
routine register(email, password) -> Session
  return email|::normalize_email|::verify_email|&create_user(password)|...
```
CODE
```python
from app.users.emails import normalize_email, verify_email
def register(email, password):
    email = normalize_email(email)
    verify_email(email)
    ...
```

RIGHT  return cart|validate_cart|::verify_email(user)|...    (verify_email: users/emails.py)
WRONG  return order|::checkout::pricing::total|...      (a path: checkout::pricing::total)
WRONG  return email|::normalize_email|...      (defined in this file: normalize_email)
WRONG  return user|::check_username|...        (two modules define it: E205, write the scope)
