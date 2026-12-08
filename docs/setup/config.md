# setup/config: pal.toml with several sources, tests and exclusions

FOR  the coding agent setting PAL up in a project, or the developer doing it by hand: "you"

pal.toml names each source of real code, its language, its PAL root and its
tests. pal-cli init writes it; review each [[sources]] table it proposes.

```toml
[project]
name = "todo-app"

[[sources]]
alias = "backend"
pal = "pal/backend"
path = "app"
languages = ["python"]
tests = ["app/**/test_*.py"]
exclude = ["app/static/**"]

[[sources]]
alias = "frontend"
pal = "pal/frontend"
path = "frontend/src"
languages = ["javascript"]
tests = ["frontend/src/*.test.js"]

[test_runners.backend]
command = [".venv/bin/python", "-m", "pytest", "-o", "junit_family=xunit1", "--junitxml={report}", "{file}::{test}"]
```

KEYS OF [[sources]]
  alias       lower snake_case; @backend in targets and output
  pal         pal/<alias>; just pal is allowed for a single source
  path        the source directory; a real file belongs to one source only
  languages   the source's languages: ["python"], or ["python", "javascript"]
              when one directory mixes them; each file is read by the first
              listed language that claims its extension. The first is primary
  extensions  give an extension to a listed language: { ".mjs" = "javascript" }
  frameworks  framework plugins the code uses: ["fastapi"]
  analyzers   analyzer plugins that add facts: ["pyright"] (pal-cli docs setup/plugins)
  templates   template engine plugins: ["jinja"]; unwritten, a preinstalled one it uses; [] none
  tests       globs from the project root for test files (proof tags live there)
  exclude     globs from the project root that are not scanned; gitignored files
              are skipped too, without needing Git
  bootstrap   optional entry file (main.py); the source root map covers it from init on

[test_runners.<alias>] runs proof tests for verify --run: command with {file}
and {test} or {test_pattern}, optional {report}, cwd, timeout_ms, and parallel
(default true: files run at once, tests in one file in turn) (pal-cli docs test-runner).
[plugins.<kind>] pins a version or "global": [plugins.framework] celery =
"pal-plugin-framework-celery@0.3.0". pal-cli plugin list shows each plugin and where it comes from
(pal-cli docs setup/plugins). [survey] owners = ["@backend/audit::record"] names canonical code
survey lists first (one naming nothing is a warning); sensitive = ["token", "iban"] replaces its
words; refusals = ["error"]: calls to these project functions count as refusals (return
error(...)). A pal.toml an older pal-cli wrote is refused with E001; pal-cli init rewrites it.

Add a source later with pal-cli init --source <alias>=<path>:<language>.
pal-bridges.toml, beside pal.toml and apart from it, declares where an address the code builds at
run time leads: to another source or a system outside this setup (pal-cli docs bridges). A fault
there never makes pal.toml invalid or stops a command; pal-cli survey --section bridges lists it.
pal-hub.toml, also beside pal.toml, names the hub the project's decisions are kept on (schema, use,
url, project); its faults stop only pal-cli hub, and its token lives in .pal/hub.toml or
PAL_HUB_TOKEN, never here (pal-cli docs workflow/hub).
Errors: E001 invalid file, E002 missing directory, E003 no usable plugin (missing,
not loading, or another contract), E006 plugin not trusted (pal-cli docs workflow/errors).

RIGHT  exclude generated or vendored code so survey and status show your own code
WRONG  two sources whose paths overlap: list both languages in one source instead
