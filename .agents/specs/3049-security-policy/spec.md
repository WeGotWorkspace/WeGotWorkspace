Source: #3049 (body-hash: f54a42c5)

# Admin security policy: required two-factor and protocol sign-in

Technical translation of Task #3049. Builds on two-factor and app passwords from #2270 (#2273, #2271, #2511).

## Goal

An admin sets two install-wide policies (one install is one tenant on SaaS, so per install is per tenant): who must use two-factor sign-in (`off | admins | everyone`), and how DAV Basic and Meet Basic clients sign in (`account_password_allowed | app_passwords_only | off`), with one grace period in days (default 7, 0 = immediate). A covered user without two-factor who signs in with a password gets a setup step (scan, confirm a code, save recovery codes) before any token or web session, on web sign-in and on assistant connect. Until the deadline the step can be skipped; skips are counted per user and shown to the admin. The admin sees who is affected before a stricter value is saved, the affected DAV users get an inbox notice with a link to app passwords, and every change is stored with who and when.

## Non-goals

- Passkeys / WebAuthn, app-password expiry, per-group policies (issue non-goals).
- SSO users (#1588): that Epic decides `amr` or exemption. Today every local user is covered.

## Affected packages

- `packages/api` — policy store, sign-in setup step, protocol checks, admin endpoints, audit table, notice, CLI.
- `packages/apps` — login setup step, admin Security pane.
- `docs/` — help page, `SECURITY.md`, `packages/api/docs/api-auth.md`.

## Technical constraints

- Settings live in `app_settings` (install-scoped, the tenant boundary; there is no `tenant_id`). Keys: `two_factor_policy`, `protocol_sign_in_policy`, `security_policy_grace_days`, plus internal `two_factor_policy_since`, `two_factor_admins_since` and `protocol_sign_in_policy_since` (UTC ISO timestamps). They are not in `SettingKeys::all()`, so the generic `PUT /admin/settings` cannot write them; only the policy endpoint (which logs) and the CLI do.
- Deadline = `*_since` + grace days. `*_since` is set when a policy becomes stricter, kept when it relaxes to a value that is still on, cleared when it goes off. Admins keep their own two-factor deadline: `two_factor_admins_since` is set only when the two-factor policy leaves `off`, kept on `admins` ↔ `everyone`, cleared on `off`; an admin's deadline is the earlier of the two. So `admins` → `everyone` never gives an admin a grace period that already ended. Changing only the grace days moves every deadline.
- Covered for two-factor: enabled users with `origin = local`; `admins` covers `AdminRoleResolver::isAdmin`. Federated and guest users are never covered (no local password).
- Setup step = a new `auth_challenges.kind = setup` with the new secret in `pending_secret` (encrypted cast), same TTL, attempt cap and limiter order as `replace`. Confirming calls `UserMfaService::startSetup` + `enable` (recovery codes, every older session ended) and then issues tokens; the epoch is read after `enable`.
- Skip: allowed only while `now < deadline`; increments `users.mfa_setup_skips` and sets `users.mfa_setup_skipped_at`, then issues tokens exactly like a plain password sign-in. After the deadline the skip route answers 403 `mfa_setup_required`.
- Protocol check order in `ProtocolCredentials` (DAV and Meet Basic, also the throttled `verifyAppPasswordOnly`): policy `off` refuses everything; then app password; then the account password is refused when two-factor is on, or policy is `app_passwords_only` and its deadline passed, or the two-factor policy covers the user and its deadline passed. All refusals happen before the caller's closure, so the APCu verified-password memory never answers.
- Browser-session DAV (`SabreUiAuthGate`) is not Basic and is never refused by the policy.
- Last admin: the forced step is always a setup the person can finish, never a refusal; `wgw:mfa:reset` stays; saving a two-factor policy that covers the saving admin needs two-factor on for that admin (409 `mfa_required_for_policy`); `php artisan wgw:security-policy` shows and changes the policy from the server.
- Audit: table `security_policy_changes` (actor, setting, old_value, new_value, created_at) plus a `security_policy_changed` log line. Actor is the admin username or `cli`.
- OpenAPI: new routes and schemas in `packages/api/openapi/openapi.json`; the sign-in response union gains `mfa_setup_required`.

## Edge cases

- A covered user with an unconfirmed setup row from Settings: the sign-in setup replaces the pending secret (`startSetup` already does).
- Two-factor turned on in another tab while the setup challenge is open: `startSetup` throws 409 `mfa_already_enabled`; the client goes back to the password.
- An admin reset under `everyone` after the deadline: the next sign-in shows the setup step without skip. That is the way back in.
- A user disabled while a setup challenge is open: refused like `replace`.
- Grace 0: the step has no skip from the first sign-in.
- Policy relaxed to `off`: open setup challenges stay valid until they expire; confirming still turns two-factor on, skipping still signs in.
- `protocol_sign_in_policy = off`: Basic answers 401 for every user, app passwords included, with no grace; the throttled path refuses too.
- Notice: sent once per change to `app_passwords_only`, and once per change that makes the two-factor policy stricter (dedupe key per change and deadline), only to local users with `dav_password_used_at` in the last 30 days and without two-factor; for a two-factor change only to the people it covers. Each names the person's own date: the protocol deadline or their two-factor deadline, whichever is first. One save sends each person one notice.
- Refresh: after their two-factor deadline, a covered user without two-factor cannot refresh or fork a web session (`401`, the refresh cookie is cleared, the session's refresh chain is revoked). They sign in with their password and meet the setup step there. Before the deadline, refresh works as before. Native device tokens and assistant tokens are not part of this rule.
