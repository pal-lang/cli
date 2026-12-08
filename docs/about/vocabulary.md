# about/vocabulary: every PAL word in one sentence

FOR  anyone: a developer, an agent or a model learning what PAL is

PAL keeps to one fixed set of words in its files, in what pal-cli prints, in these guides and in
the editor. This page is a reference: each word once, grouped by where it is met. Read
pal-cli docs about and pal-cli docs about/example first.

THE LANGUAGE: three symbols, and two marks that hang under an intent
  !!  intent      One sentence stating something the code must keep true: "An existing email
                  gets the same error as an invalid email."
  |   flow        Steps that run in a decided order, written a|b|c. Each step is a stage.
  ... omission    A slot left open on purpose: what is not decided is the code's to fill in.
  ??  proof case  Under an intent: one example of it that a test must show.
  ^^  serves      Under an intent: the larger intent this one serves.

INTENTS
  slug           An intent's short name in brackets, such as [same_error]. Comments in code,
                 tests and commands refer to an intent by its slug.
  proposed       Said of an intent whose words the human has not agreed to yet, or that was
                 reworded after they agreed.
  agreed         Said of an intent whose exact words the human has accepted.
  enforced at    Where an intent's enforcement point is: the lines of code that make it true,
                 marked with pal-intent:.
  proven intent  An intent that has proof cases, each tied to a test.
  proved         Said of a proof case whose test passed the last time it was run.
  directed       Said of an intent that names the one stage, input or parameter it is about:
                 !! wake_up [workspace_gone_4xx] ... is about the stage wake_up.
  story          The top level: what someone who uses the product is after. Serves nothing.
  feature        The middle level: a part of a story. It serves a story.
  decision       The lowest level: an intent enforced at one place in the code. It serves a
                 feature. In ordinary speech "a decision" also means any intent.
  storyboard     The stories, their features and their decisions, read from the ^^ lines.

THE FILES
  PAL file       A file ending in .pal under the project's pal/ folder. Its path mirrors the path
                 of the code file it describes.
  map file       A PAL file named _map.pal. It holds the intents of a whole folder, a whole
                 source or the whole project, and files below inherit them.
  declaration    A named thing in a PAL file: routine, class, data, enum, protocol or constant.
  routine        A named piece of behaviour: a function or a method in the code.
  stage          One step of a flow. Its spelling says where its code lives: &name is a marked
                 region of this routine, name is in this file, ::name is in another file,
                 scope::name is inside a module or class, value.member is a member of a value.
  rung           How much of a routine's shape PAL fixes. The lower the number, the more is
                 fixed: rung-6 says only that the routine exists, rung-1 gives an intent, every
                 stage and their order. pal-cli computes it; nobody writes it.
  record         The .pal-record files under pal/: sorted lines that say which wording was agreed
                 and which code was last checked. Committed with the code.
  glossary       Three optional files that name the project's business categories, its domains
                 and its entities, so decisions can be found by business area.
  pal.toml       The project's PAL settings: its sources, their languages, tests and plugins.
  source         One body of code named in pal.toml: a folder, its language, its PAL folder.

THE MARKERS: comments in the code; three tie code to PAL, and the fourth, pal-note:, is advice
  pal-intent:    Above the line or block that enforces an intent. Carries the slug and the words.
  pal-anchor:    Around a region of a routine, so a flow can name the region as a stage.
  pal-proof:     Above a test. Names the intent and the proof case that test shows.
  pal-note:      A finding left for a later session. It is advice and binds nothing.

WHAT PAL-CLI DOES: one command, one job
  capture        Derives PAL from the markers and the code's names. Previews, then writes.
  approve        Shows a person the wording to agree to; with --record, records their yes.
  verify         Checks that PAL, markers and code agree; with --run, runs the tied tests.
  status         Lists what is waiting in a scope.
  review         Lists every open item by who closes it: the agent, or the person.
  context        Says what holds at one spot in the code: its intents, where each is enforced
                 and tested, what runs before it, and the notes left there.
  decisions      Lists the project's intents, by words, by domain or by entity.
  survey         Walks a codebase from its parts down to one file, before or after adoption.
  refs, calls    Who uses a symbol; what a routine calls, in order.
  outline        Prints the PAL as a tree.

THE WORK
  the human      The person who owns the decisions and agrees their wording: usually the
                 developer.
  the agent      The AI coding agent that writes the code, its markers and its tests.
  scope          The files of one change, given to a command as paths.
  review item    Something that changed under an agreed intent and must be looked at. An edit
                 that changes a value or a condition the intent's code states, removes its
                 marker or weakens its test waits for the person; any other item closes when
                 the agent runs verify.
  map            As a verb: write down the decisions code already keeps as intents, and tie them
                 to that code. As a noun: what pal-cli builds from PAL files and code.
  adopt          Map an existing codebase, one part at a time.
  greenfield     A new project whose first intents are agreed before any code exists.
  scaffold       PAL written before its code: declarations and intents the agent then builds to.
  static mapper  What pal-cli is: it reads source code and never runs it, so it lists what the
                 code shows and says where its picture ends.
  anchor point   A fact pal-cli prints with a file and a line: a place to start reading, to be
                 checked against the code before it is stated as true. Not the pal-anchor: marker.
  entry point    Where a request or a command enters the code, such as a route. A framework
                 plugin finds them.
  bridge         The project's own declaration, in pal-bridges.toml, that an address one source
                 writes leads to another source or to an outside system.

PLUGINS: each teaches pal-cli one ecosystem
  lang           A language: its symbols, imports, references and tests.
  framework      A framework: its entry points and the checks that guard them.
  tpl-engine     A template engine: what each template pulls in and requests.
  analyzer       An outside tool the project already has, used to add callers.
  hub            A service the project's stories and decisions are sent to.
  SDK            The package @pal-lang/sdk: the contracts a plugin implements.

READ NEXT
  pal-cli docs about           what PAL is and why
  pal-cli docs about/example   the words above at work on one decision
  pal-cli docs lang/pal        the language in full
