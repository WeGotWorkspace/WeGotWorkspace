Source: #2569 (body-hash: 5d975e39)
Goal: WeGotWorkspace/Product#171

# Sign in to another workspace with your own workspace account (federation)

## Goal

A person with an account in one workspace (the **home**) signs in to another workspace (the **host**) with that account, and has no password at the host. The home acts as identity provider over OpenID Connect (OIDC). The host admin decides who may come in and what they reach. The account stays at the home; if the home removes it, the host access ends.

The first building block is a generic OIDC relying-party layer in the API. Federation uses it, and Product#16 (Epic #1588) will use it too, so #1588 can follow without rework.

Words used below:

- **Host**: the workspace that is being signed in to.
- **Home**: the workspace that holds the person's account and proves who they are.
- **Partner**: the host's record of one trusted home workspace.
- **Federated identity**: the host's record of one person at one partner, keyed by (partner, subject).
- **Workspace address**: the origin (scheme https, host, optional port) of a workspace.
- **Home address** of a person: `<username>@<workspace address>`, for example `anna@work.example`. Never an email.

## Non-goals

- Moving or copying data between workspaces.
- Sign-in with social accounts such as Google or GitHub.
- Guest links to a single file or Doc.
- Sign-in through an organization's identity provider as a product (Product#16, Epic #1588). Only the shared relying-party layer is built here. No admin screen for an outside provider, no mapping of its users.
- SAML, SCIM, and syncing roles or groups from the home.
- Changing how DAV clients sign in. They keep app passwords.
- Private extensions of OIDC. Only standard features are used (see Standards and Nextcloud interoperability).
- Linking, merging or matching accounts across workspaces in any way, including by email.

## Standards and Nextcloud interoperability

Both sides stay on the standard: OIDC Core, Discovery, PKCE (RFC 7636), RFC 9207 `iss` parameter, Back-Channel Logout 1.0, and standard claims (`sub`, `name`, `preferred_username`, `sid`). No private claims, endpoints or parameters. Reason: the foundation and federation must work with Nextcloud in both directions. Facts checked against current docs on 2026-12-03:

- Nextcloud as OIDC client: the official `user_oidc` app logs people in through an external provider, reads the provider's discovery document, supports PKCE, and supports single logout and back-channel logout. Its client registration is manual (client id and secret entered by the Nextcloud admin). Source: the Nextcloud admin manual page on OpenID Connect and the `user_oidc` README (https://docs.nextcloud.com/server/stable/admin_manual/configuration_user/user_auth_oidc.html, https://github.com/nextcloud/user_oidc). Sources disagree on whether PKCE is on by default, so tests set it explicitly.
- Nextcloud as OIDC provider: the community "OIDC Identity Provider" app (maintained as H2CK/oidc) offers authorization code flow with PKCE, public and confidential clients, discovery, RP-initiated logout, and optional dynamic client registration that is off by default. Nextcloud's own manual points to this app. Source: https://github.com/H2CK/oidc and the manual page above.
- Not verified, and therefore tested in chunk N instead of assumed: which claims each side sends by default (`preferred_username`, `sid`), whether the provider app issues refresh tokens and sends back-channel logout notices, and the exact `user_oidc` PKCE default.

What this changes in the design:

- Two ways to register a client at a home. Between two WeGotWorkspace instances the host's client metadata document is used (no admin step at the home). For any other relying party, including Nextcloud's `user_oidc`, the home admin registers the client by hand: name, redirect URI(s), an optional `backchannel_logout_uri` (same origin as the redirect URIs, posted to only through the hardened fetcher), a generated `client_id`, and for confidential clients a generated secret (stored hashed). A manual client is looked up in the database by its `client_id` and is never fetched. The token endpoint then accepts `none` (metadata clients and public clients with PKCE), `client_secret_basic` and `client_secret_post`. Discovery advertises exactly these.
- Two ways to register at a partner. A partner row has `registration`: `metadata_document` (the default between workspaces) or `manual` (the host admin pastes the `client_id` and secret that the other provider issued; the secret is encrypted at rest). The host's relying-party layer sends the secret by `client_secret_basic` for such partners and still sends PKCE.
- The partner is any standard OIDC provider that issues a stable `sub` and a `preferred_username`; a home does not have to be a WeGotWorkspace instance. Everything that is workspace-specific (pairwise `sub`, metadata clients) is on our home side only.
- The id-token and the logout token carry `sid`, and the home discovery advertises `backchannel_logout_supported` and `backchannel_logout_session_supported`, so a Nextcloud relying party can match a logout notice to a session. The host stores the home's `sid` on the identity at each sign-in, and its logout receiver resolves a notice by `sub` or by that stored `sid` within the partner. It never uses the API's own `sid`, which is the refresh-token family and a different value.
- The home publishes `end_session_endpoint` (RP-initiated logout) so Nextcloud's single logout does not fail; it ends the home session only.
- Out of scope: Nextcloud's Federated Cloud ID and Open Cloud Mesh sharing between servers.

