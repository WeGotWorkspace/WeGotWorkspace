# Collab update log (#2446)

Incremental saves for Docs, Sheets, Notes and Tasks. The design is in
`.agents/specs/2446-incremental-collab-saves/spec.md`; this page is the wire
reference for clients. The OpenAPI contract has the full shapes.

## Phase setting

`WGW_COLLAB_EPOCHS` (`config('wgw.collab.epochs')`, default off).

- **Off (phase 1).** Loads say `mode: "fold"`. A log client saves by folding
  (full base, `foldsThrough: 0`). Appends and compactions answer
  `409 epochs_disabled`. Old clients keep working unchanged.
- **On (phase 2).** Loads say `mode: "append"`. Old clients (`format=yjs`
  reads and full-state PUTs) get `409 client_outdated` on a document that has
  a log or is past `e0`.

## Routes

| Document | Load | Append | Fold / compact | Archive |
| --- | --- | --- | --- | --- |
| Docs, Sheets | `GET files/collaboration?path=…&format=yjs_log` | `POST files/collaboration/updates?path=…` | `PUT files/collaboration?path=…` | `GET files/collaboration/archive?path=…&epoch=…` |
| Notes | `GET notes/items/{id}?format=yjs_log` | `POST notes/items/{id}/updates` | `PUT notes/items/{id}` | `GET notes/items/{id}/archive?epoch=…` |
| Tasks | `GET tasks/items/{id}/text?format=yjs_log` | `POST tasks/items/{id}/text/updates` | `PUT tasks/items/{id}/text` | `GET tasks/items/{id}/text/archive?epoch=…` |

A PUT is a log fold only with the `X-Wgw-Collab-Epoch` header; without it the
PUT is today's full-state save.

## Frames

Every body is `uint16 BE header length | JSON header | parts`.

- **Load and archive (response).** Header: `epoch`, `parent`, `baseEtag`,
  `lastSeq`, `contentTag`, `compactedBytes`, `mode`, `baseLen`, `entries`
  (a list of entry lengths). Parts: the base, then each entry. ETag (load):
  `"<sha1 of base | ->.<epoch>.<lastSeq>"`. `If-None-Match` with it gives 304,
  unless the document is flagged as written outside (then 200 with
  `X-Wgw-External-Write: 1`). A Notes or Tasks load also sends
  `X-Wgw-Content-Tag`, the tag of the text the stored state was written from,
  as the legacy `format=yjs` read does: the header's `contentTag` names the
  stored text instead. A client checks the state against the text only when
  `X-Wgw-Content-Tag` equals the text tag it read (#2208).
- **Append and fold (request).** Header: `epoch`, `yjsLen`, and with text
  `textLen`, `textMatch` (required with text) and, for Notes and Tasks,
  `title`. Fold adds `foldsThrough`; a compaction adds `compactFrom` and
  `compactedBytes` and names the new epoch in `epoch`. Parts: the Yjs bytes,
  then the text (markdown, note body or task description).

## Preconditions and text

- Fold and compact need `If-Match` with the base tag (`baseEtag`, the quoted
  sha1 of the base) or `If-None-Match: *` for the first base; otherwise 428.
- Text is written only while `textMatch` names the stored text: Docs and Sheets
  use the sha256 hex of the markdown, Notes and Tasks the quoted
  `contentEtag`. Otherwise the response says `textWritten: false` with the
  current `contentTag`, and only the Yjs part lands.
- A write without text never moves the outside-write link, so an outside edit
  stays flagged until a write with text lands. While flagged, every write
  needs `X-Wgw-External-Write` naming the outside text it saw (`409
  external_write` otherwise).

## Limits

- One append: 256 KiB of Yjs bytes (`413 collab_update_too_large`).
- Log ceiling: max(8 MiB, 4 × base) and 4096 entries per epoch
  (`413 collab_log_full`); the client folds or compacts.
- Base: Docs 8 MiB, Sheets 16 MiB, Notes and Tasks 2 MiB
  (`413 collab_base_too_large`).

## Refusals

Log routes answer `application/problem+json` with `type`, `title`, `status`,
`detail`, `code` and `error` (the same as `code`). `409 epoch_changed` adds
`epoch` (the current one) and `archived`; `410 epoch_archive_gone` means the
archive was pruned.

## Retention

`wgw:collab:prune` runs daily: it keeps the newest 3 archives per document and
deletes an older one only past 30 days. It also removes log blobs no row names
once they are a day old.
