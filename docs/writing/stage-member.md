# writing/stage-member: value.member, a member of a value; typed parameters, alternatives, ?

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A member stage is value.member: a method or field of a value, called through that value.
The value is a parameter, an assigned name, or a field of the enclosing class.

VALUE                  EXAMPLE
  a parameter          user.created_at in validate_user(user)
  an assigned name     order.id after order = cart|validate_cart|create_order
  a field              repo.add where the class has the field repo: OrderRepository

THE VALUE'S TYPE (written in PAL; it decides what pal-cli checks)
  one type       service: UserService             the member must exist on UserService
  alternatives   service: UserService or Admin    the member must exist on each
  runtime        channel: ?                       nothing checked; ? lists the callers
  none or ...    service                          nothing checked; matched by name only
  only the first member is checked: in order.customer.email, customer on order's type
  a type that is no class of the source (built-in, package) leaves its members unchecked

CHOOSE IT (design first)
  a call through a value you receive or create             value.member
  something defined in a module, class, or routine         scope::name
                                                           (pal-cli docs writing/stage-scoped)
  a sibling method of the enclosing class                  name
                                                           (pal-cli docs writing/stage-local)
  write a type only when it is a decision, or to say which member the stage means
  (pal-cli docs writing/declarations); then the member is checked, and the call is certain

IMPLEMENTED WHEN
  a call whose text ends with the stage's text (service.check_username; self. this. cls.
  ignored), after the previous stage
  a member as the input is not checked: write basket|basket.total|... to check the call

ERRORS
  unresolved   the value does not exist, or its type lacks the member: add it to the type
  E207         . after a module, class, or routine: write scope::name
  E115         ? outside a parameter

PAL
```pal
class OrderService
  repo: OrderRepository
  routine place(order, notify: ?)
    return order|validate|repo.add|notify.send
  ...
```
(code: class field repo: OrderRepository; place calls self.repo.add, notify.send)

RIGHT  routine signup(service: UserService, user)
         return user|service.check_username|...       (checked against UserService)
WRONG  return order|self.repo.add|...             (never the receiver: repo.add)
WRONG  return user|session::create.email|...      (a routine is no value: E207)
WRONG  return basket.total|charge|...             (an input is not checked: basket|basket.total)
