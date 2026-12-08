# writing/intents: slugs, text, attachment, directed intents, enforcement points, scope

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

!! [slug] text is an intent: one agreed decision about behaviour. Never reword, weaken, re-slug,
or delete one without the human. Every intent needs at least one pal-intent: marker where it is
enforced (pal-cli docs writing/markers), unless other intents serve it (SERVES below).

SYNTAX
  !! [email_normalized] lower-case and trimmed; plus-addressing is kept
  !! [same_error]                              the text may continue on deeper lines
     An existing email gets the same error as an invalid email.
     ?? [existing_email] a taken email fails with RegistrationError
                                               (pal-cli docs writing/proofs)
  !! wake_up [workspace_gone_4xx] text         a directed intent names its target
  !! [vat] {categories: tax} {entities: Invoice} VAT is charged after discounts.
  slug: lower snake_case, unique in the workspace (E105, E201)
  slots: optional, after the [slug] on the !! line, each key once; names the glossary declares
         (pal-cli docs writing/glossary). Not agreed wording: a changed slot opens no item.

ATTACHMENT: an intent stands above what it governs
  at the start of a block        the block's owner: module, class, or routine
  between stage lines            the next stage line: every stage on it
  anywhere else                  the next item at its indentation
  !! target [slug]               that input, stage (no arguments), or parameter (E116)

SCOPE: where its markers may go (E403 elsewhere)
  workspace map     pal/_map.pal                     any file of any source
  source root map   pal/<alias>/_map.pal             any file of that source
  package map       pal/<alias>/<dir>/_map.pal       files under that directory
  module PAL file   pal/<alias>/a/b.pal              its covered file
  Module-level intents of maps are inherited; pal-cli decisions lists every governing intent.

STATES  stated: written in PAL and to be marked in the code, but no marker yet (E401,
        intent_unplaced).
        marked: its marker is in the code (the JSON calls it placed).
        served by others, no marker needed: other intents name it on their ^^ line, so it
        needs no marker and no test of its own.
        context shows "marked, 1/1 cases tested": the cases with a proof test, of the cases it
        needs. Test outcomes (passed, failed, stale) come from verify, not from the state.

TEXT
  - a fact about behaviour: "a 403 is returned without retry", not "handle 403 properly"
  - one decision per intent; name the boundary; no implementation detail that is no decision
  - a changed text: update every marker in the same change (marker_stale until then)

SERVES: an intent may name the intents it serves (optional; never guessed by PAL)
  !! [blood_relative_witness] A user cannot bring a witness who is a blood relative.
     ^^ [witness_legitimacy, family_law_compliance]
     ?? [first_cousin] a first cousin is refused
  One ^^ line after the text, before the ?? cases; fmt splits a long list, one ^^ per slug.
  Each slug is an intent anywhere in the workspace (E209: no such intent, itself, or a cycle). In
  PAL only: no marker carries one. An intent that others serve is an ordinary intent: it needs no
  marker and no test of its own; rewording it opens one item for the human on each intent that
  serves it. Write a ^^ line only for an intent already in PAL. There is no second kind of intent:
  what ^^ names is itself written !! [slug] text.

fmt may wrap a long intent text over lines: find an intent by its slug, not its text.

RENAME  Change the slug in PAL, in every pal-intent: marker and in every pal-proof: tag
  (<slug>/<case>) in the same change; status lists any you missed. What follows depends on
  whether the human agreed the intent before.
  - Not agreed yet (decisions shows it proposed): there is nothing agreed to rename. The
    preview shows a new intent. Recording it retires the old slug's code items.
  - Agreed: review shows one "renamed to" item, and the preview says "renamed to, wording
    unchanged". Until the human agrees, '!<old slug>' still targets the renamed intent.
  - Renamed and reworded at once: it shows as one intent removed and one added.
  Ask the human to agree to the rename. Never edit the record (.pal-record) by hand.

RIGHT  !! [same_error] an existing email gets the same error as an invalid email
RIGHT  !! [generic_5xx] a 5xx response carries the trace_id and a generic message, never the
       exception text
WRONG  !! handle errors well                                          (no slug: E104)
WRONG  !! [errors] use try/except around the Supabase call and log stuff   (implementation detail)
