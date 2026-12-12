# Engineering tasks — Invited external guests edit shared Docs, Sheets and files

Source: #2840. Tracks which chunk implements which technical piece. Not a copy of the issue checklist.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-guest-identity` | builder | api, security | `packages/api/app/Services/Guest/` (new), `packages/api/app/Models/User.php`, `packages/api/app/Services/Auth/SabreCredentialValidator.php`, `packages/api/app/Services/Auth/AppPasswordService.php`, username checks (admin create, installer), migration `guest_identities` | `php scripts/done-gate.php` |
| `chunk-b-external-gate` | builder | api, security | `packages/api/app/Services/Guest/ExternalUserGate.php` (new), `packages/api/app/Http/Middleware/` (new `wgw.not-external`), `packages/api/routes/api.php` | `php scripts/done-gate.php` |
| `chunk-c-api-invite` | builder | api, security | `packages/api/app/Services/Drive/DriveShareService.php`, new guest accept controller, mail template, `packages/api/openapi/openapi.json` | `php scripts/done-gate.php` |
| `chunk-c-ui-share-dialog` | builder | apps-ui, accessibility, storybook | `packages/apps/src/share-ui/` | `pnpm --dir packages/apps exec vitest run src/share-ui`; Storybook; Playwright |
| `chunk-d-guest-collab` | builder | workspace, testing | `packages/apps/src/docs-core/`, `packages/apps/src/sheets-core/`, `packages/apps/src/lib/api/wgw/` (guest session helper), `packages/api/tests/Feature/Guest/` | API tests; Vitest; Playwright two browsers |
| `chunk-e-guest-shell` | builder | apps-ui, accessibility, storybook | `packages/apps/src/wegotworkspace/` (guest landing, sign-in, accept pages) | Storybook; Playwright |
| `chunk-f-external-offline` | builder | workspace, testing | `packages/apps/src/lib/offline/` | `pnpm --dir packages/apps exec vitest run src/lib/offline`; Playwright cold browser |
| `chunk-v-verify` | verifier | testing, security | none (read-only) | verifier `PASS` or `PASS_WITH_NITS`; done-checklist |

## Parallel map

- First: `chunk-a-guest-identity`, then `chunk-b-external-gate`.
- After B: `chunk-c-api-invite`, `chunk-d-guest-collab` and `chunk-f-external-offline` together (different directories).
- After C-api: `chunk-c-ui-share-dialog` and `chunk-e-guest-shell` together. Both are visible UI and wait for the product lead.
- Last: `chunk-v-verify`.

## Notes

- #2841 (Project collaborators) depends on A and B. It limits collaborator grants per resource, and never widens the per-user gate of B.
- Federation (#2569) is in progress in other sessions. Chunk A touches the same username checks; rebase on its latest main before starting.
