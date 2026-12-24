# Invited external guests edit shared Docs, Sheets and files

## Goal

Make an invited outsider a real, limited user (`origin = guest`), so that the existing collab, push and Drive grant machinery serves them unchanged. Add one gate for the surfaces an external user must not reach. Identity and access stay separate, so federation (#2569) and Project collaborators (#2841) plug into the same model.

## Budget

Draws from the security budget (a new pre-auth path: invitation accept and sign-in link) and from the share dialog. Displaces nothing on the live stack: guests add peers to existing collab rooms under the existing caps (20 per doc room, `path: packages/api/app/Services/Collab/DocCollabSignalingService.php:28`).

## Non-goals

See `spec.md`. In short: no anonymous link editing, no Project collaborators, no Meet guest migration, no DAV, no personal apps for guests, no billing.

## What exists

- `users.origin` with `local` and `federated`. `path: packages/api/app/Models/User.php:49`
- `fed-` username namespace and refusal in username checks. `path: packages/api/app/Services/Federation/Host/FederatedUsername.php:10`
- No password verifies for federated users. `path: packages/api/app/Services/Auth/SabreCredentialValidator.php:19`
- Federation invitation with a hashed single-use token and Team join on accept. `path: packages/api/app/Services/Federation/Host/FederationInvites.php:34`, `path: packages/api/app/Services/Federation/Host/FederatedIdentityAcceptance.php:148`
- Pending email grant and member-only accept. `path: packages/api/app/Services/Drive/DriveShareService.php:310`, `:586`; route `path: packages/api/routes/api.php:229` inside the `wgw.role:user` group `path: packages/api/routes/api.php:195`
- Public links: view, or edit on folders only. `path: packages/api/app/Services/Drive/DriveShareRules.php:228`, UI `path: packages/apps/src/share-ui/share-link-level-row.tsx:7`
- Guest section of the share dialog exists with no importer. `path: packages/apps/src/share-ui/share-guest-section.tsx` (`git grep share-guest-section packages/apps/src` finds no import)
- Collab refuses the share-session guest role. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:533`, test `path: packages/api/tests/Feature/Collab/CollabJoinAuthorizationTest.php:69`
- Receiver-side update guard by access. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-update-guard.ts:12`
- Docs and Sheets branch on `wgwIsGuestSession()`. `path: packages/apps/src/docs-core/src/docs-app.tsx:159`, `path: packages/apps/src/sheets-core/src/sheets-app.tsx:73`
- Colleague rule: no Team means no colleagues. `path: packages/api/app/Services/Teams/TeamColleagues.php:1`, test `path: packages/api/tests/Feature/Teams/TeamColleaguesTest.php:71`
- Team admin role check. `path: packages/api/app/Services/Teams/TeamRoles.php:46`
- Offline account wipe. `path: packages/apps/src/lib/offline/core/offline-wipe.ts:103`; sign-out behaviour `path: packages/apps/docs/offline-platform.md:322`

## Considered

- Considered: **anonymous link editing** (Product#52 as first written, a "second collab stack"). Rejected: the collab ticket, version history and comments need a named actor, and the product lead decided "always by invitation" (2026-12-12).
- Considered: **reusing the Meet guest key** (`path: packages/api/app/Services/Meet/MeetActorResolver.php:99`). Rejected: it has no expiry, no room binding and no revocation, and the name is self-chosen. It stays for anonymous lobby guests.
- Considered: **a new `external` role** instead of `role: user` plus `origin = guest`. Rejected: every member route, JMAP, push and collab would need a parallel branch, which is the second stack again. One explicit gate over a closed list is smaller and testable. Federation made the same choice.
- Considered: **guest email in `principals.email`**. Rejected: it would take a local email slot (#2508 uniqueness) and invite linking by email, which federation forbids.
- Existing component reused: `DriveShareService` pending email grants, the federation invitation shape, `offline-wipe`.

## Affected packages

- packages/api
- packages/apps
- packages/openapi-types

## Dependencies

1. Chunk A (identity) before everything.
2. Chunk B (gate) before C-api and D. A guest must never hold a session without the gate in place.
3. C-api before C-ui and E.
4. D and F after B; they can run beside C.
5. V last.

## Open decisions

None. There are no pricing tiers yet, so whether guests count is not a question for this Epic.

## Invariants

- No password and no app password verifies for a `gst-` user. A wrong change opens DAV to guests. Proof: `path: packages/api/tests/Feature/Federation/FederatedIdentityNamespaceTest.php` `test_federated_row_has_no_local_password_path`, extended with a guest case in chunk A.
- A guest identity never takes a local email slot. A wrong change lets a guest block an admin from creating a local user with that address. Proof: `path: packages/api/tests/Feature/Federation/FederatedIdentityNamespaceTest.php` `test_a_federated_identity_does_not_occupy_a_local_email_slot`, with the guest twin added in chunk A.
- Public-link sessions stay view-only on files and cannot join collab. A wrong change gives anonymous editing. Proof: `path: packages/api/tests/Unit/Drive/DriveShareRulesTest.php` `test_assert_public_access_cap_rejects_edit_on_a_path_that_is_not_a_folder`; `path: packages/api/tests/Feature/Collab/CollabJoinAuthorizationTest.php` `test_link_guest_session_does_not_join_collaboration_on_its_own_link`.
- A reader's update is never applied by another peer. A wrong change lets a view-only guest edit by a modified client. Proof: `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-update-guard.test.ts` `drops every update from a reader`.
- A user without a Team has no colleagues. A wrong change shows the member directory to guests. Proof: `path: packages/api/tests/Feature/Teams/TeamColleaguesTest.php` `test_a_user_in_no_team_has_no_colleagues_but_themself`.
- After chunk A, main works without the rest: no route issues guest sessions until chunk C-api. Proof: `cmd: composer --working-dir packages/api done-gate` (or `php scripts/done-gate.php` locally).

## Chunks

### Chunk A: guest identity

- **Skill:** api, security
- **Inputs:** `users.origin` `path: packages/api/app/Models/User.php:49`; `fed-` namespace `path: packages/api/app/Services/Federation/Host/FederatedUsername.php:10`; password refusal `path: packages/api/app/Services/Auth/SabreCredentialValidator.php:19`
- **Done when:** `origin = guest` and the `gst-` namespace exist, and every username check refuses `gst-`. The `guest_identities` table exists with a unique normalized email. `GuestIdentities::findOrCreateForInvite` and `GuestSignInLinks` work: request, consume, single-use, 15 min, the same answer for known and unknown addresses, and rate-limited by hashed keys. Password, app-password and DAV paths refuse guests: an empty digest, `LoginIdentifierResolver::localOnly` and `SabreUiAuthGate` (no UI cookie). The guest case PROPFINDs with Basic and with a UI cookie, and both are refused. Guest creation never provisions home collections. The per-address limit applies to issuing a sign-in link; consuming an issued link only checks that it is single-use and unexpired. Revoking a guest revokes refresh tokens. OpenAPI updated for the guest sign-in routes. Feature tests cover each rule.
- **Verify with:** `php scripts/done-gate.php`; new `tests/Feature/Guest/GuestIdentityNamespaceTest.php`, `GuestSignInLinkTest.php`
- **Parallel with:** none

### Chunk B: external capability gate

- **Skill:** api, security
- **Inputs:** member route groups `path: packages/api/routes/api.php:147`, `:154`, `:195`, `:461`; colleague rule `path: packages/api/app/Services/Teams/TeamColleagues.php:1`
- **Done when:** `ExternalUserGate` and middleware `wgw.not-external` exist. Each surface below refuses a `gst-` user with 403, with one test per row:
  1. personal calendar, task list, notebook and address book create and import (JMAP `*/set` create on a personal account, and CalDAV `MKCALENDAR` is already closed by DAV)
  2. personal Drive root and quota
  3. Mail routes
  4. DM open and Meet DM rooms
  5. app passwords
  6. admin and Team-admin routes
  7. Team and Project create
  8. MCP and AI connector routes: `settings/mcp-grants` and `/mcp` carry `wgw.not-external`; on `/mcp` it reads the OAuth bearer's user (`auth:api`), and a route-inventory test pins every `auth:api` route
  9. member directory, pickers and `principals/groups/` listing
  10. personal chat channel and ad-hoc meeting create: `POST chat/channels` without `groupSlug`, for both `kind: channel` and `kind: meeting` (`path: packages/api/routes/api.php:401`)
  11. JMAP for guests: `GET jmap/session` leaves out Mail, Contacts and Availability, and method calls that name them in `using` get `unknownCapability` (`path: packages/api/app/Services/Jmap/Capabilities/JmapCapabilitySet.php`). A feature test makes a Mail, a Contacts and an Availability call as a `gst-` user (`role: user`), not as a share-link session.
  12. ad-hoc Meet rooms for guests: `POST meetings/rooms` with the caller's own principal (403, no reservation row); `PATCH meetings/rooms/{roomId}` keyed on the stored `owner_principal` (403, expiry unchanged) (`path: packages/api/routes/api.php:146`, `:153`); and in `MeetSignalingService` `join`, `poll`, `send`, `chat` and `relay` for a decoded Meet room with no chat channel and no reservation that the guest may claim other than their own `u:` (403 before `upsertPeer`, no peer row). Collab (`f_`) and principal (`p_`) rooms on the same routes are not affected; the test also shows that a `gst-` collab join works. Anonymous lobby guests and channel rooms are unchanged.
  
  A route-inventory test lists every route that carries `wgw.role:user`, both in `Route::middleware()->group` blocks and on single routes (such as `meetings/rooms`), plus `GET jmap/session`. The signaling group `rooms/{roomId}/*` is on the allow list as shared by Meet, collab and principal rooms, and is gated inside `MeetSignalingService` (row 12), not by `wgw.not-external`. The test fails when a new route is neither gated nor on an explicit allow list for externals.
- **Verify with:** `php scripts/done-gate.php`; `tests/Feature/Guest/ExternalUserGateTest.php`, `ExternalRouteInventoryTest.php`
- **Parallel with:** none

### Chunk C-api: invite to a document and accept

- **Skill:** api, security
- **Inputs:** `createInvite` `path: packages/api/app/Services/Drive/DriveShareService.php:310`; `acceptInvite` `:586`; team admin `path: packages/api/app/Services/Teams/TeamRoles.php:46`
- **Done when:** Inviting by email to a file or folder with view, comment or edit works. A Team item needs a team admin; a personal item needs its owner. `full` is refused for externals. The guest accept route outside `wgw.role:user` consumes the token, finds or creates the guest identity, turns the pending grant into a user grant, and starts a session. The invitation mail is sent, or the link is returned when mail is off. Pending invitations can be listed, resent and revoked:
  - Resend rotates the token and the expiry, like federation `reissue()` (`path: packages/api/app/Services/Federation/Host/FederationInvites.php:111`). It never returns the stored secret.
  - Revoking a pending invitation is its own operation. Revoking the share also revokes its pending invitation.
  
  The OpenAPI is updated.
- **Verify with:** `php scripts/done-gate.php`; `tests/Feature/Guest/GuestDocumentInviteTest.php`
- **Parallel with:** D, F

### Chunk C-ui: invite from the share dialog

- **Skill:** apps-ui, accessibility, storybook
- **Inputs:** `path: packages/apps/src/share-ui/share-guest-section.tsx`; share dialog norms in `.agents/skills/apps-ui/`
- **Done when:** The share dialog has an "Invite by email" row with a view/comment/edit level, shown only to who may invite. Pending invitations are listed with resend and revoke. External people carry the external marker. Stories exist, and a Playwright run in the real app shows invite → accept → edit. **Visible UI: waits for the product lead's review before merge.**
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/share-ui`; Storybook smoke; Playwright e2e in the real app
- **Parallel with:** E

### Chunk D: live editing for invited guests

- **Skill:** workspace, apps-ui, testing
- **Inputs:** `path: packages/apps/src/docs-core/src/docs-app.tsx:159`; `path: packages/apps/src/sheets-core/src/sheets-app.tsx:73`; `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:533`
- **Done when:** Docs and Sheets mount collab for a `gst-` user with the access of their grant. `wgwIsGuestSession()` stays true only for share-session JWTs. API test: a `gst-` editor joins, gets a write ticket and saves; a `gst-` viewer gets a read ticket and its `PUT files/collaboration` is refused. After the grant is removed, the peer leaves the roster within one poll and the data channels close (Playwright, two browsers). Version history attributes the guest's edits to their display name.
- **Verify with:** API feature tests; `pnpm --dir packages/apps exec vitest run src/text-editor-core src/sheets-core`; Playwright two-browser e2e
- **Parallel with:** C-api, F

### Chunk E: guest landing and shell

- **Skill:** apps-ui, accessibility, storybook
- **Inputs:** workspace shells `path: packages/apps/docs/workspace-shells.md`
- **Done when:** A `gst-` user lands on a page that lists what was shared with them (files, Docs, Sheets) and opens them in Drive, Docs or Sheets. No other app shows in the shell. The guest sign-in page and the invitation accept page exist, and the external marker shows on names. **Visible UI: designed with and reviewed by the product lead before merge.**
- **Verify with:** Storybook; Playwright in the real app
- **Parallel with:** C-ui

### Chunk F: no offline copy for external users

- **Skill:** workspace, testing
- **Inputs:** `path: packages/apps/src/lib/offline/core/offline-wipe.ts:103`; `path: packages/apps/docs/offline-platform.md:322`
- **Done when:** For an external user, no Dexie bodies, no y-indexeddb rooms and no Drive offline copies are written; collab runs in memory. On access loss (403 or 404 on an item that was open) and on sign-out, the account's stores are wiped. Tested in a cold browser.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline`; Playwright cold-browser run
- **Parallel with:** C-api, D

### Chunk V: cross-chunk verify

- **Skill:** testing, security
- **Inputs:** all chunks
- **Done when:** the verifier returns `PASS` or `PASS_WITH_NITS` ([developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md)), and the parent ran the [done-checklist](../../skills/developer/done-checklist.md). E2E: invite → accept → live edit with a member → revoke → the guest's tab loses the document and IndexedDB holds nothing for the account.
- **Verify with:** verifier report; e2e run
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI → failing feature test → implement → done gate, for chunks A, B and C-api
- [ ] Security review of the pre-auth paths (invitation accept, sign-in link request and consume)
- [ ] UI: Storybook mock tier, Vitest for logic, Playwright in the real app for invite, accept, edit and revoke
- [ ] A cold browser and a second tab for the guest

## Doc updates (only if user wants)

- `packages/apps/docs/offline-platform.md`: external users and the wipe
- `docs/realtime-capacity.md`: guests count as ordinary collab peers
