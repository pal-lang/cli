# writing/stage-local: name, defined in this file; sibling methods; callable parameters

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A local stage is a bare name: its code is defined in the file the PAL file covers.
A bare name is always local; code anywhere else is ::name or scope::name, a region is &name.

THE NAME IS                                    IN REAL CODE
  a routine of this PAL file, or a function    a call to that function
    of the covered file
  a routine nested in the enclosing routine    a call to the nested function
  a sibling method or field of the class       self.charge_card(...), this.chargeCard(...)
  a parameter or assigned name that holds a    a call through that name: call_next(request)
    callable

CHOOSE IT (design first: where will the code live?)
  in the covered file, now or once you write it   name
  the covered file imports it from elsewhere      ::name         (pal-cli docs writing/stage-shared)
  in a named module, class, or routine            scope::name    (pal-cli docs writing/stage-scoped)
  a region of this routine's own body             &name
                                                  (pal-cli docs writing/stage-anchored)

STATES (pal-cli verify, pal-cli review)
  mapped        a symbol of the covered file has the name
  declared      a routine of this PAL file with no code yet: decl_missing
  unresolved    nothing in the file has it: a promise (W201) before coding; then create
                <name> in the covered file, or respell it (the hint names ::name or &name)
  implemented   a call whose text ends with the name (self. this. cls. ignored), after the
                previous stage; otherwise stage_pending: missing or out_of_order

CHANGING THE KIND (a PAL change, made with the code change)
  &send_verification -> send_verification      the region becomes a routine of this file
  send_verification  -> ::send_verification    the routine moves to another file
  send_verification  -> &send_verification     the routine is inlined as a region

PAL (covers checkout.py)
```pal
class CheckoutService
  routine submit_order(user, cart) -> Payment
    return cart|validate_cart|...|charge_card|record_payment
  ...
```
CODE
```python
class CheckoutService:
    def submit_order(self, user, cart):
        self.validate_cart(cart)
        payment = self.charge_card(cart)
        return self.record_payment(user, payment)
```

RIGHT  return request|attach_trace_id|authenticate|call_next|...   (call_next: a parameter)
WRONG  return cart|self.validate_cart|...     (never the receiver: validate_cart)
WRONG  return email|normalize_email|...       (the file imports it: ::normalize_email)
