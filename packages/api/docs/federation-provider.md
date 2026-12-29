# Workspace sign-in: this workspace as identity provider

Epic #2569, chunk B. Spec: `.agents/specs/2569-federation/`. A person with an account here (the **home**) can sign in to another workspace or to any standard OIDC relying party (Nextcloud's `user_oidc`). Standard OIDC only: Core, Discovery, PKCE (RFC 7636), RFC 9207 `iss`, Back-Channel Logout 1.0 (client registration accepted; not advertised until chunk E adds the sender).

The admin switch is **off by default**. While it is off every endpoint below answers `404 {"error":"not_enabled"}`.

## Endpoints

| Path | Notes |
|------|-------|
| `GET /.well-known/openid-configuration` | Provider metadata. Registered outside the `routes/web.php` catch-all. Advertises exactly what is implemented. The back-channel logout flags are false until chunk E adds the sender. |
| `GET /api/v1/.well-known/jwks.json` | Existing key set (active and previous key). |
| `GET /oidc/authorize` | Browser step. Needs a web session; sends the person through the existing `/oauth/session` sign-in (second step included). |
| `GET /oidc/consent?request=…` | JSON for chunk G's screen: `client_name`, `host_origin`, `username`, `scopes`, `offline_access`. Web session required. |
| `POST /oidc/consent` `{request, decision: "allow"\|"deny"}` | Returns `{redirect}`: the client's redirect URI with `code`, `state`, `iss` (or `error=access_denied`). Web session and same-origin `Origin` required. |
| `POST /oidc/token` | `authorization_code` and `refresh_token` grants. Client authentication `none`, `client_secret_basic`, `client_secret_post`. |
| `GET\|POST /oidc/logout` | RP-initiated logout (`end_session_endpoint`). Needs a valid `id_token_hint` signed here. Ends the home web session only. |

The org admin manages the switch and the manual clients over JMAP, not REST (#3232): see [Admin over JMAP](#admin-over-jmap) below.

The consent screen itself is chunk G. `authorize` sends a person without a grant to `/federation/consent?request=<token>`; G builds that SPA route on top of the two `/oidc/consent` calls. The `request` token is encrypted, bound to the username that signed in, and expires in 10 minutes.

## Clients

- An **https `client_id`** is a client metadata document that the host serves (`client_id` equal to its own URL, `redirect_uris`, `client_name`, optional `backchannel_logout_uri` and `post_logout_redirect_uris`, `token_endpoint_auth_method: none`). It is fetched only when the switch is on and the origin is on the allow-list (an empty list allows no fetch), through the shared SSRF-safe fetcher: https on the origin's own port, public addresses only, pinned connection, no redirects, 5 s, 16 KiB cap. Every redirect URI and the logout URIs must be on the `client_id`'s origin. Fetches are counted per origin in `federation_fetch_attempts` (10 a minute). The token endpoint never fetches.
- **Any other `client_id`** is a manual client looked up in `federation_clients`; it is never fetched. All its URIs share one origin.

## What the authorize step enforces

`response_type=code` only, `response_mode=query` only, PKCE `S256` required, redirect URI equal byte for byte to a registered one, no `request` / `request_uri`. Errors before the redirect URI is trusted never redirect. `prompt=login` and `max_age` force a fresh sign-in (the web session records `auth_time` and `amr` when it is created; a session without that record signs in again). `prompt=none` never shows a screen.

## Id-token

`iss` (workspace origin), `sub` (pairwise: `base64url(HMAC-SHA256(federation_secret, users.federation_uid | client_id))`), `aud`, `exp` (10 min), `iat`, `nbf`, `nonce`, `auth_time`, `amr`, `name`, `preferred_username`, `sid`. No email, no groups, no `role`. RS256 with the API's signing key, `kid` in the header. The API refuses it as an access token (no `role`, other issuer).

The token response also carries an opaque `access_token` that no endpoint accepts: there is no userinfo endpoint, the id-token has every claim. (Chunk N will say whether a relying party needs one.)

## Refresh tokens

Only with `offline_access`. Stored as sha256, one chain per grant, rotated on use. The previous token stays valid until the newest one is first presented; presenting an older one revokes the grant. A new offline sign-in ends the old chain. 30 days idle.

## Admin over JMAP

Everything the org admin manages for federation is a JMAP type of the capability `urn:wgw:jmap:admin` (#3232, Epic #3216). Only an org admin's Session has that capability; for anyone else `using` refuses it, and every method checks the role again. Each type has `get`, `changes` and `set`; the lists also have `query` (`position`/`limit` in, `total` out, no sort) and `queryChanges` (always `cannotCalculateChanges`: run the query again).

| Type | Records | `set` |
|------|---------|-------|
| `FederationProvider` | One, id `singleton`: `enabled`, `allowedOrigins`, `issuer`. No query. | update `enabled` and `allowedOrigins` (normalized; the answer has the stored list when it differs). |
| `FederationClient` | Manual clients; the id is the client id. | create `{name, redirectUris, postLogoutRedirectUris?, backchannelLogoutUri?, confidential?}`, the answer has `clientSecret` once for a confidential client; destroy also revokes its grants and refresh tokens. |
| `FederationPartner` | Trusted workspaces (host side, chunk C). | create `{address, registration?, clientId?, clientSecret?}`, 10 a minute per admin; update `{status: "approved", issuer}` or `{status: "suspended"}`; destroy removes it for good. |
| `FederationIdentity` | People from those workspaces; query filter `partnerId`. | update `{state: "blocked"}` blocks, `{state: "ended"}` unblocks. |
| `FederationInvitation` | Open invitations, newest first; query filter `partnerId`. | create `{partnerId, homeUsername, teams?}`, the answer has `token` and `link` once; update `{teams}`, or `{reissue: true}` for a new link (the answer has `expiresAt`, `token`, `link`); destroy revokes. |

A refused write is a SetError whose `code` is the old API code (`issuer_mismatch`, `partner_exists`, `invite_closed`, `rate_limited` with `retryAfter`, …). The state of each type is a digest of its records, so every write moves it, and so do changes by other paths (a sign-in, an accepted or expired invitation). `/changes` diffs against the records of a state handed out in the last 30 days (kept in the cache); an older or unknown state is `cannotCalculateChanges`. Each type is a push type, sent to admins only.
