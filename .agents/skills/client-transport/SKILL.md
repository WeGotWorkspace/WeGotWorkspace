---
name: client-transport
description: Error contract for the client transport layer in packages/apps/src/lib/api — typed errors carrying an HTTP status, so the offline outbox can classify failures. Use when adding or changing calls in lib/api/wgw or error handling in lib/offline.
paths:
  - "packages/apps/src/lib/api/**"
  - "packages/apps/src/lib/offline/**"
---

# Client transport

`packages/apps/src/lib/api/` is the client transport layer. `packages/apps/src/lib/offline/` classifies the errors that leave it: a failed outbox mutation is transient, permanent (403 or 404), or a conflict. That choice decides whether the user sees a toast that keeps asking to try again later.

## Rule

An error that leaves the transport layer carries an HTTP status. A bare `Error` whose text the caller must interpret is not that contract.

- A real HTTP failure is an `ApiError` (`lib/api/api-error.ts`): `status: number` and, when the client parsed the `{ error, code? }` body, `code`. Throw `WgwRequestError(message, res.status)` for a plain WeGotWorkspace request, or a domain subclass (`ContactsRequestError`, `TasksRequestError`, `NotesRequestError`, `NotesVjournalRequestError`, `ThreadRequestError`, `MeetChatRequestError`, `DriveTransportError`, `DriveUploadPartRejectedError`, `ShareSessionError`, `CalendarImportError`, `CollabHttpError`, `HttpSignalingError`, `WgwSessionRenewalError`, and the module-private `AuthHttpError` in `http.ts`) when callers need to tell them apart. Check with `isApiError(error)` or `instanceof` on the subclass. `ApiError` sets no `name`; a subclass that had a name keeps it.
- A new error class for an HTTP failure extends `ApiError`. Do not re-declare `status` or `code` on the subclass: the build defines class fields, so a re-declared field resets the value `super()` set.
- `JmapRequestError` (`lib/jmap-client`) is the exception: a JMAP request can fail before any status exists, so its `status` is optional and it does not extend `ApiError`.
- A JMAP `/set` rejection has no HTTP status. `httpStatusFromFlushError` (`lib/offline/core/outbox-error-status.ts`) translates it. When a new `setError.type` is permanent, add it to that mapping. Do not add a regex at the caller.
- A condition that locally means "does not exist" or "no access", such as a failed path resolution, is also a status (`404` or `403`). Throw a typed error.

## Server outage: like offline

A server can be down while the device is online. The host then answers with a 502, 503 or 504 without the app's JSON body, or the request never gets an answer. Offline code treats both like a request that never reached the server (#3194):

- `wgwFetch` turns a host outage answer (`isServerOutageResponse` in `lib/api/api-error.ts`) into a `ServerUnavailableError` (an `ApiError` with that status) and takes the tab offline (`reportServerOutage`). The app's own 503s carry JSON and a `code`, so they stay ordinary `ApiError`s.
- Reads (GET, HEAD) and JMAP calls wait at most `RESPONSE_HEADERS_TIMEOUT_MS` for response headers; then they fail like a network error. Other writes have no timeout, since a backup or an import may take long.
- A cache fallback or an outbox decision asks `isServerUnreachableError` (`lib/offline/core/browser-online.ts`), not `isFetchNetworkError`. That one stays for the low-level "no answer at all" check.
- The reachability probe asks the API's `/health`, not the app shell, so a host that still serves the app while the API is down counts as unreachable.
- `useConnectivity().offlineReason` is `"server"` when the device is online but the server is not; the account marker then says "Server unreachable".

## Live updates: the doorbell pattern

A list that follows other people's changes does not poll on a timer. The JMAP push stream rings when its push type changes, and the app then pulls its `/changes` feed once; a backup poll runs only while push is down, and a short fast poll only while a WebRTC peer is connecting. Use the shared pull (`lib/live/use-push-pulled-list.ts`, request helpers in `lib/live/wgw-feed-request.ts`) and declare only the client, the push type and the backup poll. See [Doorbell pattern](../../../docs/architecture/jmap-push.md#doorbell-pattern). A new timer (`*_POLL_*` / `*_TICK_*` / `*_INTERVAL_*` / `*_RESYNC_*` constant, `setInterval` or `setTimeout` loop) needs a gate and a reason in `tools/network-polls-ratchet.test.mjs`, or CI fails. For a new live source (push type, declaration, conformance tests, `pnpm run live:new`) follow [live-source](../live-source/SKILL.md).

