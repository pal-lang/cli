# capture: turn your markers and code into PAL, preview then apply

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli capture <paths>... previews the PAL the markers and the code of those files determine; apply
it with the --apply --snapshot line the preview prints. It adds and aligns; it never deletes PAL or
changes a flow, signature, owner, or target.

BEFORE THE DIFF it names, as notices (it still writes):
  a marker just above a refusal it does not govern, with the fix (pal-cli docs writing/markers)
  an intent of these files' PAL with no marker left: delete its PAL line, or put the marker back
  a new intent with no proof case (a count: proofs are representative); proof tags in tests
    outside the paths given (add them to the call)
  a proof tag on a test whose title is built at run time; an intent declared wider than it is
    marked

WHAT BECOMES PAL
  the function around a marker, or named by @owner     routine, with its flow
  the class around a drafted method                    class (enum, protocol when the code is one)
  top-level code that holds an anchor                  file-level statements
  not drafted: data declarations, the async keyword (async functions are drafted), test files

THE FLOW: the function's calls, in the order they complete
  an anchor                                   &name
  a certain call to public code of the source the stage spelling pal-cli calls gives
  a call inside an anchor                     nothing
  a call in a drafted stage's arguments       nothing, unless it is a stage itself (then before it)
  a call to a private helper                  nothing
  any other call, and every name-only one     ... (consecutive ones are one ...)
  name-only (pal-cli calls: match name): an untyped value, a chain, a field; it may be
  library
    code. A stage that matters: mark it, pal-anchor: around the call
    (pal-cli docs writing/stage-anchored).
  input: the parameter most stages use; other parameters: arguments of their first stage

WHERE A MARKER WITHOUT @owner PUTS ITS INTENT
  1 above the first import or statement       a module-level intent
  2 it governs a whole declaration            an intent of that declaration
  3 its span holds whole stages of the flow   on a stage line of exactly those stages
  4 anywhere else                             an intent of the innermost drafted routine
  a proof tag with text                       a ?? case under its intent

CODE
```python
def total(cart) -> Decimal:
    # pal-anchor: sum_lines
    subtotal = sum(line.price * line.qty for line in cart.lines)
    # pal-anchor: clamp_total
    result = max(subtotal - (cart.discount or Decimal(0)), Decimal(0))
    return result.quantize(Decimal("0.01"))
```
CAPTURED
```pal
routine total(cart) -> Decimal
  return cart|&sum_lines|&clamp_total|...
```

SKIPPED (capture lists each with why it was skipped; you write these yourself)
  existing_flow     the intent would change a flow PAL already writes, or its marker moved
                    over one: move the intent in PAL to the stage line it names, or the marker back
  markers_disagree  markers of one intent carry different text (E404)
  cannot_place      the owner or target is nothing PAL can hold (E405)

RIGHT  mark -> pal-cli capture -> read the PAL as a decision map -> pal-cli verify
WRONG  edit drafted PAL to say what its markers do not (the markers then disagree: E404)
