# Sign in to another workspace with your own workspace account (federation)

Derived from [spec.md](./spec.md). Chunk layout for parallel or sequential implementation.

## Goal

Federated sign-in between two workspaces over OIDC, built on one shared relying-party layer that Product#16 (Epic #1588) reuses later. Delivered as eight chunks: three independent non-UI foundations (A, B, C), two non-UI chunks on top (D, E), two UI chunks that wait for the product lead's look (F, G), a Nextcloud interoperability check (N) and a final two-instance verify (V). Everything stays on standard OIDC so Nextcloud works as home and as host.

## Budget

Draws from the auth and Admin budget in `packages/api` plus two small panes in `packages/apps`: a large change overall, cut into medium chunks. Displaces nothing planned. Adds no Composer dependency (`lcobucci/jwt` is already there) and a handful of new tables (flows, key cache, grants, manual clients, home refresh tokens, partners, identities, invitations, logout outbox, logout `jti`) plus columns on `users`. Adds outbound HTTP only at the five moments listed in the spec, never per request.

## Non-goals

- Moving or copying data between workspaces.
- Social sign-in, guest links, SAML, SCIM, role or group sync from the home.
- Sign-in through an organization's identity provider as a product (Product#16 and Epic #1588).
- Changing DAV sign-in.
- Any link between accounts by email.

## What exists

