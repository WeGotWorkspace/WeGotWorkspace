Source: #3224 (body-hash: 5b57d273)

Goal: Epic #3216 (everything that syncs goes over JMAP)

# Comments and threads over JMAP

## Goal

Docs, Sheets and task comments are read and written over JMAP with one model for every subject: the vendor capability `urn:wgw:jmap:threads` and one data type, `ThreadEntry`, with `get`, `query`, `queryChanges`, `changes` and `set`. The `ThreadEntry` push type carries the `ThreadEntry/get` state. The REST routes `files/threads` and `threads/{subjectType}/{subjectId}` are removed once the web app, e2e and the team simulator use JMAP. The decided design is in [docs/architecture/threads.md](../../../docs/architecture/threads.md#api-one-jmap-model-3224).

## Non-goals

- Visible UI changes.
- Moving the Docs thread storage onto `thread_index` (Docs keeps its pools and `docs_thread_index`).
- Chat messages (#3218) and the notification inbox (#3219).

## Affected packages

- packages/api | packages/apps | docs | tools/team-sim

## Technical constraints

- Writes go through `DocsThreadRepository` and `ThreadRepository`, so access, the post order, idempotency, mentions, notifications and rate limits stay as they were.
- `ThreadEntry/get` and `/set` find an entry's subject from its stored key; a subject type implements `resolveByKey()`.
- A thread holds at most 5000 entries; queryChanges walks at most 30 pages before `tooManyChanges`.

## Edge cases

- An entry whose task left its list is `notFound` (rule 4 in threads.md).
- A subject the caller cannot see answers `forbidden` on query, the same answer as one that does not exist.
- A Docs share root's state moves only for threads on documents under it.
- A task UID longer than 200 characters is stored under a hash; `resolveByKey()` finds it by hashing the list's long UIDs.
