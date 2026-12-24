# Engineering tasks — Mail client for your own IMAP and SMTP account

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `mail-spike-providers` | builder | testing | scratch script, `.agents/specs/401-mail-client/RESULTS.md` | review of `RESULTS.md` |
| `mail-imap-client` | builder | api | `packages/api/app/Services/Imap/`, `packages/api/app/Services/Calendars/Imip/` | `cd packages/api && php scripts/done-gate.php` |
| `mail-accounts` | builder | api, security | `packages/api/app/Services/Mail/`, `packages/api/openapi/` | `cd packages/api && php scripts/done-gate.php` |
| `mail-ci-imap` | builder | testing | `compose.dev.yml`, `.github/workflows/`, `packages/api/docs/mail/` | CI job with and without the service |
| `mail-jmap-read` | builder | api | `packages/api/app/Services/Jmap/`, `packages/api/database/migrations/` | `cd packages/api && php scripts/done-gate.php` |
| `mail-jmap-write` | builder | api | `packages/api/app/Services/Jmap/`, `packages/api/app/Services/Mail/` | `cd packages/api && php scripts/done-gate.php` |
| `mail-fetch-doorbell` | builder | api, live-source | `packages/api/app/Console/`, `packages/apps/src/lib/live/` | `cd packages/api && php scripts/done-gate.php`; traffic harness |
| `mail-offline` | builder | workspace | `packages/apps/src/lib/offline/mail/`, `packages/apps/src/lib/offline/core/storage-policy.ts`, `packages/apps/src/lib/jmap-client/mail/` | `pnpm --dir packages/apps exec vitest run src/lib/offline src/lib/jmap-client/mail` |
| `mail-later` | builder | api, workspace | `packages/api/app/Services/Mail/Later/`, `packages/apps/src/lib/api/wgw/mail-jmap-source.ts` | `cd packages/api && WGW_TEST_IMAP_REQUIRED=1 php vendor/bin/phpunit tests/Feature/Mail/MailSnoozeAndSendLaterContractTest.php` |
| `mail-ui-port` | builder | apps-ui, storybook | `packages/apps/src/mail-core/`, `packages/apps/src/lib/api/mock/mail-*.ts` | `pnpm test:apps-done-gate` |
| `mail-app-wiring` | builder | workspace, apps-ui | `packages/apps/src/mail-core/`, `packages/apps/src/settings-core/`, `packages/apps/src/wegotworkspace/` | `pnpm test:apps-done-gate`; Playwright in the real app |
| `mail-verify` | verifier | testing | all of the above | [done-checklist](../../skills/developer/done-checklist.md) |

## Notes

- Chunk `id` values match `plan.md`. Order: A first; B, D and U in parallel; then C; then E; then F and G in parallel; then H; then I after the UI review; V last.
- Scope per 2026-12-22: one personal mailbox per user, one Team mailbox per Team, no OAuth, rich-text compose.
- On scope change: update Epic #401 first, then re-sync spec, plan and tasks and the `Source:` body-hash in spec.md.
