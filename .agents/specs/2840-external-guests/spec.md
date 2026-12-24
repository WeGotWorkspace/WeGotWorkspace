Source: #2840 (body-hash: c202a309)
Goal: WeGotWorkspace/Product#52

# Invited external guests edit shared Docs, Sheets and files

## Goal

A person outside the organization, invited by email to a Drive file or folder (Docs and Sheets included), becomes a real but limited user of the workspace: a `users` row with `origin = guest`. Because they are a user, the existing live-editing stack works for them unchanged: the collab mesh, the signed collab ticket, and the per-peer update guard. This Epic separates **identity** (who you are: local, federated, guest) from **access** (what you may reach: Team membership, shares, and later Project collaborator grants, #2841). Access code never branches on how someone signed in. One server-side gate refuses the surfaces an external user must not reach.

## Non-goals

- Anonymous editing through a public link. Public links stay as they are (view, or add files to a folder). The `role === 'guest'` share-session JWT keeps its current limits.
- Project collaborators (#2841). This Epic only builds the identity and the gate that #2841 reuses.
- Moving Meet lobby guests or public-link sessions onto this identity. That comes later; the Meet guest key hardening is a separate task.
- Passwords, two-factor, app passwords or DAV for guests.
- A guest's own Drive, calendars, task lists, notebooks, contacts, Mail or chat DMs.
- Billing: whether guests count as users for plans.
- Sign-in links for local accounts (WeGotWorkspace/Product#169). The link mechanism here is built so #169 can reuse it, but the local sign-in page is unchanged.

## Affected packages

- packages/api
- packages/apps
- packages/openapi-types

## Technical constraints

### Identity

- `users.origin` gains a third value, `guest`, next to `local` and `federated` (`path: packages/api/app/Models/User.php:49`). The role stays `user`, so JMAP, push, collab and Drive work without a parallel stack. What a guest may reach comes only from grants.
- Username namespace `gst-` plus 16 random lowercase base32 characters, the same shape as `fed-` (`path: packages/api/app/Services/Federation/Host/FederatedUsername.php:10`). Every username check that refuses `fed-` also refuses `gst-`: admin create, the installer wizard and the install env.
- Email lives in a new `guest_identities` table: `username`, `email_normalized` (unique), `display_name`, `invited_by`, `state` (`active`, `blocked`), `created_at`, `last_sign_in_at`. `principals.email` stays `NULL`, so a guest never takes a local email slot, and email never links a guest to a local or federated account (same rule as `.agents/specs/2508-email-login/spec.md` and `.agents/specs/2569-federation/spec.md`). For a document invitation, an address that also belongs to a local account still gets its own guest identity. The two never merge, and the inviter, who may be any member, learns nothing about the local account. Project collaborators (#2841) differ: only team admins add them, and team admins can already find everyone, so #2841 refuses a local address there and points to Team membership.
- No password verifies for a guest, on every path:
  - A guest row stores an empty digest, as `InstallerSeeder::seedFederated` does for federated rows (`path: packages/api/app/Services/Installer/InstallerSeeder.php:76`).
  - `LoginIdentifierResolver::localOnly` returns null for `origin = guest` as it does for `federated` (`path: packages/api/app/Services/Auth/LoginIdentifierResolver.php:63`). This is the resolver DAV Basic uses before `SabrePdoBasicAndCookieAuth` checks the password (`path: packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:16`).
  - `SabreCredentialValidator` refuses `origin = guest` too (`path: packages/api/app/Services/Auth/SabreCredentialValidator.php:19`).
- The DAV UI cookie is never issued for a guest, and `SabreUiAuthGate` refuses `origin = guest` (`path: packages/api/app/Dav/Auth/SabreUiAuthGate.php:12`).
- App-password creation is refused for guests.
- Together these close DAV. The test makes a PROPFIND with Basic and with a UI cookie, and both fail.
- Creating a guest never calls `InstallerSeeder::provisionHomes` (`path: packages/api/app/Services/Installer/InstallerSeeder.php:98`). A guest has no personal calendar, address book or other home collection, so `CalendarCollectionAccess` lists nothing of their own.
- Invitation token: 256 bits, stored as a hash, single-use, valid 14 days (same as federation invitations, `path: packages/api/app/Services/Federation/Host/FederationInvites.php:34`). Accepting it creates the guest identity if none exists for that address, applies the pending grant, and starts a session.
- Sign-in link: on a separate guest page, the guest enters their address. The page always answers the same, whether or not the address is known. A known, active guest gets a link that is single-use and expires after 15 minutes. Links are rate-limited per address and per IP, and no limiter key is the raw address. The page looks up `guest_identities` only, never local accounts.
- Sessions use the normal access and refresh tokens with `role: user`. Blocking a guest or removing their last grant revokes their refresh tokens.
- Display name: chosen by the guest on first accept, at most 64 characters. Everywhere their name shows, it carries an "external" marker the client cannot remove (`origin` is in the profile payload).

### External capability gate

- `ExternalUserGate`: one service and one middleware, `wgw.not-external`, that answers "may this user reach this surface?" The middleware predicate is `origin = guest`, and it stays per user. Federated users are not gated by it. #2841 limits what a collaborator grant opens per resource (web only, no offline copy), never per user, so a federated Team member who also collaborates on another Project keeps their own Team as today.
- The gate refuses: creating or importing personal calendars, task lists, notebooks, address books and chat channels; the personal Drive root (`Users/<name>`) and quota; Mail; DMs; app passwords; DAV; admin and Team-admin surfaces; Team and Project creation; MCP and AI connectors; the member directory and pickers (a guest has no colleagues). Each surface gets its insertion point and a test. The list in `plan.md` chunk B is complete; a surface not on it is a bug. JMAP is one route for every method, so for a guest the session (`GET jmap/session`) leaves out the Mail, Contacts and Availability capabilities, and a request that names them in `using` gets `unknownCapability`. Calendars, Notes, Chat and Files stay, so #2841 can scope a collaborator to the Project. `GET jmap/session` already has a branch for share-link guests (`role === 'guest'`); this rule is the separate case of a member session (`role: user`) with `origin = guest`.
- Ad-hoc Meet rooms, for `origin = guest`. Usernames that are null (anonymous lobby guests) are unchanged, and channel rooms stay on `MeetChannelJoinPolicy`:
  - `POST meetings/rooms` answers 403 when `ownerPrincipal` is the caller's own principal (`u:{username}`), and no reservation row is written.
  - `PATCH meetings/rooms/{roomId}` has no `ownerPrincipal` field. It answers 403 when the **stored** row's `owner_principal` is the guest's own principal, and the row's expiry does not change.
  - Signaling: the room routes (`rooms/{roomId}/*`, `path: packages/api/routes/api.php:160`) are shared by Meet, collab (`f_`) and principal (`p_`) rooms, and `RoomIdCodec` splits them (`path: packages/api/app/Services/Rtc/RoomIdCodec.php:44`). The gate runs only after that decode, on the Meet channel, and only when `MeetChannelJoinPolicy::resolveChannelForRoom` returns null (an ad-hoc room, not a chat channel). Collab and principal rooms are never refused by it: chunk D needs guests in collab rooms, and #2841 needs `p_` Project rooms.
  - In `MeetSignalingService`, `join` answers 403 before `upsertPeer` (`path: packages/api/app/Services/Meet/MeetSignalingService.php:192`). `poll`, `send`, `chat` and `relay` use the same predicate, because `assertGuestMayEnter` returns at once for any username (`:568`). The call is allowed only when the room has a reservation and `MeetReservationService::canClaimOwnerPrincipal` (`path: packages/api/app/Services/Meet/MeetReservationService.php:144`) is true for that row's `owner_principal`, and that principal is not the caller's own `u:` (`canClaimOwnerPrincipal` alone allows the caller's own `u:`).
  - The test posts a Meet room id as a `gst-` user, expects 403 and no peer row, and a collab (`f_`) join by the same user still works.
  - This stops a signed-in guest identity from opening a room. It does not stop the same person from joining an ad-hoc code anonymously, without credentials, as any lobby guest can today. That stays existing product behaviour.
  - `MeetReservationService::reserve` is unchanged.
- `TeamColleagues`: a guest is in no Team, so they already have no colleagues (`path: packages/api/app/Services/Teams/TeamColleagues.php:1`, test `test_a_user_in_no_team_has_no_colleagues_but_themself`). Inside an item they may open, they see names (the #1915 rule).

### Inviting to a document

- The share dialog invites by email to a Drive file or folder with `view`, `comment` or `edit`. `full` (re-share) is never offered to or held by an external user.
- Team-owned item: only a team admin of the owning Team may invite (`TeamRoles::isTeamAdmin`, `path: packages/api/app/Services/Teams/TeamRoles.php:46`). Personal item: its owner.
- This reuses the pending `email` grant of `DriveShareService::createInvite` (`path: packages/api/app/Services/Drive/DriveShareService.php:310`). Accepting moves from `acceptInvite` for members (`path: packages/api/app/Services/Drive/DriveShareService.php:586`, member-only route `path: packages/api/routes/api.php:229`) to a guest accept route outside `wgw.role:user`, which creates or finds the guest identity and then grants as a `user` grant to the `gst-` user.
- The unused guest section of the share dialog (`path: packages/apps/src/share-ui/share-guest-section.tsx`, no importer) is the starting point.
- Mail: one invitation email per invite, from the instance mailer, in the inviter's name. Instances without mail show the link to copy instead, as federation does.

### Live editing

- `DocCollabDocumentService` keeps refusing `role === 'guest'` (`path: packages/api/app/Services/Collab/DocCollabDocumentService.php:533`). That role is the anonymous share-session JWT. Invited guests have `role: user` and pass through the normal read and write checks.
- `CollabJoinAuthorizer` decides read, comment or write from the share grant as today (`path: packages/api/app/Services/Collab/CollabJoinAuthorizer.php:45`). The ticket carries `access`. Receivers drop updates beyond a peer's access (`path: packages/apps/src/text-editor-core/docs-collab/docs-collab-update-guard.ts:12`).
- Docs and Sheets stop branching on `wgwIsGuestSession()` for invited guests (`path: packages/apps/src/docs-core/src/docs-app.tsx:159`, `path: packages/apps/src/sheets-core/src/sheets-app.tsx:73`). That helper stays true only for share-session JWTs.
- Revocation: losing the grant removes the guest's peers at the next poll, send or push heartbeat, and their data channels close on roster removal. No change is needed; a test pins it for a `gst-` user.

### Notifications

Decided with the product lead on 2026-12-13.

- The bell of an external user holds only replies and mentions on files they can still read: `docs.thread_activity`, `docs.mentioned` and `sheets.mentioned`, plus `chat.mentioned` for a Project collaborator mentioned in their Project channel (#2841; a mention reaches only the channel's roster). `NotifyListener` skips every other action for them (`path: packages/api/app/Services/Notify/ExternalNotifications.php`). They already get an email when something is shared with them, so there is no `docs.shared` row.
- Push works as for colleagues: the app asks for permission on its own, and the rows above are pushed.
- A row never shows an external user a storage path, because it names the owner, a Team and the folders above what was shared. The bell and the push payload leave `data.path` out, `groupSlug` and `projectId` are null, and a `?file=<path>` link becomes the app's home. The stored row keeps the path so that access checks can find it.
- Thread replies reach earlier commenters only while they can read the file. This applies to colleagues and external users alike (`path: packages/api/app/Services/Docs/DocsThreadEventEmitter.php`).
- When access is taken away (a share revoked, a grantee removed, access lowered), the Docs and Sheets rows about that path leave the bell of every reader who can no longer view the file (`path: packages/api/app/Services/Notify/NotificationAccessSweep.php`). This covers colleagues as well as external users.
- Not covered yet: a share that only expires, and a member who leaves a Team. Their old rows stay in the bell; no new ones arrive.

### Offline

- External users keep no offline copy by default: no Dexie bodies, no y-indexeddb rooms, no Drive offline copies. Collab runs in memory only.
- On a 403 or 404 for a previously open item, and on sign-out, the client runs the existing wipe (`path: packages/apps/src/lib/offline/core/offline-wipe.ts:103`) for that account.

## Edge cases

- The guest opens the invitation while signed in as a member in the same browser: the invitation does not attach to the member account. They must sign out first, and the page says who is signed in (same as federation).
- Two invitations to the same address from different owners: one guest identity, two grants.
- An invite to an address with a different case or whitespace: it is normalized before lookup.
- A guest whose last grant is removed (a share grant, or once #2841 lands, a Project collaborator grant): the account stays (history and authorship survive), sessions are revoked, and sign-in shows an empty landing page.
- A share to a folder: the guest reaches the subtree. Moving an item out of the folder removes access (existing Drive rule).
- A Team admin leaves the Team: invitations they sent stay valid, because the grant is the Team's item, not theirs.
  - **Interim (2026-12-13):** today's share model makes a share dormant while its owner cannot reach the item, so its invitation is kept but answers 409 `invite_dormant` until the owner can reach it again. Open question for the product lead: should Team items outlive the person who shared them?
- An instance without mail: the inviter copies the link. Sign-in links for guests then do not work, and the guest page says to ask the inviter for a new invitation.
- An external user opens a Sheet that embeds a reference to another file they cannot read: the existing access check of the referencing feature applies, and the gate adds nothing.
