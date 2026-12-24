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
| Admin jobs | `/admin/update-jobs`, `/admin/search/jobs` | Async admin operations. |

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
- Stable error shape: the HTTP status plus a JSON body, see [Errors](#errors).
- Version prefix `/api/v1` (breaking replace — no legacy aliases).
- Prefer query parameters for filters and sub-resource selectors (`?path=`, `?search=`).

## Errors

Every API error is an exception that implements `App\Exceptions\RendersApiError`. `bootstrap/app.php` renders it in one hook. Do not add a render hook per exception class. New code throws one of the two families below instead of returning its own error array.

The body is JSON with the HTTP status:

| Field | Type | Meaning |
|-------|------|---------|
| `error` | string, always | See the two families below. |
| `code` | string, optional | Stable machine code, such as `not_found`, `bad_request`, `forbidden`, `rate_limited`. Clients classify on the status and `code`. |
| `message` | string, optional | Realtime family only: a sentence for a person. |

Two families send this body:

- **`ApiHttpException`** (most routes). `error` is a sentence and `code` names the case: `{ "error": "File not found.", "code": "not_found" }`. Throw `new ApiHttpException($status, $sentence, $code)`; pass response headers such as `Retry-After` in its last argument. Laravel does not report it.
- **`RealtimeApiException`** (realtime routes: `/meetings/rooms*`, `/rooms/{roomId}/*` on the meet, collab and principal channels, and the collaborative document endpoints). `error` is the machine code, `code` repeats it, and `message` is an optional sentence: `{ "error": "auth_required", "code": "auth_required", "message": "Sign in to join document collaboration." }`. The realtime clients read `error` first, so its value stays a code. Throw `new RealtimeApiException($status, $code, $sentence)`; rewrap a signaling failure with `RealtimeApiException::fromSignaling($e)`. Laravel still reports these (logging decision in `.agents/specs/1646-error-shape/plan.md`).

The catch-all hook gives any other exception on `api/*` the `ApiHttpException` body with a status-derived `code` (`server_error` for a 500, with a generic sentence unless `APP_DEBUG`).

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
- a `POST` to a path nobody GETs is an action named after its last segment (`/projects/{project}/archive` → `projects archive`).

Next to `x-wgw-access`, an operation may carry `x-wgw-cli`:

| Value | Meaning |
|-------|---------|
| `false` | Not a command: sign-in plumbing, protocols the CLI speaks through helpers, endpoints only a browser or a meeting peer calls. |
| `{ "name": "files unstar" }` | This exact command path, when the derived one clashes or reads badly. |
| `{ "columns": ["title", "id"] }` | Default table columns. |
| `{ "rows": "data.files" }` | Where the rows are, for an answer without a response schema. |

Operations with `x-wgw-access: guest` or `guest-only` are not commands unless `x-wgw-cli` names them. A property may carry `"x-wgw-cli-default": "ulid"` (or `"uuid"`) when the client makes the id; the CLI then fills it in.

JMAP data types get their hints from `App\Services\Jmap\Capabilities\JmapCliHints`:
- `name`: the command group, for example `calendars events` for `CalendarEvent`;
- `columns`;
- `hidden`: a sync mirror or plumbing, not a command.

The session serves the hints, plus every method the session can call, under the vendor capability `https://wegotworkspace.org/jmap/methods`.

`pnpm run check:cli-names` runs in `ci:quality:api`. It fails when two operations, or two JMAP methods, get one name, or when a command is also a group (`files star` next to `files star delete`). A JMAP command whose name REST already has is listed, not failed: REST wins.
