# Tasks — #2934 Birthdays calendar

| id | chunk | owner | paths | verify |
|----|-------|-------|-------|--------|
| t1 | A | claude | `packages/apps/src/lib/contacts-birthdays/*` | vitest `src/lib/contacts-birthdays` |
| t2 | A | claude | `packages/apps/src/lib/jmap-client/contacts/JmapContactsClient.ts` | vitest jmap-client contacts |
| t3 | A | claude | `packages/apps/src/lib/projects/address-book-scope.ts`, `contacts-core/src/use-contacts-hidden-ids.ts` | vitest contacts hidden ids |
| t4 | B | claude | `packages/apps/src/calendar-core/src/*birthday*`, `lib/calendar/calendar-render-overlay.ts`, calendar-elements overlay union | vitest calendar-core |
| t5 | B | claude | `packages/apps/src/calendar-core/stories/calendar-app.stories.tsx` | storybook vitest-ci |
| t6 | C | claude | `packages/apps/src/wegotworkspace/src/dashboard/*` | vitest dashboard |
| t7 | V | claude | — | real-app e2e on own stack; `pnpm test:apps-done-gate` |
