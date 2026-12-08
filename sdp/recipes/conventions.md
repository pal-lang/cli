# Record project conventions and how to change them

Use a short project-owned Markdown file and point to it from the project instructions.
Use an SDP override when the project needs a different version of a reusable topic.
Put machine-readable settings in configuration only when a tool consumes them.

## Agree the record

- Scope and stack. Identify which sources, applications or packages it covers.
- Ownership. Record where application rules, entry points, storage, integrations,
  shared helpers, configuration and tests belong in this project.
- Dependencies. Describe which boundaries can call which and where they meet.
- Verification. Record existing test, type and build commands and which changes
  require them.
- Exceptions. Name the approved deviation, its reason and the owner.

Start by inspecting the real project and proposing only choices it needs.
When changing a convention, show the reason and affected paths to the developer
and update the record after agreement. A stack recipe is a starting point.
