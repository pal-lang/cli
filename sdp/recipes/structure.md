# Place a change with its existing owner

Read the nearest project instructions and trace the current code before changing it.
Start with the smallest change that preserves behavior, safety and ownership.

## Decide where it belongs

1. Name the behavior or contract that is changing. Follow its inputs, dependencies,
   side effects and tests. Find the existing owner and the code that already does
   similar work. Use scoped topic notes when the project records them.
2. Reuse the existing owner when the change has the same reason to change.
   Keep a small helper in the current module when its callers and assumptions
   are local. Prefer a function for a stateless operation. A class earns its place
   when it owns meaningful state, lifecycle, or a contract implemented by instances.
3. Put a business operation with the service or domain module that owns the rule.
   Keep request parsing and response translation at the transport boundary.
   A shared utility should be reusable without importing a feature or its state.
   Put environment choices at the configuration or composition boundary.
4. Give a new file a clear responsibility and reason to change. Extract it when
   it separates concerns, has real callers, or provides a boundary that needs
   independent verification. State the new owner and dependency direction.
5. Identify changed trust boundaries early. Trace validation, access checks and
   sensitive outputs to the code that owns them. Verify the relevant failure path
   as well as the happy path. Follow the project's issue handling rules.

## Work through examples

- A second branch in one routine needs the same normalization. Extract a private
  function in that module and test it through the routine.
- A web request and a scheduled job need the same business transition. Use one
  application operation with both entry points delegating to it.
- An integration needs environment-specific credentials and timeouts. Assemble
  the client at the existing configuration boundary and pass it to its owner.
- A new source has its own runtime and verification commands. Record the boundary
  and ownership before introducing structure to share across it.

## Performance and review

Measure the hot path before adding caching, concurrency, or another layer for speed.
Use the smallest measured fix that keeps the code understandable and correct.
When you report the change, name the owner, any new file and its reason, and how you verified it.

See SDP project-structure for responsibility boundaries and SDP conventions for
recording project choices.
