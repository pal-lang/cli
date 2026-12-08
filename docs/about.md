# about: what PAL is, why it exists and what it solves

FOR  anyone: a developer, an agent or a model learning what PAL is

PAL (Progressive Agreement Language) is a small notation and a command-line tool, pal-cli, for
teams that build software with an AI coding agent. It keeps the decisions the software rests on
next to the code that enforces them, in words a person has agreed to.

A decision here means one thing the software must keep true: who may do what, which limit
applies, what is refused, what runs before what. Written down in PAL, a decision is an intent.

THE NAME, word by word
  Progressive
    PAL is taken on a step at a time; nothing has to be written up front. A project can
    begin with one decision on one function. It adds a test that proves the decision, the order
    in which steps run, or the story the decision belongs to, only where that has really been
    decided. What is not decided is left open on purpose. An existing codebase is taken on the
    same way: one part, then the next.
  Agreement
    A decision counts once a person has agreed to its exact words. The coding agent writes the
    words, in a comment beside the code. Until a person has read them and said yes, the decision
    is only proposed. PAL keeps "proposed" and "agreed" apart and remembers which words were
    agreed, so a later change to those words, or to the code under them, comes back to a person.
  Language
    Decisions are written in a small fixed notation with three symbols: !! for an intent, | for
    steps that run in order, and ... for what is left open. Two more marks hang under an intent:
    ?? for an example of it that a test must show, and ^^ for the larger intent it serves. It
    is not a programming language. It holds no expressions, nothing in it runs, and it reads
    the same whether the code is Python, TypeScript, Go or PHP.

THE PROBLEM
An AI coding agent produces working code cheaply. What a team loses along the way is the
decisions.
  They are not written down.
    "Never retry on a 4xx response." "An existing email gets the same error as an invalid one."
    Such sentences are said once in a chat and then live in a transcript nobody reads again.
  Code hides them.
    In the source, the line that enforces a decision looks like the incidental lines around it.
  Every session starts cold.
    An agent asked to change code searches for files that look relevant, reads some of them,
    guesses which decisions apply and edits the places it found. A change can then land in two
    of the three places that needed it.
  Nothing guards them.
    A refactor removes the branch that enforced a decision. The tests still pass, because no
    test was ever tied to that decision.
  The person loses the thread.
    Someone who accepts hundreds of generated lines a day can no longer say what the system
    promises, only that it seems to work.
A prompt is a poor record: implicit, soon gone, impossible to check. Code is a poor map: all
detail. What is missing is a small, lasting, checkable record that states each decision, points
at the code that honours it, and names the test that shows it.

WHAT PAL IS
  A record
    The project's intents, in plain sentences, in files under pal/ that sit beside the code and
    travel with it in version control.
  A static mapper
    pal-cli reads the source code and ties each intent to the lines that enforce it, the code
    that calls those lines, and the tests tied to it. Static means it reads code and never runs
    it. The same files always give the same result.
  A way to keep a person in the loop
    The agent proposes, a person agrees to the exact wording, and a later edit to code under an
    agreed intent opens a review item that must be closed.

