# workflow/reading: how pal-cli output is laid out

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Every command prints the same text to a terminal, a pipe and an agent: the same words, order and
indentation. The meaning is in the text; a terminal also gets colour, and colour only repeats it.

WHAT EACH THING LOOKS LIKE
  title         the first line: `<command>: <scope>` and its flags (status: ., verify: src/cart.js);
                a view flag (--details, --files, --all) only adds, or says it adds nothing here
  heading       a line at column 0 after a blank line (Summary, Needs human decision, Next step);
                what belongs to it is indented under it. context and survey use an upper-case label
                at column 0 (INTENTS, SERVES, PARTS) with its first value beside it. context's
                labels: TARGET, NOTE, ENTITY, PAL, ADD, MARKED, PROVES, DECIDES, USED BY, INTENTS,
                FILED UNDER, COVERS, SERVES, MARKERS, FLOW, IN FLOW, CALLS, CALLERS, ENTRIES, TESTS,
                TEST ONLY, TYPED USES, RELIES ON, RUNS FIRST, REFUSES, CHECKS, UNMARKED, CODE,
                NOTES, INDIRECTLY AFFECTED INTENTS, WORK, PLACING, NEXT, YOURS; each is explained in
                pal-cli docs context
  intent        [slug] is an intent's name; its agreed words follow in curly double quotes
  case          introduced by the word case: New case [over_limit], Case [over_limit]; its words in
                the same quotes; beside a test, intent/case (cart_limit/over_limit)
  location      path:line or path:line-line, the path as Git has it: at src/cart.js:9
  test          path:line, two spaces, then the test's name as its runner knows it:
                src/cart.test.js:8  cart > refuses a 21st item
  finding       a plain sentence of what PAL observed: changed, missing, failed, not agreed yet
  whose         a heading or label says whose: Needs human decision, For you:, For the human:
  note          [tag], the person's words in curly single quotes, where, and its intent: in [x]
                (inside its marked lines) or beside [x] (a doubt written next to them)
  instruction   one of the labels Next:, Then:, Run:, Wait:, List:, See:, Open:, How:, More:, For
                you:, For the human:, then a command; a description in brackets may follow the
                label: See (its words): pal-cli decisions '!cart_limit'. Advice with nothing to
                run is a plain sentence with no label, before the instruction it explains
  code          code, PAL source, a diff and a runner's command: printed as they are, indented

THE RULES EVERY COMMAND KEEPS
  one spelling  a file is named by its repository path (app/cart.py:9), never @alias/... or a bare
                file name; a symbol by its file and name: pal-cli refs web/cart.js::addItem
  ranges        a range file:a-b is a target: context shows that whole range, other commands read
                its first line; file:line:col reads as file:line; a marker's range is the code it
                governs, the same in every command
  commands      every command PAL names is whole and copyable: it starts with pal-cli, has the real
                scope, slug or path, nothing in <...> (outside --help and these topics), and is the
                last thing on its line, with no punctuation after it. Two choices are two lines
  intent, case  called an intent (pal-intent: is the marker's spelling); a case is never counted
                as one: "1 for the human, on intent [cart_limit] (new case [over_limit])"
  proof state   no proof case (the intent has none), N of M cases tested (a case has no proof
                test), tested (every case has one; in a table M/M cases tested)
  diagnostics   one form in status, verify and audit: the code and what it means, then each place
                on an "at path:line" line with what is particular to it, a sentence every place
                shares once, and More: pal-cli docs workflow/errors
  nothing cut   intent words, case words, notes and code lines are printed whole. Two views cut an
                intent's words to one line on purpose: the decisions glance and context --brief.
                The cut is at a word, with an ellipsis (U+2026) before the closing quote. A slug is
                never cut
  every one     a list is printed whole, or ends with a command that prints it whole. note shows
                20 a page: its List line prints every one at once (--limit, up to 100); past 100,
                the Next (page) line gives the next page. No step points to --json
  nothing left  a fact with nothing in it is said, not skipped: Marked at: nowhere, Serves: none
  errors        error: and the reason, then the command that helps; a close target it names
                comes with Run: and the command as typed, that target in its place
  one number    each count says what it counts; two true numbers stand together, named
  copyable      every place a list names opens by copy-paste; the next step names the first of each
  agreement     at the level it applies, in one phrase: a case waiting under agreed words is
                "1 case not agreed yet" in a count and "(new: not agreed yet)" beside the case;
                "proposed" only when the intent's own words are not agreed. An intent others serve
                and nothing marks is "served by others, no marker needed"; "stated" is an intent
                that should be marked and is not (E401)
  next step     what each reader has to do: For you: the repair each finding names, then the check;
                For the human: their items by intent, and the command that shows them; nothing,
                when nothing is open for one of them

ORDER
  What it is about (the title), what PAL found (Summary, then the findings), whose it is, and what
  to do next (Next step, last). A section with nothing to say is left out.

WIDTH
  100 columns; only a whole command, the project's code or one unbreakable token runs past it. A
  longer line wraps at a space, continuing under its last column or two in; a table row wraps only
  its last cell, or is printed whole; a row of context's CALLS, CALLERS or ENTRIES too wide puts
  what follows its place (for ENTRIES, its path) on the next line, two in. A test too long for its
  line puts its name on the next, two in from its path:line, its cases and --run line two more, and
  so do the block's other tests; a name still too long stays whole. A flow, and context's PAL,
  breaks at a | or after a comma in a long stage. Commands, locations and code never split; a
  command too long beside its label goes below.

COLOUR (a terminal only; never with NO_COLOR or --no-color, always with FORCE_COLOR)
  bold headings and labels (TARGET ... PLACING), cyan an intent's [slug] (a case's name is not),
  italic an intent's words, underlined locations, yellow instructions and each command from pal-cli
  to its last argument, magenta the human's, blue yours, red failed, missing and E-codes, green a
  state where a state stands (passed, agreed, tested; not the word in a sentence), dim italic notes
  on every line they run over, dim asides. Nothing is said by colour alone.

JSON (--json) carries the same facts as fields; it does not change with the layout.

The topics are ASCII: in output they quote, - stands for the middle dot, straight quotes for curly
ones, and three dots for the ellipsis.

RIGHT  read an intent's words inside the quotes after its [slug], and act on the Next step last
WRONG  take a sentence inside the quotes for an instruction, or wait for colour to tell them apart
