# writing/declarations: routine, class, data, enum, protocol, constants; parameters; statements

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

Declarations give PAL its structure; statements inside a routine hold its flows.
A declaration's name is the real symbol's name. Write a statement only when it is a decision.

Adding or changing a declaration (an exported class, a parameter) needs no human approval.
A constructor is routine constructor(...) under its class; leave type aliases out, or unexport them.
Leave out generic and array types (Booking[], List[int]): types are not decisions.

DECLARATION                    MEANS
  routine f(a, b) -> R         named behaviour; no block = open body
  async routine f(a)           being async is a decision; unchecked where there is no async
  class C(Base)                fields name: T [= default], methods, nested declarations;
                               the written bases are bases it must have
  data D                       a record type; its block lists fields, one per line: name: Type
  enum E                       one member per line
  protocol P                   an interface: method signatures and intents, no flows
  NAME = value                 a constant: a literal, a plain reference, or ...
  ...                          at module or class level: more may exist here
  A routine inside a routine's block is local to it (a nested function).

PARAMETERS: name | name: Type | name = default | name: Type = default | ...
  - never a method's receiver (self, this, cls): E111
  - a list without ... is complete: exactly these, in this order; ... opens that position
  - write a type only when it is a decision, or to say which member a stage means:
      service: UserService or PatientService   one of these; used members exist on each
      channel: ?                               the caller decides at runtime
      service: ...                             the implementation chooses
      -> Todo or None                          a return with alternatives: `or`, never `|`
  - no & or :: on a type or a default (E118)

STATEMENTS (inside a routine, or at file level)
  name = a|b       an assigned name is usable later in this block only
  a|b              a flow
  return a|b       not at file level (E113)
  ...              any statements may appear here
  Statements run in written order: a later flow's stages run after an earlier one's.

FILE LEVEL: code that runs at import or as a script. pal/backend/jobs/worker.pal:
  routine get_args()
  routine validate(args)
  routine run_worker(args)

  !! [worker_exits_cleanly] invalid arguments exit with status 2 before any job is touched
  get_args|validate|run_worker       checked against the file's top-level code

RIGHT  routine login(email, password) -> Session
         !! [lockout] five failed attempts within 15 minutes lock the account
         return email|::normalize_email|check_lockout|check_password(password)|session::create
WRONG  routine login(email, password):             (a colon after the header: E117)
WRONG  class Auth                                  (the receiver of a method: E111)
         routine login(self, email, password)
