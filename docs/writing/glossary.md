# writing/glossary: the project's categories, domains and entities, in three files

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

The glossary names the business areas and things the decisions are about. Three optional files
beside pal/_map.pal, each a closed list kept in written order; pal-cli glossary lists them.

FILES
  pal/_categories.pal   each category: its [name], a title, its description indented below
  pal/_domains.pal      each domain: its [name], a title, its description, then - name per category
  pal/_entities.pal     each business entity: its [Name] = the code symbols it is, its description
  Only these three paths are glossary files: the same name deeper in pal/ is a code file's PAL file.
  With one source whose PAL root is pal/, a code file _categories.<ext> at its root has no PAL file.

```pal
# pal/_categories.pal
[tax] Tax
   How tax is calculated, rounded and reported.

[sign_in]
   How a person or an app proves who it is.

# pal/_domains.pal
[finance] Finance
   Money the business earns, owes and reports.
   - tax

[access] Who may do what
   Signing in, roles and what each role may reach.
   - sign_in
   - security

# pal/_entities.pal
[Invoice] = @backend/billing/models::Invoice
   A bill issued to a customer for one order.
```

THE FORM
  A head starts at column 1; the lines under it are indented. A category or domain name is lower
  snake_case; the title after ] is the name a screen shows (none: the name in words, Sign in).
  An entity name is a letter, then letters, digits or _, unique without regard to case; it is its
  own title. = names its code symbols as @alias/path::Name, separated by commas; a concept with no
  single home in code has no = ([FiscalYear] alone). Every entry has a description. # a comment.
  @alias/path::Name: a source's alias in pal.toml, the module's path under that source's path with
  no extension, the symbol (alias "backend", path "app": Invoice in app/billing/models.py).
  security and vulnerability are built-in categories: a domain lists them without declaring them;
  declare one to give it a title and words. note is no category.
  Glossary words are not agreed or recorded: rewording a description reopens nothing.

SLOTS: an intent, its marker and a note name categories and entities after their [slug] or [tags]
  !! [vat] {categories: tax} {entities: Invoice} VAT is charged after discounts.
  Either order is read; fmt and capture write categories first, each in the glossary's order.

CHECKS (status and verify show each at its place with its fix; only E110 stops a command)
E210  a line that is no head, description, item or comment, or breaks its file's rule (a bad name,
      a title on an entity, = on a category or domain, - name outside _domains.pal, a description
      after the items, no description, [note]): write it in the form above
E211  a name twice in one file (an entity's without regard to case), or a category twice under one
      domain: rename or remove one
E212  a domain lists a category neither declared nor built in: declare it, or list one that is
E213  an entity's code symbol resolves to no single symbol: correct its path or name
W202  a declared category under no domain (only once _domains.pal exists): list it under one
W203  a domain with no category: list its categories as - name lines
E110  a PAL file's slot breaks the form (a key unknown or twice, no :, a bad or repeated name, a
      slot on a ?? or ^^ line or the text line): write {categories: a, b} after the [slug]
E406  a slot names a category neither declared nor built in: declare it, or name one that is
E407  a slot names an entity pal/_entities.pal does not declare: declare it, or name one it does
E605  a note's slot breaks the form: the note is read with its valid names; correct the slot
W602  a note writes the older {category:x}: write {categories: x}

FORMAT AND LIST
  pal-cli fmt           heads at column 1, lines three in, one blank line between entries; a line
                        past 100 columns refilled; entries and items never reordered
  pal-cli glossary      the domains with their categories, categories in no domain, the entities
  pal-cli glossary tax  one entry in full (several names: several entries)
  Each entry says how much it is used (not used yet: nothing files under it) and what lists it.

```text
$ pal-cli glossary
glossary: 2 domains, 3 categories, 1 entity

DOMAINS
...
  [access] Who may do what   pal/_domains.pal:5
    "Signing in, roles and what each role may reach."
    in all: 2 intents, 2 more via an intent they serve, 1 note
    [sign_in] Sign in                2 intents, 2 more via an intent they serve, 1 note
    [security] Security (built in)   1 intent

ENTITIES
  [Invoice]   pal/_entities.pal:1
    "A bill issued to a customer for one order."
    is app/billing/models.py:1  Invoice
    in 3 intents (1 stated, 2 from code): finance 3
    Next: pal-cli decisions --entity Invoice
```

READ BY THEM  decisions, note and survey --view intents take --category, --domain and --entity, each
  repeatable: several names of one flag list any of them; different flags list what has all of them.
  - An intent is in a category it writes, or through an intent it serves (^^, at any depth, the
    nearest named): `through [account_access] {categories: sign_in}` under its row.
  - It is in every domain that lists one of those categories, its own or through what it serves.
  - It involves an entity it writes, or one its marked code names: a certain reference or typed use
    of the entity's symbol (or its class's constructor) in its marker's lines, with that place.
  A note is listed by what it writes only. context says an intent's domains under FILED UNDER.
RIGHT  [access] Who may do what, its words, then - sign_in: a domain lists the categories it groups
WRONG  - sign_in under a category in pal/_categories.pal (E210: only a domain lists categories)
