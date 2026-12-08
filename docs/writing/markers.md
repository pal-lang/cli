# writing/markers: pal-intent, pal-anchor, and pal-proof in real code, and what each governs

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Markers are the only thing PAL asks you to write into real code: line comments, alone on their line.
Intent markers, and proof tags of written cases, carry PAL's text word for word.

FORMS (the comment token: # in Python, // in TypeScript and JavaScript; pal-cli docs lang/<id>)
  pal-intent: <slug>[:prove{m,n}] [@owner] [-> target] <text>   an enforcement point
    [{categories: a, b}] [{entities: X, Y}] before <text>       PAL's slots (writing/intents)
  /pal-intent: <slug>                                            closes it: it governs a region
  pal-anchor: <name>, then /pal-anchor: <name>                   the region of &name
  pal-proof: <slug>/<case> <text>                                the next test proves the case
                                                                 (put it above decorators)
  A long text continues on comment lines below the marker (two or more spaces after the token).
  Stage anchors in full: pal-cli docs writing/stage-anchored

SPAN: what a marker governs. Alone, the next statement only; a longer check needs a closing marker.
  A  an opening and a closing marker, one block   the lines between them (a lookup, then the if
                                                  that refuses)
  B  above the first import or statement          the whole file
  C  a marker alone, anywhere else                the next statement, clause, block or declaration
  A closing marker sits in the same block, at its opening's indentation, after the if that refuses.
  capture lists what each new intent's marker covers; context shows any marker's span.
  Stacked markers govern the same code; anchors may nest; an anchor name repeats for more parts.

OWNER: where the intent is declared, when the marker's position alone would put it elsewhere
  @module  @package  @source  @workspace  @<Declaration>        -> target: a directed intent
  An intent under a routine, marked inside it: no owner. Under a class, marked in a method: @Class.
  Declared at the file's top, marked in a routine: @module. status names the owner a marker lacks.
  One intent in two places, a marker at each: in one routine @<routine> on both (a method:
  @Class.method); two methods of a class @Class; two routines or top-level statements of a file
  @module; two files of one folder (two policy files' allow(...) lines) @package, else @source. A
  value inside an expression (a config array's entry) governs no code (E604): mark the statement
  holding it.

PAL
```pal
routine register(email, password) -> Session
  !! [same_error] An existing email gets the same error as an invalid email.
  return email|normalize_email|&create_user(password)|&send_verification|...
```
CODE
```python
def register(email: str, password: str) -> Session:
    email = normalize_email(email)
    # pal-anchor: create_user
    try:
        user = supabase_client.auth.sign_up({"email": email, "password": password})
    # pal-intent: same_error An existing email gets the same error as an invalid email.
    except AuthApiError:
        raise RegistrationError("registration failed")
    # /pal-anchor: create_user
    # pal-anchor: send_verification
    send_template(email, "verify", token=issue_token(user.id))
    return Session(user=user)
```

WHERE THE MARKER GOES: on the check that decides, so its span holds the refusal
RIGHT  # pal-intent: item_limit ... above if held >= LIMIT: raise ... (one statement: no closing)
RIGHT  # pal-intent: item_limit ...   above  held = count(...)  and the if that refuses, then
       # /pal-intent: item_limit      after the if, at the opening marker's indentation
WRONG  the marker above held = count(...) with no closing: it covers that line, the refusal is
       outside it
RIGHT  the marker directly above the except clause (after `} catch`: above the first statement
       inside it)
WRONG  user = sign_up(...)  # pal-intent: same_error ...          (a trailing comment is no marker)
WRONG  a new line between marker and code: the marker governs it, silently; add code above or after
