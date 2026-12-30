# `/api/v1` Route Inventory

Artifact-based REST surface. **Authoritative contract:** `openapi/openapi.json` (each operation has `x-wgw-access`).

## Auth + System

| Route | Access | Notes |
|-------|--------|-------|
| `POST /api/v1/auth/token` | guest | Issue bearer token. Sets the HttpOnly `wgw_refresh` cookie. JSON has no `refresh_token`. |
| `POST /api/v1/auth/refresh` | guest | Rotate the access token from the `wgw_refresh` cookie. No request body. A 401 clears the cookie. |
| `POST /api/v1/auth/fork` | guest | Fork the `wgw_refresh` cookie into an own session for an installed web app. No request body. |
| `POST /api/v1/auth/revoke` | guest | Revoke the bearer and the `wgw_refresh` cookie. No request body. |
| `GET /api/v1/me` | user | Current principal. |
| `GET /api/v1/health` | guest | Liveness. |
| `GET /api/v1/capabilities` | guest | Feature discovery. |
| `GET /api/v1/native/discovery` | guest | What a native client reads before sign-in: workspace name, contract version, oldest app version, sign-in endpoints. |
| `POST /api/v1/native/tokens` | guest | Tokens of a native client: authorization code with PKCE, or its own refresh token, in the body. |
| `POST /api/v1/native/tokens/revocations` | guest | Signs out the native device that holds the refresh token. |
| `GET /api/v1/.well-known/jwks.json` | guest | JWT public keys. |
| `GET /api/v1/oidc/callback` | guest | Redirect URI of the OIDC relying-party layer: one callback for every purpose, found through the HttpOnly flow cookie. |

## Files (replaces Drive)

| Route | Access |
|-------|--------|
| `GET /api/v1/files/children?path=` | user (deprecated, #3222: guest share sessions without an upload grant) |
| `GET/HEAD /api/v1/files/content?path=` | user (deprecated for signed-in Drive reads, #3222: guest share sessions and Docs/chat images) |
| `GET/PUT /api/v1/files/collaboration?path=` | user |
| `POST/DELETE /api/v1/files/star?path=` | user (deprecated, #3222: kept for the `wegot` CLI; the app uses FileNode `isStarred`) |
| `GET /api/v1/files/starred` | user (deprecated, #3222: kept for the `wegot` CLI) |
| `POST /api/v1/files/rooms?path=` | user |

## Meetings + Rooms

| Route | Access |
|-------|--------|
| `POST /api/v1/meetings/rooms` | user |
| `GET /api/v1/meetings/rooms/{roomId}` | guest |
| `PATCH /api/v1/meetings/rooms/{roomId}` | user |
| `POST /api/v1/rooms/{roomId}/participants` | guest |
| `GET /api/v1/rooms/{roomId}/events` | guest |
| `POST /api/v1/rooms/{roomId}/events` | guest |
| `DELETE /api/v1/rooms/{roomId}/participants/{participantId}` | guest |
| `GET /api/v1/rooms/{roomId}/configuration` | guest |
| `POST /api/v1/rooms/{roomId}/messages` | guest |

## Mail

The old mailbox client (`/api/v1/mail/*`, `PUT /api/v1/settings/mail`) was removed in #1573. The Mail client of #401 adds `GET|PUT|DELETE /api/v1/mail/account` and `POST /api/v1/mail/account/test` (and the same under `/api/v1/teams/{teamSlug}`); mail itself is read and written over JMAP. See [mail/README.md](mail/README.md). Platform email delivery (the admin's settings and test message) is `AdminSettings` and `AdminMailDelivery/test` over JMAP (`urn:wgw:jmap:admin`, #3231).

## Search + Workspace

| Route | Access |
|-------|--------|
| `GET /api/v1/search/results` | user |
| `GET /api/v1/search/results/{resultId}/content` | user |

## Settings, Notes, DAV

| Route | Access |
|-------|--------|
| `GET/PUT /api/v1/settings/*` | user (the profile and settings state are the JMAP `UserSettings` object, `urn:wgw:jmap:settings`, #3221) |
| Notes HTTP | Collab resource: `/api/v1/notes/items/{noteId}` (UID; GET, collab `PUT`), `/updates`, `/archive`. Deprecated CRUD (the app syncs over JMAP `Note/*`, `Notebook/*`): `/api/v1/notes/notebooks`, `/api/v1/notes/items`, `PATCH`/`DELETE /api/v1/notes/items/{noteId}`, `/star`, `/changes` |
| `GET /api/v1/dav/capabilities` | user |

## Admin

| Route | Access |
|-------|--------|
| `GET /api/v1/admin/state` | admin |
| `POST/PATCH/DELETE /api/v1/admin/users/{username}` | admin |
| `POST/PATCH/DELETE /api/v1/admin/groups/{group}` | admin |
| `PUT/DELETE /api/v1/admin/groups/{group}/members/{username}` | admin |

Settings, the security policy, storage, updates, backups, search reindex and the test mail are JMAP types behind `urn:wgw:jmap:admin` (admins only, #3231): `AdminSettings`, `AdminSecurityPolicy` (with `/impact`), `AdminStorage`, `AdminJob` (`update`, `search_reindex`), `AdminBackup` and `AdminMailDelivery/test`, on `POST /api/v1/jmap`. `GET /api/v1/admin/state` returns only `users` and `groups`.

## Installer

| Route | Access |
|-------|--------|
| `GET /api/v1/installer/bootstrap` | guest |
| `POST /api/v1/installer/action` | guest |

## Role matrix

| Role | Middleware | Scope |
|------|------------|-------|
| guest | none / optional auth | Public, auth, meet/rooms, installer |
| user | `wgw.auth` + `wgw.role:user` | Signed-in app features (admin satisfies user) |
| admin | `wgw.auth` + `wgw.role:admin` | `/admin/*` only |

Automated checks: `tests/Architecture/RoleAccessMatrixTest.php`.

Design notes: `.agents/skills/api/rest-design.md`.
