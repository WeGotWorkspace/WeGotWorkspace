# Engineering tasks — Mail search: a full-text index on the server, then on the device

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

No chunk starts while its decision in plan.md, Open decisions, is open. Each chunk gets its own Task under Epic #401 before it starts.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `mail-search-server-fts` | builder | api, security | `packages/api/database/migrations/wgw/`, `packages/api/app/Services/Mail/Search/`, `packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php`, `packages/api/app/Services/Mail/Sync/MailSyncer.php`, `packages/api/app/Services/Mail/MailAccountStore.php`, `packages/api/tests/Fixtures/mail-search/match-cases.json`, `packages/api/openapi/openapi.json` | `cd packages/api && php scripts/done-gate.php` |
| `mail-search-body-fetch` | builder | api | `packages/api/app/Services/Mail/Index/`, `packages/api/app/Services/Mail/Sync/MailFetcher.php`, `packages/api/app/Services/Imap/ImapClient.php`, `packages/api/app/Services/Mail/Search/MailProviderTextSearch.php` | `cd packages/api && php scripts/done-gate.php` |
| `mail-search-client-worker` | builder | workspace, testing | `packages/apps/src/mail-core/src/mail-search.ts`, `packages/apps/src/mail-core/src/mail-search-query.ts`, `packages/apps/src/mail-core/src/use-mail-server-search.ts`, `packages/apps/src/mail-core/src/use-mail-shell.ts`, `packages/apps/src/lib/offline/mail/` | `pnpm --dir packages/apps exec vitest run src/mail-core src/lib/offline` |
| `mail-search-local-index` | builder | workspace, security | `packages/apps/src/lib/offline/mail/`, `packages/apps/src/lib/jmap-client/push/web-locks-leader.ts`, `packages/apps/src/lib/offline/core/` (storage gate, per-domain wipe) | `pnpm test:apps-done-gate` and `node tools/bundle-size-ratchet.mjs check` |
| `mail-search-fallbacks` | builder | workspace, testing | `packages/apps/src/lib/offline/mail/`, `packages/apps/src/mail-core/src/` | `pnpm test:apps-done-gate` |
| `mail-search-verify` | verifier (read-only) | testing | all of the above | verifier report per `.agents/skills/developer/multitask-verifier.md` |

## Notes

- Chunk `id` values match `plan.md` chunk IDs and multitask handoff names.
- `mail-search-client-worker` may start after `mail-search-server-fts` merges (it needs the shared match cases), in parallel with `mail-search-body-fetch`.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
