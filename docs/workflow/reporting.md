# workflow/reporting: talking to the human

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Talk in business terms: what the product now does, the intents it keeps, the risks and
the human's choices. PAL and code are your working material: name a file, function,
slug or command only when the human asks, or a decision cannot be understood without it.

A question about one business area or one story ("what in access is still open?"): read it with
pal-cli glossary, pal-cli decisions --domain <name> and pal-cli survey --view storyboard.

A REPORT, IN ORDER
  1. What the application now does differently, for its users.
  2. Which agreed behavior you kept, or the exact decision you propose.
  3. Which tests ran, and what their assertions cover.
  4. What remains: gaps, risks, and any question that is the human's to answer.

SAY WHAT YOU READ. PAL's lists and counts are a static map and can be incomplete or wrong. State
as true only what you read in the code or saw a test show. What only PAL listed (a count, a
"none", a link): open the code first, or say it is unchecked ("the map shows no check on this
route; I have not read the code yet").

TURN OUTPUT INTO WORDS. This review output:

```text
Needs human decision
  Rule [bulk_line]
    Location - pal/app/pricing.pal:4
    - Rule wording - [bulk_line]
```

becomes a question about the product, not about the slug or the file.

FINAL REPORT
RIGHT  Coupons now work when typed with spaces around them (" SAVE10 "). The
       $50 minimum order for a coupon is unchanged. The coupon tests and a new
       test for spaced input pass. Nothing else is open.
WRONG  Status is clean, verify closed 1 item for [coupon_floor] and passed 2/2.

QUESTION FOR A DECISION
RIGHT  Lines of ten or more units now get 5% off. Should that always hold, as
       "a line of 10 or more units gets 5% off"? (The wording is approve's text.)
WRONG  review shows 1 item needing a human decision: Intent wording [bulk_line]. Approve it?

PROGRESS UPDATE
RIGHT  The bulk discount works and its test passes; next I check that a coupon
       still applies after the discount.
WRONG  Ran status, verify --run and review; 3 review items left in app/pricing.py.

When the human asks where the code is, or about PAL itself, answer with files, PAL terms and the
exact output. After their yes to a wording, pal-cli approve <scope> --record records the wording
last shown for that scope. Report checks you ran by hand as manual.
When the human says no to a proposed intent, withdraw it: delete its !! block from the PAL file,
its markers and its proof tags (an existing test stays, untagged); pal-cli status lists what is
left.
