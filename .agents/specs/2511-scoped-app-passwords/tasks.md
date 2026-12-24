# Engineering tasks — Scoped app passwords

**Not** a copy of any issue acceptance checklist. This file tracks which agent and chunk implements which technical piece.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `scope-model` | builder | api | `packages/api/app/Services/Auth/`, `packages/api/database/migrations/wgw/`, `packages/api/openapi/openapi.json` | `composer done-gate` |
| `scope-enforce` | builder | api | `packages/api/app/Dav/`, `packages/api/tests/Feature/Dav/ScopedAppPasswordTest.php` | `vendor/bin/phpunit --filter=ScopedAppPasswordTest` |
| `scope-endpoints` | builder | api | `packages/api/app/Http/Controllers/Api/V1/Settings/AppPasswordsController.php` | `composer done-gate` |
| `scope-ui-settings` | builder | apps-ui | `packages/apps/src/settings-core/` | `pnpm --dir packages/apps exec vitest run settings-core` |
| `scope-ui-contacts` | builder | apps-ui | `packages/apps/src/contacts-core/` | `pnpm --dir packages/apps exec vitest run contacts-core` |
| `scope-verify` | verifier | testing | read-only | real Apple run |

## Notes

- Chunk `id` values match `plan.md`.
- On scope change: update the issue first, then re-sync spec, plan and tasks and the `Source:` line.
