# Admin security policy: required two-factor and protocol sign-in

Derived from [spec.md](./spec.md). Sequential chunks, one PR. Source Task #3049.

## Goal

See [spec.md](./spec.md): two install-wide policies with one grace period, a forced setup step at sign-in, protocol refusal in `ProtocolCredentials`, an admin pane with affected people, an inbox notice, an audit table.

## Budget

Follow-up of #2270 (two-factor, app passwords). No Goal; displaces nothing.

## Non-goals

See [spec.md](./spec.md).

## What exists

- The `mfa_required` answer after a correct password, for `spa` and `oauth`. `path: packages/api/app/Services/Auth/Mfa/MfaSignIn.php:40`
- A `replace` challenge that carries a new secret and confirms one code before tokens: the pattern for `setup`. `path: packages/api/app/Services/Auth/Mfa/MfaSignIn.php:113`
- Setup and enable of an authenticator, with recovery codes and every session ended. `path: packages/api/app/Services/Auth/Mfa/UserMfaService.php:53`
- Web sign-in calls the challenge after the password. `path: packages/api/app/Services/Auth/AuthTokenService.php:76`
- Assistant connect runs both steps on one route by challenge kind. `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:86`
- DAV and Meet Basic share one password check; two-factor on refuses the account password before the caller's closure. `path: packages/api/app/Services/Auth/ProtocolCredentials.php:61`
- DAV Basic auth: browser-session gate first, throttled path takes app passwords only, APCu verified-password memory. `path: packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:39`
- Meet Basic auth uses the same two calls. `path: packages/api/app/Services/Meet/MeetRequestAuth.php:79`
- `users.origin` marks `federated` and `guest` users. `path: packages/api/app/Models/User.php:36`
- Install-scoped settings table. `path: packages/api/app/Models/AppSetting.php:42`
- Inbox rows fall back to stored title and body for an unknown domain/action. `path: packages/api/app/Services/Notify/NotificationCopyFormatter.php:66`
- Login screen steps, including the replacement QR step to reuse. `path: packages/apps/src/login-core/src/use-login-sign-in.ts:13`
- Admin pane with a confirm dialog (assistants). `path: packages/apps/src/admin-core/src/admin-mcp-pane.tsx:26`

## Considered

Considered: per-user grace that starts at the first prompt — rejected; a user who never opens the web app would keep DAV with the account password forever, and the admin could not name one date in the confirm or in a questionnaire. One deadline per policy is predictable; people added after it set up at first sign-in, which is normal onboarding.
Considered: writing the policy through the generic `PUT /admin/settings` autosave — rejected; that path has no confirm step and no audit row. A dedicated endpoint logs every change and the keys stay out of `SettingKeys::all()`.
Considered: refusing the password sign-in after the deadline and sending people to Settings — rejected; they cannot reach Settings without tokens. The setup step at sign-in is the only path that cannot lock anyone out.
Considered: asking for setup on refresh — rejected; it needs a forced-setup path inside a signed-in app. Instead refresh is refused after the deadline (decided on the PR review), which sends people to the password step, where the setup step already exists.
Considered: a generic admin audit table — rejected for now; one table scoped to this policy is what the AC asks and is easy to fold into a general one later.
Considered: a banner in Settings as the DAV notice — rejected; people who only use a calendar app rarely open Settings. The inbox row reaches them on any device with push.

## Affected packages

- packages/api | packages/apps | docs

## Dependencies

1. Chunk A (policy store, audit) before B, C, D.
2. B (protocol) and C (sign-in setup) are independent of each other.
3. D (admin API + notice) before E (admin pane); C before F (login step).
4. G (docs, e2e) last.

## Open decisions

None — every choice for this work is made.

## Invariants

