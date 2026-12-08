# calls: read the written calls inside a routine

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Use calls when inspecting a routine's implementation or deciding how to spell a
stage. It lists call sites the language plugin recognises in source order, including repeats.

```sh
pal-cli calls CheckoutService.submit_order
pal-cli calls backend/app/checkout/service.py::CheckoutService.submit_order
pal-cli calls backend/app/checkout/service.py::CheckoutService.submit_order --with-name-only
```

READ A ROW
  the first line    every call by kind; the kinds add up: certain, name-only, on a name built-in
                    types also have, outside the project, not resolved
  line and text     open the source to see the complete call
  stage spelling    a spelling PAL can use for this site, when available
  certain           the code as written says which symbol (or which several); "at path:line" on
                    the row, or "defined at path:line" under it, is where that symbol is defined
  name-only         only the member's name matches members of the project. Read the site.
  name-only, built-in name
                    the same, on a name built-in types also have (also on a receiver PAL cannot
                    place); its candidates are named only with --with-name-only
  outside           a library, the language's own, or a receiver the code writes holds one
  not resolved      the static mapping identifies no target for this ordinary call
  PAL yes / no      whether the reported target has a mapped PAL declaration
  the line under    what PAL knows of a call it cannot place on one symbol: the candidates (count,
                    the first two as path:line), then the receiver: its written type and where
                    that comes from, what it is bound to, the module it is imported from, or that
                    no type is written
  In its signature  calls in a parameter's default (limit=Query(10)) run where the routine is
                    defined or called: named, not counted
  Folded            the calls of a name the language provides (str, len) and on a name built-in
                    types also have, one counted line by name; --with-name-only lists each
  --json            each site's placed and builtin_name, the counts, and signature_calls

THE RECEIVER DECIDES
  A receiver the code writes holds something outside the project (a parameter typed by a
  library's class, cache = {}) makes its call outside the project, not name-only; a written type
  is read as the language writes it (Optional[User] is a User).
  A name-only call on a name built-in types also have (get, append), through an object no written
  type describes, is counted apart, and its candidates are listed only with --with-name-only.
  A value a library's call built (client = httpx.Client()) places only a name no member of the
  project has: a call may give any object, and Python writes no difference from building one.

An ordinary call can appear as unresolved and PAL no while verify is
clean. A stage diagnostic concerns a stage actually declared in PAL. A proposed
stage spelling is useful when a call's role or order is part of the decision.

CHOOSE THE VIEW
  calls             what calls are written inside this routine?
  refs              who uses this symbol, and what does it depend on? (pal-cli docs refs)
  context           what intents and PAL stages govern this routine?
  verify            do the written PAL stages conform? (pal-cli docs workflow/errors)

Source order helps locate sites. The mapping uses call completion for flow
conformance, so an argument call can complete before its enclosing call.
Dynamic and framework dispatch can require reading the implementation separately.

RIGHT  inspect the source and use a stage spelling when the call belongs in PAL
WRONG  turn each unresolved ordinary call into a PAL stage to clear the listing
