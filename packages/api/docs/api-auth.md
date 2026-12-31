# API Auth Quickstart

The `/api/v1` endpoints use bearer JWT tokens signed with RS256.

## 1) Signing keys

For Docker-free monorepo dev, run **`pnpm dev`** or **`pnpm preview`** — the first run bootstraps `packages/api/.env` (`WGW_*`), SQLite, an `admin` user, and RSA keys under `wgw-content/keys/` (no manual OpenSSL step). Default login: `admin` / `storybook-dev` (override with `WGW_DEV_USERNAME` / `WGW_DEV_PASSWORD`).

The web installer and `wgw:dev-install` create these files:

- `api-jwt-private.pem`
- `api-jwt-public.pem`

By default, the API reads them from your install data directory (typically `wgw-content/keys/`).

If keys are missing after an older install:

```bash
php packages/api/artisan wgw:jwt-keys
```

To re-run the full local bootstrap manually:

```bash
php packages/api/artisan wgw:dev-install
```

### Advanced: manual OpenSSL override

From the install root (`apps/wegotworkspace` in monorepo dev):

```bash
mkdir -p wgw-content/keys
openssl genrsa -out wgw-content/keys/api-jwt-private.pem 3072
openssl rsa -in wgw-content/keys/api-jwt-private.pem -pubout -out wgw-content/keys/api-jwt-public.pem
chmod 600 wgw-content/keys/api-jwt-private.pem
```

You can override paths or inline PEM with env/config constants:

- `WGW_API_JWT_PRIVATE_KEY` or `WGW_API_JWT_PRIVATE_KEY_PATH`
- `WGW_API_JWT_PUBLIC_KEY` or `WGW_API_JWT_PUBLIC_KEY_PATH`
- `WGW_API_JWT_ISSUER`, `WGW_API_JWT_AUDIENCE`, `WGW_API_JWT_KID`
- `WGW_API_JWT_ACCESS_TTL` (access token TTL in seconds, default `3600`)
- `WGW_API_JWT_REFRESH_TTL` (refresh token TTL in seconds, default `1209600`)
- Optional rollover:
  - `WGW_API_JWT_PREVIOUS_KID`
  - `WGW_API_JWT_PREVIOUS_PUBLIC_KEY` or `WGW_API_JWT_PREVIOUS_PUBLIC_KEY_PATH`

## 2) Request a token

```bash
BASE_URL="${BASE_URL:-https://${VHOST_DOMAIN:-localhost}:8443}"
curl -k -X POST "${BASE_URL}/api/v1/auth/token" \
  -H "accept: application/json" \
  -H "Content-Type: application/json" \
  --data-binary @- <<'JSON'
{
  "username": "admin",
  "password": "YOUR_PASSWORD"
}
JSON
```

Expected success fields:

- `access_token`
- `token_type` (`Bearer`)
- `expires_in`
- `refresh_expires_in`
- `role`
- `username`

The refresh token is not in the JSON body. The response sets an `HttpOnly` `wgw_refresh` cookie (`SameSite=Strict`, path `<webBase>/api/v1/auth`, `Secure` when the request is HTTPS, `Max-Age` = `WGW_API_JWT_REFRESH_TTL`).

