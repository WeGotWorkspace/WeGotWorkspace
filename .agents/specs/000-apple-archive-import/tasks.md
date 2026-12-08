# Engineering tasks — Apple archive import

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-archive-layer` | builder | api, security | `packages/api/app/Services/AppleArchive/` | `composer done-gate` |
| `chunk-b-contacts-mapper` | builder | api | `packages/api/app/Services/Contacts/AppleArchive/` | `composer done-gate` |
| `chunk-c-installer-check` | builder | api | `packages/api/app/Services/Installer/InstallerEnvChecker.php` | `composer done-gate` |
| `chunk-d-import-dialog` | builder | apps-ui | `packages/apps/src/contacts-core/src/contacts-import-dialog.tsx` | `pnpm --dir packages/apps exec vitest run src/contacts-core` |

## Notes

- Chunk `id` values match `plan.md`.
- Calendar (`.icbu`) later adds only a mapper under `Services/Calendars/AppleArchive/` on the shared layer from chunk A.
