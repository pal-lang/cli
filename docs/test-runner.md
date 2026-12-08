# test-runner: run the tests tagged to a change's intents

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

pal-cli verify <scope> --run runs the tests tagged pal-proof: to the scope's intents, with the
project's own runner, configured once per source. It runs those tests only: run the full suite for
the rest.

```sh
pal-cli verify app/pricing.py               # preview: the tests it selects and the --run executes: line
pal-cli verify app/pricing.py --run         # run them; a pass closes your items
pal-cli verify '!coupon_floor/threshold' --run   # one case; quote '!...' in the shell
```

WHAT IT SELECTS
  A code or PAL target: the proof tests of the intents whose code changed there. An intent or case
  target: its proof tests, even with no change, and the other intents' tests on the same code.
  Several targets share one selection. There is no full-suite fallback.

CONFIGURE THE RUNNER
1. Read the project's test scripts and CI. Keep its runner and setup; find how it selects one test
   by file and name, and how it writes JUnit XML (one testcase with file and name per test).
2. Add a [test_runners.<source-alias>] table: an executable and its arguments. PAL fills an absolute
   {file}, the test's id {test}, or an anchored, regex-escaped {test_pattern}; a file and a test are
   both needed. A runner that writes a report file takes {report}, a fresh path; else stdout is the
   XML.
3. cwd is relative to the project root (default "."); inputs lists files the runner reads that the
   workspace ignores (local config); timeout_ms defaults to 60000, at most 600000. Secrets stay in
   the project's environment.
4. Read the --run executes: line of the preview, then --run once you trust that command. Try a known
   pass and a wrong selector: a wrong selector gives no passing result.

```toml
[test_runners.frontend]
command = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]
[test_runners.web]
command = ["npx", "vitest", "run", "{file}", "-t", "{test_pattern}",
  "--reporter=junit", "--outputFile={report}"]
[test_runners.backend]
command = [".venv/bin/python", "-m", "pytest", "-o", "junit_family=xunit1",
  "--junitxml={report}", "{file}::{test}"]
```

TESTS IN A GROUP. A test inside describe(...) or a test class runs by its group titles and its own,
joined by spaces, in {test_pattern}; by its id in {test}. A title built at run time (`${role}`)
cannot be selected: verify and capture name it. A parametrized test counts when the language plugin
names its cases (python test_x[0], php "with data set #0"; pal-cli docs lang/<id>): passed when
every case passes. Tests in different files run at the same time; set parallel = false when they
share state.

WHAT A RESULT COVERS
  A result belongs to the saved files it ran on: the source's code and test folders, its runner's
  folder, files at the root and inputs. An edit there makes it stale (verify says "last run stale");
  PAL files, the record, .pal*, .md/.rst/.txt and gitignored files do not. Missing, skipped, failed
  and stale results are not passes. Dependencies, the environment and an edit reverted during a run
  escape this check, so read what each assertion exercises. A runner that stops before its tests
  (a missing setting, an import error) is shown with its exit code and its last 15 lines of output.
  A wrapper the setup needs lives with the project's test tooling and keeps the runner's per-test
  results: a testcase written from the selected name or the exit status would read as a pass.

No runner (no tool, or tests that need a service): verify still closes your items; name the tests.

RIGHT  read the --run executes: line, then pal-cli verify app/pricing.py --run
WRONG  read a pass of the proof tests as a pass of the whole feature
