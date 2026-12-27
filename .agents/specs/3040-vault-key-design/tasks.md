# Engineering tasks — End-to-end encrypted vault in Drive

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | issue | owner / agent | skill | key paths | verify command |
|----|-------|---------------|-------|-----------|----------------|
| `p1-storage-by-id` | #3041 | builder | api, testing | `packages/api/app/Storage/StoragePaths.php`, `packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php`, `packages/api/app/Services/Collab/CollabSidecarPaths.php`, a new chunked migration, `packages/api/tests/Feature/Drive/StorageByNodeIdMigrationTest.php` (new), `StorageKeysHoldNoNamesTest.php` (new) | `pnpm test:api-done-gate` |
| `p2-opaque-folder` | #3042 | builder | api, security, testing | `packages/api/app/Services/Search/SearchIndexerService.php`, `packages/api/app/Services/Versions/VersionBlobs.php`, `packages/api/app/Services/Jmap/FileNodes/FileNodeMapper.php`, `packages/api/app/Services/Jmap/FileNodes/FileNodeBlobAttacher.php`, `packages/api/app/Services/Chat/ChatAttachmentsService.php`, `packages/api/app/Mcp/Tools/`, `packages/api/app/Services/Collab/DocCollabDocumentService.php`, `packages/api/tests/Feature/Drive/OpaqueFolderTest.php` (new) | `vendor/bin/phpunit tests/Feature/Drive/OpaqueFolderTest.php`; `pnpm test:api-done-gate` |
| `p3-verifiable-web` | #3043 | builder | security, document | `packages/apps/vite.config.*`, release tooling under `tools/`, CI workflow, browser extension (new repository or `tools/` folder), customer docs | `pnpm --dir packages/apps build:verify` (new) |
| `v-crypto-core` | E2EE vault v1 | builder | security, testing | `packages/apps/src/lib/crypto/` (new), shared vectors, native client crypto module | `pnpm --dir packages/apps exec vitest run src/lib/crypto` |
| `v-identity` | E2EE vault v1 | builder | api, apps-ui, security, testing | key directory and key log tables and endpoints, browser device registry, enrolment, approval and recovery UI | `pnpm test:api-done-gate`; `pnpm test:apps-done-gate` |
| `v-membership` | E2EE vault v1 | builder | api, apps-ui, security, testing | vault, membership chain and key store tables and endpoints, share dialog (no shares inside a vault), request access, organisation creation setting, per-vault strict setting and extension check | `pnpm --dir packages/apps exec vitest run src/lib/crypto/vault-membership.test.ts src/lib/crypto/vault-rotation.test.ts` |
| `v-files` | E2EE vault v1 | builder | api, apps-ui, workspace, testing | Drive upload and download clients, name list endpoint, search merge, DAV exclusion, `packages/api/tests/Feature/Vault/VaultSentinelTest.php` (new), `packages/apps/e2e/vault-no-plaintext-at-rest.spec.ts` (new) | `vendor/bin/phpunit tests/Feature/Vault/VaultSentinelTest.php`; `pnpm test:apps-done-gate` |
| `v-collab` | E2EE vault v1 | builder | workspace, api, security, testing | `packages/apps/src/text-editor-core/docs-collab/`, `packages/apps/src/lib/collab/`, `packages/api/app/Services/Collab/`, `packages/api/app/Services/Rtc/RoomIdCodec.php` | `pnpm test:apps-done-gate`; vault co-editing e2e |
| `v-escrow` | E2EE vault v1 | builder | api, apps-ui, security, testing | escrow key and escrow admin tables, admin security settings, vault settings, recovery flow | `pnpm test:api-done-gate`; escrow recovery e2e |
| `v-wipe` | E2EE vault v1 | builder | api, workspace, testing | vault "removed" answer, `packages/apps/src/lib/offline/core/offline-wipe.ts`, native client store | `pnpm test:apps-done-gate` |
| `v-convert` | E2EE vault v1 | builder | api, apps-ui, workspace, security, testing | conversion dialog and progress UI, share ending, version and derived-data deletion, `packages/api/tests/Feature/Vault/VaultConversionTest.php` (new) | `vendor/bin/phpunit tests/Feature/Vault/VaultConversionTest.php` |
| `v-native` | E2EE vault v1 | native client team | security, testing | `files-client` repository: crypto module, Keychain and Keystore, offline store, File Provider placeholders with on-demand decryption and copy removal, OS integration exclusions | native client test suite |
| `v-verify` | E2EE vault v1 | verifier | testing, security | read-only | `pnpm test:api-done-gate && pnpm test:apps-done-gate` |

## Notes

- Chunk ids match `plan.md`. `p1`, `p2` and `p3` run in parallel now. The `v-` chunks wait for those three and for issues in the "E2EE vault v1" milestone, which are filed from this plan when that milestone starts.
- Order inside the milestone: `v-crypto-core`, then `v-identity`, then `v-membership`, then `v-files`, `v-collab`, `v-escrow` and `v-wipe` in parallel, `v-convert` after `v-files`, `v-collab` and `v-escrow`, `v-native` following the chunks it uses, `v-verify` last.
- Q1 to Q8 are decided (spec.md D8 to D15). Q9 and Q13 each block one `v-` chunk, as listed in plan.md "Open decisions". They do not block `p1`, `p2` or `p3`.
- On scope change: update the issue first, then re-sync these files and the body-hash in `spec.md`.
