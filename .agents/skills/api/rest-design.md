# REST API design (WeGotWorkspace)

Artifact-oriented routes for `/api/v1`. **Contract source:** `packages/api/openapi/openapi.json`.

## Principles

1. **Resources, not verbs** — nouns in path segments (`/files`, `/meetings/rooms`).
2. **Query params for file paths** — always `?path=/users/alice/doc.md`, never encoded path segments.
3. **Jobs as resources** — long-running admin work uses `POST …/jobs` + `DELETE …/jobs/{jobId}` (updates, search reindex).
4. **One room session API** — meet and file collab share `/rooms/{roomId}/participants|events|configuration|messages`.
5. **Access in OpenAPI** — every operation carries `x-wgw-access`: `guest` | `user` | `admin`.

## Route families

| Domain | Base | Notes |
|--------|------|-------|
| Files | `/files/*` | Replaces `/drive/*`. Listing, search, content upload/download, stars, collab document. |
| Meetings | `/meetings/rooms` | Room lifecycle; `roomId` is opaque (e.g. `daily-room`). |
| Room session | `/rooms/{roomId}/*` | Signaling + RTC config. File collab uses `roomId = f_{base64url(path)}`. |
| Search | `/search/results` | Unified search; download via `/search/results/{resultId}/content`. |
| Workspace | `/workspace/state` | Shell bootstrap (replaces `/home/state`). |
| Admin | `/admin/users`, `/admin/groups` | People and Teams. Settings, security policy, storage, updates, backups and search reindex are JMAP (`urn:wgw:jmap:admin`, `AdminJob` for async jobs), not REST (#3231). |

## Room IDs

| Channel | `roomId` | Logical `room` in JSON body |
|---------|----------|-----------------------------|
| Meet | Same as room code (`daily-room`) | Room code |
| File collab | `f_` + base64url(path) | Virtual file path |

PHP: `App\Services\Rtc\RoomIdCodec`  
TypeScript: `encodeFileRoomId()` in `packages/apps/src/lib/rtc/room-id.ts`

## Signaling HTTP mapping

| Legacy | New |
|--------|-----|
| `POST /meet/join` | `POST /rooms/{roomId}/participants` |
| `POST /meet/poll` | `GET /rooms/{roomId}/events?peerId=&since=` |
| `POST /meet/send` | `POST /rooms/{roomId}/events` |
| `POST /meet/leave` | `DELETE /rooms/{roomId}/participants/{participantId}` |
| `POST /meet/chat` | `POST /rooms/{roomId}/messages` |
| `GET /meet/rtc` | `GET /rooms/{roomId}/configuration` |

Collab used `/collab/*` with the same shapes; file paths now resolve to `f_*` room IDs.

## Role matrix testing

- OpenAPI `x-wgw-access` is enforced by `tests/Architecture/RoleAccessMatrixTest.php`.
- Fixtures: `tests/Support/WgwRoleFixtures.php` (bob = user, alice = admin).
- Backfill missing annotations: `node scripts/backfill-openapi-access.mjs`.

## Microsoft REST guidelines (applied)

- Nouns for resources; HTTP methods express actions.
- Stable error shape: the HTTP status plus a JSON body, see [Errors](#errors); target RFC 9457, see [Conventions](#conventions-decided-in-3085).
- Version prefix `/api/v1` (breaking replace — no legacy aliases).
- Prefer query parameters for filters and sub-resource selectors (`?path=`, `?search=`).
- Name a path parameter after its thing: `{projectId}`, `{taskId}` for an id, `{teamSlug}` for a slug. Values that are not an id keep their own name (`{username}`, `{token}`, `{name}`); the `path-parameter` rule in `tests/Support/Contract/SpecConventions.php` lists them. The name reaches generated clients and CLI options.
- Name fields and query parameters of our own in camelCase (`dbDriver`, `modifiedFrom`, `recoveryCodes`). OAuth and OpenID Connect fields keep their RFC names (`access_token`, `client_id`, `redirect_uris`); the `camel-case` rule lists them. When renaming, send and accept both names for one release, the old one marked `deprecated`.

## Conventions (decided in #3085)

New endpoints follow paging, lists, errors and preconditions now. Existing endpoints move over through the spec lint ratchet (#3084) and per-app cleanup, not in one go.

### Paging

- In: `limit` (positive integer, with a documented maximum) and `cursor` (opaque string from the previous page).
- Out: `nextCursor`, a string, or `null` on the last page. No `total` unless it is cheap and exact.
- No `offset`/`page`: items shift while a person pages.
- Incremental sync is a separate pattern, not paging: `since` (or a state token) in, the changes plus `newState` and `hasMoreChanges` out.
- The `paging` rule in `SpecConventions` enforces this; an old name (`offset`, `before`, `hasMore`, `nextBefore`) may stay one release, marked `deprecated`.
- A list that moves to JMAP (Epic #3216) pages through its `/query` instead: `position` and `limit` in, `total` out (RFC 8620 §5.5, shared `HandlesQueryArguments`). Do not add `cursor` paging to a REST list that is due to move; that work is thrown away when the route goes (#3134).

### Lists

A list response is an object with the items under `list`, plus the paging fields: `{ "list": [...], "nextCursor": "…" }`. A list the caller did not page (no `limit`) may leave `nextCursor` out. Do not use a name per resource (`devices`, `data`). A client or the CLI then reads every list the same way.

### Errors: RFC 9457 problem details

Every REST error under `/api/v1` is `application/problem+json` (RFC 9457, #3142). Protocol bodies keep their own shape, as listed in [Errors](#errors): JMAP (RFC 8620 problem details), OAuth on the MCP authorization endpoints, Sabre DAV XML, MCP tool errors and the installer wizard result.

| Field | Meaning |
|-------|---------|
| `type` | URI that names the problem kind; `about:blank` when the status says it all. |
| `title` | Short summary of the kind, the same for every occurrence. |
| `status` | The HTTP status code. |
| `detail` | A sentence for a person about this occurrence. |
| `code` | Extension: the stable machine code (`not_found`, `rate_limited`). Clients classify on the status and `code`. |
| `errors` | Extension, optional: every field error of invalid input (a `400`, as today), `{ "field": ["message"] }`. Today only the first message is sent. |
| `error` | Deprecated, one release: the old body's field (the same sentence as `detail`; the code on the realtime routes). |

The migration happens in phases, so no client breaks:

1. Done (#3142): every error body is problem details with `code`, and keeps `error` as a deprecated extension member; the realtime family has the same shape. A contract check fails a test whose `/api/v1` error is JSON on another content type.
2. Done (#3142): the web app reads `detail` (`apiErrorText`) and classifies on the status and `code`. The realtime callers read the code first.
3. `error` (and the realtime `message`) are dropped (#3146).

### Preconditions

- A resource that has versions sends its version as the `ETag` header on GET and on successful writes. Where the JSON body already carries `etag` (tasks, notes, contacts), both hold the same value.
- A precondition is **required** on writes to a resource that syncs to other devices or merges: notes, tasks, contacts and collaborative (Yjs) documents. A blind write there would silently overwrite another device's change.
- Elsewhere `If-Match` on `PUT`, `PATCH` and `DELETE` is optional.
- A precondition that does not match answers `412`, and nothing changes. A required precondition that is missing answers `428` (RFC 6585). Collaborative documents do this today. Notes, tasks and contacts answer `412` for a missing one; they move to `428` through the ratchet.
- An operation that can answer `412` or `428` declares `If-Match` (or the precondition header it takes) as a header parameter in the contract.

## Errors

Every API error is an exception that implements `App\Exceptions\RendersApiError`. `bootstrap/app.php` renders it in one hook. Do not add a render hook per exception class. New code throws one of the two families below instead of returning its own error array; where a response must be built by hand (a middleware that answers early), use `App\Http\Support\ApiProblem::response($status, $sentence, $code)`.

The body is problem details (above), built by `ApiProblem::body`. Two families send it:

- **`ApiHttpException`** (most routes). `detail` is a sentence and `code` names the case (status-derived when the thrower names none): `{ "type": "about:blank", "title": "Not Found", "status": 404, "detail": "File not found.", "code": "not_found", "error": "File not found." }`. Throw `new ApiHttpException($status, $sentence, $code)`; pass response headers such as `Retry-After` in its last argument. Laravel does not report it.
- **`RealtimeApiException`** (realtime routes: `/meetings/rooms*`, `/rooms/{roomId}/*` on the meet, collab and principal channels, and the collaborative document endpoints). `detail` is the sentence (the code when there is none) and `code` the machine code. For one release `error` keeps the code and `message` the sentence, because older realtime clients classify on `error`. Throw `new RealtimeApiException($status, $code, $sentence)`; rewrap a signaling failure with `RealtimeApiException::fromSignaling($e)`. Laravel still reports these (logging decision in `.agents/specs/1646-error-shape/plan.md`).

The catch-all hook gives any other exception on `api/*` the same body with a status-derived `code` (`server_error` for a 500, with a generic sentence unless `APP_DEBUG`).

Bodies that keep their own protocol shape and do not go through this hook: JMAP problem details (RFC 8620), OAuth errors on the MCP authorization endpoints (`{ error, error_description }`, RFC 6749), Sabre DAV XML, MCP tool errors, and the installer wizard result (`{ ok, error, error_code, state }`).

Internal signals stay internal: `JmapMethodException` and `FileNodeSetError` become JMAP method errors, and `RtcSignalingException` is always rewrapped by the realtime services. Do not make them implement `RendersApiError`.

## WebDAV

Unchanged at `/files/` on `routes/web.php` (Sabre). REST JSON lives under `/api/v1/files/*`.

## When adding endpoints

1. Add path + `x-wgw-access` to `openapi/openapi.json`.
2. Register route in `routes/api.php` with correct `wgw.auth` / `wgw.role` middleware.
3. Feature test under `tests/Feature/{Domain}/`.
4. Run `composer done-gate` and `pnpm --filter @wgw/openapi-types typegen`.
5. Run `pnpm run check:cli-names`. If the operation's command name clashes, add `x-wgw-cli` (see [CLI names](#cli-names)).

## CLI names

The `wegot` CLI derives a command from every operation in the served contract and every JMAP method in the session. It keeps no endpoint list of its own. The rules live in `tools/cli-names/names.mjs`:
- an item path gets `get`, `update`, `set` or `delete`;
- a collection gets `list` or `create`;
- a `POST` to a path nobody GETs is an action named after its last segment (`/projects/{projectId}/archive` → `projects archive`).

Next to `x-wgw-access`, an operation may carry `x-wgw-cli`:

| Value | Meaning |
|-------|---------|
| `false` | Not a command: sign-in plumbing, protocols the CLI speaks through helpers, endpoints only a browser or a meeting peer calls. |
| `{ "name": "files unstar" }` | This exact command path, when the derived one clashes or reads badly. |
| `{ "columns": ["title", "id"] }` | Default table columns: properties of the row. |
| `{ "rows": "items" }` | Where the rows are, when the answer has more than one array. A list answer `{ list, nextCursor }` needs none. |

Operations with `x-wgw-access: guest` or `guest-only` are not commands unless `x-wgw-cli` names them. A property may carry `"x-wgw-cli-default": "ulid"` (or `"uuid"`) when the client makes the id; the CLI then fills it in.

JMAP data types get their hints from `App\Services\Jmap\Capabilities\JmapCliHints`:
- `name`: the command group, for example `calendars events` for `CalendarEvent`;
- `columns`;
- `hidden`: a sync mirror or plumbing, not a command.

The session serves the hints, plus every method the session can call, under the vendor capability `https://wegotworkspace.org/jmap/methods`.

`pnpm run check:cli-names` runs in `ci:quality:api`. It fails when two operations, or two JMAP methods, get one name, or when a command is also a group (`files star` next to `files star delete`). It also fails when a table hint points at nothing: `rows` at a field the answer lacks or marks deprecated, or `columns` the row does not have (for a JMAP type, checked when the spec has its schema). A JMAP command whose name REST already has is listed, not failed: REST wins.
