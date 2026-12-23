# Engineering tasks — Server support for the native client WeGotDrive

**Not** a copy of any GitHub issue checklist. This file tracks **which agent/chunk implements which technical piece**.

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `native-mtime` | builder | api | `packages/api/app/Services/Jmap/FileNodes/FileNodeClientModified.php` | `composer --working-dir=packages/api done-gate` |
| `native-conditional-destroy` | builder | api | `packages/api/app/Services/Jmap/FileNodes/FileNodeVersionCheck.php` | `composer --working-dir=packages/api done-gate` |
| `native-changes-paging` | builder | api | `packages/api/app/Services/Jmap/FileNodes/FileNodeChangeFeed.php` | `composer --working-dir=packages/api done-gate` |
| `native-discovery` | builder | api | `packages/api/routes/api.php` | `composer --working-dir=packages/api done-gate` |
| `native-traffic-profile` | builder | api | `packages/api/app/Support/TrafficBudget.php`, `docs/architecture/jmap-push.md` | `composer --working-dir=packages/api done-gate` and the office scenario |
| `native-auth-token` | builder | security | `packages/api/app/Services/Auth/` | `composer --working-dir=packages/api done-gate` |

## Notes

- Each chunk is one branch `feat/native-<name>`, stacked in the order above.
- On scope change: update the client spec first, then this folder.