## Affected packages

- packages/api (OIDC layer, identity provider side, host trust and identities, migrations, OpenAPI)
- packages/apps (host admin pane, sign-in entry, consent and workspace list; UI chunks F and G only)

## Technical constraints

### Identity model

- A federated identity is keyed by `(partner_id, subject)`. `subject` is the opaque `sub` from the home's id-token, an exact case-sensitive string of at most 255 bytes.
- Email never links accounts. The host never looks up, matches or stores an email for sign-in. The home does not even send an email claim. This keeps the rule from `.agents/specs/2508-email-login/spec.md`: a federated identity does not occupy a local email slot.
- The host creates one local `users` row per federated identity, because everything in the suite (Teams, DAV principals, shares, tokens, epochs) is keyed by username. Marked by a new column `users.origin` (`local` default, `federated`). Its username is `fed-<16 random base32 lowercase chars>`, which fits the username rule `[a-z0-9_-]` and cannot collide with an admin-created name that does not start with `fed-`. Every place that checks the username rule refuses names starting with `fed-`: admin create (`AdminUserProvisionerService`), the installer wizard and the install env file. `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:248`, `path: packages/api/app/Services/Installer/InstallerWizardService.php:316`, `path: packages/api/app/Services/Installer/WgwInstallEnv.php:108`. `principals.email` stays `NULL`. The display name is copied from the home's `name` claim at each sign-in. No password hash that verifies: the local password paths treat `origin = federated` as "no such user" (the resolver returns null).
- The role of a federated user on the host is `user`. Never org admin. Team admin is refused in v1 (decided Q2, 2026-12-03). It sees colleagues only through shared Teams, as every user does today.
- The (partner, subject) → user link is one row in `federated_identities` with `state`: `invited`; `active`; `suspended` (its partner is suspended, reversible); `ended` (the home signalled the end of the account or the grant: back-channel logout, failed re-check, Forget; a later valid id-token from an approved partner makes it `active` again, so a re-enabled or re-consenting person can come back, and a deleted home account cannot mint a token); `blocked` (the host admin disabled this identity: refused on every later sign-in and invitation until the host admin unblocks it), `home_address` (display only, never queried for sign-in), `home_sid` (from the latest sign-in), `home_refresh_token` (encrypted), `home_checked_at` (last successful check), `home_check_attempted_at` (last attempt, set before the call), `last_sign_in_at`. A subject can belong to at most one row per partner (unique index).
- Subject at the home: a random per-user value `users.federation_uid` (ULID, created lazily, never reused, gone when the user row is gone) is combined per host into a pairwise subject: `sub = base64url(HMAC-SHA256(federation_secret, federation_uid | host client_id))`. `federation_secret` is generated once and stored in app settings, not derived from `APP_KEY`, so a key rotation does not change every subject. A recycled username therefore never inherits a subject, and two hosts cannot correlate a person.
- The id-token carries only `iss`, `sub`, `aud`, `exp`, `iat`, `nonce`, `auth_time`, `amr`, `name`, `preferred_username`, `sid`. No email, no groups, and no `role`: an id-token is never accepted as an API access token (the access-token validator requires a `role` and the API audience, and a test pins that). `iss` of an id-token is the workspace origin, not the API's own `wegotworkspace-api` issuer string; only the signing keys are shared. `preferred_username` is used once, to match an invitation (below).

### Trust and invitations (host side)

