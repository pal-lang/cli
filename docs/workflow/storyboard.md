# workflow/storyboard: name the product's stories, then hang its features on them

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A story is what someone who uses the product is after, in one sentence, written in pal/_map.pal.
Features serve a story (^^), decisions serve features. Stories are whole-project work: read first.

1. READ THE WHOLE PROJECT FIRST: run all five before writing or changing any story.
     pal-cli survey                          what the codebase is made of
     pal-cli survey --section entry-points   every way in: routes, commands, jobs
     pal-cli glossary                        the domains, categories and business entities
     pal-cli decisions                       what is already decided
     pal-cli survey --view storyboard        the stories so far, and the features in no story
   Do not start from the file you happen to be in: a story written from the middle is a feature.
   These five are anchor points from a static map: read the code of each entry family and its
   deciders before you name a story from them (pal-cli docs workflow/boundaries).
2. THE STORY TEST. A story passes all five questions:
   - Could someone in the business tell it before the product existed? "A customer company
     decides which of its people may sign in": yes. "Admins manage organizations": no.
   - Does it end in an outcome for someone (a person or a company gets something, or is refused)?
   - Is it what someone is after, not a mechanism or a rule (single-use links, a pause switch)?
   - Do several features serve it, or will they? One feature under it, or decisions only: it is
     probably a feature. Every decision beneath it also beneath another story: it is part of that.
   - Does it avoid the words of the build: page, screen, endpoint, API, table, management, CRUD,
     module, and the names of routes, tokens, functions and vendors?
   Under a story the view prints two of these facts when they hold: "no feature serves it" and
   "every decision beneath it is also beneath [other]".
3. STORIES THAT ALREADY EXIST: TEST EACH ONE BEFORE ANYTHING ELSE. One that fails is not
   reworded in place: better words leave a feature or a mechanism at the top. Either
   - name the real story above it (who acts, what they are after) and hang the old one under it
     with one ^^ line, its words and file unchanged: it becomes a feature of that story; or
   - a rule that cuts across stories: hang it under each story it belongs to (^^ [a, b]), as a
     feature of each, never at the top.
   What each asks of the human: pal-cli survey --view storyboard '!<story>' says "the human must
   agree again to N intents" (it and each intent serving it directly); a ^^ line
   under it asks about it alone, a new story about itself, a move to another file about it as a
   new intent. Keeping a wrong top to save the human a question is the wrong trade: propose the
   new top first, in business words ("loan limits are part of a member taking books home and
   bringing them back"), and write it after their yes. A feature whose words name routes, vendors
   or tokens keeps its words while you hang it: rewording it is a later, separate question for the
   human, costed the same way ('!<feature>').
4. NAME THE FEW STORIES. Each in one sentence: who acts and what they are after. It names no
   screen, route, class, table or feature of the product. An application with fifty features has
   a handful of stories, usually three to eight. Write each anywhere in pal/_map.pal, like any
   intent: !! [slug] {categories: ...} {entities: ...}, its sentence indented below; nowhere else
   makes an intent a story. Its slots are its own one or two concepts, what the story starts from;
   they need not repeat its features' slots: what serves it is filed through it.
5. HANG WHAT EXISTS BEFORE WRITING ANYTHING NEW. Under each feature in no story (the view lists
   them), add ^^ [<story>]. Write a new feature only when no intent says it: search first
   (pal-cli decisions --match '<words>') and add a parent to the intent you find, never a
   near-duplicate of it. Never put a marker on a story or a feature: it is enforced through what
   serves it. What you learned about one that is no rule: a # pal-note: line in its block
   (pal-cli docs writing/note).
6. EXAMPLE. Before: the top of the tree is a feature, written beside its code.
```text
$ pal-cli survey --view storyboard
...
        0 stories, 1 feature, 3 decisions; 1 feature in no story, 0 decisions stand alone.
...
FEATURES IN NO STORY  1 feature others serve that serves no story (written outside the workspace
                      map)
  pal/sso/organizations/_map.pal:1  [organization_management]
    "Admins create, edit and deactivate organizations and manage their members."
    open - 3 decisions: 3 proposed, 3 open for the human, 3 open for you, 3 need review
  It serves no story yet: add ^^ [<story>] under it when it belongs to one.
```
   After: the story, named from its two concepts (the customer company, who may sign in), in
   pal/_map.pal, and one ^^ line under the feature (the PAL: pal-cli docs writing/storyboard).
```text
$ pal-cli survey --view storyboard
...
        1 story, 1 feature, 3 decisions; 0 features in no story, 0 decisions stand alone.

DOMAINS  1 domain, each with the stories told in it (a story told in two is under each)
  [access] Who may sign in
    pal/_map.pal:1  [company_controls_its_people_access] {categories: sign_in} {entities:
                    Organization}
      "A customer company decides which of its people may sign in and what each of them may reach."
      open - 3 decisions: 3 proposed, 3 open for the human, 3 open for you, 3 need review
      3 of 3 decisions in this domain (by their categories or an intent they serve)
```
   A story that exists and fails the test: decisions only serve it, all beneath another story.
```text
$ pal-cli survey --view storyboard '!loan_limits_enforced'
...
        If its words are changed, the human must agree again to 4 intents: [loan_limits_enforced]
          itself and the 3 that serve it directly, whose agreed words rest on its words.

STORY
  pal/_map.pal:4  [loan_limits_enforced] {categories: lending}
    "Loan rules are enforced by check_out and renew: the limit of 10 copies and 2 renewals."
    agreed - 3 decisions (3 also in [member_borrows_books]): 1 tested, 2 agreed
    no feature serves it: 3 decisions serve it directly
    every decision beneath it is also beneath [member_borrows_books]
```
   Not reworded: one line under it, ^^ [member_borrows_books], makes it a feature of that story,
   and status asks the human once: "[loan_limits_enforced] (what it serves changed)".
7. THEN CHECK AND ASK. After naming stories and hanging features, run pal-cli survey --view
   storyboard (no feature left in no story) and pal-cli verify pal --design (the map still agrees;
   it names what is not agreed yet). A new story and each feature hung under one are the human's
   to agree: what an intent serves is part of its words. The decisions beneath stay agreed and
   read "needs review" until then; a ^^ line added to a decision reopens that decision. On a
   project with agreed decisions, say so first in one business sentence ("I will group the app's
   features under four stories for you to agree"), then show the wording (pal-cli approve .
   --wording) and record only after their yes.
   A new feature, checked before it is built: write the branch from the story down to proposed
   decisions, run the same two commands, then build the decisions (pal-cli docs workflow/feature).
   Existing code: map one capability at a time (pal-cli docs workflow/adopt), then hang each
   feature on its story. Keep a story's words stable and push detail down (3. says the cost).
   With a hub (pal-hub.toml): the stories reach it with the next sync. Lay them out before the
   first push: pal-cli hub push --dry-run counts them (pal-cli docs workflow/hub).

A feature in no story is a fact the view lists, not an error: status, verify and review do not
count it. Nor is a story under two domains: decisions beneath it are filed in both. Each story's
line says how settled it is: open, proposed, agreed, tested, or not broken down (nothing serves it).

RIGHT  run all five reading commands, test the stories that exist, hang a failing one under the
       real story with ^^, then name the rest in pal/_map.pal and hang the features under them
WRONG  start from the file you were asked about and write its feature as a story; or reword the
       stories that exist and leave a mechanism at the top to spare the human a question
