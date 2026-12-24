Source: #2841 (body-hash: 3072f0e7)
Goal: WeGotWorkspace/Product#177

# Project collaborators from outside the organization

## Goal

A team admin adds an outsider to one Project as a **Project collaborator**. The outsider is either an invited guest (`origin = guest`, #2840) or a federated user (#2569). The collaborator reaches every resource the Project bundles (calendar, task list, notebook, Meet channel, Drive folder), through the website only, and nothing else of the Team. The grant is an access level, independent of identity. Live traffic for the Project runs in its own presence room, so nothing from the Team room ever reaches a collaborator.

## Non-goals

- Making outsiders Team members. That already works and is a different choice.
- DAV, app passwords or sync clients for Project resources reached through a collaborator grant.
- Per-item rights inside a Project. A collaborator gets the same item rights as a Team member, minus management.
- Collaborator grants for internal colleagues. Internals keep reaching Projects only through their Team (#1915, #810).
- Billing.

## Affected packages

- packages/api
- packages/apps
- packages/openapi-types

## Technical constraints

### Grant

- New table `project_collaborators`: `project_id`, `username`, `added_by`, `added_at`, unique (`project_id`, `username`). Only `origin = guest` or `origin = federated` users can be added. A local user is refused, and so is an email address that belongs to a local account. The answer tells the team admin to add that person to the Team instead. This reveals no more than team admins already see: they can find everyone when adding Team members (decided 2026-11-19). It differs from #2840 document invitations on purpose, because any member can send those.
- Only a team admin of the Project's Team adds or removes (`TeamRoles::mayManageProjects`, `path: packages/api/app/Services/Teams/TeamRoles.php:61`). The add flow takes an email (it creates a guest invitation from #2840) or a federated home address (it creates a federation invitation with a Project target).
- Rights: the same as a Team member on the Project's items (read, write, comment, attend), minus management. A collaborator cannot rename, delete, recolor for others, add or remove resources, or change the Project.
- Deleting or archiving the Project, or removing the resource from it, ends access at once. An archived Project answers not found, as today (`.agents/specs/810-projects-on-teams/spec.md`).

### Access follows the Project, web only

- Resources come from `project_resources` (`kind`, `locator`; `path: packages/api/app/Models/ProjectResource.php:1`, kinds `path: packages/api/app/Services/Projects/ProjectKind.php:1`). Access is computed on read; nothing is copied per resource. A resource added later is reachable at once.
- Insertion points:
  - Calendar, task list, notebook and Meet channel share one web-side ACL: `CalendarCollectionAccess::accessibleInstances` and its write and patch checks (`path: packages/api/app/Services/Calendars/CalendarCollectionAccess.php:48`, `:147`, `:163`). It gains a collaborator source that yields the Project's instances as virtual instances.
  - Drive folder: `DriveShareAuthorizer` (`path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:35`, `:56`) treats the Project folder subtree as readable and editable for collaborators, and `assertMayManageStructure` stays refused at the folder root.
  - Docs collab: `CollabJoinAuthorizer::authorize` (`path: packages/api/app/Services/Collab/CollabJoinAuthorizer.php:45`) resolves through the Drive check, so no separate rule.
  - Meet channel calls and chat: `MeetChannelJoinPolicy::isChannelMember` (`path: packages/api/app/Services/Meet/MeetChannelJoinPolicy.php:143`) counts collaborators for the Project's channel only.
- **Web only.** No `calendarinstances` share row, no `groupmembers` row and no DAV ACL entry is ever written for a collaborator. `CalendarCollectionAccess` is not used by the Sabre tree (no reference under `packages/api/app/Dav`), so the virtual instances are invisible over DAV by construction. A test proves that a federated collaborator's app password lists no Project resource.
- JMAP push: `JmapPushStateResolver` reads `CalendarCollectionAccess` (`path: packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php`). The state hash includes the viewer's collaborator set (`project_id` list plus a grant version), so adding or removing a collaborator changes the state for that viewer. (Review finding 2026-11-04: hash the set whose change you need to detect.)

### Who sees whom

- `TeamColleagues` (`path: packages/api/app/Services/Teams/TeamColleagues.php:1`) gains a Project audience: for a collaborator of Project P, the audience is the members of P's Team plus the other collaborators of P. Members of P's Team see P's collaborators in P's pickers only (task assignee, event attendee, mentions inside P's items).
- A collaborator never appears in Team-wide surfaces: the Team member list, Team presence, the Team DM rail, availability (free/busy), or another Project.
- **Project DMs (decided 2026-12-14).** A collaborator and a member of a Team that owns one of the collaborator's live Projects may message each other. Never a Team channel, never two collaborators, never a member of another Team. The member owns the DM collection; the new table `project_dm_grants` (`calendar_id`, `owner_username`, `username`) opens it to the collaborator and counts only while the collaborator still works on a live Project of one of the owner's Teams, so removing the collaborator or the member leaving the Team closes the DM at once. `GET chat/dm-people` lists who the caller may start one with, and `POST chat/dms` accepts them. A collaborator also keeps an offline copy on their device (`projectCollaborator` in `GET /me`); a guest without a Project keeps none.
- Pickers for a collaborator, inside the Project's items, list every member of the Project's Team plus the other collaborators (decided 2026-12-12).
- Every name of a collaborator carries the external marker.
- A collaborator's shell (chunk G, decided 2026-12-14): every app except Contacts and Mail (a guest has no mailbox). The shell and its gate apply per user to `origin = guest` only; a federated user keeps the member shell. No address book in any picker (the event attendee field lists only the Project audience). Most of Settings is hidden; the kept and hidden rows are listed under chunk G in `plan.md` (approved 2026-12-14).

### Project live room

- New principal room `projects.{projectId}` (room id `p_` prefix, `path: packages/api/app/Services/Rtc/RoomIdCodec.php:14`). `PrincipalRoomAuthorizer` (`path: packages/api/app/Services/Principal/PrincipalRoomAuthorizer.php:21`) admits the members of the Project's Team and the Project's collaborators, and only while the Project has at least one collaborator. Cap: the principal cap of 32 (`path: packages/api/app/Services/Principal/PrincipalSignalingService.php:30`).
- `PrincipalActorResolver` today refuses only share-session guests (`path: packages/api/app/Services/Principal/PrincipalActorResolver.php:14`); `gst-` users have `role: user` and pass.
- It carries only events of that Project: presence of people in the room, typing and chat hints for the Project channel, `meet-join-hint` and `call-active` for that channel, and collab-reuse envelopes for the Project's documents. A Project-channel event from a member goes to the Team room as today, and also to the Project room. Members keep their current latency, and receivers dedupe by sender and ULID, as chat already does. An event from a collaborator goes only to the Project room. Members who don't have the Project open get the collaborator's messages through the push doorbell, within one push round. Only Project events ever go to the Project room; nothing from the Team room is forwarded there.
- A member joins `projects.{id}` only while a view filtered on that Project, or its channel, is open, and leaves it 30 s after the last such view closes. A collaborator joins it whenever they are signed in.
- There is no multiplexing of Project traffic over Team-room data channels (decided 2026-12-12). A member who is in both rooms with the same colleague has two links. This costs links, not polls: idle rooms ride the push doorbell (`path: docs/realtime-capacity.md:5`).
- Team room cadence stretching (`max(1, rooms / 2)`, `path: packages/apps/src/presence-core/src/team-presence-session.ts:34`) counts Project rooms too.

### Federation

- `FederationInvites::create` (`path: packages/api/app/Services/Federation/Host/FederationInvites.php:34`) takes Project targets beside Teams. Acceptance adds the collaborator rows (`path: packages/api/app/Services/Federation/Host/FederatedIdentityAcceptance.php:148`). An invitation may hold Teams, Projects or both.

### Offline

- A user whose access to a Project is only a collaborator grant keeps no offline copy of that Project's resources. This reuses the external offline rule of #2840 chunk F, keyed per resource source and not per user, so a federated Team member still keeps their own Team's data offline.

## Edge cases

- A collaborator who is also a member of another Team (a federated user): Team access works as today, and the Project grant adds only P, web only. DAV lists only their Team's collections.
- A Project moves to another Team: collaborators are removed, and the confirm dialog says so (same rule as individual shares, 2026-11-26).
- The Project channel is the only channel a collaborator sees. A mention of a collaborator in another channel does not notify them and does not resolve to a profile.
- A collaborator is invited to a Doc outside the Project with #2840: that is a separate grant, and both can coexist.
- The last collaborator is removed: the Project room closes, and members fall back to the Team room for that Project's channel.
- A collaborator opens a Meet call link of a Team channel outside the Project: they are refused like a non-member.
- Free/busy: collaborators' calendars never feed Team availability, and collaborators never see Team availability.
- A collaborator creates an event in the Project calendar: the ORGANIZER is the collaborator (first assigner rule), and iTIP to Team members works as within a Team. They cannot invite people outside P's audience by picker. A typed address is treated as an external guest (#1915 rule).

## Known gaps

- **Chat history is not cut off at the grant (#2880).** A collaborator reads the whole Project channel from its first message, whatever the date they were added. This is how channel history works for every member today, so it is not specific to collaborators, but it matters more for people who were never in the earlier conversation. The same holds for a Project DM that already has messages. Accepted for the first release; the cut-off needs a decision on who gets it and what counts as the start.
