# JMAP file version history

> **Issue:** #3225 (Epic #3216) · **Spec:** `.agents/specs/2399-version-history/spec.md` · **Related:** [jmap-filenode-design.md](jmap-filenode-design.md)

Version history of text files is served over JMAP. The REST routes under `files/versions` are removed.

The session advertises `urn:wgw:jmap:versions`, gated by the same `files_enabled` setting as `urn:ietf:params:jmap:filenode`. The account capability carries the checkpoint limits:

| Property | Value |
|----------|-------|
| `maxCheckpointsPerImport` | 200 |
| `maxImportBytes` | 2097152 (the JSON size of the import arguments) |

## Who sees history

Unchanged from REST (`VersionAccess`): the caller needs edit access to the document and must not be a guest session. Anything else answers `notFound`, never `forbidden`. External collaborators with edit access get history like members.

## Methods

| Method | Does |
|--------|------|
| `FileVersion/query` | `filter.nodeId` (required). Ids, open head first, then sealed versions newest `effectiveTime` first. Pages by `position`/`limit` and returns `total` (shared `HandlesQueryArguments`). `sort` is refused. |
| `FileVersion/get` | Records by id. `ids: null` is refused with `requestTooLarge`. A version of a document the caller cannot edit is in `notFound`. |
| `FileVersion/changes` | The current state answers no changes; any other state answers `cannotCalculateChanges`. |
| `FileVersion/queryChanges` | Always `cannotCalculateChanges`. |
| `FileVersion/set` | `create {nodeId, name}` seals the head under that name. `update {name}` renames a version or clears its name. `destroy` is `forbidden`. |
| `FileVersion/restore` | `{id}`. Restores the file to that version, server-side. Returns `{restored, beforeRestoreVersionId, oldState, newState}`. A method, not a `set`, because it writes the file and seals up to two versions. |
| `FileVersion/importCheckpoints` | Offline checkpoints (`CheckpointUploadRequest` minus `accountId`). Returns `{versionIds, newState}`. |

A record is the old REST `FileVersion` shape plus `id` (the same ULID as `versionId`, which stays for stored offline history), `nodeId` and `blobId`.

## Content

`blobId` is `fvb-{versionId}-{first 16 hex of content_sha256}`. Download it from `/jmap/download/{accountId}/{blobId}/{name}`. The body is `text/plain; charset=utf-8`. A sealed version is served as immutable with an ETag; the open head is not. A version the caller may not read, or whose stored content is corrupt, is a 404.

## Errors

Method and set errors keep the REST `status` and `code` as extra properties, so clients can tell `base_missing` from `base_changed` (`conflict`, with `headVersionId`), `rate_limited` (`rateLimit`, with `retryAfter`) and `payload_too_large` (`tooLarge`). Rate limits are unchanged: 30 per minute per principal for naming, renaming and restoring together, and 30 for checkpoint imports.

## Push state

`FileVersion` has a push state per account (`VersionsPushSource`). It is a hash of a counter per drive root the account can reach, bumped by every saved or deleted version, plus the account's grants. A write therefore wakes every tab and device that can see the root; the app refetches the open history panel.
