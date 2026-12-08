# writing/note: record and find advisory context in code

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A note is a comment the next session can find: what you learned that is not an intent yet.
Write one whenever your report would otherwise be the only place a finding lives.

WHEN (the tags PAL reads, then your own topics)
  [doubt]          behavior that may be unintended: shown with its intent to the human, counted by
                   status
  [missing-test]   an intent no test proves, and what a test would have to show
  [<topic>]        anything else worth finding again: a fallback, a finding outside your task

WRITE
  // pal-note: [sharing, browser-fallback] Some browsers lack the native share API.
  //   The fallback sends the user to the copy-link action.
  // pal-note: [sharing] {categories: security} {entities: Invoice} Verify the share boundary.

Use the language's own line comment on a standalone line (# for Python).
Write at least one comma-separated tag and nonempty text. Tags are ASCII letters
or digits with single hyphens or underscores between components, up to 48 characters.
PAL lowercases tags, treats underscores as hyphens, and collapses duplicates.
Continuation lines keep the indentation and use two or more spaces after the token.

The tag doubt is read beside intents: a [doubt] note in an intent's routine, next to its marker, or
in its PAL block, is shown with that intent in approve and decisions, and note --json names it as
the doubt's intent (pal-cli docs workflow/adopt).

ON A STORY, A FEATURE OR A DECISION ITSELF (no code holds it): a # pal-note: line in its PAL block
  !! [buy_what_i_need]
     A customer buys what they need and pays for it once.
     # pal-note: [open-question] Can a guest pay? The business has not said.
  Indented under the !! line, anywhere in its block, the note is on that intent; anywhere else in a
  PAL file it is on no intent. pal-cli survey --view storyboard and pal-cli note <tag> show it, and
  note names it: on the story [buy_what_i_need]. Never put a marker on a story for a note.

CATEGORIES (the slots, after the tags: pal-cli docs writing/glossary)
  none           ordinary context, the default; note --category note lists these
  security       a security-related observation or question: counted for the human
  vulnerability  an issue verified by the note author: counted for the human
  {categories: tax} files the note under a category of pal/_categories.pal, beside or without these;
  {entities: Invoice} names entities of pal/_entities.pal. A name neither declares is E406 or E407,
  a slot that does not parse E605; the note is still read. The older {category:security} reads as
  {categories: security} with W602: write the new form.

READ
  pal-cli note --category security --scope @frontend  find scoped security observations
  pal-cli note sharing browser-fallback      find notes matching either tag
  pal-cli note sharing --scope @frontend    restrict to a source, file or directory
  pal-cli note sharing --limit 10 --offset 10   page through matches
  pal-cli note --domain finance --entity Invoice  the notes that write a category of the domain and
                                             the entity (each flag repeatable: any of its names)
  --category takes note, security, vulnerability or a category of pal/_categories.pal; a note is
  listed by the slots it writes only, never by an intent near it.

Search matches any requested tag. Notes tagged exactly come first, then close tags such as
share and sharing. Close matching is limited to tags of five or more characters
and uses a common final-word ending or a single spelling edit. Each note appears
once with the tag that matched. Paging applies to the combined results and defaults to
20 per page (max 100). Search by category alone or combine it with tags.

A normal comment explains local mechanics. Use a note for reusable context.
When an observation describes a binding decision, propose an intent at its
enforcement point and take it through the usual review gate.
Notes create no governed span, proof tag, worklist item or project record entry.
Draft previews count notes in scope. Drafting leaves their text in source.

RIGHT  leave a tagged note about a fallback while learning where it is used
RIGHT  a question about a story, as a # pal-note: line in that story's block of pal/_map.pal
WRONG  rely on a note to enforce an intent or satisfy a proof case
WRONG  a note written above the !! line, not under it: it is on no intent
