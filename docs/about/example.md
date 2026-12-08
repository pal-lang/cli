# about/example: one decision followed from code to agreement, with pal-cli's output

FOR  anyone: a developer, an agent or a model learning what PAL is

One decision in a sign-up function, from the comment that marks it to the point where a person
has agreed to it and a test is tied to it. The code is Python; the steps are the same in any
language. In the output blocks, a line of ... stands for lines left out.

THE DECISION
A sign-up form must not reveal whether an email address is already registered: "An existing
email gets the same error as an invalid email." Left in a chat, that sentence is lost. Here is
how PAL keeps it.

MARK THE CODE: step 1 of 4
The agent writes ordinary code. PAL asks for comments in it, called markers. Three kinds tie the
code to PAL:

```python
def register(email: str, password: str) -> session.Session:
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
    audit.record("user.registered", user.id)
    return session.create(user)
```

```python
# pal-proof: same_error/existing_email registering a taken email fails with
#   RegistrationError "registration failed"
def test_taken_email_gets_generic_error(): ...
```

  pal-intent:  above the line that enforces a decision. It carries the decision's short name
               (same_error, its slug) and its words.
  pal-anchor:  around a region of a function, so the region has a name (create_user). It is
               closed by /pal-anchor: with the same name.
  pal-proof:   above a test. It names the decision and the case of it that the test shows
               (same_error/existing_email). The test's body is left out above.
A fourth kind, pal-note:, only leaves advice for a later session and binds nothing.

CAPTURE: step 2 of 4
pal-cli capture reads the markers and the code's own names, and prints the PAL they lead to as a
preview. This is the preview:

```text
$ pal-cli capture app/register.py app/tests/test_register.py
...
PAL diff
  pal/app/register.pal
    @@ -0,0 +1,7 @@
    +routine register(email, password) -> session::Session
    +  !! [same_error] An existing email gets the same error as an invalid email.
    +     ?? [existing_email]
    +        registering a taken email fails with RegistrationError "registration failed"
    +  return email|normalize_email|&create_user(password)|&send_verification|...
```

The same command with --apply writes the file pal/app/register.pal. It never changes the code.
Read that file one line at a time:
  routine register(...)
    A named piece of behaviour: here, the Python function register.
  !! [same_error] ...
    An intent: the decision, in the words of the marker, with its slug in brackets.
  ?? [existing_email] ...
    A proof case: one example of the intent that a tagged test shows.
  return email|normalize_email|&create_user(password)|&send_verification|...
    A flow: these steps, called stages, run in this order. email is the input. It passes to
    normalize_email, then to the region marked create_user (which also takes password), then to
    the region marked send_verification. The ... at the end is an omission: the rest of the
    function (the audit line, creating the session) is left open on purpose.
A stage's spelling says where its code lives. &create_user is a marked region of this function,
normalize_email is defined in this file, and session::Session is inside another module.

AGREE: step 3 of 4
The intent is still only proposed. The agent runs pal-cli approve and shows the human the exact
wording. After their yes, the agent runs it again with --record.

```text
$ pal-cli approve app --wording
...
To agree
  1. Intent (new: not agreed yet)
     “An existing email gets the same error as an invalid email.”
     Case (new: not agreed yet) “registering a taken email fails with RegistrationError
       "registration failed"”
...
$ pal-cli approve app --record
...
Recorded
  Recorded the wording above as agreed.
  Recorded agreement for 1 intent(s): [same_error].
  Recorded 7 code places as they are now: a later edit there is reviewed.
```

The last line means pal-cli stored a fingerprint of each place in the code that this PAL rests
on, so it can tell later that one of them changed. The agreement and the fingerprints are a few
sorted lines in a file named .pal-record in the PAL folder, committed with the code.

VERIFY: step 4 of 4
pal-cli verify checks that the PAL file, the markers and the code agree. With --run and a test
runner set in pal.toml, it also runs the tests tied to the intents being checked.

```text
$ pal-cli verify app --run
...
Summary
  Map: agrees with the code
  Proof: [same_error] has a proof case (1 proof test) · 1 passed
```

AFTERWARDS
The decision now lives in three places that point at each other: the sentence in the PAL file,
the marker above the except clause, and the tagged test. What pal-cli does from here on:
  A later session asks what holds in register
    pal-cli context app/register.py::register prints the intent, its words, where it is enforced
    and which test is tied to it.
  Someone edits the except clause
    A review item opens. An edit that changes a value or a condition there, such as the
    message the clause raises, waits for the human. Any other edit closes when the agent's
    verify passes.
  Someone rewords the intent
    It is proposed again until the human agrees to the new words.
  Someone deletes the marker
    The intent has lost its enforcement point. That is reported as an item for the human.
  The decision is dropped
    The marker and the PAL line are removed, and the removed wording is shown to the human.

WHERE THE DECISION SITS IN THE PRODUCT
One more mark links intents together: ^^ [slug], written under an intent, names the larger
intent it serves. A project that has named its stories could write, for illustration:

```pal
  !! [same_error] An existing email gets the same error as an invalid email.
     ^^ [private_sign_up]
```

where [private_sign_up] is a feature ("signing up never reveals who has an account") that in
turn serves a story. pal-cli survey --view storyboard prints the stories, their features and
their decisions from these links.

WHAT THE EXAMPLE DOES NOT SHOW
PAL did not check that the except clause really returns the same error in both cases. It tied
the sentence to the code and to a test, and it will notice when any of them changes. Whether the
code is right is shown by the test, and judged by the agent and the human.

READ NEXT
  pal-cli docs about/vocabulary    every PAL word in one sentence
  pal-cli docs writing/markers     the markers in full
  pal-cli docs workflow/feature    the same cycle as an agent runs it
