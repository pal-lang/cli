# pal-cli

The command-line tool and language server for [PAL](https://github.com/pal-lang). It reads a project's PAL files, its code and its tests, maps each agreed intent to the code that enforces it and the tests that prove it, and tells you and your agent where they no longer agree and who has to look. It is a static mapper: it never runs your code, never calls a model and never edits code, and what it prints are anchor points to read the code from.

Node.js 24 is required.

Install it with `npm install -g @pal-lang/cli` (Node.js 24); the command is `pal-cli`. The unscoped npm name `pal-cli` belongs to an unrelated package. To build from source: [Build from a checkout](https://github.com/pal-lang#build-from-a-checkout).

## Commands

`pal-cli` with no arguments prints the guide; `pal-cli --help` lists the commands in these groups, and `pal-cli <command> --help` gives each one's options and examples. A target is a file, `file:line`, a symbol (`path::name`), a PAL file, or `'!slug'` for one intent; `.` is the workspace.

### Ask PAL

- `context <target>` — what holds at a spot before you change it: its intents, where each is enforced and tested, what runs before it, its callers and the notes left there.
- `decisions [target]` — every intent at a glance, one line each with its place in the code; with a target, its intents in full. `--match '<words>'` finds an intent by its words; `--domain`, `--category` and `--entity` filter by the glossary.
- `note [tag]` — the notes sessions left as `pal-note:` comments, by tag or category.
- `survey [path]` — the real code before adopting it: each source's parts and lenses, then one part, one file or one lens. `--view` draws a picture (codebase, intents, storyboard, flow, journey, access, impact, coverage) as text, Mermaid or an HTML page.
- `refs <path>::<name>` — who uses a symbol (`--up`) and what it uses (`--down`), each site by file and line.
- `calls <symbol>` — the calls inside a routine, in source order, with their targets.
- `outline [path]` — the project's PAL as a tree, each intent with its state; `--code` gives the code's symbols instead.
- `glossary [name]` — the project's domains, categories and business entities.
- `internal` — the older names of `refs` and `calls`, kept for older sessions.

### Tell PAL

- `capture <path>` — turn the markers in your code and tests into PAL: a preview with the PAL diff, then the same command with `--apply --snapshot <token>` writes exactly that preview.

### Check and close

- `status [target]` — what is waiting in a scope: work the change still needs, problems, and the open items for you and for the human. Run it before and after an edit.
- `verify [target]` — check a scope's intents against the code and list the tests tagged to them; `--run` runs those tests. Once the map agrees (and the tests pass where they ran) it closes your own open items. `--require-agreed` fails while an intent in scope is not agreed, for CI.
- `review [target]` — a change's open items by who closes them: the human's (Needs human decision) and yours (Closes on verify). `review resolve` records an answer on one item; `review reopen` reopens items closed by mistake.
- `approve <target>` — show the human the exact wording of intents (`--wording` for the intents alone); after their yes, `--record` records the agreement.
- `audit [target]` — compare saved PAL and marked lines with a Git commit (`--base <ref>`), for reviewing a pull request.
- `fmt [paths]` — lay PAL files out canonically without changing their meaning; `--check` only reports.

### Setup and guidance

- `init` — set up PAL in a repository: `pal.toml`, the PAL maps, a `.gitignore` block and a managed PAL section in `AGENTS.md`. `--source <alias>=<path>:<language>` registers a source; a rerun refreshes the managed files.
- `docs [topic]` — the bundled guides: `docs` for the index, `docs topics` for every topic by task.
- `sdp [topic]` — optional recipes for where a change goes, with project overrides in `.pal/sdp/`.
- `plugin` — `list`, `show`, `add`, `trust` and `remove` the plugins: languages, frameworks, analyzers, template engines and hubs.
- `log` — the local record of each run and of hub traffic (`log show <id>`, `log export`, `log off`, `log on`); it sends nothing.

### Integrations

- `hub` — keep the project's stories, features and decisions on a hub and hear back from it (`hub status`, `hub push`, `hub connect`, `hub tasks`, `hub task`). Only these commands contact a hub; see `pal-cli docs workflow/hub`.
- `version` — the package version and the installed build's identity.
- `lsp serve --stdio` — the language server the editor extension starts.

## Calling PAL from an agent

Run `pal-cli --json <command>` with separate arguments. Read stdout as one `pal/1` JSON envelope and capture stderr separately for human-readable diagnostics. Parser errors return exit 2 with `command: "pal-cli"`, `failure: "usage"`, and `problems`. Command-level input failures may also include `problems` alongside coded `errors`. `--help` and `--version` are plain text (`pal-cli version --json` is JSON). The `lsp serve` endpoint uses the language server protocol.

Use the command's exit code as well as its JSON. `verify` exits 1 for a failed conformance verdict or a failed or incomplete targeted run. `status` exits 0 when it computed the worklist, including when the worklist has findings. Exit 2 means the request could not be computed.

`navigation.next.argv`, `navigation.help.argv`, and `page.next_argv` include the executable as the first entry. Use the same working directory and insert `--json` after the executable when following the action as an agent. Use the existing string fields for terminal display.

Use `pal-cli version --json` when reporting a build issue. It gives the package version and a deterministic SHA-256 identifier of the installed CLI JavaScript and bundled guidance. It does not require Git. The separate `--version` flag prints the package version alone. Pair the build identity with `pal-cli plugin list --json` for the workspace's plugin versions. The CLI identity excludes plugins, dependencies and project files.

## Package API

`import { … } from "@pal-lang/cli"` gives the engine the commands use:

- `parse(source)` — a PAL file's tree, comments and diagnostics.
- `format(source)` — the canonical layout, or why it refused; `meaning(result)` — a parse without positions, to compare two parses.
- `CODES` — every diagnostic code and its meaning.
- `loadConfig(root)` — read and validate `pal.toml`.
- `loadWorkspace(root)` — `pal.toml`, each source's language plugin and every PAL file, with its role and the intents it inherits.
- `moduleIntents(file)` — the module-level intents of a PAL file.
- `buildCatalog(workspace)` — the scanned code files of every source.
- `buildMapping(workspace)` — the mapping: each PAL name resolved to code, conformance, and intents tied to their markers and proof tags.
- `resolveTarget(mapping, text)` — a command's target text as a target.
- `checkMapping(mapping, complete)` — what `verify` checks: the diagnostics and every intent with its state and proof coverage.
- `buildWorklist(mapping, base)` and `statusOf(mapping, base, target)` — the worklist against a base mapping, and what `status` reports from it.
- `loadBase(root, { ref })` — the mapping of a Git commit, read from Git without a checkout and cached.
- `contextBundle(mapping, worklist, target, options)` — what `context` reports for a target.
- `governingIntents(mapping, file, line)` — the intents that govern a line of code.
- `survey(mapping, scope, options)` and `entryPoints(mapping)` — what `survey` reports, and the entry points of sources that name frameworks.
- `listCalls(mapping, path, id)` and `callSites(index, file, within)` — the calls inside a symbol, in source order.
- `outline(mapping)` and `outlineCode(mapping)` — the PAL tree and the code's symbol tree.
- `draftPal(mapping, paths)` — the PAL that `capture` would write from the markers; it writes nothing.
- `templateFacts(mapping)`, `matchRoutes(routes, method, parts)` and `docMentions(mapping)` — template facts, the routes a request path fits, and text files that name an entry's path.
- `PREINSTALLED`, `BASE_CACHE_DIR` and `PACKAGE_NAME` — constants.

Plugin authors use [`@pal-lang/sdk`](https://github.com/pal-lang/sdk/blob/main/README.md) instead: every public contract, the guides, and a test kit that runs a plugin against the installed `pal-cli` (through `@pal-lang/cli/kit`).

## Development

To work on it: `npm install`, then `npm test`. `src/` and `test/` hold the TypeScript sources and tests, `docs/` the bundled topics, `sdp/` the bundled recipes, and `templates/` the files `pal-cli init` writes. A development link uses the built CLI in `dist`: rebuild after changing TypeScript.
