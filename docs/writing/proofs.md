# writing/proofs: proven intents, proof cases, and pal-proof tags

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

An intent with ?? cases or :prove requires proof: >= 1 proof test asserting each case.

PAL
```text
!! [same_error]                         exactly these cases (the human chose them)
   An existing email gets the same error as an invalid email.
   ?? [existing_email] a taken email fails with RegistrationError "registration failed"
   ?? [invalid_email] a malformed email fails with the same RegistrationError
```

  !! [total_floor:prove{2,4}] text        YOU choose 2 to 4 cases; name each in the tag

TEST (above the test unit, in test files of a source the intent governs)
```text
# pal-proof: same_error/existing_email a taken email fails with RegistrationError "registration failed"
def test_taken_email_gets_generic_error(...): ...      (written case: the tag copies its text)
```

  # pal-proof: total_floor/exact_zero_allowed      (your own case, no text; only under :prove)
  def test_discount_equal_to_total_gives_zero(...): ...

CURRENT OUTPUT
  stated -> placed: an enforcement point is found; this is not proof of behaviour.
  coverage: covered/required cases, counted separately from state.
  Coverage counts tagged cases; it does not claim that tests ran or passed.
  Intent states stay separate from test outcomes. Use pal-cli docs workflow/verify for targeted
  execution with a configured runner, or run the tests through the project.

PROOFS ARE REPRESENTATIVE
  A proof case ties an intent to a test that shows it. PAL is not a map of every test: most tests
  carry no pal-proof: tag, and the project's own suite still runs them all.
  An intent with no proof case is a count, not a defect: verify, status, capture and decisions
  print the count with "(optional: proofs are representative)", and its marker is still checked.
  Adding one is the project's choice. Good candidates: who may do what (access), money, data loss,
  and anything the human asked to see proven. To add one, propose a ?? case to the human (or use
  :prove) and tag a test that asserts it; leave the rest to the marker and the project's tests.

RULES
  - one test may carry several pal-proof: lines, one per case it asserts
  - a marker of a :prove intent may write the suffix or leave it out
  - one behaviour per case; observable outcome; failure cases first for security
  - the test MUST assert the case; never tag a test that does not
  - your own case names describe the behaviour (exact_zero_allowed, not test_2)
  - ?? cases are decisions the human agrees to: write them for examples the human
    gave, or propose them in PAL you are drafting for agreement; use :prove{m,n}
    when the human wants proof but leaves the cases to you
  - in agreed PAL, never add ?? cases without the human; your :prove cases live in tags only
  - never edit or delete written cases without the human
  - a case's text changed: make each proof test assert the new text, update its tags

RIGHT  # pal-proof: no_4xx_retry/no_retry_403 a 403 reaches the caller after exactly one send
       # pal-proof: no_4xx_retry/no_retry_422 a 422 reaches the caller after exactly one send
       it.each([403, 422])("returns %i without retry", ...)
WRONG  # pal-proof: no_4xx_retry        (missing /case)
WRONG  # pal-proof: same_error/existing_email   (written case without its text: E404)
WRONG  a tag on it(`allows ${role}`) in a loop: its title is built at run time, no runner selects
       it; tag a written-out title

ERRORS  E104 E106 E107 E108 E404 E501 E502 E503 E505   (pal-cli docs workflow/errors)
