# Draft — Drive local-first upload (Goal → Epic → 3 Tasks)

> Filed 2026-10-21: Goal #1498, Epic #1499, Tasks #1500 (API), #1501 (client), #1502 (UI). GitHub is now the source of truth; this file is history.
> Spike findings that motivate this are summarized under **Context** in the Epic.
> Revision 6: chunked upload via RFC 9404, Uploads view end state; no open points left. Revision 5: closed tab, sign-out, moved target folder, stepper dialog, error classes. Revision 4: server-full handling added. Revision 3: open questions resolved (see **Decisions** on the Goal); local copy after upload follows the device offline threshold.

---

## Goal — Uploads show up in Drive right away and finish reliably, even offline or on small hosts

**Labels:** `type:goal`, `area:drive` · **Status:** Identified · **Milestone:** none

### Outcome

Files I add to Drive appear in the folder right away and upload on their own in the background, even when I'm offline or my server only accepts small requests.

### Who it's for

Signed-in Drive users, including people on a phone or a flaky connection, and self-hosted admins on shared hosting with low upload limits.

### Success looks like

- A file I drop or pick appears in the folder at once, before it has reached the server
- Each file being uploaded shows its own progress, right where the file is in the list or grid
- While anything is still uploading, waiting, or failed, Drive shows an **Uploads** entry in the sidebar that lists all of it, across folders. The entry goes away once everything is done
- I can keep working, change folders, or close and reopen the tab, and the uploads keep going and finish. With no tab open nothing uploads, but everything picks up where it was when I open Drive again
- If I sign out while files are still waiting, I'm told they will be removed from this device and can choose to wait instead
- Files I add while offline upload by themselves when I'm back online
- A file larger than my server accepts in one request still uploads, without the admin changing PHP settings
- If files I add have the same names as files already in the folder, I'm asked once for the whole batch what to do
- When a batch needs my input (name conflicts, server space, keeping large files offline), I answer it in one short step-by-step dialog, not a row of separate pop-ups
- After upload, small files stay available offline like any other small file. For files above my device's offline size limit, I'm asked once per batch whether to keep them on this device or remove the local copy
- If the server looks too full for a batch, I'm warned before it starts. If it fills up during uploads, the uploads pause and say why, instead of retrying forever
- A file that cannot upload says why on that file, and stays in Uploads until I retry or remove it. The app never says "Uploaded" for something that didn't reach the server

### Non-goals

