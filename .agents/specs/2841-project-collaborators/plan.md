# Project collaborators from outside the organization

## Goal

Add a Project collaborator grant for external identities (invited guests and federated users). The grant opens the Project's resources through the web API only. Its live traffic runs in a separate Project presence room, so Team-room data never reaches an outsider.

## Budget

Draws from the realtime budget: one extra principal room per open Project with collaborators, and extra data channels to colleagues who are in both rooms. Draws from the security budget: it is the first exception to "Teams are the ACL". It displaces nothing on DAV.

## Non-goals

See `spec.md`.

## What exists

- Projects bundle resources by kind and locator. `path: packages/api/app/Models/ProjectResource.php:1`, `path: packages/api/app/Services/Projects/ProjectKind.php:1`
- Team admins manage Projects. `path: packages/api/app/Services/Teams/TeamRoles.php:61`
- One web-side ACL for calendars, task lists, notebooks and chat channels. `path: packages/api/app/Services/Calendars/CalendarCollectionAccess.php:1` (header: notebooks, chat channels and thread pools share it). No reference from `packages/api/app/Dav` (`grep -rln CalendarCollectionAccess packages/api/app/Dav` is empty).
- Drive authorizer. `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:35`
- Collab join resolves through Drive. `path: packages/api/app/Services/Collab/CollabJoinAuthorizer.php:45`
- Meet channel membership. `path: packages/api/app/Services/Meet/MeetChannelJoinPolicy.php:143`
- Principal rooms are only `groups.{slug}`, and only members join. `path: packages/api/app/Services/Principal/PrincipalRoomAuthorizer.php:21`, `:34`; test `path: packages/api/tests/Feature/Principal/PrincipalRoomAccessTest.php:48`
- Principal room cap is 32. `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:30`
- Rooms behind the push doorbell do not poll. `path: docs/realtime-capacity.md:5`
- Team presence is one session per Team room, with cadence stretching. `path: packages/apps/src/presence-core/src/team-presence-session.ts:34`
- Push state reads the collection ACL. `path: packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php`
- Colleague rule. `path: packages/api/app/Services/Teams/TeamColleagues.php:1`
- Federation invitation with Team targets. `path: packages/api/app/Services/Federation/Host/FederationInvites.php:34`
- Guest identity and the external gate are designed in #2840 chunks A and B, and are not on main yet. `path: .agents/specs/2840-external-guests/plan.md`

## Considered

- Considered: **making outsiders Team members**. Rejected: Team membership is the ACL and opens every Team collection, also over DAV (`groupmembers` drives the principal ACL). The product lead decided Projects, not Teams (2026-12-12).
- Considered: **Project-level rights for everyone** (Projects become an ACL). Rejected: this breaks the #1915 and #810 decisions for internals, for a need only externals have.
- Considered: **copying share rows per resource** (`calendarinstances` sharee rows, Drive user grants). Rejected: DAV would see them, resources added later would be missed, and removal would need a sweep. Computing on read from `project_resources` avoids all three.
- Considered: **multiplexing Project events over Team-room data channels**. Rejected: it needs send-side filtering in every producer, and one miss leaks Team data silently. A separate room isolates by construction (decided 2026-12-12).
- Considered: **a Project room for every Project**. Rejected: it adds links for every member and every Project. Rooms exist only for Projects with collaborators, and members join only while the Project is open.
- Existing components reused: `CalendarCollectionAccess`, `DriveShareAuthorizer`, `PrincipalRoomAuthorizer` and the principal mesh, the federation invitation, and #2840's guest identity and gate.

## Affected packages

- packages/api
- packages/apps
- packages/openapi-types

## Dependencies

