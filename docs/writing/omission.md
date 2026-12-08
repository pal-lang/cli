# writing/omission: what ... opens in each position

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

... marks one slot as deliberately open; the implementation fills it completely.
A line without ... is complete. A line with ... is open at that position only.

... STANDS AS                      THE IMPLEMENTATION MAY
  a module item                    add more public declarations to the covered module
  a class, data, or protocol item  add more fields or methods
  a whole body (or no block)       implement the whole body, honouring every governing intent
  a statement                      insert zero or more statements here
  an open stage (a|...|b)          run zero or more extra stages between a and b
  a flow input (...|save)          choose how the starting value is produced
  a parameter, f(x, ...)           add parameters at that position
  a default, argument, or value    choose the concrete value
  a type (x: ..., -> ...)          choose the concrete type

NEVER OPEN, even next to ...
  written names and parameters, the order of written stages, each stage kind,
  base classes, everything an intent states
ALWAYS OPEN, even without ...
  private helpers, local variables, imports, unstated types, doc comments, formatting, logging

OMISSION FILL
  the real-code lines that fill a ..., between its neighbouring stages; pal-cli decisions shows it
  next to a pending stage the fill is unknown
  an intent on a statement-level ... governs its fill

SURFACE
  a module or class without ... that exposes more public code -> surface_exceeded (E306):
  make it private, or add it (or ...) to PAL. Adding ... or a helper's declaration
  to agreed PAL is structure: no review item asks the human; name it in your report.

RIGHT  return order|validate|...|save       then write the open middle completely
WRONG  def save(order): pass                (a stub: ... means implement completely)
WRONG  PAL: return order|validate|save      code: validate, save, then notify
       (the flow has no ..., so it is complete: notify needs PAL, or ... in the flow)
