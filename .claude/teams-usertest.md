# Teams visibility — user test (local integration build)

**Where:** test2 stack. App http://localhost:5191, API :9091. Worktree `/Users/woutervroege/Sites/sabre-installer-test2`, launch configs `test2-api` and `test2-app`.

**What's in it:** latest main (B, C, D, E1, E2, G, H merged), plus local merges of A #1969 (rename), I #1970 (empty states) J #1960 (admin role, head 9a7d47685) and F #1972 (presence per Team, head 61b604f87). Conflicts are resolved locally only: A/I copy (A's text + I's empty states), A/J admin code (J's side: the old administrators group is no longer protected). F merged cleanly.

**Two users at once:** use http://localhost:5191 for one and http://127.0.0.1:5191 for the other (separate sign-ins), or a private window.

**Known (from main's #1918, not J/F):** a newly added Team mate shows up in the Meet DM list only on the second load after the Team change (cached list first, refreshed behind it).

**Accounts** (password as for the other test accounts, see `.claude/test-pr.sh`):

| User | Teams | Should see as colleagues |
|---|---|---|
| anna | Sales | bob |
| bob | Sales, Support | anna, chris |
| chris | Support | bob |
| dina | none | nobody ("You're not in a Team yet…") |
| admin | Administrators, team, e2e-notes-team | finds everyone in pickers; DMs/shares only own Teams |
| member | Administrators, e2e-notes-team | admin role (migrated by J); "Administrators" is now an ordinary Team |

**Things to try**
1. dina: Settings → Teams shows the empty state; Meet DMs and share dialogs show it too.
2. anna: DM list and share search offer bob, not chris or dina.
3. bob: shares a calendar with anna and with Team Support; chris sees the Support share.
4. Admin removes bob from Sales: anna loses bob's share and DM; adding him back brings them back.
5. Team share rule: bob shares something with Support, then leaves Support → chris loses it (even if they share another Team), back when bob rejoins.
6. Copy: "Team"/"Teams" everywhere it means a team; contact groups in Contacts still say "Groups".
7. Presence: anna and bob online at the same time see each other's green dot; anna never sees chris online, and neither does admin (not in Sales/Support).

## Browser e2e run, 2026-11-09 (Claude, test2 build)

Four separate sign-ins at once: admin on localhost, anna on 127.0.0.1, bob on [::1], chris on chris.localhost (all :5191).

Setup note: anna had the admin role (switched on earlier in the admin screen). Switched off via Admin → Edit user → Administrator, which also exercised J.

| # | Check | Result |
|---|---|---|
| 1 | dina: Settings → Teams, Meet DMs, calendar share field (also on search) show "You're not in a Team yet…" | pass |
| 2 | anna: DMs only Bob; share search finds Bob and Team Sales, not chris, dina, carol, admin or Support | pass |
| 3 | bob shares "Bob - anna" with anna and "Bob - Support" with Team Support; anna sees only hers, chris sees the Support one (read-only) | pass |
| 4 | admin removes bob from Sales → anna loses the calendar and the Bob DM; adding him back brings both back (DM on first load) | pass |
| 5 | temp Team Ops (bob+chris); bob removed from Support → chris loses "Bob - Support" but keeps the Bob DM; bob's own share list hides the Support grant; bob back in Support → chris sees it again. Ops deleted afterwards | pass |
| 6 | copy: "Users & Teams", "Team access", "people or teams"; Contacts still "New group" | pass (see notes) |
| 7 | J: admin role switch works; Admin label; Administrators is an ordinary Team (edit/delete) | pass |
| 8 | F presence: anna sees Bob online; bob sees Anna and Chris online; chris sees Bob; admin's DMs only Carol and Member | pass |

Notes (not blockers):
- Copy capitalisation is mixed: "You're not in a Team yet" and "users, Teams and settings" vs "people or teams", "New team", "Create a new team.".
- A Team share shows under "My calendars" for the recipient; a person share under "Shared with me". Same on main (sidebar code not touched by these PRs).
- A Team member with no Team mates (anna while bob was out of Sales) sees no "Direct messages" section at all, not an empty state.
- test2's packages/api/.env has APP_URL on :9090 (the test stack's port); harmless locally.
