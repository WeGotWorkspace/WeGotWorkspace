# Engineering tasks — Sign in to another workspace with your own workspace account (federation)

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-oidc-rp` | builder | api, security | `packages/api/app/Services/Oidc/` (new), `packages/api/app/Services/Mcp/CimdResolver.php` (fetcher extracted), `packages/api/app/Support/Net/`, `packages/api/database/migrations/wgw/` (flows, issuers, key cache), `packages/api/routes/api.php` (callback), `packages/api/openapi/openapi.json`, `packages/api/tests/Unit/Oidc/`, `packages/api/tests/Feature/Oidc/` | `cd packages/api && composer done-gate` and `php artisan test tests/Unit/Oidc tests/Feature/Oidc tests/Feature/Mcp` |
| `chunk-b-oidc-provider` | builder | api, security | `packages/api/app/Services/Federation/Provider/` (new), `packages/api/app/Http/Controllers/Federation/` (new), `packages/api/app/Services/Auth/JwtConfigService.php` (read only), `packages/api/database/migrations/wgw/` (grants, `users.federation_uid`), `packages/api/routes/`, `packages/api/openapi/openapi.json`, `packages/api/tests/Feature/Federation/Provider/` | `cd packages/api && composer done-gate` |
| `chunk-c-host-trust` | builder | api, security | `packages/api/app/Services/Federation/Host/` (new), `packages/api/app/Http/Controllers/Api/V1/Admin/` (partners, invitations), `packages/api/app/Services/Auth/LoginIdentifierResolver.php`, `packages/api/app/Services/Auth/SabreCredentialValidator.php`, `packages/api/app/Services/Admin/AdminUserProvisionerService.php`, `packages/api/app/Services/Installer/InstallerSeeder.php`, `packages/api/database/migrations/wgw/` (partners, identities, invites, `users.origin`), `packages/api/openapi/openapi.json`, `packages/api/tests/Feature/Federation/` | `cd packages/api && composer done-gate` |
| `chunk-d-federated-sign-in` | builder | api, security | `packages/api/app/Services/Federation/Host/SignIn/` (new), `packages/api/app/Services/Auth/AuthTokenService.php`, `packages/api/app/Services/Auth/AppPasswordService.php`, `packages/api/app/Http/Controllers/Federation/`, `packages/api/routes/`, `packages/api/tests/Feature/Federation/` | `cd packages/api && composer done-gate`; two-instance browser e2e |
| `chunk-e-revocation` | builder | api, security | `packages/api/app/Services/Federation/Revocation/` (new), `packages/api/app/Services/Auth/UserSessionRevoker.php`, `packages/api/app/Services/Auth/RefreshTokenRepository.php`, `packages/api/app/Dav/Auth/`, `packages/api/routes/console.php` (outbox retry), `packages/api/database/migrations/wgw/` (outbox, logout `jti`), `packages/api/tests/Feature/Federation/` | `cd packages/api && composer done-gate`; two-instance browser e2e |
| `chunk-f-host-admin-ui` | builder | apps-ui, accessibility, storybook | `packages/apps/src/` Admin pane "Other workspaces" (new), stories | `pnpm --dir packages/apps exec vitest run`; Storybook smoke. Waits for the product lead's local look. |
| `chunk-g-sign-in-ui` | builder | apps-ui, accessibility, storybook | `packages/apps/src/` sign-in page, invitation page, consent screen, account "Other workspaces", Admin switch, stories | `pnpm --dir packages/apps exec vitest run`; Storybook smoke. Waits for the product lead's local look. |
| `chunk-n-nextcloud` | builder | testing, security, api | local Nextcloud fixture (Docker), `packages/api/tests/Feature/Federation/` notes, manual registration endpoints from B and C | two-direction browser walk-through; limits table in the PR |
| `chunk-v-verify` | verifier | testing, security | none (read-only) | verifier `PASS` or `PASS_WITH_NITS`; two-instance e2e; [done-checklist](../../skills/developer/done-checklist.md) |

## Parallel map

- Start together: `chunk-a-oidc-rp`, `chunk-b-oidc-provider`, `chunk-c-host-trust` (different directories and tables; A also edits `CimdResolver.php`, so B must not touch that file; B reads it only).
- After A and C: `chunk-d-federated-sign-in`.
- After D (and B): `chunk-e-revocation`.
- After C: `chunk-f-host-admin-ui`. After B and D: `chunk-g-sign-in-ui`. F and G can run together.
- After B and D: `chunk-n-nextcloud`, beside E, F and G.
- Last: `chunk-v-verify`.

## Notes

- Chunk `id` values must match `plan.md` chunk IDs and multitask handoff names.
- Decisions Q1–Q9 and Q11 are made (2026-12-03, in `plan.md`); chunks A, B, C, D, E and N are unblocked from the product side. Only Q10, a technical check, is chunk E's first step. F and G still wait for the product lead's local look.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
