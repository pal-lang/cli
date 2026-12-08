# setup/plugins: languages, frameworks, analyzers, template engines and hubs

FOR  the coding agent setting PAL up in a project, or the developer doing it by hand: "you"

A plugin teaches PAL one ecosystem: a language, a framework, an outside tool
that adds facts to a language (analyzer), a template engine (tpl-engine), or
the hub a project's decisions are kept on (hub: pal-cli docs workflow/hub).

```text
$ pal-cli plugin list
KIND        ID           ORIGIN         PACKAGE                               SOURCES   TRUST
...
lang        python       preinstalled   @pal-lang/lang-python@0.1.0           api/      preinstalled
...
framework   fastapi      preinstalled   @pal-lang/framework-fastapi@0.1.0     api/      preinstalled
analyzer    pyright      preinstalled   @pal-lang/analyzer-pyright@0.1.0      -         untrusted
...
```

USE ONE IN A SOURCE, on its [[sources]] table
  languages = ["python"]     the languages its files are written in
  frameworks = ["fastapi"]   survey then lists ENTRY POINTS (routes, guards,
                             middleware, hooks, jobs, tools); their handlers and
                             guards count as called, never as unreferenced
  analyzers = ["pyright"]    pal-cli refs adds callers from the first one that
                             works with the file's language, apart
  templates = ["jinja"]      the source's templates are read: what renders each,
                             what it pulls in, its forms, links and fetches. With
                             no templates line, a preinstalled engine is on when
                             it finds the source uses it (jinja: jinja2 or Flask
                             in its dependencies); templates = [] turns all off
  A framework plugin that reads components (vue, react, angular: preinstalled)
  needs no line: it is on for every source in its languages, plugin list names
  those sources under SOURCES, and it adds no entry points

WHERE ONE COMES FROM, first match wins (the ORIGIN column)
  local        .pal/plugins/<kind>/<id>/, committed with the project
  pinned       [plugins.<kind>] <id> = "<package>@<exact version>", from npm;
               "(not installed)" until plugin trust installs it for review
  global       ~/.pal/plugins/<kind>/<id>/, named as <id> = "global"
  preinstalled shipped with pal-cli
  builtin      lang pal, the language of PAL files: no plugin
  missing      named in [[sources]], found nowhere
  list and show say what a plugin is used in place of. ~/.pal is $PAL_HOME if set.
  One kind and id is one plugin: two different packages that claim it at one of
  these places are an error (E003) naming both, and neither is used; one package
  reached twice is used once. A local or pinned one replaces a global or
  preinstalled one: plugin list names the one it replaces.

ONE PACKAGE, SEVERAL PLUGINS ("plugins" in its manifest): installed and stored
  once, pinned for each, listed and shown with each other; plugin trust of any one
  trusts them all. A plugin that NEEDS another ("needs") turns it on wherever it is
  on; one missing or not trusted is said by plugin list, plugin show and status
  (W004), with the command that fixes it, and the plugin works without it.

COMMANDS, the same for every kind
  plugin list [--kind <kind>]    origin, package, sources and trust of each
  plugin show <kind> <id>        one plugin: folder, trust, topic, and the grammar
                                 it parses with or its queries were written for
  plugin add <kind> <id>         pin it from npm (its name: NAMING, below); a
                                 tarball or folder is copied into .pal/plugins/
  plugin trust <kind> <id>       check that it loads, then allow it to run here
  plugin remove <kind> <id>      unpin; refused while a source needs it

TRUST
  A plugin's code runs inside pal-cli. Each local, pinned or global one needs
  trust once per project folder and origin, and again after any change to its
  files (node_modules and hidden files included); E006 names the command. Its
  code may import only files of its own folder: anything else fails to load.
  A pin not installed yet is first installed for review: run plugin trust
  again to trust it. Untrusted code of any kind stops every command that maps
  code, but a framework plugin no source names, which would read components,
  is skipped: plugin list says so, with the command to trust it. An analyzer's
  trust runs its code to find the program it approves, by path and arguments
  (asked first in a terminal); plugin show says "changed (program)" when
  another would run, and until then it only adds nothing. A hub plugin's trust
  also approves its address; another says "changed (address)" and stops only hub.
  Commit .pal/plugins/ with its node_modules/ (pal-cli init tracks both).

ERRORS  E003 no usable plugin (missing, not loading, another contract or language)
        E006 not trusted in this project, or changed since it was trusted
        W002 a plugin's queries were written for another version of the language's
             grammar: they still run; plugin show names both
        W003 a source names a plugin that only reads components: it states no entries,
             so the line gives none; it reads them without the line
        W004 a plugin needs one that is missing or not trusted: it works without it

NAMING ONE YOU PUBLISH, on npm and on GitHub
  npm      pal-plugin-<kind>-<id> (pal-plugin-lang-ruby), alone or under your
           own scope (@acme/pal-plugin-<kind>-<id>); the kind and id are the
           ones its manifest states
  GitHub   the same name without the scope; "pal-plugin" in package.json
           "keywords" lets npm search find it
  @pal-lang/<kind>-<id> names a plugin PAL's maintainers publish: only they
  can publish under @pal-lang, so never name yours that way. plugin add
  <kind> <id> asks npm for that name first, and for pal-plugin-<kind>-<id>
  only when npm has none of it; a package named otherwise, one under your
  own scope included: plugin add <kind> <id> --package <name>.

NONE FOR YOUR ECOSYSTEM? Write one: pal-cli docs plugins/lang, plugins/framework,
plugins/analyzer, plugins/tpl-engine or plugins/hub.

RIGHT  frameworks = ["fastapi"], then survey --section entry-points lists routes and guards
WRONG  marking a route handler as unused because no code of the project calls it