- Only the host admin (org admin) creates a partner: enters a workspace address, the host fetches its discovery document, shows the issuer, and the admin approves. A partner that is not approved is never used for sign-in. Discovery for a typed address is fetched once, when the admin adds it. Statuses: `pending`, `approved`, `suspended`, `removed`.
- An invitation is a row: partner, `home_address` (username part, normalized to lowercase), Teams to join (list of Team slugs), a single-use token (stored as a hash, 256 bits, expires after 14 days), creator, state. The admin passes the link on; sending mail is not required (decided Q7, 2026-12-03).
- Accepting needs both: the invitation link (the token travels in the flow context, not in a URL after the first redirect) and the home's `preferred_username`, lowercased and checked against the username rule, equals the invited username within that partner. A match on `preferred_username` alone is refused, so a person who renames themselves at the home cannot take someone else's invitation. A token without a username match is refused too. After acceptance the identity is bound to `(partner, sub)` and the username is no longer consulted.
- An unknown `(partner, sub)` with no valid invitation never creates an account. The host admin always decides who comes in.
- Granting reach: acceptance adds the new user to the invited Teams through the same service the Teams admin UI uses. Everything else is the normal Teams model (Teams are the ACL). Removing the person from all Teams leaves a sign-in that reaches nothing.

### OIDC relying-party layer (shared; `App\Services\Oidc`)

- Authorization code flow with PKCE (S256 only) and a `nonce`. No implicit or hybrid flow. Response mode `query`.
- A **flow** is a database row (not a cache; PHP-FPM keeps no process state): `flow id` (random 256 bits, stored hashed), `purpose` (`federation` now; `sso` later), `issuer`, `state`, `nonce`, `code_verifier` (encrypted), purpose context (for example the invitation id), `created_at`, `expires_at` (10 minutes), `consumed_at`. Consuming sets `consumed_at` in one conditional update; a second callback with the same state fails.
- The flow id is also stored in a short-lived HttpOnly cookie (`SameSite=Lax`, path of the callback only). The callback requires the cookie to match the flow. This stops login CSRF and the case where an attacker starts a flow and hands the callback link to someone else.
- The redirect URI is fixed per host and sent exactly at both steps. It is never taken from the request.
- Discovery and key fetching go through one hardened fetcher extracted from the existing MCP client-metadata fetcher: only `https` on the port of the approved issuer origin (443 unless the workspace address names another port), plus loopback `http` only when `APP_ENV` is `local` or `testing` for two-instance tests, resolve the name, refuse any non-public address with `PublicIp::isPublic`, connect to the resolved address (pinned, so DNS cannot change between check and connect), no redirects, connect and total timeout 5 s, body cap with abort while streaming (discovery 64 KiB, key set 256 KiB), content type `application/json`. `path: packages/api/app/Services/Mcp/CimdResolver.php:278`, `path: packages/api/app/Support/Net/PublicIp.php:27`.
- The discovered `issuer` must equal the issuer the admin approved, byte for byte. The `authorization_endpoint`, `token_endpoint` and `jwks_uri` must be `https` and on the same origin as the issuer unless the admin approved a wider set (not offered in v1). This blocks mix-up and open redirects through a hostile discovery document.
- Id-token validation (`lcobucci/jwt`, already a dependency): algorithm allowlist `RS256`, `ES256` (never `none`, never HMAC); the algorithm must match the key type of the selected key; `kid` required; `iss` equals the approved issuer; `aud` contains our `client_id` (and `azp` equals it when `aud` has several); `exp`, `iat`, `nbf` with 60 s leeway; `nonce` equals the flow's; `sub` present; token size at most 16 KiB. `iss` in the authorization response (RFC 9207) is checked when present, and refused when missing if discovery advertises `authorization_response_iss_parameter_supported`.
- Key rotation: keys are cached per issuer with `fetched_at`. An unknown `kid` triggers one refetch, allowed at most once per 5 minutes per issuer, counted in the database. Beyond that, the token is refused. A key set has at most 20 keys. The home publishes its active and previous key (the existing `previous_kid` setting) so tokens signed just before a rotation still verify.
- Replay: a flow is single-use; an id-token's `nonce` is bound to exactly one flow; a back-channel logout token's `jti` is remembered until its expiry.
- The layer returns verified claims and the flow's purpose context. It never maps claims to an account and never issues tokens. The purpose handler does that.

### Home side (identity provider)

