# Place a change in a Vue application

Read the project's conventions and find the component, state owner, transport
client, and test entry point before deciding where to edit.

- Keep local rendering, interactions and private helpers with the component.
  Extract a component when markup and behavior have a distinct UI responsibility.
- Use a composable for reusable stateful Composition API logic or to separate a
  cohesive stateful concern. Use a plain function for stateless transforms.
  Leave state with its existing owner unless the new behavior requires moving it.
- Keep request and error translation at the project's transport boundary. Inspect
  the API contract and callers when a UI change crosses that boundary. Verify the
  interaction and any changed error behavior.
- For a new frontend source, agree how components, shared state, transport,
  configuration and tests are owned. Record it with SDP conventions.

[Vue guidance on components and composables](https://vuejs.org/guide/reusability/composables.html)
