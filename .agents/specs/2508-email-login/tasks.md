# Engineering tasks — Sign in with email address or username

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-unique-email` | builder | api, security, apps-ui | `packages/api/app/Services/Admin/AdminUserProvisionerService.php`, `packages/api/app/Services/Settings/UserProfileService.php`, `packages/api/app/Services/Installer/InstallerSeeder.php`, `packages/api/database/migrations/wgw/`, `packages/api/app/Services/Installer/WgwSchemaMigrator.php` (retry), `packages/api/routes/console.php` (`wgw:email:enforce-unique`), `packages/api/openapi/openapi.json`, `packages/apps/src/` (email field hint) | `cd packages/api && composer done-gate` and `pnpm --dir packages/apps exec vitest run` |
| `chunk-b-email-sign-in` | builder | api, security, apps-ui | `packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php`, `packages/api/app/Services/Auth/` (resolver, `AuthTokenService`, `PasswordRecoveryService`, `LoginRateLimiter`), `packages/api/app/Services/Meet/MeetRequestAuth.php`, `packages/api/app/Http/Requests/Api/V1/AuthTokenRequest.php`, `packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php`, `packages/apps/src/` sign-in form | `cd packages/api && composer done-gate` and `pnpm --dir packages/apps exec vitest run` |

## Notes

- Chunk `id` values must match `plan.md` chunk IDs and multitask handoff names.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
