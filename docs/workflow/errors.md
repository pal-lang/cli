# workflow/errors: error codes and how to fix each

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli verify and pal-cli status report these codes, each with its fix. pal-cli verify . --design
checks PAL written before its code and leaves the code-only codes for later (a name not created
yet is W201 then). Exit 0 ok, 1 errors, 2 config or usage.

A diagnostic is its code and meaning once, then each place as `at path:line` with what is
particular to it, then the command that helps. A real one, from a marker whose slug PAL lacks:

```text
$ pal-cli status
...
      E402  `pal-intent:` names an unknown slug. Add the intent to PAL, or preview it by running
            capture on its file (each place below gives the command).
        at app/pricing.py:7  PAL has no intent `[bulk_discount]` yet: a new intent.
          See (capture writes it into PAL): pal-cli capture app/pricing.py
        More: pal-cli docs workflow/errors
...
```

One code per row: what it means, then the fix.

CONFIGURATION
E001  pal.toml is missing or invalid: fix the line it names, or write one with pal-cli init
E002  a source path or PAL root does not exist: correct the path in pal.toml
E003  no usable plugin (missing, not loading, another contract): pal-cli plugin list shows them
E004  the bootstrap file does not exist: correct `bootstrap` in pal.toml
E005  audit --base names no commit: give a branch, a tag or a commit
      Run (the latest commits, to pick one): git log --oneline -10
E006  a plugin not trusted here, or changed since: review its files, then run plugin trust with
      its kind and id, as the error names them: pal-cli plugin trust <kind> <id>
E007  _map.pal beside a map under the older name: move its lines into _map.pal, delete it

PAL SYNTAX (each fixed in the PAL file at the line given)
E101  tabs, or one block's lines at different indentations: indent with spaces (pal-cli fmt)
E102  a line PAL cannot read, or an unknown keyword: write it in PAL's forms (pal-cli docs lang/pal)
E103  an operator, comparison, subscript, nested call or lambda: name the step instead
E104  an intent or case without a slug or text: add the missing slug or words
E105  a slug or case name not lower snake_case: write it with a-z, 0-9 and _
E106  a ?? or ^^ line outside an intent block: indent it under its !! line
E107  an invalid case count {m,n}: lower at least 1, not above the upper, upper not below the cases
E108  two cases with one name in an intent: rename one
E109  a parenthesis not closed by the end of the file: close it
E111  a receiver (self, this, cls) written as a parameter: leave it out
E112  a line that ends with |: start the next line with | instead
E113  return at file level: put it inside a routine
E114  a stage line (starting |) that follows no flow: put it under its flow's line
E115  the runtime type ? outside a parameter: use it on parameters only
E116  a directed intent whose target is not in its block: name a stage, input or parameter there
E117  a colon after a declaration header: remove it (indentation opens the block)
E118  a misplaced & or leading ::, mixed with :: or ., or spaced from its name: write it as one
E119  a ^^ line not written ^^ [slug, slug], naming one twice, or below the ?? cases: rewrite it

RESOLUTION
E201  one slug used twice in the workspace: rename one
E202  a reference that resolves to nothing: create it, or write the spelling the hint gives
E203  a PAL file that covers no file: move it to the mirrored path of its code file
E204  a declaration with no matching symbol: create the symbol, or correct the name
E205  an ambiguous reference: write a scoped name (Class::name)
E206  a routine-scoped stage outside that routine: move it into the routine's block
E207  the wrong separator: :: after a module, class or routine, . after a value
E208  several source files share the module name: give the PAL path the source extension
E209  a ^^ line naming no intent, its own intent, or closing a cycle: name another intent
E21x  E210 to E213, W202, W203 (the glossary files) and E110, E406, E407, E605, W602 (slots):
      pal-cli docs writing/glossary

CONFORMANCE (the code and PAL differ: change the code, or ask the human to change PAL)
E301  a stage is missing from the code
E302  the stages are in another order than PAL's
E303  an anchored stage's anchor is in another function
E304  the signature differs (parameters, order, count, defaults, async)
E305  the members differ (fields, enum members, bases)
E306  the public surface exceeds what PAL declares, and PAL has no ...
E307  a constant's value differs from PAL's

INTENTS
E401  an intent with no marker in the code: place pal-intent: <slug> above the check
E402  a marker names a slug PAL lacks: add the intent to PAL, or run capture on the file that
      holds the marker (the error prints the command with that file)
E403  a marker outside the intent's scope: move it into the code the intent governs
E404  a marker or tag differs from PAL (text, count, owner, target): write PAL's words in it
E405  a marker's owner or target names nothing PAL holds, or its stages are not in a row: fix it

PROOFS
E501  a case has no proof test: tag one test with pal-proof: <slug>/<case>
E502  a tag names an unknown slug, a plain intent, or a case PAL lacks: fix the tag, or add the
      case to PAL (capture run on the test file previews a tag with text as a new case)
E503  a tag outside a test file: move it above a test
E505  a tag in a test of a source the intent does not govern: move it to that source's tests

MARKERS
E601  an explicit span not closed, closed without opening, or in another block: close it there
E602  one anchor name in two functions of a module: rename one
E603  a comment starts like a marker but is not one: the case name is not lower snake_case, or the
      tag is a second copy: correct the name, or delete the copy
E604  a marker followed by nothing it governs: put it above a statement, block or declaration

WARNINGS
W001  audit found no Git repository or Git program: run it inside the repository
W002  a plugin's queries were written for another version of the language's grammar: they may
      still work; pal-cli plugin show <kind> <id> names both, and a version of either made for
      the other ends it
W003  a source names, under frameworks, a plugin that only reads components: the line gives no
      entries, and the plugin reads the components without it: take the line out
W004  a plugin the source uses needs a plugin that is missing, not trusted, not loading or claimed
      by two packages: it works without it; follow the fix the warning gives (a command or a folder)
W201  a reference that resolves to nothing yet, before coding: create it as you build
W601  an anchor no stage names: name it in the flow (...|&name|...), or remove it

RIGHT  E202 after coding: create the stage, or write the spelling the hint gives
WRONG  fix E404 by shortening the marker to its slug (the marker carries PAL's text)
