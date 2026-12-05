# Contract: `urn:wgw:jmap:import` (slice 1)

Wire shapes of `Import/set`, `Import/get` and `Import/step`, for the client queue core (chunk C). Schemas: `JmapImportJob`, `JmapImportSetCreate`, `JmapImportStepResponse`, `JmapImportAccountCapability` in `packages/api/openapi/schemas/jmap/import.json`. Tests: `packages/api/tests/Feature/Jmap/JmapImportVcardTest.php`.

Use the capability URN `urn:wgw:jmap:import` in `using`, with the account id as for every other method. The account capability is `{ kinds: ["vcard"], maxItemsPerJob, jobTtlSeconds, stepMaxSeconds }`; a client reads `kinds` to know which formats the server imports.

## Upload

The file goes up with the existing chunked upload (`sendDriveUploadBytes`), which returns a `jb-` `blobId`. No import-specific upload.

## Import/set

```json
["Import/set", { "accountId": "bob",
  "create": { "a": { "kind": "vcard", "blobId": "jb-…", "targetId": "default" } } }, "c"]
```

- `targetId` is the address book id as `ContactCard` `addressBookIds` uses it (`default`, `shared-…`, `group-…`).
- At most one `create` entry per call (one job per account). A new job replaces the previous job of the account, open or finished.
- Success: `created.a` is a job object (below), `status: "open"`, `cursor: 0`. The blob is scanned once here, as a stream; this request can take as long as reading the file.
- SetErrors in `notCreated.a.type`: `invalidProperties`, `forbidden` (read-only collection), `targetNotFound`, `blobNotFound` (expired: upload again), `noImportableItems` (no job is created), `tooLarge` (more than `maxItemsPerJob` items).
- `destroy: ["ij-…"]` removes the job and its index (use it when the person cancels). `update` is `forbidden`.

## Job object (Import/get list entries, Import/set created, Import/step response)

```json
{ "id": "ij-<32 hex>", "kind": "vcard", "targetId": "default", "blobId": "jb-…",
  "status": "open" | "done",
  "itemCount": 18875, "cursor": 4200,
  "counts": { "created": 4100, "alreadyThere": 60, "tooLarge": 3, "failed": 37 },
  "errors": [ { "index": 17, "code": "tooLarge", "message": "…" } ] }
```

`cursor + 0 == created + alreadyThere + tooLarge + failed`. `errors` holds the first 20 failures in file order; `index` is the zero-based item position. The result view is `counts` plus `errors`.

## Import/get

`["Import/get", { "accountId": "bob", "ids": null }]` returns the account's job (`list` has at most one entry); `ids: ["ij-…"]` returns it or lists it under `notFound`. Another account's id is `notFound`. A finished job stays readable until the next job replaces it or the sweep removes it. After the sweep the id is `notFound`.

## Import/step

`["Import/step", { "accountId": "bob", "id": "ij-…" }]` imports the next items within `wgw.jmap.step_max_seconds` (always at least one item) and answers the job object plus `stepped` (items this call handled, `0` when already done). Call it until `status` is `done`.

- A repeated call, or a call after a lost answer, continues from the server cursor. Each item write and the cursor commit are one database transaction, so nothing is written twice. The cursor in the answer is the truth.
- An item already in the target (same UID) counts as `alreadyThere` and the step goes on.
- Method errors (`methodResponses` entry `["error", { "type": … }]`):
  - `notFound`: no such job, or it was swept. The client fails the job with "upload again" and a retry uploads again.
  - `forbidden`, `targetNotFound`: the share was revoked or the collection is gone. The job stops; created items stay.
  - `blobNotFound`: the uploaded file expired. Upload again.
  - `serverFail`, `rateLimit` and transport errors: the client's normal backoff, then repeat the same call.

## Adapter interface (server)

`App\Services\Import\ImportFormatAdapter`: `kind()`, `maxItemBytes()`, `assertWritable()`, `scan($stream): Generator<ImportItemRange>` (byte ranges, one forward pass) and `import($username, $targetId, $itemText): ImportOutcome` (one vCard or iCalendar text per call). New formats register in `ImportAdapterRegistry::ADAPTERS` and `ImportAdapterRegistry::kindNames()`.

## Known limits

- The index scan in `Import/set` is not budgeted: it is one forward read of the blob, bounded by `maxSizeBlobSet`, with memory flat in the file size.
- Cards in a file that uses lone `\r` line endings (classic Mac OS) are not found; `\n` and `\r\n` are.