Every answer has `status`. `ok` is the token answer above. With two-factor on, a correct password answers `status: mfa_required` instead, with no tokens and no cookie (see [Two-factor sign-in](#two-factor-sign-in)).

## 3) Use the token

```bash
TOKEN="PASTE_ACCESS_TOKEN"
BASE_URL="${BASE_URL:-https://${VHOST_DOMAIN:-localhost}:8443}"
curl -k "${BASE_URL}/api/v1/me" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "accept: application/json"
```

## 4) Refresh and revoke

The refresh token travels only in the `wgw_refresh` cookie. Save it on token issuance and send the jar back.

Refresh:

```bash
BASE_URL="${BASE_URL:-https://${VHOST_DOMAIN:-localhost}:8443}"
curl -k -c jar.txt -X POST "${BASE_URL}/api/v1/auth/token" \
  -H "Content-Type: application/json" \
  --data '{"username":"admin","password":"YOUR_PASSWORD"}'
curl -k -b jar.txt -c jar.txt -X POST "${BASE_URL}/api/v1/auth/refresh" \
  -H "Content-Type: application/json" \
  --data '{}'
```

Revoke the current access token and the refresh cookie:

```bash
BASE_URL="${BASE_URL:-https://${VHOST_DOMAIN:-localhost}:8443}"
curl -k -b jar.txt -c jar.txt -X POST "${BASE_URL}/api/v1/auth/revoke" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  --data '{}'
```

## 5) Verify via JWKS

Public keys are exposed at:

```text
/api/v1/.well-known/jwks.json
```

## Two-factor sign-in

Users can turn on an authenticator app (TOTP, RFC 6238: SHA-1, 6 digits, 30 seconds) in Settings (#2273). With it on, the password alone signs in nowhere.

### At a glance

| Where | Without two-factor | With two-factor on |
|---|---|---|
| Web app (`POST /auth/token`) | password → tokens | password → challenge → code → tokens |
| Assistant connect (`POST /oauth/session`) | password → web session | password → challenge → code → web session |
| Calendar, contacts, files, Meet (Basic) | account password or app password | app password only |
| Refresh (`POST /auth/refresh`) | no code | no code |
| Re-entering the password in Settings | account password | account password (not a sign-in) |

An admin can require two-factor and limit protocol sign-in; see [Admin security policy](#admin-security-policy-3049).

```text
browser                         API
   │  POST /auth/token {username, password}
   │ ─────────────────────────────────────────▶
   │  200 {status: mfa_required, challenge}     (no tokens, no cookie)
   │ ◀─────────────────────────────────────────
   │  POST /auth/mfa-challenges/{challenge}/verification {code}
   │ ─────────────────────────────────────────▶
   │  200 {status: ok, access_token, …}         + refresh cookie
   │ ◀─────────────────────────────────────────
   │
   │  … or {recovery_code} instead of {code}:
   │  200 {status: mfa_replace_required, challenge, secret, otpauth_uri}
   │  POST /auth/mfa-challenges/{challenge}/replacement {code from the new secret}
   │  200 {status: ok, access_token, …, recovery_codes}   every older session ended
```

### Web sign-in (`client: spa`)

1. `POST /api/v1/auth/token` with the password answers:

   ```json
   { "status": "mfa_required", "challenge": "<64 hex>", "client": "spa" }
   ```

2. `POST /api/v1/auth/mfa-challenges/{challenge}/verification` with exactly one of `{ "code": "123456" }` or `{ "recovery_code": "1a2b-3c4d-5e6f-7a8b" }`:
   - a right code: the token answer of step 2 above (`status: ok`, refresh cookie set);
   - a right recovery code: it is spent, and the answer asks for a new authenticator, still without tokens:

     ```json
     { "status": "mfa_replace_required", "challenge": "<64 hex>", "client": "spa",
       "secret": "<base32>", "otpauth_uri": "otpauth://totp/…" }
     ```

3. After a recovery code: `POST /api/v1/auth/mfa-challenges/{challenge}/replacement` with `{ "code": "<code from the new secret>" }`. In one transaction it stores the new secret, makes ten new recovery codes and ends every session of the user (`UserSessionRevoker::revokeAll()`), then answers the token answer plus `recovery_codes`. If the user walks away instead, the old authenticator stays live and the recovery code stays spent.

```bash
curl -k -c jar.txt -X POST "${BASE_URL}/api/v1/auth/token" \
  -H "Content-Type: application/json" \
  --data '{"username":"admin","password":"YOUR_PASSWORD"}'
# → {"status":"mfa_required","challenge":"CHALLENGE","client":"spa"}
curl -k -c jar.txt -X POST "${BASE_URL}/api/v1/auth/mfa-challenges/CHALLENGE/verification" \
  -H "Content-Type: application/json" \
  --data '{"code":"123456"}'
```

### Assistant sign-in (`client: oauth`)

`POST /oauth/session` takes both steps, JSON only, each post with the same `intent`:

1. `{ username, password, intent }` → `{ status: "mfa_required", challenge, client: "oauth" }`. No web session yet, no session id change.
2. `{ challenge, code, intent }` → `{ ok: true, status: "ok", redirect }`, and the web session starts; or `{ challenge, recovery_code, intent }` → `mfa_replace_required` as above.
3. After a recovery code: `{ challenge, code, intent }` with a code from the new secret → `{ ok: true, status: "ok", redirect, recovery_codes }`.

A form post (not JSON) for a user with two-factor on does not sign in; it goes back to the login page.

### Rules

| Rule | Answer |
|---|---|
| Unknown, expired (10 min), used, or other-client challenge | 404 `not_found`; an `spa` challenge never completes on `/oauth/session` and the other way round |
| Wrong code or recovery code | 401 `mfa_code_invalid` (403 on the settings routes) |
| Same code twice, or an older one | refused: `user_mfa.last_used_step` only moves forward; one step of clock drift either way is accepted |
| 5 tries on one challenge | the challenge is gone (404); each try is counted before the code is read |
| 10 wrong codes for one user within an hour, across challenges and settings | locked for an hour from the tenth: 429 `throttled` with `Retry-After`, even for the right code; open challenges are deleted |
| Sign-in limits | every code also counts on the web sign-in limiter of user and address; unknown challenge ids count on the address |
| Disabled user | 401 `unauthorized` |
| Secret no longer decrypts (APP_KEY changed) | 503 `mfa_unavailable` and a `mfa_secret_unreadable` log line; reset the user |

### Calendar, contacts, files and Meet apps

With two-factor on, DAV Basic and Meet Basic refuse the account password, before the verified-password memory is read, so a password remembered from before does not work either. Those apps use app passwords (the JMAP type `AppPassword`, below). A valid app password signs in even while the protocol sign-in limit for that user or address is reached; the limit only blocks account-password attempts (an old client still sending the account password cannot lock out the new app passwords). With two-factor on, creating one takes a current authenticator code (`code`) instead of the account password (`currentPassword`); without `code`, `AppPassword/set` refuses it with an `invalidProperties` SetError (`properties: ["code"]`, `code: mfa_code_required`) on an HTTP 200 batch; the web client shows that as a 422. `users.dav_password_used_at`, shown when setup starts, tells the user which apps still use the account password.

App passwords work with two-factor off too; then the account password keeps working next to them. Each is 16 lowercase letters, shown once (in groups of four); clients may send it with or without the spaces. Only its sha256 is stored.

Settings reads and changes them over JMAP (#3229), capability `urn:wgw:jmap:account-security`, with `Device` (signed-in native apps) and `McpGrant` (AI assistant consents, id = OAuth client id) next to it. Each type has `get`, `changes`, `query` (newest first, `position`/`limit` in, `total` out), `queryChanges` (always `cannotCalculateChanges`) and `set`. A user only ever sees and revokes their own: another user's id is `notFound`, another account id `accountNotFound`, and guests do not get the capability. Every create or revoke moves the type's state, so other tabs re-read through push. Sign-in, token issue and the password check stay HTTP.

| Method | Arguments | Answer |
|---|---|---|
| `AppPassword/query` + `AppPassword/get` | `position`, `limit` | `[{ id, name, createdAt, lastUsedAt, lastUsedClient, scope, available }]`; the secret is never returned |
| `AppPassword/set` `create` | `name` (≤ 60), `scope`, and `code` with two-factor on, else `currentPassword` | `created` with the record plus `password`, the only time it is shown; `notCreated` with `forbidden` (`code` `current_password_invalid` or `mfa_code_invalid`), `invalidProperties` (`mfa_code_required`, `app_password_scope_invalid`), `overQuota` (`app_password_limit`, 50 active) or `rateLimit` (`throttled`, `retryAfter` in seconds) |
| `AppPassword/set` `destroy` | ids | revoked at once; `notFound` when it is not the caller's |
| `AppPassword/set` `update` | | `forbidden`: an app password cannot be changed |
| `Device/set` `destroy`, `McpGrant/set` `destroy` | ids | the device or grant is revoked; its next request is refused |

`lastUsedAt` and `lastUsedClient` (the app's `User-Agent`) are written at most once per five minutes. An app password never signs in on `/auth/token`, `/oauth/session` or a current-password check.

```bash
# APP_PASSWORD holds the 16-letter app password shown once at creation.
curl -X PROPFIND "${BASE_URL}/calendars/${DAV_USER}/" -H "Depth: 0" \
  --user "${DAV_USER}:${APP_PASSWORD}"
# → 207; the account password answers 401 while two-factor is on
```

### Settings

| Route | Body | Answer |
|---|---|---|
| `POST /api/v1/settings/totp` | `currentPassword` | `{ secret, otpauth_uri, davPasswordUsedAt }`; 409 `mfa_already_enabled` while on (never the live secret) |
| `POST /api/v1/settings/totp/confirmation` | `currentPassword`, `code` | `{ recovery_codes }`, two-factor on, every session ended; 400 `mfa_setup_missing` without a start |
| `DELETE /api/v1/settings/totp` | `code` | `{ ok: true }`, two-factor off; 409 `mfa_not_enabled` |
| `POST /api/v1/settings/totp/recovery-codes` | `code` | ten new `recovery_codes`; the old set stops working |

The JMAP `UserSettings` object (`UserSettings/get`) and the deprecated `GET /api/v1/me` carry `mfa: { enabled, recoveryCodesRemaining }`; `AdminUser` carries `mfaEnabled`.

### Reset (lost phone)

An admin: `AdminUser/set` with `mfaEnabled: false` on the user (`urn:wgw:jmap:admin`, #3230). On the server:

```bash
php artisan wgw:mfa:reset USERNAME
```

Both delete the authenticator, the recovery codes and open challenges without reading the secret (so they work after an APP_KEY change), then end every session. The user signs in with the password and can set up two-factor again.

### Admin security policy (#3049)

Admins can require two-factor sign-in and restrict how protocol clients sign in. The policy is install-wide: one install is one tenant on SaaS. It lives in `app_settings` (`two_factor_policy`, `protocol_sign_in_policy`, `security_policy_grace_days`, plus the `*_since` times) and is read by `App\Services\Auth\Policy\SecurityPolicy`.

| Setting | Values | Default |
| --- | --- | --- |
| `twoFactor` | `off`, `admins`, `everyone` | `off` |
| `protocolSignIn` | `account_password_allowed`, `app_passwords_only`, `off` | `account_password_allowed` |
| `graceDays` | 0–90 | 7 |

The deadline of a rule is its `since` time plus `graceDays`. `since` is set when a rule becomes stricter, kept when it is loosened but not off, and cleared when it is off. Only enabled local users are covered (`origin` local); guests and federated people never are.

**Forced setup at sign-in.** A covered user without two-factor gets, instead of tokens, on `/auth/token` (and `/oauth/session`):

```json
{
  "status": "mfa_setup_required",
  "challenge": "<64 hex>",
  "client": "spa",
  "secret": "<base32>",
  "otpauth_uri": "otpauth://totp/…",
  "skippable": true,
  "deadline": "2026-12-30T10:00:00+00:00"
}
```

- `POST /api/v1/auth/mfa-challenges/{challenge}/setup` with `{ "code": "123456" }` turns two-factor on and answers the token answer plus `recovery_codes`. On `/oauth/session`: `{ challenge, code, intent }`.
- `POST /api/v1/auth/mfa-challenges/{challenge}/skip` (no body) answers the token answer while `skippable`; after the deadline 403 `mfa_setup_required`. On `/oauth/session`: `{ challenge, skip: true, intent }`. Each skip is counted (`users.mfa_setup_skips`, `mfa_setup_skipped_at`) for the admin's list.
- The challenge rules above apply (10 minutes, 5 tries, per-user code lockout). After a covered user's deadline, `POST /auth/refresh` and `POST /auth/fork` answer `401` for a user without two-factor and end that refresh chain, so the next password sign-in shows the setup step. Before the deadline, refresh works as before.

**Protocol sign-in (DAV and Meet Basic).**

| `protocolSignIn` | Account password | App password |
| --- | --- | --- |
| `account_password_allowed` | works (unless two-factor is on) | works |
| `app_passwords_only` | works until the deadline, then 401 | works |
| `off` | 401 at once | 401 at once |

With `off`, Basic is refused before the protocol sign-in limiter and the verified-password memory, so it does not count as a failed attempt. A browser session that reaches DAV with its cookie is not a protocol client and keeps working. After the two-factor deadline, a user the two-factor rule covers is also refused the account password over Basic, whatever `protocolSignIn` says.

**Admin methods** (JMAP, capability `urn:wgw:jmap:admin`, admins only; the account id is the admin's username):

| Method | Arguments | Answer |
| --- | --- | --- |
| `AdminSecurityPolicy/get` | `ids: ["singleton"]` | `list[0]`: `{ twoFactor, protocolSignIn, graceDays, twoFactorDeadline, protocolDeadline, affected, changes }` |
| `AdminSecurityPolicy/impact` | `twoFactor`, `protocolSignIn` (`off` and `account_password` when left out) | `{ twoFactorPending, davAccountPassword, davClients }`, each a list of `{ username, displayName, skips, lastSkippedAt }`; reads only |
| `AdminSecurityPolicy/set` | `update: { singleton: { … } }` with any of `twoFactor`, `protocolSignIn`, `graceDays` | `updated.singleton`; a refusal is `notUpdated.singleton` `{ type, description, code, status }`: `forbidden` with `code: mfa_required_for_policy` when an admin without two-factor saves `admins` or `everyone`, `invalidProperties` for an unknown value |

`AdminSettings/set` cannot change these keys. Every change is a row in `security_policy_changes` (actor, setting, old and new value, time) and a `security_policy_changed` log line. Switching to `app_passwords_only` sends the inbox notification `security.app_password_needed` to everyone who used the account password over DAV in the last 30 days.

From the server (actor `cli`, no two-factor check, the way back when no admin can sign in):

```bash
php artisan wgw:security-policy --two-factor=everyone --protocol=app_passwords_only --grace-days=14
php artisan wgw:security-policy   # show
```
