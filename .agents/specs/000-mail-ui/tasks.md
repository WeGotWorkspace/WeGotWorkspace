# Engineering tasks — Mail UI (Storybook-only front end)

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `mail-ui-model` | builder | apps-ui | `packages/apps/src/lib/models/mail-types.ts`, `packages/apps/src/lib/api/mock/mail-*.ts`, `packages/apps/src/mail-core/src/mail-*.ts` | `pnpm --dir packages/apps exec vitest run --project unit src/mail-core` |
| `mail-ui-list` | builder | workspace | `packages/apps/src/mail-core/src/use-mail-*.ts(x)`, `mail-list-*.tsx`, `mail-workspace.tsx` | Storybook `Features/Mail` |
| `mail-ui-thread` | builder | apps-ui | `packages/apps/src/mail-core/src/mail-thread-*.tsx`, `mail-compose-*.tsx` | Storybook `Features/Mail/Components` |

## Notes

- Chunk `id` values match `plan.md`.
- Component stories live in `packages/apps/src/mail-core/stories/` (thread view, compose, list and actions, HTML frame). `MailListPanel` is a slot of the shell and is covered by `Features/Mail`.