HOW IT WORKS (each step with pal-cli's output: pal-cli docs about/example)
  1 Mark     The agent writes ordinary code. Above the line that enforces a decision it writes a
             comment: pal-intent: <short name> <the decision in plain words>. A comment above a
             test, pal-proof:, says which case of the decision that test shows.
  2 Capture  pal-cli capture copies those words into a PAL file, with the names of the functions
             involved. It never changes the code.
  3 Agree    pal-cli approve prints the exact wording for a person to read; their yes is recorded.
  4 Verify   pal-cli verify checks that the PAL file, the comments and the code still agree, and
             runs the tests tied to the decisions in the files being checked.
Other commands read what these four build: what holds at a line, what is open, who calls what.

WHAT A PROJECT GAINS
  Decisions that outlive the chat
    The next session, the next agent and the next colleague read the same agreed sentences.
  A briefing in one call
    Before changing a line, the agent asks what holds there and gets the intents that govern it,
    where each is enforced and tested, and what calls it, each with a file and a line.
  Change that is noticed
    An edit to code under an agreed intent opens a review item. pal-cli sorts items by fixed
    rules, not by judgement. An edit that changes a value or a condition the intent's code
    states, removes its comment or weakens its test waits for the person. Any other edit closes
    when the agent's verify passes.
  A person who decides what matters
    The person reads and agrees sentences about behaviour, in business words. The lines of code
    stay the agent's work.
  A project its developer can still read
    PAL files are far shorter than the code and use its real names. A person reads what an area
    decided, goes from any name to the exact lines, and keeps their own picture of the project.
  A picture of the product
    An intent can serve a larger one, so decisions hang under features and features under
    stories. The record then also says what the product promises and how settled each part is.
  Plain text
    The record is text files and comments. Without pal-cli the decisions are still readable, and
    a search for pal-intent: finds every place that was marked.

WHAT PAL DOES NOT DO
  It does not judge the code.
    PAL traces what the source code shows and never runs it. The one thing it starts, when asked
    with --run, is the project's own test runner. Whether the code does what an intent says is
    for the agent and the person to judge, and for the tests to show.
  It is not a second model.
    pal-cli never calls a language model, never generates code and never edits code.
  Its picture has edges.
    A call made by name through a framework, a check made in configuration and data held in a
    database are outside what it can trace. It says where it stopped. An empty list means
    "nothing traced here", not "nothing exists".
  It knows only what was marked.
    A decision nobody marked is not in PAL. Choosing what to mark is the agent's and the
    person's work: pal-cli docs writing/decision-or-code
  It does not map databases.
    PAL maps application code, not schemas, queries or stored rows.
  It does not ask for a full specification before coding.
    PAL is written from either side. From the code: the agent builds, marks the decisions, and
    pal-cli captures them. Or before the code, as a scaffold: a new project or module is laid
    out as declarations and agreed intents, and the agent builds each piece to them. A scaffold
    states only what is decided, never every step: pal-cli docs workflow/greenfield
  It is not a test framework.
    It records what must be proven and which test is tied to it. The project's own test runner
    runs the tests.
What pal-cli prints are facts with a file and a line, to start reading from. They can be
incomplete, which is why the guides tell the agent to open the code before stating a fact.

BESIDE WHAT A PROJECT ALREADY HAS
  A comment       says why a line is there. Nobody agreed to it and nothing notices its removal.
  A test          shows that one case passes. It does not say which decision it stands for.
  A design note   states a decision once, away from the code, and is not checked against it.
PAL joins the three: an agreed sentence, tied to its lines and its test, and checked on each run.
It works with any coding agent that reads the project's instruction file and can run a command.

WHO DOES WHAT
  The human  The person who owns the decisions, usually the developer. They agree the wording of
             each intent and answer what only they know. They read that wording in the agent's
             message, in the terminal or in the editor.
  The agent  The AI coding agent. It writes the code, the comments and the tests, proposes
             intents in plain words, runs pal-cli, and closes the review items that are its own.
  pal-cli    Keeps the facts. It builds the map, lists what changed and what is open, and
             decides nothing.

THE PARTS
  pal-cli            the command-line tool, and the language server that editors talk to
  Plugins            teach pal-cli one language, framework or template engine each. Python,
                     TypeScript and JavaScript come with pal-cli, as do FastAPI, argparse, React,
                     Angular, Vue, Jinja and JSX. Go and PHP are optional. Anyone can write one:
                     pal-cli docs setup/plugins
  The PAL extension  shows the same facts in VS Code and editors built on it: what waits for
                     whom, and each intent with its code and its tests
  A hub              optional: sends the stories and intents to a service where people who do
                     not read code can read them and answer: pal-cli docs workflow/hub

TRY IT
  npm install -g @pal-lang/cli   needs Node.js 24; the command it installs is pal-cli
  pal-cli init --yes             in a project: writes pal.toml and a PAL section in AGENTS.md
                                 that tells the project's agent how to use PAL
  pal-cli docs                   the guide: every command and every topic
  pal-cli docs <topic>           prints one of these pages, such as pal-cli docs about/example

HOW THESE GUIDES ARE WRITTEN
Each guide says under its title who it speaks to, on a line that starts with FOR. Most speak to
the coding agent at work in a project that uses PAL: there "you" is the agent and "the human" is
the person who agrees the decisions. They are short and imperative because an agent reads them
in the middle of a task. The about pages speak to any reader.

READ NEXT
  pal-cli docs about/example      one decision followed from code to agreement
  pal-cli docs about/vocabulary   every PAL word in one sentence
  pal-cli docs workflow/start     what an agent does with PAL, day to day
  pal-cli docs setup              putting PAL into a project