- Upload a whole folder — sibling Goal [#1040](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/1040) (builds on this queue)
- Download a folder — sibling Goal [#1041](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/1041)
- Single-file upload, browse, and organize — fulfilled in [#379](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/379)
- Editing or previewing a file before its upload has finished
- Faster uploads by sending several files at once
- Uploading while no tab of the app is open
- Uploads by guests through a share link, and uploads from other apps (Mail attachments, Docs images). They can adopt the same queue later
- Design language / suite consistency as its own Goal — constraint, not a separate outcome

### Decisions

- **Same name:** one dialog per batch with *Replace*, *Keep both* (`name (1).ext`), *Skip*. The choice is stored with each queued file and applied again if a conflict only shows up at upload time (stale offline listing). No second dialog.
- **Global progress bar:** removed. Replaced by an **Uploads** sidebar entry that lists every pending, uploading, and failed file across folders, and disappears when the queue is empty.
- **Large files:** always stored locally first. Only exception: not enough storage space. Then the file uploads directly and the user is told it won't survive going offline or a reload.
- **Local copy after upload:** the same device offline rule as for files already in Drive applies (Settings → Offline: keep files up to 8 MB by default). Files the rule keeps on its own become a normal automatic offline copy, with no re-download. For every file the rule would *not* keep (larger than the limit), one dialog per batch, shown right after the conflict dialog, asks once for all of them: *Remove from this device* (default) or *Keep available offline*. Keeping makes them a manual offline copy, the same as pinning. Reason: the user may well want a just-uploaded batch offline on this device, and it should never be thrown away without asking. (If the user switched *Make files available offline* off, the rule keeps nothing on its own, so every file falls under the dialog.)
- **Failed files:** stay in the queue, and keep the Uploads entry visible, until the user retries or removes them.
- **Server full:** the server reports free space via JMAP Quota. Each batch is checked up front (batch + rest of queue vs free space) with a warning. A full server during upload pauses the whole queue. A per-tenant soft limit for shared hosting is a later follow-up (see the Epic).
- **Closed tab:** uploads run while any tab of the app is open, and resume when the app is opened again. No service-worker background upload. Closing the last tab with uploads running shows the browser's leave warning.
- **Sign-out:** with items in the queue, sign-out warns ("5 files are still waiting to upload. Signing out removes them from this device.") with *Wait* (opens Uploads) or *Sign out anyway*, which wipes them with the rest of the offline data.
- **Target folder changes:** queued files follow their folder by id, so a moved or renamed folder still receives them. If the folder is trashed or deleted, the file fails with "target folder no longer exists" and offers *Choose another folder* or *Remove*.
- **Batch questions:** one stepper dialog (step dots like the installer) with only the steps that apply, in this order: server space → name conflicts → keep offline. No dialog when no step applies.
- **Scope of the Uploads view:** this device only.
- **Concurrency:** one file at a time.
- **Chunked protocol:** standard JMAP Blob Management (RFC 9404, `urn:ietf:params:jmap:blob`). Each part is a normal `/jmap/upload` below the host limit; `Blob/upload` then concatenates the parts into one `blobId`. No custom protocol.
- **Uploads view when the queue empties:** stays open with an "All uploads are done" state and a link to the last batch's folder. The sidebar entry disappears once the user navigates away.
- **"Don't ask again" for keep offline:** not now. Revisit if the question turns out to be annoying.

### Delivery (maintainers)

- Epic: _TBD_

---

## Epic — Local-first, chunked Drive uploads

**Labels:** `type:epic`, `area:drive` · **Parent goal:** _the Goal above_

### Context (spike findings)

- Signed-in uploads go straight to `POST /jmap/upload`: one request per file, whole file in the body, no chunking (`drive-jmap.ts` `uploadFileNodes`). Progress only advances when a file finishes, so one large file sits at 0% and jumps to 100%.
- The 1 MB chunked path (`drive.ts` `uploadFiles`, resumable fields) is only used by guest sessions.
- The outbox is a fallback only: used when `navigator.onLine` is false or the request has a network error. Files are base64-encoded into a JSON string (+33% size, whole file decoded in memory with a per-byte loop).
- Queued uploads are invisible: the hybrid layer returns the cached listing without the new file, `offlinePendingSyncIds` only covers existing entries, yet the UI toasts "Uploaded N files".
- The outbox is flushed only after bootstrap or offline sync, one file at a time, with no progress.
- `maxSizeUpload` is a fixed config value (`WGW_JMAP_MAX_SIZE_UPLOAD`, default 25 MB). It does not reflect `post_max_size`, `upload_max_filesize`, or `memory_limit`. On a host with `post_max_size = 8M`, a 10 MB file is sent in full and then fails. The controller also reads the whole body into memory.
- If a file with the same name already exists, `uploadFileNodes` updates that node's blob without asking.
- There is no storage quota: no per-user limit and no JMAP Quota capability. Only WebDAV reports space (`FlysystemDirectory::getQuotaInfo`, from `disk_free_space`). A blob write on a full disk most likely ends as a 500, which the client would retry forever. On shared hosting, `disk_free_space` often reports the whole disk, not the account's hosting quota.

### Scope

- **API (`packages/api`):** report the upload limit the host really enforces; chunked upload via RFC 9404 `Blob/upload` concatenation of parts that each stay below that limit; free space via JMAP Quota and a clear "server full" error.
- **Offline layer (`packages/apps/src/lib/offline/drive`):** a durable upload queue that stores `Blob`s (not base64), a placeholder entry in the directory cache per queued file, a conflict policy and a keep-offline choice per batch, hand-off of the uploaded `Blob` to the offline content store, one sequential uploader across tabs, resume after reload.
- **UI (`packages/apps/src/drive-core`):** a progress ring on each file in list and grid, a batch stepper dialog (space, conflicts, keep offline) built on a new shared step-dots dialog primitive, an **Uploads** sidebar entry and view, per-file error states, and the global floating progress bar removed.

### Slices

- [ ] Task A — API: effective upload limit, RFC 9404 Blob/upload concatenation, JMAP Quota
- [ ] Task B — Client: local upload queue with placeholders, conflict policy, and a sequential background uploader
- [ ] Task C — UI: per-file progress, batch stepper dialog, Uploads sidebar view, sign-out warning, retire the global bar

Order: A and B can run in parallel (B can use whole-file upload until A lands). C needs B.

### Out of scope

- Folder upload (#1040). B's queue model is built to take it later (parents referenced by id)
- Resumable downloads
- End-to-end encryption of queued files (#349)
- Uploading several files at once (decided: sequential)
- Per-tenant quotas and a storage indicator (see follow-up idea below)
- Background upload with no tab open (service worker Background Sync / Background Fetch)
- Guest share-link uploads and uploads from other apps

### Follow-up idea (not in this Epic)

A storage quota indicator in the suite, plus an optional manual **soft limit** set by the admin at SabreDAV storage level. The suite would use it whenever the host cannot report a real per-tenant quota (typical on shared hosting, where `disk_free_space` shows the whole disk). Task A's Quota source should be built so this limit can plug in later without changing the client.

### Done when

- Every "Success looks like" signal on the parent Goal can be checked in a real browser against a host with `post_max_size = 8M`
- No upload path base64-encodes file bytes
- Apps and API done gates are green

---

## Task A — API: effective upload limit, RFC 9404 blob concatenation, JMAP Quota

**Labels:** `type:task`, `area:drive`, `area:platform` · **Parent:** _the Epic above_

### Acceptance criteria

- [ ] The JMAP core capability `maxSizeUpload` reports the smallest of the config value, `post_max_size`, and `upload_max_filesize` (0 or unlimited values ignored)
- [ ] The session advertises `urn:ietf:params:jmap:blob` (RFC 9404) with `maxSizeBlobSet` as the total file limit and `maxDataSources` high enough for a large file split into parts of `maxSizeUpload`
- [ ] `Blob/upload` accepts `data` as a list of `{ blobId }` sources (parts uploaded through `/jmap/upload`) and returns one new `blobId` holding their concatenation. The result can be used in `FileNode/set` like any other blob
- [ ] Assembly streams to storage. The whole file is never held in PHP memory, and a part blob used only by this assembly is deleted once appended, so a file never needs twice its size on disk
- [ ] Re-uploading a part that already exists is harmless (blobs are content-addressed), so a retry after a dropped connection is safe
- [ ] A `Blob/upload` that references an expired or unknown part fails with `blobNotFound` naming that part, so the client can re-upload just that part
- [ ] Part blobs expire under the existing blob TTL rules and are cleaned up
- [ ] Other RFC 9404 methods (`Blob/get`, `Blob/lookup`) are optional for this task; advertise only what is implemented
- [ ] The session advertises `urn:ietf:params:jmap:quota` (RFC 9425), and `Quota/get` returns used and free storage for Drive files (source: `disk_free_space` for now, behind one interface so a configured soft limit can replace it later)
- [ ] `Blob/upload` checks the total size against free space before assembling, and refuses with `overQuota` if it does not fit (the client also checks `Quota/get` before sending any part)
- [ ] A write that fails for lack of space (`/jmap/upload` of a part, or assembly) returns 507 with a JMAP problem body, never a generic 500. `FileNode/set` uses the `overQuota` SetError
- [ ] Too-large requests return the RFC 8620 `limit` problem, with no HTML warning leaking (covers the `WgwOversizedPost` path)
- [ ] OpenAPI is updated; feature tests cover limit derivation, concatenation order, duplicate parts, an expired part (`blobNotFound`), expiry cleanup, Quota/get, the `overQuota` refusal, and the 507 path

### Non-goals

- Changing the guest chunked path (`/files/content` resumable), beyond optionally sharing its assembly code
- A custom upload protocol: RFC 9404 covers it
- Server-side parallel assembly or deduplication per chunk
- Per-user or per-tenant quotas and an admin soft limit (follow-up idea)

---

## Task B — Client: local upload queue with placeholders, conflict policy, and a sequential uploader

**Labels:** `type:task`, `area:drive` · **Parent:** _the Epic above_

### Acceptance criteria

**Queue and placeholders**

- [ ] Picking or dropping files writes each one as a `Blob` to a dedicated IndexedDB upload store, online or offline
- [ ] Every queued file belongs to a batch (one pick or drop), and the batch stores the user's conflict choice: `replace | keep_both | skip`
- [ ] The batch also stores one keep-offline choice for the files the device offline rule would not keep on its own: `remove | keep`
- [ ] A queued file references its target folder by FileNode id, which may be a temporary local id, never by a resolved path. This prepares folder upload (#1040) to add folder-creation items later without changing the model
- [ ] Each queued file immediately gets a placeholder entry in the Drive directory cache (status `queued | uploading | failed`), so it appears in the listing
- [ ] The queue exposes a subscription the UI can use: all items across folders, with status, bytes done and total, and error

**Uploader**

- [ ] One background uploader per account drains the queue strictly one file at a time, holding a cross-tab lock (`lib/offline/core/cross-tab-lock.ts`) so only one tab uploads
- [ ] When the session advertises `urn:ietf:params:jmap:blob` (Task A), a file larger than `maxSizeUpload` is sent as parts of at most `maxSizeUpload` through `/jmap/upload`, then joined with `Blob/upload`. Otherwise, or for small files, one request per file
- [ ] The uploader reports byte-level progress per file (per part, or `XMLHttpRequest.upload.onprogress` for single requests)
- [ ] The queue item stores the `blobId` of every part that has been uploaded. After a reload or reconnect, unfinished uploads resume from the next part. If `Blob/upload` reports a part as `blobNotFound` (expired), only that part is sent again
- [ ] At upload time, a name conflict is resolved with the batch's stored choice. `keep_both` picks the next free `name (n).ext`; `skip` removes the item and its placeholder
- [ ] On success, the placeholder is replaced by the real FileNode entry
- [ ] On success, the stored `Blob` is handed to the offline content store under the final path (after any `keep_both` rename), not downloaded again:
  - size ≤ `maxFileSizeBytes` and content sync on → automatic offline copy (`source: "auto"`)
  - size over the limit, or content sync off, with batch choice `keep` → manual offline copy (`source: "manual"`, same as pinning)
  - otherwise → the `Blob` is deleted
- [ ] The device setting is read when the upload finishes, not when the file was queued

**Storage and errors**

- [ ] Before queuing, the client checks storage space with `navigator.storage.estimate()`. If there isn't enough room, that file uploads directly without a local copy, and is marked so the UI can say it won't survive going offline or a reload
- [ ] The client calls `navigator.storage.persist()` the first time it queues an upload
- [ ] Uploads run only while a tab of the app is open; on the next app start the uploader resumes on its own
- [ ] The queue exposes whether it has items, for the sign-out warning and the browser leave warning. Sign-out still wipes the queue together with the rest of the offline data
- [ ] Every queue item stores its size, so the queue total can be summed without reading file contents
- [ ] When a batch is added, the client compares batch size + remaining queue size with free space from `Quota/get` (fresh when online, last known value with its age when offline) and exposes the result for the UI warning
- [ ] Errors are classified per file: `too_large`, `quota` (device), `server_full`, `auth` (401 only), `forbidden` (403, e.g. write access revoked; not retried, no sign-in), `target_missing`, `transient` (retried with backoff), `permanent`
- [ ] A queued file whose target folder was moved or renamed still uploads into that folder (resolved by id). If the folder was trashed or deleted, the file fails with `target_missing`, and can be re-targeted to another folder or removed
- [ ] `server_full` (507 / `overQuota`) is never retried with backoff. It pauses the whole queue, and the queue resumes on *Retry* or when `Quota/get` reports enough space for the next file
- [ ] Failed items stay in the queue, with their stored `Blob`, until the user retries or removes them. Nothing is dropped automatically
- [ ] The existing outbox `op: "upload"` payload is migrated or drained and removed. No code path base64-encodes file bytes
- [ ] Vitest covers queueing, placeholder lifecycle, conflict policies at queue and at upload time, the three hand-off outcomes (auto / manual / delete), the space pre-check, the `server_full` pause and resume, `forbidden` and `target_missing` (including re-targeting), resume on app start, the cross-tab lock, resume, quota fallback, error classification, and failed items persisting

### Non-goals

- UI (Task C), beyond what the listing needs to render placeholders
- Folder upload (#1040) itself
- Uploading more than one file at a time

---

## Task C — UI: per-file progress, batch conflict dialog, Uploads sidebar view

**Labels:** `type:task`, `area:drive` · **Parent:** _the Epic above_

### Acceptance criteria

**In the folder**

- [ ] Queued and uploading files render in list and grid view, with a progress ring in the same slot as the offline download control (`DriveOfflinePinButton`)
- [ ] The ring shows real percent, with an accessible name and live updates for screen readers (e.g. "Uploading report.pdf, 42%")
- [ ] Queued files show a distinct "waiting" state. Files waiting while offline say so
- [ ] Failed files show an error state with the reason, plus *Retry* and *Remove*
- [ ] *Retry* on an `auth` failure first sends the user through sign-in, then resumes the queue
- [ ] Files that uploaded directly without a local copy (quota fallback) say they won't survive going offline or a reload
- [ ] Actions that need the file on the server (share, move, rename, open) are disabled for placeholder entries, with an explanation

**Batch stepper dialog**

- [ ] A new shared primitive: a dialog with step dots, Back / Next, and a final action. It reuses the installer's step dots (`InstallerStepDots` in `installer-layout.tsx`), extracted into a shared component that the installer then uses too
- [ ] When a batch is added, the dialog shows only the steps that apply, in this order: server space → name conflicts → keep offline. With one step the dots are hidden. With none, no dialog appears
- [ ] *Cancel* on any step drops the whole batch; nothing is queued. The final action (*Upload*) queues it with all answers
- [ ] Keyboard and screen reader: focus moves to each step's heading, the dots announce "Step 2 of 3", Escape cancels

*Step: server space*

- [ ] Shown when the pre-check says the batch won't fit. States the space needed and free (e.g. "These 12 files need 1.4 GB; the server has 800 MB free"), with *Add anyway* or *Cancel*. Offline, it says the free space may be out of date

*Step: name conflicts*

- [ ] Shown when the batch has names that already exist in the target folder (per the known listing). Lists them and offers *Replace*, *Keep both*, *Skip* for the whole batch

*Step: keep offline*

- [ ] Shown when the batch has files the device offline rule would not keep on its own (larger than the limit; every file if *Make files available offline* is switched off). Names the limit (e.g. "larger than 8 MB"), lists or counts the files, and asks once for all of them: *Remove from this device* (default) or *Keep available offline*
- [ ] Files the rule keeps on its own become automatic offline copies without asking. Files that fell back to direct upload (no local copy) are left out
- [ ] After upload, kept files show the normal "available offline" state; removed ones show the normal "make available offline" control

**Other states**

- [ ] When the queue is paused because the server is full, the Uploads entry and view say so, with *Retry*
- [ ] A `target_missing` file offers *Choose another folder* (folder picker) and *Remove*
- [ ] Signing out with items in the queue shows the warning dialog with *Wait* (opens Uploads) and *Sign out anyway*
- [ ] Closing the last tab while uploads are running triggers the browser's leave warning

**Uploads sidebar entry and view**

- [ ] The Drive sidebar shows an **Uploads** entry, next to Starred and Trash, whenever the queue has items. It shows a count, and an error badge when any item has failed
- [ ] The entry disappears when the queue is empty. Failed items keep it visible until retried or removed
- [ ] Opening it shows every queued, uploading, and failed file across folders, with its target folder, progress, status, and *Retry* / *Remove* where they apply. *Retry all failed* is available
- [ ] When the view is open and the queue empties, it stays open with an "All uploads are done" state and a link to the last batch's folder. The sidebar entry disappears once the user navigates away

**Removed**

- [ ] The floating global progress bar (`drive-floating-upload` / `UploadProgress`) is removed from Drive
- [ ] The toast no longer says "Uploaded N files" at queue time. It says "Added N files" (or similar), and only confirms upload once done

**Quality**

- [ ] Storybook stories cover queued, uploading, offline-waiting, failed, and quota-fallback in list and grid, the stepper dialog with each combination of steps, the paused-server-full and target-missing states, the sign-out warning, and the Uploads view, in light and dark
- [ ] WCAG checks pass for the ring, the stepper dialog, the sign-out warning, the sidebar badge, and the error states

### Non-goals

- Pausing or reordering the queue
- Showing uploads from other devices
- Upload status outside Drive (e.g. the suite-wide offline indicator)

---

## Remaining open points

None. All questions from the spike review are resolved under **Decisions** on the Goal.