- Discovery at `/.well-known/openid-configuration` (registered outside the front-controller catch-all in `routes/web.php`, as the OAuth discovery paths are, or it would return the app shell), key set at the existing `/api/v1/.well-known/jwks.json` (served from the same signing keys as the API). `path: packages/api/routes/api.php:107`, `path: packages/api/app/Services/Auth/JwtConfigService.php:22`.
- Between workspaces, clients are not pre-registered: `client_id` is the URL of a client metadata document that the host serves (`redirect_uris`, `client_name`, `backchannel_logout_uri`, `token_endpoint_auth_method: none`). The home fetches a `client_id` only when it is an https URL, outgoing federation is on, and its origin is on the allow-list (an empty list allows no fetch). It uses the hardened fetcher and the existing metadata validation, and requires that every redirect URI and the logout URI are on the same origin as the `client_id`. Any other `client_id` is a manual client (see above) and is never fetched. `path: packages/api/app/Services/Mcp/CimdResolver.php:41`.
- A public client with PKCE is enough for an identity assertion here: the code goes to a redirect URI bound to the host origin, and the code is useless without the verifier.
- A home admin switch controls outgoing federation, off by default, with an optional list of allowed host origins. When it is off, or the origin is not listed, the home does not fetch the metadata at all (decided Q1, 2026-12-03).
- The person must have a home session. The authorize step sends the browser through the existing web sign-in, including the second sign-in step, the way MCP OAuth does. Unlike MCP OAuth today, it re-authenticates when `prompt=login` is sent or when `auth_time` is older than `max_age`; the MCP controller continues any existing web session and reads neither. `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:26`. So the home does the second step. `auth_time` and `amr` in the id-token say what happened.
- A consent screen names the host origin and says "this workspace will learn that you are `<username>` here". Consent is stored as a **grant** (user, host origin, `client_id`, first used, last used, revoked_at). A revoked grant refuses new sign-ins and refresh.
- The token endpoint returns an id-token and, with `offline_access`, a refresh token that the host uses only to re-check that the account still exists (see Revocation). Refresh tokens are stored hashed and rotate on use. The home keeps the previous token valid until the new one is first presented. Presenting an older token after that revokes the whole grant. Tokens die with the grant.

### Sign-in on the host

