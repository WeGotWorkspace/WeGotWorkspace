# Engineering tasks — Mail search: a full-text index on the device, the provider for the rest

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

No chunk starts while its decision in plan.md, Open decisions, is open. Each chunk gets its own Task under Epic #401 before it starts.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `mail-search-client-worker` | builder | workspace, api, testing | `packages/apps/src/lib/search/` (types, tokenizer, matcher, `search-query.ts`, `match-cases.json`, worker entry), `packages/apps/src/lib/offline/search-sources.ts`, `packages/apps/src/lib/offline/mail/` (adapter `scan`), `packages/apps/src/mail-core/src/mail-search.ts`, `packages/apps/src/mail-core/src/use-mail-server-search.ts`, `packages/apps/src/mail-core/src/use-mail-shell.ts`, `packages/api/app/Services/Mail/Search/`, `packages/api/app/Services/Mail/Index/MailMessageIndexer.php`, `packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php` | `cd packages/api && php scripts/done-gate.php` and `pnpm test:apps-done-gate` |
| `mail-search-local-index` | builder | workspace, api, security | `packages/apps/src/lib/search/` (SQLite worker, pool, leader tab, indexer loop, coverage window, gate and wipe hooks), `packages/apps/src/lib/offline/mail/` (adapter `owners`, `list`, `changes`, `fetchText`), `packages/apps/src/lib/offline/core/` (storage gate, per-domain wipe, pacer), `packages/apps/src/lib/jmap-client/push/web-locks-leader.ts`, `packages/api/app/Services/Jmap/Methods/EmailGetMethod.php`, `packages/api/app/Services/Mail/Jmap/MailEmailView.php`, `packages/api/app/Services/Imap/ImapClient.php` | `pnpm test:apps-done-gate`, `node tools/bundle-size-ratchet.mjs check`, `cd packages/api && php scripts/done-gate.php` |
| `mail-search-provider-rest` | builder | api, workspace | `packages/api/app/Services/Mail/Search/MailProviderTextSearch.php`, `packages/api/app/Services/Imap/ImapClient.php`, `packages/apps/src/mail-core/src/use-mail-server-search.ts` | `cd packages/api && php scripts/done-gate.php` and `pnpm test:apps-done-gate` |
| `mail-search-fallbacks` | builder | workspace, testing | `packages/apps/src/lib/search/` (capability check), `packages/apps/src/lib/offline/mail/`, `packages/apps/src/mail-core/src/` | `pnpm test:apps-done-gate` |
| `mail-search-verify` | verifier (read-only) | testing | all of the above | verifier report per `.agents/skills/developer/multitask-verifier.md` |

## Notes

- Chunk `id` values match `plan.md` chunk IDs and multitask handoff names.
- Delivery Tasks under Epic #401: `mail-search-client-worker` #3319, `mail-search-local-index` #3320, `mail-search-provider-rest` #3321, `mail-search-fallbacks` #3322. `mail-search-verify` runs inside the last of them.
- The chunks run in order; none runs in parallel with another.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
