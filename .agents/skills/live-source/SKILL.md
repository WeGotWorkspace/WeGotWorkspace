---
name: live-source
description: Adding or changing a live source — something that wakes a browser when data changes (push type, server registry entry, client declaration, backup poll). Use before adding a push type, a poll, a setInterval or a useJmapStateChange call, and when a conformance test or the network-polls ratchet fails.
paths:
  - "packages/api/app/Services/Jmap/Push/**"
  - "packages/apps/src/lib/live/**"
  - "packages/apps/src/lib/jmap-client/push/**"
  - "tools/network-polls-ratchet.test.mjs"
---

# Live source

A live source is one wake-up path: the server says "this changed" on the JMAP push stream, the client pulls once. Design and decisions: `.agents/specs/2525-live-architecture/spec.md` (Epic #2525). Contract and tables: [docs/architecture/jmap-push.md](../../../docs/architecture/jmap-push.md).

## Rules

1. **No timer without a registry entry.** A repeating request is a bug unless push is down (`push-down`). A new `setInterval`, `*_POLL_*` / `*_TICK_*` / `*_INTERVAL_*` / `*_RESYNC_*` constant or `setTimeout` loop needs an entry with a gate in `tools/network-polls-ratchet.test.mjs`. The `always` budget there only goes down; a new source rings instead of polling.
2. **One hook.** Only `src/lib/live/` calls `useJmapStateChange`. Apps use `useLiveSource` (adapter-pulled: seat, backup poll, ring) or `useLivePull` (any other pull). Both read the declaration in `src/lib/live/sources.ts`.
3. **The state is cheap and opaque.** The server state comes from the same code as the pull, costs O(what the user can see), and carries no name, path or address.
4. **A source that rings often declares a gap.** Anything that can ring more than a few times a minute (comments, reactions) sets `coalesce.minGapMs > 0`; its pulls are JMAP POSTs that the request governor does not delay.

## Checklist for a new source

1. Run `pnpm run live:new -- <Name> --types TypeA,TypeB`. It writes the server class, its line in `WgwServiceProvider::PUSH_SOURCES`, the client declaration and a row in the server conformance test.
2. Fill in the server source: `state()`, `stateSource()`, `note()` (and `capability()` or `enabled()` if an app gate applies).
3. Record the type in the golden timeline (`JmapPushStateGoldenTest`, recorded with `WGW_GOLDEN_UPDATE=1`; explain the diff in the PR).
4. Replace the TODO write row in `PushSourceConformanceTest` with a write that must move the state for who can read it. A source that needs its own fixtures goes into `DEDICATED` with its test class.
5. Regenerate the OpenAPI type list and the types table: `php artisan wgw:jmap-push:docs`.
6. Declare the backup interval in `sources.ts` if the source has an adapter, and call `useLiveSource` / `useLivePull` from the app.
7. Run the two conformance tests (below) and the ratchets.

## The tests that hold a source to the contract

| Test | What it proves |
| ---- | -------------- |
| `packages/api/tests/Feature/Jmap/PushSourceConformanceTest.php` | every registered source is covered; its types are in the golden file; the empty state is stable; a write moves who can read it and never an outsider; no state carries a name, path or address |
| `packages/apps/src/lib/live/live-source.conformance.test.tsx` | per `LIVE_SOURCES` entry: it declares a bell; one ring is one pull; a burst inside the gap costs at most one more; unmount drops pending pulls; per adapter source: no backup poll while push is healthy, exactly one when it is down, stopped when it returns, nothing before the jitter in a hidden tab |
| `tools/live-source-callers.test.mjs` | no direct `useJmapStateChange`; client types exist on the server and every server type has a client source or a named other path |
| `tools/network-polls-ratchet.test.mjs` | every timer has a gate and a reason; the `always` budget |

Run: `cd packages/api && php vendor/bin/phpunit tests/Feature/Jmap/PushSourceConformanceTest.php`, `pnpm --dir packages/apps exec vitest run src/lib/live`, `node --test tools/network-polls-ratchet.test.mjs tools/live-source-callers.test.mjs`.

## Stable tests

The conformance tests use fake timers and compare state, never elapsed time. Do not add a bound that depends on how fast the machine is (see bug #2604).
