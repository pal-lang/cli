# Place a change in a FastAPI application

Read the project's conventions and locate the app construction, existing routers,
dependencies, application operations, persistence owners and test entry point.

- Put HTTP request and response mapping with the route that owns the endpoint.
  FastAPI supports grouping endpoints with APIRouter and composing routers in
  the application. Use the project's existing routing and dependency patterns.
- Keep reusable application operations with their domain or service owner.
  Keep persistence with its existing data boundary. Prefer a local helper for
  endpoint-specific work that has no separate owner.
- Trace authorization and validation through the relevant route dependencies.
  Verify the changed endpoint and the application rule through the project's
  existing tests, including the failure path affected by the change.
- For a new source, agree how the app is constructed, which modules own routes and
  data, how dependencies flow, and how to run tests. Record it with SDP conventions.

[FastAPI guidance on routers and application composition](https://fastapi.tiangolo.com/tutorial/bigger-applications/)
