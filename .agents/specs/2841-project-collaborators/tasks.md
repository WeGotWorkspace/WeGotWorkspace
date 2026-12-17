# Engineering tasks — Project collaborators from outside the organization

Source: #2841. Tracks which chunk implements which technical piece. Not a copy of the issue checklist.

## Chunks

| id                          | owner / agent | skill                             | key paths                                                                                                                                                                                                                                                    | verify command                                                               |
| --------------------------- | ------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `chunk-a-grant`             | builder       | api, security                     | `packages/api/app/Services/Projects/` (new `ProjectCollaborators.php`), migration `project_collaborators`, Projects controllers, `packages/api/openapi/openapi.json`                                                                                         | `php scripts/done-gate.php`                                                  |
| `chunk-b-access`            | builder       | api, security                     | `packages/api/app/Services/Calendars/CalendarCollectionAccess.php`, `packages/api/app/Services/Drive/DriveShareAuthorizer.php`, `packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php`, `packages/api/app/Services/Meet/MeetReservationService.php` | `php scripts/done-gate.php`                                                  |
| `chunk-c-audience`          | builder       | api, apps-ui                      | `packages/api/app/Services/Teams/TeamColleagues.php`, picker sources in `packages/apps/src/`                                                                                                                                                                 | `php scripts/done-gate.php`; Vitest                                          |
| `chunk-d-api-room`          | builder       | api, security                     | `packages/api/app/Services/Principal/PrincipalRoomAuthorizer.php`, `packages/api/app/Services/Principal/PrincipalSignalingService.php`                                                                                                                       | `php scripts/done-gate.php`                                                  |
| `chunk-d-apps-room`         | builder       | workspace, testing                | `packages/apps/src/presence-core/`                                                                                                                                                                                                                           | `pnpm --dir packages/apps exec vitest run src/presence-core`; traffic budget |
| `chunk-e-meet`              | builder       | api, workspace                    | `packages/api/app/Services/Meet/MeetChannelJoinPolicy.php`, Meet client channel join                                                                                                                                                                         | `php scripts/done-gate.php`; Playwright                                      |
| `chunk-f-federation-target` | builder       | api, security                     | `packages/api/app/Services/Federation/Host/FederationInvites.php`, `FederatedIdentityAcceptance.php`                                                                                                                                                         | `php scripts/done-gate.php`                                                  |
| `chunk-g-ui`                | builder       | apps-ui, accessibility, storybook | `packages/apps/src/project-dialog/`, `packages/apps/src/projects-ui/`, the app rail (`app-switch-button/`), Settings, the people pickers, the shared People from outside section                                                                             | Storybook; Playwright                                                        |
| `chunk-v-verify`            | verifier      | testing, security                 | none (read-only)                                                                                                                                                                                                                                             | verifier `PASS` or `PASS_WITH_NITS`; three-browser e2e; traffic budget       |

## Parallel map

- Waits for #2840 chunks A and B on main.
- First: `chunk-a-grant`; `chunk-f-federation-target` can run beside it once federation chunks C and D are on main.
- After A: `chunk-b-access`.
- After B: `chunk-c-audience` and `chunk-d-api-room` together.
- After D-api: `chunk-d-apps-room` and `chunk-e-meet` together.
- After A, B and C: `chunk-g-ui` (visible UI, waits for the product lead).
- Last: `chunk-v-verify`.

## Notes

- Federation (#2569) is being built in other sessions. Chunk F touches its invitation code; coordinate with whoever owns federation chunk F (admin UI).
