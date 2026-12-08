# setup: developer setup, plugin trust and opting into core commands

FOR  the coding agent setting PAL up in a project, or the developer doing it by hand: "you"

Run pal-cli init in an adopting workspace. Use pal-cli init --source
<alias=path:language> to register another source. Rerun init to refresh the
managed PAL instructions while retaining project-owned content.

Use pal-cli plugin list to inspect languages, frameworks, analyzers and template
engines, and pal-cli plugin add to install one. Review its code, then
pal-cli plugin trust it. Using, trusting and writing plugins: pal-cli docs setup/plugins.
Configure the JUnit runner for proof tests: pal-cli docs test-runner.

Use pal-cli context for one spot, and pal-cli refs and pal-cli calls for
callers and ordered calls. Use pal-cli docs workflow/cli for the daily
commands and pal-cli docs workflow/audit for the explicit Git comparison.

Use a matching CLI and extension build. The editor starts pal-cli lsp serve
--stdio and uses saved inputs for the Worklist.

For callers from Pyright in a Python source, set analyzers = ["pyright"], then
review and approve the program it runs with pal-cli plugin trust analyzer
pyright. pal-cli refs shows its advisory results separately.

Use `pal-cli init --yes --instruction-file docs/agent.md` to persist a
project-relative Markdown instruction path in `pal.toml`. Subsequent init
runs refresh the managed PAL block there. Existing text outside the block
is retained. Project engineering guidance is optional and can be discovered
with `pal-cli sdp`.

Configure sources, tests and exclusions: pal-cli docs setup/config.
What to commit: pal-cli docs setup/commit.