- With both policies at their defaults nothing changes: sign-in, DAV Basic with the account password, Meet Basic. Proof: `path: packages/api/tests/Feature/Admin/SecurityPolicyAdminTest.php`
- Two-factor on still refuses the account password over DAV, also from APCu memory. Proof: `path: packages/api/tests/Feature/Auth/ProtocolSignInPolicyTest.php`
- Browser-session DAV keeps working with protocol `off`. Proof: `path: packages/api/tests/Feature/Auth/ProtocolSignInPolicyTest.php`
- A covered user never gets tokens after the deadline without confirming a code. Proof: `path: packages/api/tests/Feature/Auth/TwoFactorPolicySignInTest.php`
- Guests and federated users are never covered. Proof: `path: packages/api/tests/Feature/Auth/ProtocolSignInPolicyTest.php`
- `admins` → `everyone` keeps an admin deadline that already passed. Proof: `path: packages/api/tests/Feature/Auth/TwoFactorPolicySignInTest.php`
- The generic admin settings save cannot change the policy. Proof: `path: packages/api/tests/Feature/Admin/SecurityPolicyAdminTest.php`
- Existing login steps (code, recovery, replacement) are unchanged. Proof: `path: packages/apps/src/login-core/src/login-screen.test.tsx`

## Chunks

### Chunk A: Policy store and audit

- **id:** `policy-store`
- **Skill:** api
- **Inputs:** `AppSetting`, `AdminRoleResolver` — `path: packages/api/app/Models/AppSetting.php:42`
- **Done when:** `SecurityPolicy` reads values, deadlines, coverage; `SecurityPolicyWriter` saves with since-rules and audit rows; migration adds `security_policy_changes` and `users.mfa_setup_skips`, `users.mfa_setup_skipped_at`.
- **Verify with:** `php artisan test --filter=SecurityPolicy`
- **Parallel with:** none

### Chunk B: Protocol sign-in

- **id:** `protocol-policy`
- **Skill:** api, security
- **Inputs:** `path: packages/api/app/Services/Auth/ProtocolCredentials.php:61`
- **Done when:** off / app passwords only / covered-after-deadline refuse in both methods before the closure; DAV and Meet feature tests per value.
- **Verify with:** `php artisan test --filter=ProtocolSignInPolicy`
- **Parallel with:** `signin-setup`

### Chunk C: Setup step at sign-in

- **id:** `signin-setup`
- **Skill:** api, security
- **Inputs:** `path: packages/api/app/Services/Auth/Mfa/MfaSignIn.php:40`
- **Done when:** `mfa_setup_required` on `auth/token` and `oauth/session`; `setup` and `skip` routes for `spa`; `oauth/session` takes `{challenge, code}` and `{challenge, skip}`; OpenAPI updated.
- **Verify with:** `php artisan test --filter=TwoFactorPolicySignIn`
- **Parallel with:** `protocol-policy`

### Chunk D: Admin API, notice, CLI

- **id:** `admin-api`
- **Skill:** api
- **Inputs:** chunk A
- **Done when:** `GET/PUT /admin/security-policy`, `GET /admin/security-policy/impact`, self-coverage 409, inbox notice on `app_passwords_only` and on a stricter two-factor policy, refresh refused after the deadline, `wgw:security-policy`.
- **Verify with:** `php artisan test --filter=SecurityPolicyAdmin`
- **Parallel with:** none

### Chunk E: Admin Security pane

- **id:** `admin-pane`
- **Skill:** apps-ui, workspace
- **Inputs:** chunk D; `path: packages/apps/src/admin-core/src/admin-mcp-pane.tsx:26`
- **Done when:** `/admin/security` with both selects, grace days, counts, confirm naming people, recent changes; Vitest.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/admin-core/src/admin-security-pane.test.tsx`
- **Parallel with:** `login-setup`

### Chunk F: Login setup step

- **id:** `login-setup`
- **Skill:** apps-ui
- **Inputs:** chunk C; `path: packages/apps/src/login-core/src/use-login-sign-in.ts:13`
- **Done when:** the setup step (QR, code, skip with deadline) on web sign-in and assistant connect, then recovery codes; Vitest.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/login-core`
- **Parallel with:** `admin-pane`

### Chunk G: Docs and e2e

- **id:** `docs-e2e`
- **Skill:** document, testing
- **Inputs:** chunks A–F
- **Done when:** help page, `SECURITY.md`, `api-auth.md`; Playwright spec for the forced setup step.
- **Verify with:** `pnpm run check:agent-docs`
- **Parallel with:** none

## Test plan

- [ ] API feature tests per policy value on web sign-in, assistant connect, DAV Basic, Meet Basic.
- [ ] Vitest for the login step and the admin pane.
- [ ] Playwright: forced setup at sign-in (skip during grace, setup after).
- [ ] API and apps done gates.

## Doc updates (only if user wants)

- `docs/two-factor-authentication.md`, `SECURITY.md`, `packages/api/docs/api-auth.md`.
