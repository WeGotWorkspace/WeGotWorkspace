# Readable copies in collaborative state and caches

Besides the main data (calendar objects, cards, files), the app keeps a few extra copies of customer text for live editing and for speed. This page records, per copy, whether it is encrypted with the main data, kept for a shorter time, or dropped. Task #3038, part of #3030 (milestone "Less plaintext at rest"). Spec: [.agents/specs/3038-readable-copies/](../../.agents/specs/3038-readable-copies/spec.md).

The main data is not yet encrypted per customer: per-tenant keys are WeGotWorkspace/saas-infra#38. "Encrypt with the main data" therefore means a follow-up issue that waits for those keys, not crypto in the app today.

## Decisions

| Copy | Where | Lifetime | Decision | Why | Carried out in |
| --- | --- | --- | --- | --- | --- |
| Saved Yjs state of notes and tasks | `note_yjs_state.state`, `task_yjs_state.state` (wgw DB) | As long as the note or task (`ON DELETE CASCADE` on `calendarobjects`) | **Encrypt with the main data** | Holds the current title and text, but not deleted text (Yjs garbage collection is on). It cannot be derived from the ICS: it carries the CRDT ids a later client needs to continue the same document and merge offline edits. Its lifetime already matches the note or task. | #3183 |
| Docs and Sheets Yjs sidecars | Hidden `.{name}.yjs` next to the document on the files disk | As long as the document (`CollabSidecarMover` moves and deletes it with the document) | **Encrypt with the main data** | Same reason as above. It is an ordinary file next to its document, so the files-disk encryption must cover it. `doc_yjs_state` holds only hashes. | #3184 |
| Team availability week cache | File store `availability`, `storage/framework/cache/availability` | 5 minutes, expired files deleted hourly | **Drop what nobody may see** | A title or location is only ever shown for a personal calendar the owner set to "Title and location", for an event that is not private. The cache now keeps them only there, already cut to 200 characters and without URL locations. Every other occurrence is stored as time only. | `AvailabilityWeekCache::withoutHiddenDetails` |
| Link preview cache | Default cache store (`cache` table or `storage/framework/cache/data`): `link-preview:url:*` (page title, description, site name; 6 h) and `link-preview:issued:*` (pasted URL per user; 1 h) | Was: until the same key was read again, so in practice for good | **Shorten its life** | Neither store deletes an expired entry until the same key is read again, and these keys rarely are. An hourly sweep now deletes expired entries from the default store, so an entry lives at most its TTL plus an hour. The TTLs stay: the message itself keeps the preview it embeds. | `wgw:cache:prune-expired` (`ExpiredCacheEntryPruner`) |
| Live Yjs updates | `collab_messages.payload` (wgw DB) | 600 s retention, pruned on sampled requests and by `wgw:rtc:prune` | **Shorten its life** | Retention was only enforced on a sampled request in a busy room, or by the hourly sweep: a quiet room kept its last updates for up to an hour. The sweep now runs every five minutes. | `wgw:rtc:prune` schedule |

## Still readable after this

- Titles and locations of events on calendars whose owner chose to share them, for at most 5 minutes plus an hour in the availability cache. Teammates can read these anyway.
- Link preview text of public web pages, and the URL a person pasted, for at most 7 hours and 2 hours.
- Live Yjs updates, for about 10 to 15 minutes. Encrypting them is end-to-end encrypted collaboration, a later milestone.
- The saved Yjs state and sidecars, until #3183 and #3184 land.