## Failures without an HTTP status

Not every failure has a status. These stay out of `ApiError` on purpose, so the outbox keeps them in the transient bucket. Each sets no `name`, so `String(error)` reads as it did when it was a bare `Error`:

- `UnexpectedApiResponseError` (`lib/api/api-error.ts`): the server answered, but the client cannot use the answer. A body that is not JSON (`wgwReadJson`, the auth token response), a missing field the contract promises (created id, `blobId`, new state, `access_token`, download ticket URL, the FileNode capability), or a record that cannot be read back right after a write.
- `WgwGuestSessionMissingError` (`wgw/guest-session-missing-error.ts`): a guest request with no usable share session in this tab. No request was sent.
- `WgwAppDisabledError` (`wgw/app-disabled-error.ts`): the app is turned off in settings, so its bootstrap stops.
- `ContactSetRejectedError` (`wgw/contacts-set.ts`): a `Contact/set` SetError other than `stateMismatch`, with `setErrorType`.
- `JmapSetItemError`, `JmapMethodError` (`lib/jmap-client`) for JMAP method-level failures; see the `/set` rule above.

Pick one of these, or a domain class next to the call, for a new failure with no status. Do not throw a bare `Error` for it.

## Bare `Error` in `lib/api`

A bare `throw new Error(` is left only for a programmer or input assertion: a guard that fails before any request is sent, or an unreachable fallback. Each was reviewed (#1646):

- `drive.ts`: `GUEST_STRUCTURE_UNAVAILABLE` (4) and `GUEST_UPLOAD_UNAVAILABLE` (2), a guest operation the UI does not offer.
- `http.ts`: sign-in and password-reset argument guards (empty username or password, empty identifier, empty reset token, password shorter than 10 characters). The forms validate first; these keep the module safe when called directly.
- `admin.ts` `fetchAdminLiveBootstrap`: the line after the retry loop, which the loop never reaches (its last attempt rethrows).
- `drive-create-keep-both.ts`: the keep-both loop ran out of attempts. Each attempt picks a name that the fresh sibling list says is free, so only a server that keeps answering `alreadyExists` gets here.
- `auth-token.ts`: missing credentials in the authenticated Storybook parity story.
- `create-workspace-source.ts` `mocksNotInBuild`: the stand-in for a mock factory in a production build. The live API is always on there, so it never runs.

## Do not classify on the message

Never classify a failure from the contents of `error.message`. The regex fallback in `isPermanentOutboxFailure` (`lib/offline/core/outbox-store.ts`) exists only for outbox rows already stored in IndexedDB before `lastStatus` existed. It is a migration path. Do not copy it, and do not widen it.

**Lint:** `messageClassificationRules` in [`packages/apps/eslint.config.js`](../../../packages/apps/eslint.config.js) fails CI in `lib/api/**` and `lib/offline/**` (tests excluded) when code calls `.includes`, `.startsWith`, `.match` and similar on `.message` or an outbox row's `.lastError`, runs a regex `.test`/`.exec` on them, or does either on a local named like a message (`message`, `msg`, `*Message`). It does not follow every alias, so review still applies. Reviewed exceptions carry an `eslint-disable-next-line no-restricted-syntax` with a reason:

- `isPermanentOutboxFailure` — the migration path above.
- `isFetchNetworkError` (`lib/offline/core/browser-online.ts`) — a fetch that never reached a server has no HTTP status; the browser's `TypeError` text is the only signal.

## Why the status matters

Without a status, a mutation for a file the server has already removed lands in the transient bucket. The client retries it without end, and the toast keeps saying to try again later.

## REST that stays

Some REST in this layer is intentional. Do not treat these calls as unfinished JMAP work:

- Guest shares (`createGuestWgwDriveOperations`). A guest has no principal. REST parity is the decision in [#990](https://github.com/WeGotWorkspace/wegotworkspace/issues/990).
- Docs and chat images read `/files/content?id=`: their access comes from the doc's share or the channel, which FileNode visibility does not model (#3222).
- `/files/node` resolves a path to a node id for links and Docs until [#1751](https://github.com/WeGotWorkspace/wegotworkspace/issues/1751).
- `/jmap/upload` and `/jmap/download` are the RFC 8620 blob endpoints. Those calls are JMAP.

This skill covers the boundary between `lib/api` and `lib/offline`. It does not cover general error handling in the UI.
