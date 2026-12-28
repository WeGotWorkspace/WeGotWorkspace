# Readable copies in collaborative state and caches

Derived from [spec.md](./spec.md). One PR; the follow-ups are separate issues.

## Goal

Record a decision per copy and carry out the ones that need no per-tenant key. See spec.md, Goal.

## Budget

Adds one cache miss per availability owner after a detail or include change, one hourly sweep of the default cache store, and runs the signaling sweep twelve times as often (three small deletes per run). Displaces stored event titles and locations nobody may see, expired link-preview entries, and collab updates of quiet rooms.

## Non-goals

- See spec.md, Non-goals.

## What exists

- The availability cache stores every occurrence with title and location; the filter decides later. `path: packages/api/app/Services/Calendars/Availability/AvailabilityPeriodFilter.php`
- Titles and locations are shown only for personal, non-private occurrences of a calendar set to `details`. `path: packages/api/app/Services/Calendars/Availability/AvailabilityPeriodFilter.php`
- Laravel's file and database cache stores delete an expired entry only on a read of the same key. `path: packages/api/vendor/laravel/framework/src/Illuminate/Cache/DatabaseStore.php` (`get`, `forgetIfExpired`)
- Link previews cache under `link-preview:url:*` (6 h) and `link-preview:issued:*` (1 h) in the default store. `path: packages/api/app/Services/LinkPreviews/LinkPreviewService.php`
- `collab_messages` retention is 600 s, enforced by a sampled request-time prune and by `wgw:rtc:prune`. `path: packages/api/app/Services/Rtc/Signaling/RtcSignalingPolicy.php`, `packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php`
- `note_yjs_state` and `task_yjs_state` cascade with their calendar object. `path: packages/api/database/migrations/wgw/2026_10_15_000620_wgw_create_note_yjs_state.php`
- Docs sidecars move and die with their document. `path: packages/api/app/Services/Collab/CollabSidecarMover.php`
- Clients create `Y.Doc` with garbage collection on (no `gc: false`), so saved state holds no deleted text. `path: packages/apps/src/lib/collab/docs-collab-persistence.ts`

## Considered

- Availability: putting the viewer's detail level in the key, or dropping titles from the cache entirely and reading them per request. Rejected: the first multiplies entries per viewer, the second re-reads every calendar on each call. The detail-calendar set in the fingerprint keeps one entry per owner and week.
- Link previews: shortening the 6 h TTL. Rejected as the main measure: entries outlived their TTL indefinitely because nothing swept them, so a sweep is what bounds the lifetime. Forgetting the issued entry when a message embeds it was rejected: a retried send needs it.
- `collab_messages`: encrypting payloads. That is end-to-end encrypted collaboration, a non-goal.
- Yjs state: deriving it from the ICS. Rejected: the CRDT ids cannot be rebuilt, so later clients would start a new document and offline merges would become prompts.

## Affected packages

- packages/api, docs

## Dependencies

1. Chunk `a-copies` (this PR).
2. #3183 and #3184 wait for WeGotWorkspace/saas-infra#38.

## Open decisions

None — every choice for this work is made.

## Invariants

- Teammates and the public link see the same periods from a cache hit as from a fresh read. Proof: `path: packages/api/tests/Feature/Calendars/AvailabilityCacheTest.php` assertion `test_a_cache_hit_shows_the_same_details_as_the_read`.
- A detail change shows titles on the next call. Proof: `path: packages/api/tests/Feature/Calendars/AvailabilityCacheTest.php` assertion `test_turning_details_on_misses_the_cache_and_shows_the_title`.
- Live cache entries survive the sweep. Proof: `path: packages/api/tests/Feature/Cache/ExpiredCacheEntryPrunerTest.php` assertion `test_the_file_store_loses_expired_and_old_unreadable_entries_and_keeps_live_and_recent_ones`.
