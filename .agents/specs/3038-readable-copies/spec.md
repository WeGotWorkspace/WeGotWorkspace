Source: #3038 (body-hash: 2ac33f36)

# Readable copies in collaborative state and caches

Technical translation of #3038 (part of #3030, milestone "Less plaintext at rest"). Written against `origin/main` on 2026-12-27. The decided design is in [docs/architecture/readable-copies.md](../../../docs/architecture/readable-copies.md).

## Goal

Every extra copy of notes, tasks, documents and events that #3038 lists gets a recorded decision. Copies that hold text nobody needs lose it now: the availability cache stores titles and locations only where an audience may see them, expired link-preview entries are swept from the default cache store, and the signaling sweep that enforces the 600 s `collab_messages` retention runs every five minutes. Copies that must stay (Yjs state, sidecars) wait for per-tenant keys in follow-up issues #3183 and #3184.

## Non-goals

- End-to-end encrypted collaboration.
- Building encryption or a key service (WeGotWorkspace/saas-infra#38).
- Any change visible in the UI: teammates, the public link and CalDAV free/busy get the same periods; link previews and live editing behave as before.

## Affected packages

- packages/api: `AvailabilityWeekCache`, `AvailabilityCalculator`, `AvailabilityPeriodFilter`, `AvailabilityCachePruner`, new `App\Support\Cache\ExpiredCacheEntryPruner`, `routes/console.php`, `bootstrap/app.php`.
- docs: `docs/architecture/readable-copies.md` (new), `docs/architecture/calendar-availability.md`, `packages/api/docs/calendars/availability.md`, `packages/api/docs/sql-schema.md`.

## Technical constraints

- The availability cache stays viewer-independent. Which calendars show details becomes part of the fingerprint, so a detail or include change is a miss, not a stale hit without titles.
- The cached entry must produce exactly the periods the unredacted read produces: redaction applies the filter's own rules (`kind` personal, not private, `details`, title cut, URL location dropped).
- The cache sweep handles the file and database stores; other drivers expire entries themselves. A file it cannot read (being written) is kept.

## Edge cases

- Entries written under the old key version (`availability:v2`) are never read again and are swept as they expire.
- An include change on a details calendar changes the detail set, so it is also a miss.
- `config('cache.default')` set to a driver without a sweep (redis, array): the command does nothing.
