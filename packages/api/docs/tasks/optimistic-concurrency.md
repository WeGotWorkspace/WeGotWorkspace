# Optimistic concurrency (Tasks)

Tasks are stored as CalDAV `VTODO` calendar objects (`calendarobjects.etag`). They are read and written over JMAP ([#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)); the REST list and item routes are gone.

## Read

- `Task/get` returns the object etag as the read-only vendor property `wgw:etag`.

## Writes

- `Task/set` takes the vendor argument `wgw:ifMatch: {taskId: etag}`. A listed update or destroy is checked on the locked row; ids not listed apply without a check.
- A stale etag refuses only that id, with the SetError `wgw:etagMismatch` carrying the current `wgw:etag`.
- Top-level `ifInState` checks the account state, as in RFC 8620.
- The live task text (`PUT /tasks/items/{taskId}/text`) stays REST and keeps its own `If-Match` / `If-None-Match` headers.

Multi-VTODO composite ids behave like calendar multi-VEVENT blobs: one shared object etag per `.ics` resource.
