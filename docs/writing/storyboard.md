# writing/storyboard: the shape of stories, features and decisions in PAL

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Three levels, read from the ^^ lines alone: no new syntax. Where an intent is written and what
serves it say its level; pal-cli survey --view storyboard shows them.
The method (read the whole project, then name the stories): pal-cli docs workflow/storyboard.

THE LEVELS
  story      what someone who uses the product is after: written in the workspace map
             (pal/_map.pal), serving nothing; features serve it
  feature    a part of a story: serves a story (^^ [story]) and is served by decisions; written
             in the narrowest map that covers the code of all its decisions
  decision   one rule the code enforces: written in the module PAL file of the code that
             enforces it, with its marker there; serves a feature
  A feature in no story: an intent others serve, written outside the workspace map, that serves
  nothing. A story nothing serves yet is "not broken down". An intent nothing serves and that
  serves nothing stands alone. pal-cli decisions --json gives storyLevel, inStory and stories.
  Under a story the view prints two facts when they hold: "no feature serves it: N decisions serve
  it directly" and "every decision beneath it is also beneath [other]". Neither is a fault; each
  is a reason to put that story through the story test (pal-cli docs workflow/storyboard).

WORDING
  A story or a feature states behaviour and outcome: who acts, what they get, what is refused,
  in the project's own business words as its code and public documents use them; never a module,
  function or library name. One rule per decision: split a feature that says "and" about two
  independent rules. A story's slug names what the person is after; a decision's names the rule.

SLOTS: a story's one or two concepts are its categories or entities ({categories: sign_in}
  {entities: Organization}). A decision is listed under its story's category through ^^ without
  repeating it; give a decision its own slot only when it belongs to another domain.

SEVERAL PARENTS: ^^ [a, b] when one rule serves two stories or two features.

ORDER: write the features of a story in the order the story happens; the view numbers them in
  written order (the workspace map first, then by path, then by line).

MARKERS: never put pal-intent: on a story or a feature to clear intent_unplaced. A story is
  enforced through the decisions beneath it; status says to break it down.

NOTES: what you learned about a story or a feature that is not a rule: a # pal-note: line in its
  block (pal-cli docs writing/note); never a marker.

CASES: a ?? case reads best as starting state, action, outcome (the Given/When/Then habit):
  ?? [deactivated] a deactivated organization's member signs in and is refused

WRONG: the top of the tree is a feature, written beside its code; the storyboard lists it as a
feature in no story.
```pal
# pal/sso/organizations/_map.pal
!! [organization_management]
   Admins create, edit and deactivate organizations and manage their members.
```
RIGHT: the story is named first, in the workspace map, from its two concepts (the customer
company and who may sign in); the existing feature is hung under it with one ^^ line. Nothing
else changes: its decisions follow it.
```pal
# pal/_map.pal
!! [company_controls_its_people_access] {categories: sign_in} {entities: Organization}
   A customer company decides which of its people may sign in and what each of them may reach.

# pal/sso/organizations/_map.pal
!! [organization_management]
   Admins create, edit and deactivate organizations and manage their members.
   ^^ [company_controls_its_people_access]
```
After: pal-cli survey --view storyboard prints one more story and one fewer feature in no story.