1. #2840 chunks A and B are on main.
2. Chunk A (grant and API) first.
3. Chunk B (access, web only) after A.
4. Chunks C (colleague rule) and D-api (Project room server) after B, in parallel.
5. D-apps after D-api. Chunk E (Meet) after B and D-api.
6. Chunk F (federation target) after A. It also needs federation chunks C and D on main (#2569).
7. Chunk G (UI) after A, B and C.
8. V last.

## Open decisions

- [x] Chunk C: a collaborator sees every member of the Project's Team plus the other collaborators of that Project in pickers inside the Project (decided by the product lead, 2026-12-12).
- [x] Chunk G: a collaborator's app rail shows every app except Contacts and Mail. No picker offers an address book: the attendee field of a calendar event, for example, lists only the Project audience. Most of Settings is hidden (decided by the product lead, 2026-12-14). The full design (dialog section, rail, filter, Settings rows, marker) was approved the same day; see Chunk G.

## Invariants

- A Team room admits only that Team's members. A wrong change lets a collaborator into the Team room and leaks every channel hint. Proof: `path: packages/api/tests/Feature/Principal/PrincipalRoomAccessTest.php` `test_a_removed_member_can_no_longer_poll_the_group_room`, plus a collaborator case added in chunk D-api.
- `p_workspace` stays refused. A wrong change puts everyone in one room. Proof: `path: packages/api/tests/Feature/Principal/PrincipalRoomTest.php`.
- Users without a shared Team are not colleagues. A wrong change makes a collaborator a colleague Team-wide. Proof: `path: packages/api/tests/Feature/Teams/TeamColleaguesTest.php` `test_users_without_a_shared_team_are_not_colleagues`.
- A collaborator stays out of Team channel calls outside the Project and out of DM rooms. A wrong change lets a collaborator into a Team channel call outside the Project. Proof: `path: packages/api/tests/Feature/Meet/ProjectCollaboratorMeetTest.php` `test_collaborator_cannot_join_a_team_channel_outside_the_project` (new in chunk E). The anonymous Meet guest rule stays pinned by `path: packages/api/tests/Feature/Meet/MeetChannelJoinPolicyTest.php` `test_guest_cannot_join_or_read_chat_on_a_channel_room`.
- The push state changes when the visible set changes. A wrong change leaves a removed collaborator on a stale state. Proof: `path: packages/api/tests/Feature/Jmap/JmapPushStateGoldenTest.php`, extended in chunk B.
- After chunk A, main works without the rest: the grant table exists, but no access check reads it yet. Proof: `cmd: php scripts/done-gate.php`.

## Chunks

### Chunk A: collaborator grant and team-admin API

- **Skill:** api, security
- **Inputs:** `path: packages/api/app/Models/ProjectResource.php:1`; `path: packages/api/app/Services/Teams/TeamRoles.php:61`; #2840 guest invitation
- **Done when:** The `project_collaborators` table exists. A team admin can add (by email, which creates a guest invitation with a Project target, or by an existing external username), list and remove collaborators. Local users are refused, and so is an email address that belongs to a local account (the answer points the team admin to Team membership); both have a test. Removing a collaborator revokes that user's live peers in the Project's rooms. Deleting or archiving the Project, or moving it to another Team, removes its collaborators. OpenAPI updated.
- **Verify with:** `php scripts/done-gate.php`; `tests/Feature/Projects/ProjectCollaboratorsTest.php`
- **Parallel with:** F

### Chunk B: access per resource kind, web only

- **Skill:** api, security
- **Inputs:** `path: packages/api/app/Services/Calendars/CalendarCollectionAccess.php:48`, `:147`, `:163`; `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:35`, `:56`, `:78`; `path: packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php`
- **Done when:** A collaborator reads and writes the Project's calendar, task list, notebook, channel messages and Drive folder subtree, and is refused management (rename, delete, recolor, add or remove resources, folder root structure). A resource added later is reachable at once; one removed is refused at once. Loose Team items and other Projects are refused. Over DAV, a federated collaborator's app password lists none of the Project's resources (test). The push state changes on add and remove (golden test). A collaborator who may write the Project calendar may `POST meetings/rooms` with that Project's `groups/{slug}` owner principal, through the same collaborator write rule that `CalendarCollectionAccess` gains. This happens in `MeetReservationService::canClaimOwnerPrincipal` (`path: packages/api/app/Services/Meet/MeetReservationService.php:144`; its `groups/` branch calls `CalendarRepository::userMayWriteEventsOwnedBy`, `path: packages/api/app/Services/Calendars/CalendarRepository.php:322`), reusing the collaborator write rule so that the reserve check and the signaling allow stay one predicate, without inserting `groupmembers` or `calendarinstances` rows; a test asserts that the reservation row is created.
- **Verify with:** `php scripts/done-gate.php`; `tests/Feature/Projects/ProjectCollaboratorAccessTest.php`, `ProjectCollaboratorDavInvisibleTest.php`
- **Parallel with:** none

### Chunk C: colleague rule and pickers

- **Skill:** api, apps-ui
- **Inputs:** `path: packages/api/app/Services/Teams/TeamColleagues.php:1`
- **Done when:** `TeamColleagues` has a Project audience method with a value object return (review finding 2026-11-04: no `null` meaning everyone). Pickers inside Project items use it for both sides. Collaborators never appear in Team-wide surfaces (member list, DM rail, availability, presence of the Team room). The external marker shows on collaborators' names. One test per surface.
- **Verify with:** `php scripts/done-gate.php`; Vitest for the pickers
- **Parallel with:** D-api

### Chunk D-api: Project room on the server

- **Skill:** api, security
- **Inputs:** `path: packages/api/app/Services/Principal/PrincipalRoomAuthorizer.php:21`; `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:30`; `path: packages/api/app/Services/Rtc/RoomIdCodec.php:14`
- **Done when:** Room `projects.{id}` admits the Team's members and the Project's collaborators while the Project has at least one collaborator. It refuses otherwise with the same error as an unknown room. Losing access drops the peer at the next poll, send or push heartbeat. TURN credentials for collaborators work as for members.
- **Verify with:** `php scripts/done-gate.php`; `tests/Feature/Principal/ProjectRoomAccessTest.php`
- **Parallel with:** C

### Chunk D-apps: Project room in the client

- **Skill:** workspace, testing
- **Inputs:** `path: packages/apps/src/presence-core/src/team-presence-session.ts:34`
- **Done when:** A collaborator joins their Project rooms when signed in. A member joins `projects.{id}` while a view filtered on that Project, or its channel, is open, and leaves it 30 s after the last view closes. A member's Project-channel events go to the Team room and the Project room, with dedupe on receipt. A collaborator's events go to the Project room only. Nothing else is sent to a Project room (a test sends every presence event type and asserts the room set). Cadence stretching counts Project rooms. A traffic budget run (`packages/apps/e2e/traffic-budget.spec.ts`) shows no change while no Project with collaborators is open, and one extra room while one is.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/presence-core`; traffic budget scenario; Playwright with a collaborator and a member
- **Parallel with:** E

### Chunk E: Meet in the Project channel

- **Skill:** api, workspace
- **Inputs:** `path: packages/api/app/Services/Meet/MeetChannelJoinPolicy.php:143`
- **Done when:** Collaborators join the Project channel's calls as signed-in users, with no knock and with TURN, and they chat over the call data channel and the Project room. Every other channel and DM room refuses them. Tests cover the Project channel and a Team channel outside the Project.
- **Verify with:** `php scripts/done-gate.php`; Playwright call with a collaborator
- **Parallel with:** D-apps

### Chunk F: federation invitation can target a Project

- **Skill:** api, security
- **Inputs:** `path: packages/api/app/Services/Federation/Host/FederationInvites.php:34`; `path: packages/api/app/Services/Federation/Host/FederatedIdentityAcceptance.php:148`
- **Done when:** An invitation holds Teams, Projects or both. Acceptance adds the collaborator rows. The admin "Other workspaces" UI (federation chunk F) can pick Projects; if that UI is not built yet, this chunk is API only and the UI goes into federation chunk F.
- **Verify with:** `php scripts/done-gate.php`; federation feature tests
- **Parallel with:** B

### Chunk G: collaborators UI

- **Skill:** apps-ui, accessibility, storybook
- **Inputs:** Projects UI `packages/apps/src/projects-ui/`, `packages/apps/src/project-dialog/`
- **Done when:** A team admin sees a "People from outside" section in the Project dialog: add by email or address, list, remove, and pending invitations. Members see an external marker on collaborators everywhere in the Project. A collaborator's shell shows only their Projects and what is shared with them (extends #2840 chunk E). The rail shows every app except Contacts and Mail (decided 2026-12-14; a guest has no mailbox). Chat shows the Project channels and Project direct messages only. No address book appears in any picker: the calendar event's attendee field and every other people picker list only the Project audience. Settings is mostly hidden. **Visible UI: reviewed by the product lead before merge.** Design approved 2026-12-14 ("akkoord, bouw G zo"):
  1. **Adding collaborators.** The Edit Project dialog gets the same "People from outside" section as the Drive share dialog (#2860): one shared component, not a copy. Email and Invite; a list with name, status (Invited or Accepted) and a "…" menu to remove; pending invitations included. No permission choice: a collaborator always has member rights minus management. A hint says what they reach (the Project's calendar, tasks, notes, channel and folder). Only team admins of the Project's Team see the section. Without mail, the copy-link flow shows, as in the share dialog. A local address shows chunk A's refusal, which points to Team membership.
  2. **Collaborator shell.** The rail shows every app except Contacts and Mail. A file-only guest (no Project grant) keeps the Docs, Drive and Sheets rail. No address book anywhere: the event attendee field and every other picker draw only from the Project audience; a typed address is an external guest (#1915 rule).
  3. **More than one Project.** The members' Project filter sits in the sidebar footer, listing only the collaborator's Projects plus "All my Projects".
  4. **Settings.** Kept: Profile (name and avatar, no password or security block), Appearance, the app settings of Calendar, Tasks, Notes, Docs and Meet, and Teams & Projects as a read-only list of their Projects. Hidden: Security and app passwords, Offline, Connected assistants, Incoming email, Contacts, Diagnostics, License. The server gate refuses the hidden ones too, where they reach the API. This shell and its gate apply per user only to `origin = guest` (the #2840 `ExternalUserGate`). A federated user keeps the member shell, and their own Team's app passwords, Offline and Calendar settings, even when they also collaborate on another Project; the Project's resources stay off DAV and off their offline copy by the per-resource rules in `spec.md`. Team availability stays off a collaborator's Calendar settings, and the invitation-reply folder stays hidden with Incoming email.
  5. **Marker.** Members see a small grey "External" tag after a collaborator's name: in pickers, attendees, comments and threads, and the channel. File guests get the same marker.
- **Verify with:** Storybook; Playwright in the real app
- **Parallel with:** E

### Chunk V: cross-chunk verify

- **Skill:** testing, security
- **Inputs:** all chunks
- **Done when:** The verifier returns `PASS` or `PASS_WITH_NITS`, and the done-checklist ran. E2E with three browsers (member A in the Project, member B not in it, collaborator C): C edits a Doc live with A, chats and calls in the Project channel at member latency, and sees no other channel, Project or Team presence. B's Team-room traffic is unchanged. Removing C ends C's sessions within one poll round and wipes C's local data. A DAV client for a federated C lists no Project resources.
- **Verify with:** verifier report; e2e run; traffic budget run
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI → failing feature test → implement → done gate, for A, B, C, D-api, E and F
- [ ] Security review: the room authorizer, the access insertion points, and the DAV invisibility
- [ ] Traffic budget scenario with and without an open Project that has collaborators
- [ ] Playwright with three browsers; a cold browser for the collaborator

## Doc updates (only if user wants)

- `docs/realtime-capacity.md`: Project rooms
- `.agents/specs/1915-teams-visibility/spec.md`: a pointer to the collaborator exception