- Entry: the person types a workspace address on the sign-in page, or follows an invitation link. The host's authorization request asks for `openid` and `offline_access`, and stores the returned refresh token encrypted on the identity. The host looks the address up in `partners` where `status = approved` first. An address that is not an approved partner gets the same neutral answer as an unreachable one, and no network call is made. So the typed value can neither reach the fetcher nor reveal which partners exist.
- Callback: validate (above), find the identity by `(partner, sub)`. Active → issue the standard session. Unknown → needs invitation (above). `ended` and a valid id-token from an approved partner → `active`, signed in. `suspended` or `blocked` → refused with the same neutral message.
- The session is the same token pair as any sign-in: `AuthTokenService::issueForUsername` for the generated username, same cookies, same epochs. `path: packages/api/app/Services/Auth/AuthTokenService.php:183`. Everything downstream (REST, JMAP, Meet, MCP) already works per username.
- The enabled check on every request is the one that exists today. A disabled federated user fails like any disabled user. `path: packages/api/app/Services/Auth/UserEnabledGuard.php:27`.
- App passwords for DAV: allowed for federated users on the host. Creating one needs a recent home sign-in (the host starts a flow with `max_age` 300 and `prompt=login`) instead of the current-password check. They are bound to the identity: when it is not `active`, DAV authentication with them fails. `path: packages/api/app/Services/Auth/AppPasswordService.php:78` (decided Q6, 2026-12-03).
- The second sign-in step stays at the home. The host stores `amr` and `auth_time` of the latest sign-in on the identity but does not enforce anything in v1. Whether a host can require "must have used a second step at home" belongs to the "admin requires second step" work (#170) and is decided Q5, 2026-12-03.

### Revocation and lifecycle

- Signals that end host access, in order of speed:
  1. **Back-channel logout** (OIDC Back-Channel Logout 1.0): the home posts a signed logout token to the host's `backchannel_logout_uri` when the person is deleted, disabled, or forgets the host. The host verifies it like an id-token (signature, issuer, audience, `events` claim, no `nonce`, `jti` unused, `iat` within 5 minutes), then sets the identity `ended` and revokes every session with `UserSessionRevoker::revokeAll`. `path: packages/api/app/Services/Auth/UserSessionRevoker.php:21`.
  2. **Re-check**: when a federated user's session is refreshed, and at most once per hour per identity, the host redeems its stored home refresh token. The re-check is single-flight per identity: the host first claims it with a conditional update of `home_check_attempted_at`, and every path (refresh and DAV) is throttled by that attempt timestamp, so a home outage cannot make each request call out. The new refresh token is stored before the old one is dropped. `invalid_grant` ends the identity (`ended`, sessions revoked) only when the token presented was still the stored one. Network failure or a 5xx keeps access until `home_checked_at` is older than the grace window (24 hours, decided Q3, 2026-12-03); after that the refresh is refused, and the last access token may run until its `exp` (at most `access_ttl`, today 3600 s), so access ends at most about 25 hours after the last successful check. `path: packages/api/config/wgw.php:145`.
  3. **DAV**: an app password of a federated user is accepted only while `home_checked_at` is inside the grace window. When `home_checked_at` is older than 1 hour and no attempt happened in the last 15 minutes (`home_check_attempted_at`), the host runs the re-check once, synchronously, with a 3 s timeout, before answering; otherwise it answers from the stored state. The refresh path uses the same hourly check and the same attempt throttle. The key is the identity id of an already verified app password, never caller input.
- The home sends logout notices from a database outbox: one attempt at once, further attempts whenever the same row is touched by a sign-in, a refresh, or the scheduled command if the host has a scheduler. Nothing depends on a long-running worker or long polling. The re-check above is the safety net when a notice is lost.
- Host admin actions: suspend a partner (identities `suspended`, sessions revoked, reversible), remove a partner (identities `ended`, sessions revoked; the partner can no longer be used), block one identity (`blocked`) and unblock it. A fresh invitation never overrides `blocked`. A home-side Forget revokes the grant and ends sessions only. Home-side person action: forget a host (grant revoked, logout notice sent).
- A federated user row is never deleted when the identity ends or is blocked: Team history, authored content and shares stay attributable. Deleting content or the user is the host admin's existing user-removal path.

### Pre-auth surface and threat model

Pre-auth endpoints added: host flow start, host callback, host back-channel logout receiver, host client metadata document; home discovery, authorize, token, consent. Each is covered by the security skill checklist (`.agents/skills/security/SKILL.md`). Threats and answers:

| # | Threat | Answer | Test (to be written in the chunk) |
|---|--------|--------|------|
| T1 | Hostile or forged discovery document (issuer mismatch, endpoints on another origin) | Issuer must equal the approved one; endpoints must share the issuer origin | `OidcDiscoveryTest` `issuer_mismatch_and_foreign_endpoint_refused` |
| T2 | SSRF through discovery, key set, client metadata or logout URI (private IP, IPv4-mapped IPv6, DNS rebinding, redirects, huge bodies, slow bodies) | One hardened fetcher: public addresses only, pinned connection, no redirects, 5 s, streamed byte cap | `OidcFetcherTest` (private, mapped, NAT64, rebinding, redirect, oversize, slow) |
| T3 | Caller mints fetches by typing addresses | Typed address is looked up in the approved partners table before any fetch; home fetches client metadata only when outgoing federation is on and the origin is allowed | `FederationSignInStartTest` `unapproved_address_makes_no_request` |
| T4 | Forged id-token (alg `none`, HMAC with the public key as secret, wrong key type, missing `kid`) | Algorithm allowlist tied to key type; `kid` required | `IdTokenValidatorTest` |
| T5 | Token for another audience, issuer or nonce; expired token | Constraints on `iss`, `aud`/`azp`, `nonce`, `exp`, `iat`, `nbf` | `IdTokenValidatorTest` |
| T6 | Authorization code or state replay; callback after expiry | Single-use flow row with conditional update; 10-minute life | `OidcFlowStoreTest` `second_use_fails` |
| T7 | Login CSRF and session fixation (attacker's callback link given to a victim) | Flow bound to the browser by an HttpOnly cookie; callback refuses a mismatch | `FederationCallbackTest` `cookie_mismatch_refused` |
| T8 | Authorization-code injection, mix-up between issuers | PKCE S256, exact redirect URI, `iss` response parameter checked, issuer stored in the flow and compared | `FederationCallbackTest` |
| T9 | Key rotation breaks sign-in, or a flood of unknown `kid` values makes the host refetch forever | Refetch once per 5 minutes per issuer from a database timestamp; previous key stays published | `OidcKeySetTest` `unknown_kid_refetch_is_capped` |
| T10 | Limiter keyed on caller input (typed address, `client_id`, `state`) can be minted | Limits key on client address and on server-minted ids. Per-issuer fetch caps come from the database, not from a cache that PHP-FPM resets. Unknown `state` counts under the address only | `FederationRateLimitTest` |
| T11 | An attacker locks a person out by burning a limit | No per-person limiter on the federated path. The home's own sign-in limiter protects the password and second step | covered by existing `EmailLoginRateLimitTest` at the home |
| T12 | A federated identity takes over a local account | Never matched by email or username; own `fed-` namespace; local paths refuse `origin = federated`; admin creation refuses `fed-` | `FederatedIdentityNamespaceTest` |
| T13 | A malicious or compromised home workspace issues tokens for any subject | Inherent to trusting it as identity provider. Limited by: it only reaches identities bound to its own partner row; it can only create access through an invitation that the host admin made and the invitee opened; the host admin can suspend or remove the partner | `FederationPartnerIsolationTest` |
| T14 | Invitation theft or guess | 256-bit single-use token, stored hashed, 14 days, needs the username match too | `FederationInviteTest` |
| T15 | Forged or replayed back-channel logout (to log people out or to probe) | Verified like an id-token; `jti` single-use; `iat` window; body cap before parsing; no state change on any failure | `BackchannelLogoutTest` |
| T16 | Home outage locks everybody out, or a removed account stays in | Grace window, then closed; explicit signals act at once | `FederationRevocationTest` |
| T18 | An id-token is replayed as an API access token (same signing keys) | Id-tokens carry no `role`, their issuer is the workspace origin, and the access-token validator is unchanged | `IdTokenIsNotAccessTokenTest` |
| T17 | Open CORS on new routes | REST stays same-origin; the callback, metadata document and discovery are plain GET/POST documents with no credentialed cross-origin reads | `FederationCorsTest` |

### Shared hosting, self-hosted and offline

- Both workspaces must be reachable over public https from each other's servers (host to home for discovery, token and key set; home to host for the logout notice and the client metadata). A workspace on a private network or on `localhost` cannot be a partner. Said in the admin pane and in docs.
- Outbound requests happen only at: adding a partner, the sign-in callback, a re-check (at most hourly per identity), a logout notice, and a key refetch. No long polling, no daemon, no per-request call to the home. Correctness does not need a scheduler.
- The identity row, flow row, outbox and key cache are database tables created by the normal wgw migration path, so the ZIP updater and Docker both get them. `path: packages/api/app/Services/Installer/WgwSchemaMigrator.php`.
- Sign-in is an online step. An already signed-in session works offline like any other; its refresh needs the host, and for the re-check the host needs the home; an offline client simply keeps its current access token until it expires, as today.
- The host and the home each need their own `APP_URL`-based public origin (`PublicAppUrl`). A workspace whose origin has a path prefix is out of v1 (decided Q8, 2026-12-03).

## Edge cases

- Two people with the same `preferred_username` at two different partners: invitations and identities are scoped by partner, so there is no clash.
- A home that renames or recycles a username after acceptance: no effect, the identity is bound to `sub`.
- A person is invited twice at the same partner: a second invitation for a username that already has an `active` identity is refused with a clear admin message.
- The invited person opens the link while already signed in locally on the host: the invitation attaches nothing to the local account; they must finish the flow, and the host shows who they are signed in as.
- An invitation whose partner is suspended or removed is void.
- Federated users do not appear as email-addressable attendees on the host: their email slot is empty, so iMIP invites by address do not reach them. They are reachable in Teams, Chat, Meet and shares like any member.
- Partner removed and re-added: new partner row, new identities. Old rows stay `disabled`. No automatic revive.
- A home that is down while the person signs in: the sign-in fails with a plain message; existing sessions keep working inside the grace window.
- Time skew: 60 s leeway on `exp`, `iat`, `nbf`; logout tokens must be within 5 minutes.
- Display name and `amr` come from the home and are untrusted text: stored as plain strings, length-capped, escaped on output like any display name.