- The API signs its own RS256 tokens, has a published key set, and can verify a previous key during rotation. `path: packages/api/app/Services/Auth/JwtConfigService.php:22`, `path: packages/api/routes/api.php:107`
- `lcobucci/jwt` and Laravel Passport are installed; Passport serves the MCP OAuth server only. `path: packages/api/composer.json:11`
- A hardened metadata fetcher already exists for MCP OAuth client metadata: public-address check, pinned connection, no redirects, streamed byte cap. `path: packages/api/app/Services/Mcp/CimdResolver.php:278`, `path: packages/api/app/Support/Net/PublicIp.php:27`
- MCP OAuth sign-in already sends the browser through the normal web sign-in, second step included. `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:26`
- One method issues the standard token pair for any enabled username. `path: packages/api/app/Services/Auth/AuthTokenService.php:183`
- Every request re-checks that the user is enabled; a missing row counts as disabled. `path: packages/api/app/Services/Auth/UserEnabledGuard.php:27`
- `UserSessionRevoker::revokeAll` bumps both epochs, revokes refresh tokens, open second-step challenges, Passport tokens and push subscriptions. `path: packages/api/app/Services/Auth/UserSessionRevoker.php:21`
- Access tokens live 3600 s and refresh tokens 14 days by default. `path: packages/api/config/wgw.php:145`
- Local sign-in resolves username or email to a username (email is unique, #2508) and the limiter keys on the resolved username. `path: packages/api/app/Services/Auth/LoginRateLimiter.php:44`
- App passwords are created per username after a current-password check. `path: packages/api/app/Services/Auth/AppPasswordService.php:78`, `path: packages/api/app/Services/Auth/CurrentPasswordCheck.php:21`
- Colleague visibility already comes from shared Teams. `path: packages/api/app/Services/Teams/TeamColleagues.php:55`
- `users`, `principals` and their email slot: `path: packages/api/database/migrations/wgw/2026_06_06_000010_wgw_create_core_identity_tables.php:26`
- Pending wgw migrations run for the artisan command, the ZIP updater and the installer. `path: packages/api/app/Services/Installer/WgwSchemaMigrator.php`
- Product#16 and Epic #1588 are open and not specced; #1588's AC need "authorization code + PKCE" and a mapping to a local user, which this foundation serves. [Epic #1588](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/1588)
- Epic #2508 (email sign-in) is merged except its UI PR; its spec fixes "a federated identity does not occupy a local email slot". `path: .agents/specs/2508-email-login/spec.md`
- Nextcloud has a login-side app (`user_oidc`: discovery, PKCE, single and back-channel logout, manual client registration) and a community provider app (authorization code with PKCE, public and confidential clients, optional dynamic registration). [Nextcloud admin manual](https://docs.nextcloud.com/server/stable/admin_manual/configuration_user/user_auth_oidc.html), [provider app](https://github.com/H2CK/oidc)
- Second sign-in step (#152) is shipped and keyed on the username. `path: packages/api/app/Services/Auth/Mfa/MfaSignIn.php`
- Admin disable and delete of a user already call `revokeAll`. `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:138`
- Every other path that kills sessions calls `revokeAll`; the per-request enabled check covers a disabled user. `path: packages/api/app/Services/Auth/Mfa/UserMfaService.php:106`

## Considered

Considered: a WeGotWorkspace-only trust handshake with private claims or endpoints — rejected, Nextcloud could not take part; standard OIDC with an extra manual registration path serves both. Considered: Laravel Passport as the home's identity provider — rejected, it is scoped to MCP clients with opaque tokens and no id-token or discovery for people. Considered: a third-party OIDC client library (`league/oauth2-client`, `jumbojett/openid-connect-php`) — rejected, a new dependency in the ZIP build for a surface where the checks (fetcher, key cache, replay) are ours anyway; `lcobucci/jwt` already validates. Considered: matching an invitation by email — rejected, it would make email an identity and invite capture trivial (rename yourself); the username plus a single-use token is the match. Considered: a federated identity as a separate table with no `users` row — rejected, Teams, DAV principals, shares, tokens and epochs are all keyed by username, and a row is the smallest change. Considered: calling the home on every request to detect removal — rejected for shared hosting; back-channel logout plus an hourly re-check inside a grace window instead. Considered: pre-registering each host at the home — rejected, the host admin sets up trust alone (product decision); client metadata fetched from the host's own origin replaces it. Chosen: one thin relying-party layer in the API, a home identity provider on top of the existing keys, a host trust store, and federation glue.

## Affected packages

- packages/api
- packages/apps (chunks F and G only)

## Dependencies

1. A, B and C are independent. They start together.
2. D needs A and C. Its end-to-end proof needs B.
3. E needs D, and the logout sender needs B.
4. F needs C (admin API). It can be designed in Storybook against the C contract before D lands.
5. G needs B (consent and workspace list API) and D (sign-in start).
6. N needs B and D (and manual registration from B and C); it can run beside E, F and G.
7. V needs everything that is merged. It is the gate before the Epic closes.

```text
A ──┐
C ──┼─> D ──> E ──┐
B ──┘     │       ├─> V
          ├─> G ──┤
          └─> N ──┘

B is a build input of D only for the end-to-end proof. A and B both edit `routes/` and `openapi.json`, so each registers its routes in its own route file and OpenAPI section and the second to merge rebases.
C ──> F ──────────┘
```

## Open decisions

Decided by the product lead on 2026-12-03 (he approved every proposed default for Q1–Q9 and Q11). One technical check stays open.

- [x] Q1 (chunk B, G): decided 2026-12-03. The home admin can stop outgoing federation: **a switch, off by default, plus an optional list of allowed host origins**.
- [x] Q2 (chunk D): decided 2026-12-03. A federated person is **member only in v1**, never Team admin or org admin.
- [x] Q3 (chunk E): decided 2026-12-03. When the home is unreachable, access lasts **24 hours since the last successful check, then closes**. Removal or "forget" at the home acts at once if the notice arrives.
- [x] Q4 (chunk G): decided 2026-12-03. The person's list shows **the workspaces they have signed in to at least once, with Forget**. Unused invitations do not show in v1; an invite notice from host to home is a later step.
- [x] Q5 (chunk D, later #170): decided 2026-12-03. **Not in v1; the host records `amr` only.** Revisit with the "admin requires second step" Goal (#170).
- [x] Q6 (chunk D): decided 2026-12-03. Federated people **may create app passwords at the host, after a fresh sign-in at the home; they stop working when the identity is not active**.
- [x] Q7 (chunk C, F): decided 2026-12-03. **The admin copies an invitation link and sends it; no email from the host in v1.**
- [x] Q8 (chunk A, C): decided 2026-12-03. A workspace address is an origin; **workspaces under a path prefix are out of v1**.
- [x] Q9 (chunk G): decided 2026-12-03. The sign-in page asks for the **workspace address**, not the email domain. The invitation link needs no typing.
- [x] Q11 (chunk N): decided 2026-12-03. **Chunk N starts a Nextcloud instance in Docker** (both apps installed).
- [x] Q10 (chunk E, technical): verified in review. Admin disable and delete already call `revokeAll` (`path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:138`, `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:207`). Chunk E adds federation-grant revocation and the logout outbox beside those calls.

No chunk is blocked from the product side. No decision is open.

## Invariants

- Local username, email and app-password sign-in keep working on every path. A wrong change breaks DAV, web, JMAP, Meet and MCP sign-in for everyone. Proof: `path: packages/api/tests/Feature/Auth/LoginBehaviorTest.php`
- A federated user never signs in with a local password, and no email or username match links a federated identity to a local account. A wrong change lets a federated row be reached by a guessed password or captures a local account. Proof: `path: packages/api/tests/Feature/Federation/FederatedIdentityNamespaceTest.php` assertion `federated_row_has_no_local_password_path`
- A federated identity does not occupy a local email slot. A wrong change lets one block a later local account's email, or collide with the unique email index. Proof: `path: packages/api/tests/Feature/Federation/FederatedIdentityNamespaceTest.php` assertion `principal_email_stays_null`
- MCP client-metadata fetching behaves exactly as before after its fetcher is extracted. A wrong change opens an SSRF hole in MCP or breaks connecting an AI assistant. Proof: `path: packages/api/tests/Feature/Mcp/CimdResolverTest.php`, `path: packages/api/tests/Unit/Mcp/CimdResolverGuardTest.php`
- An id-token with a wrong signature, issuer, audience, nonce, algorithm or expiry never signs anyone in. A wrong change signs in a stranger. Proof: `path: packages/api/tests/Unit/Oidc/IdTokenValidatorTest.php` assertion `every_invalid_token_is_refused`
- A flow, authorization code or logout token can be used once. A wrong change allows replay. Proof: `path: packages/api/tests/Feature/Oidc/OidcFlowStoreTest.php` assertion `second_use_fails`, `path: packages/api/tests/Feature/Federation/BackchannelLogoutTest.php` assertion `jti_replay_refused`
- A typed workspace address that is not an approved partner makes no outbound request. A wrong change turns the sign-in page into a request relay. Proof: `path: packages/api/tests/Feature/Federation/FederationSignInStartTest.php` assertion `unapproved_address_makes_no_request`
- A removed or disabled home account ends host access, and a home outage does not lock people out inside the grace window. A wrong change leaves ex-colleagues signed in or locks everyone out. Proof: `path: packages/api/tests/Feature/Federation/FederationRevocationTest.php`
- Federated people at the host reach only the Teams the host admin put them in. A wrong change shows them the whole directory. Proof: `path: packages/api/tests/Feature/Federation/FederationReachTest.php` assertion `colleagues_only_from_shared_teams`
- After chunk A, B, or C alone, main works and nothing is reachable by users: A and C add tables and services with no public route that signs in; B's endpoints answer "not enabled" while the switch is off. Proof: `cmd: cd packages/api && php artisan test tests/Feature/Auth tests/Feature/Mcp tests/Feature/Oidc tests/Feature/Federation`
- Upgrading an instance with no federation configured changes nothing visible: migrations add tables and columns with defaults only. Proof: `path: packages/api/tests/Feature/Federation/FederationMigrationTest.php` assertion `existing_users_default_to_local`. The merge-blocking upgrade e2e job in CI covers the real upgrade.

## Chunks

### Chunk A: OIDC relying-party foundation (shared with Epic #1588)

- **id:** `chunk-a-oidc-rp`
- **Skill:** api, security
- **Inputs:** the hardened fetcher exists inside the MCP client — `path: packages/api/app/Services/Mcp/CimdResolver.php:278`; the public-address check — `path: packages/api/app/Support/Net/PublicIp.php:27`; `lcobucci/jwt` is installed — `path: packages/api/composer.json:12`; the limiter and the security checklist — `path: .agents/skills/security/SKILL.md`
- **Done when:** the layer supports client authentication `none`, `client_secret_basic` and `client_secret_post`, and sticks to standard parameters only; one hardened fetcher (https on the approved origin's port, loopback `http` only in `local` and `testing`) is extracted and used by both the MCP resolver and the new layer, with the MCP tests unchanged and green; `App\Services\Oidc` offers discovery (with issuer pinning), key set cache with capped rotation refetch, authorization request (state, nonce, PKCE S256, fixed redirect URI), flow store (database, hashed id, single use, 10 minutes, browser-bound cookie), token exchange, id-token validation, and a purpose-handler interface; a generic callback route dispatches to the handler named in the flow; the layer returns verified claims and issues nothing; threat rows T1, T2, T4–T10 each have a test that attempts the bypass; no admin screen, no account mapping; a short `docs` note in the spec folder for chunk authors of Epic #1588 states the handler interface; OpenAPI describes the callback
- **Verify with:** `cd packages/api && composer done-gate` (or CI shards); `php artisan test tests/Unit/Oidc tests/Feature/Oidc tests/Feature/Mcp`; security checklist answered in the PR
- **Parallel with:** `chunk-b-oidc-provider`, `chunk-c-host-trust`
- **UI:** none

### Chunk B: Home workspace as identity provider

- **id:** `chunk-b-oidc-provider`
- **Skill:** api, security
- **Inputs:** signing keys and a published key set with a previous key — `path: packages/api/app/Services/Auth/JwtConfigService.php:22`; MCP OAuth web sign-in redirect — `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:26`; client metadata validation — `path: packages/api/app/Services/Mcp/CimdResolver.php:41`
- **Done when:** discovery at `/.well-known/openid-configuration`; authorize endpoint that fetches a `client_id` only when it is an https URL, the switch is on and its origin is on the allow-list (an empty list allows no fetch), otherwise looks it up as a manual client and never fetches it; requires same-origin redirect and logout URIs, PKCE S256 and a fixed `response_type=code`, then uses the existing web sign-in with the second step and re-authenticates when `prompt=login` is sent or `auth_time` is older than `max_age` (the MCP controller does neither); consent screen contract (API only; the screen is chunk G); grants table; token endpoint that returns an id-token with the claims in the spec (pairwise `sub`, `preferred_username`, `name`, `auth_time`, `amr`, `sid`, `nonce`; no `role`; `iss` is the workspace origin; a test proves an id-token is refused as an API access token) and, for `offline_access`, a hashed, rotating refresh token tied to the grant (previous token valid until the new one is first presented; older reuse revokes the grant); `users.federation_uid` created lazily; `federation_secret` generated once in app settings; admin switch and allowed-origin list in the admin API, off by default; manual client registration in the admin API (name, redirect URIs, optional `backchannel_logout_uri` on the same origin, generated `client_id`, generated secret stored hashed, delete) and token-endpoint client authentication `none`, `client_secret_basic`, `client_secret_post`; `sid` in id-token; `end_session_endpoint`; discovery advertises exactly what is supported, including back-channel logout support, and is registered outside the `routes/web.php` front-controller catch-all; endpoints answer "not enabled" while off; tests for each endpoint's bypass attempts (wrong redirect, wrong verifier, replayed code, unlisted origin, metadata on another origin, oversize metadata)
- **Verify with:** `cd packages/api && composer done-gate`; `php artisan test tests/Feature/Federation/Provider`; a curl walk-through of the flow against a local instance with a scratch client metadata document
- **Parallel with:** `chunk-a-oidc-rp`, `chunk-c-host-trust`
- **UI:** none (the consent screen and settings are chunk G)

### Chunk C: Host trust and identity store

- **id:** `chunk-c-host-trust`
- **Skill:** api, security
- **Inputs:** core identity tables — `path: packages/api/database/migrations/wgw/2026_06_06_000010_wgw_create_core_identity_tables.php:26`; the Teams membership service the Teams admin uses — `path: packages/api/app/Services/Teams/TeamRoles.php`; username rule — `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:248`, `path: packages/api/app/Services/Installer/InstallerWizardService.php:316`, `path: packages/api/app/Services/Installer/WgwInstallEnv.php:108`
- **Done when:** migrations add `partners`, `federated_identities`, `federation_invites` and the column `users.origin` (default `local`); admin API (org admin only, OpenAPI described) to add a partner by workspace address (discovery is fetched through chunk A's fetcher once the fetcher exists; until then the service takes a discovery document through its interface and chunk D wires the fetch), approve, suspend, remove, list, create and revoke invitations, list identities, disable an identity; partner `registration` mode `metadata_document` or `manual` (manual stores the client id and an encrypted secret); invitation tokens are 256-bit, stored hashed, single use, 14 days; every username-rule check (admin create, installer wizard, install env) refuses names starting with `fed-`; identity states `invited`, `active`, `suspended`, `ended`, `blocked` with admin block and unblock; local password and recovery paths treat `origin = federated` as an unknown user (`LoginIdentifierResolver` and the validator); tests for namespace isolation, partner isolation, invitation lifecycle and the migration default; no sign-in route yet
- **Verify with:** `cd packages/api && composer done-gate`; `php artisan test tests/Feature/Federation tests/Feature/Auth`
- **Parallel with:** `chunk-a-oidc-rp`, `chunk-b-oidc-provider`
- **UI:** none

### Chunk D: Federated sign-in on the host

- **id:** `chunk-d-federated-sign-in`
- **Skill:** api, security
- **Inputs:** the standard token pair for a username — `path: packages/api/app/Services/Auth/AuthTokenService.php:183`; the per-request enabled check — `path: packages/api/app/Services/Auth/UserEnabledGuard.php:27`; app password creation — `path: packages/api/app/Services/Auth/AppPasswordService.php:78`; chunks A and C
- **Done when:** a `federation` purpose handler on chunk A's layer; flow start endpoint (typed workspace address or invitation link; asks for `openid offline_access` and stores the refresh token encrypted; approved partners only, no request for anything else, neutral answer); callback that finds the identity by (partner, sub), accepts an invitation only with the token and the case-folded `preferred_username` match, stores `sid`, sets an `ended` identity back to `active` on a valid id-token from an approved partner, refuses `suspended` and `blocked`, creates the `fed-` user and adds the invited Teams, and issues the standard session; refusal paths all answer alike; the host serves its client metadata document (`redirect_uris`, `backchannel_logout_uri`, `token_endpoint_auth_method: none`); app passwords for federated users after a `max_age` 300 home sign-in and bound to an active identity (Q6); `amr` and `auth_time` stored, nothing enforced (Q5); federated users cannot be Team or org admin (Q2); tests for each T-row owned by D (T3, T7, T8, T12–T14) and for `FederationReachTest`
- **Verify with:** `cd packages/api && composer done-gate`; two local instances, one as home (needs chunk B) and one as host: own browser e2e of invitation, sign-in, second visit, uninvited person refused; cold browser first visit
- **Parallel with:** none (needs A and C; end-to-end needs B)
- **UI:** none (the sign-in entry and invitation page are chunk G)
- **Decisions:** Q2, Q5, Q6 decided 2026-12-03

### Chunk E: Revocation and lifecycle

- **id:** `chunk-e-revocation`
- **Skill:** api, security
- **Inputs:** session revoker — `path: packages/api/app/Services/Auth/UserSessionRevoker.php:21`; refresh path of the standard token pair — `path: packages/api/app/Services/Auth/AuthTokenService.php:183`; the existing outbound-free request model on shared hosting — `path: packages/api/app/Services/Installer/WgwSchemaMigrator.php`; chunk D
- **Done when:** home side: deleting or disabling a user, and forgetting a host, revoke the grant and refresh tokens and queue a back-channel logout notice in a database outbox (one attempt at once; retried when the row is next touched and by the scheduled command when one exists; no worker); host side: back-channel logout receiver (body cap before parsing, signature, issuer, audience, `events`, no `nonce`, `jti` single use, `iat` within 5 minutes; no state change on any failure) disables the identity and calls `revokeAll`; hourly re-check on refresh (redeem the stored home refresh token, single-flight through a conditional update of `home_check_attempted_at`, new token stored before the old one is dropped, `invalid_grant` ends the identity only when the presented token was still the stored one); grace window (Q3) enforced on refresh and on DAV, with at most one 3 s synchronous re-check per 15 minutes per identity, never one per request; suspend and remove of a partner revoke sessions; back-channel logout resolved by `sub` or stored `sid`; tests for concurrent re-checks (no false disable), identity revival after a home re-enable, `blocked` staying refused, explicit removal, lost notice with a re-check, home outage inside and outside the grace window, a replayed notice, forged notice, and DAV with an app password after removal
- **Verify with:** `cd packages/api && composer done-gate`; two local instances: delete the person at the home, the host session ends; stop the home, access ends after the grace window (shortened by a test setting, which is test-environment only)
- **Parallel with:** none (needs D and B)
- **UI:** none
- **Decisions:** Q3 decided 2026-12-03 (24 hours); Q10 verified

### Chunk F: Host admin UI

- **id:** `chunk-f-host-admin-ui`
- **Skill:** apps-ui, accessibility, storybook
- **Inputs:** chunk C's admin API; the existing Admin pane layout (sidebar groups, one list look) — `path: packages/apps/src/`
- **Done when:** an Admin pane "Other workspaces": add by workspace address, show the issuer found, approve, suspend, remove; a list of people from each workspace with state; invite by `username@workspace`, choose Teams, copy the link (Q7); plain messages for an unreachable or private address; keyboard and screen-reader checked; stories for every state; Vitest for the logic
- **Verify with:** `pnpm --dir packages/apps exec vitest run`; Storybook smoke; own browser e2e against a local instance; screenshots for the product lead
- **Parallel with:** chunk G (different pane), after C
- **UI:** **visible. Waits for the product lead's local look before it is pushed or merged.**

### Chunk G: Sign-in entry, consent and workspace list

- **id:** `chunk-g-sign-in-ui`
- **Skill:** apps-ui, accessibility, storybook
- **Inputs:** the existing sign-in page; chunks B (consent, grants, switch) and D (start, invitation page)
- **Done when:** on the sign-in page a "Sign in to another workspace" entry with a workspace address field (Q9) and neutral error text; the invitation landing page; the home's consent screen ("Sign in to `<host>` as `<you>`") with Allow and Cancel; an account page "Other workspaces" listing workspaces the person has used with Forget (Q4); the home admin switch and allowed-origin list in Admin (Q1); stories and Vitest; keyboard and screen-reader checked
- **Verify with:** `pnpm --dir packages/apps exec vitest run`; Storybook smoke; own browser e2e of the two-instance flow; screenshots for the product lead
- **Parallel with:** chunk F, after B and D
- **UI:** **visible. Waits for the product lead's local look before it is pushed or merged.**

### Chunk N: Nextcloud interoperability

- **id:** `chunk-n-nextcloud`
- **Skill:** testing, security, api
- **Inputs:** current Nextcloud documentation for `user_oidc` and the OIDC Identity Provider app — https://docs.nextcloud.com/server/stable/admin_manual/configuration_user/user_auth_oidc.html, https://github.com/H2CK/oidc; chunks B (manual client registration), C (manual partner), D and E
- **Done when:** a scripted local Nextcloud (Docker, both apps installed, PKCE set explicitly) is documented in `packages/api/tests/` fixtures or a test note; direction 1, Nextcloud as home: a workspace admin adds the Nextcloud instance as a manual partner, invites `username@<nextcloud address>`, and the Nextcloud person signs in with no new password; direction 2, Nextcloud as host: the Nextcloud admin registers the workspace home by hand, and a workspace person signs in to Nextcloud through `user_oidc`; both directions record which claims were sent (`sub`, `preferred_username`, `name`, `sid`), whether refresh tokens and back-channel logout work, and what the PKCE default is; every gap is either fixed inside the standard or written down as a documented limit (for example "no back-channel logout from Nextcloud as home: the hourly re-check covers it"); no private extension is added to make it pass
- **Verify with:** the two walk-throughs above in a real browser, with screenshots of each end; the resulting limits table goes into the PR
- **Parallel with:** chunk E, chunk F, chunk G (after B and D)
- **UI:** none new

### Chunk V: Cross-chunk verify

- **id:** `chunk-v-verify`
- **Skill:** testing, security
- **Inputs:** all merged chunks
- **Done when:** read-only verifier subagent from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md) returns `PASS` or `PASS_WITH_NITS`; the parent ran [done-checklist](../../skills/developer/done-checklist.md); two real instances (and chunk N's Nextcloud) prove each success signal of Product#171 (invite by address, sign in without a new password, host admin limits reach, home removal ends access, the person sees their workspaces); a Safari and a cold-browser first visit pass; the security checklist is answered per pre-auth endpoint; `gh issue view 2569` AC checked with verify-issue
- **Verify with:** the list above
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI → failing feature test → implement → `composer done-gate` ([testing/test-first.md](../../skills/testing/test-first.md))
- [ ] Unit tests for the id-token validator and the fetcher with hostile inputs (the T-rows), not only the happy path
- [ ] Two-instance end-to-end after D, repeated after E and G
- [ ] UI: mock-tier Storybook → Vitest for logic → optional `play` for the sign-in entry
- [ ] Security review of every pre-auth endpoint ([security](../../skills/security/SKILL.md))

## Doc updates (only if user wants)

- Admin docs for adding a partner and inviting people, and a note for Epic #1588 authors on the relying-party layer, after chunk A and F.
