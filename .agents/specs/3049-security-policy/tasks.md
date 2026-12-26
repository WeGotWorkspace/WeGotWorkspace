# Engineering tasks — Admin security policy

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `policy-store` | builder | api | `packages/api/app/Services/Auth/Policy/` | `php artisan test --filter=SecurityPolicy` |
| `protocol-policy` | builder | api | `packages/api/app/Services/Auth/ProtocolCredentials.php` | `php artisan test --filter=ProtocolSignInPolicy` |
| `signin-setup` | builder | api | `packages/api/app/Services/Auth/Mfa/MfaSignIn.php`, `OAuthSessionController.php`, `MfaChallengeController.php` | `php artisan test --filter=TwoFactorPolicySignIn` |
| `admin-api` | builder | api | `packages/api/app/Http/Controllers/Api/V1/Admin/SecurityPolicyController.php` | `php artisan test --filter=SecurityPolicyAdmin` |
| `admin-pane` | builder | apps-ui | `packages/apps/src/admin-core/src/admin-security-pane.tsx` | `pnpm --dir packages/apps exec vitest run src/admin-core/src/admin-security-pane.test.tsx` |
| `login-setup` | builder | apps-ui | `packages/apps/src/login-core/src/` | `pnpm --dir packages/apps exec vitest run src/login-core` |
| `docs-e2e` | builder | document, testing | `docs/two-factor-authentication.md`, `SECURITY.md`, `packages/api/docs/api-auth.md`, `packages/apps/e2e/` | `pnpm run check:agent-docs` |

## Notes

- Chunk `id` values match `plan.md`.
- On scope change: update the issue first, then re-sync spec/plan/tasks and the body-hash.
