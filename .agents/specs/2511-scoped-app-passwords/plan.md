# Scoped app passwords (native apps and Team address books)

Derived from [spec.md](./spec.md). The work was built in the chunks below, one branch, in this order.

## Goal

An app password gets a scope (a set of apps and an owner), enforced in the DAV layer, plus the interface to create and review such passwords and an Apple Contacts setup on a Team address book.

## Budget

Draws from the Pioneer programme (native clients). Displaces nothing: the Team collections in the DAV home (#2158) stay as they are.

## Non-goals

- Meet as a scope, renaming a password, project address books.

## What exists

- A password's scope is one value object: a set of apps (null for every app) and an owner. `path: packages/api/app/Services/Auth/AppPasswordScope.php:1`
- The Basic check order is app password first, then account password, shared by DAV and Meet, and it returns the matched scope. `path: packages/api/app/Services/Auth/ProtocolCredentials.php:40`
- The scope plugin refuses what the scope does not name, and the address book and calendar homes list only what it reaches. `path: packages/api/app/Dav/Server/AppPasswordScopePlugin.php:1`, `path: packages/api/app/Dav/Server/AppAddressBookHome.php:1`, `path: packages/api/app/Dav/Server/AppCalendarHome.php:1`
- The kind of each CalDAV collection is stored once per calendar id and read through one helper. `path: packages/api/app/Dav/Server/CalendarKinds.php:1`
- An owner is the person's own things or a Team the person is in. `path: packages/api/app/Services/Auth/ScopeOwners.php:1`
- Spike result: with the home limited to one Team book, Apple Contacts requested that book and sent a contact it created as `PUT` 201. `path: .agents/specs/2511-scoped-app-passwords/spike-findings.md`
- Settings → Security lists the passwords in a table and creates one with a Scope menu and an Access choice. `path: packages/apps/src/settings-core/src/settings-app-passwords-table.tsx:1`
- The Apple Contacts row, status tag and dialog live in Contacts. `path: packages/apps/src/contacts-core/src/contacts-apple-contacts-dialog.tsx:1`

## Considered

Considered: a DAV-only user per Team, a `.mobileconfig`, a custom principal path per Team book, and a scoped app password per person. A DAV-only user per Team shares one password, puts every change under one name and needs rotating when someone leaves. A `.mobileconfig` and a custom principal path cannot pick a book, because Apple discards the path and rediscovers from the well-known URL on every sync (spike). A scoped app password per person keeps the member as the acting user, ends with their Team access, and is chosen.

Nextcloud has the same one-address-book limit on macOS and, as far as a search of its forum and admin manual shows, no app password limited to one service or one address book: its app password is a per-device password for the whole account, which is what this server already had. A search is not proof that Nextcloud lacks it. The scope is therefore our own design, which is why the enforcement is a hard restriction and not only a filtered listing.

An earlier cut limited a password to one service and one address book id. It was replaced by a set of apps and an owner because the product owner wanted any mix of apps and the same Team or Personal limit for every app, and because Calendar, Tasks and Notes can be told apart by the kind the server already stores.

## Affected packages

- packages/api | packages/apps | docs

## Dependencies

1. Chunk A (model, sign-in, contract) before B (enforcement) before C (endpoints): a scope that is stored but not enforced would hand out full access under a scoped name.
2. Chunk D (Settings UI) and E (Contacts UI) after C.

## Open decisions

None — every choice for this work is made.

## Invariants

- Existing app passwords and account passwords sign in exactly as before. A wrong change locks out every native client. Proof: `path: packages/api/tests/Feature/Auth/AppPasswordTest.php` and `path: packages/api/tests/Feature/Dav/DavBasicAuthThrottleTest.php`.
- A member's own unscoped DAV home still lists their books and their Teams' books. A wrong change hides Team books from Thunderbird and DAVx5. Proof: `path: packages/api/tests/Feature/Dav/TeamCollectionsInDavHomeTest.php`.
- A scoped password never reaches an app, owner or collection outside its scope, directly, through the canonical Team path, or by moving or copying an item. A wrong change leaks the member's other data through a password meant for less. Proof: `path: packages/api/tests/Feature/Dav/ScopedAppPasswordTest.php` assertions `test_other_collections_and_services_answer_403`, `test_each_calendar_app_reaches_only_collections_of_its_kind`, `test_the_owner_narrows_every_app` and `test_a_card_cannot_move_or_copy_out_of_the_book_however_the_destination_is_written`.
- A sign-in with no recorded scope is refused. A wrong change makes a plugin that runs before the password is matched fail open. Proof: `path: packages/api/tests/Unit/Dav/AppPasswordScopePluginTest.php` assertion `test_a_sign_in_without_a_recorded_scope_is_refused`.
- The scope holds on the throttled sign-in path too. Proof: `path: packages/api/tests/Feature/Dav/ScopedAppPasswordTest.php` assertion `test_the_scope_holds_while_the_protocol_sign_in_limit_is_reached`.
- Creating a scoped password still needs the current password or a code. Proof: `path: packages/api/tests/Feature/Dav/ScopedAppPasswordTest.php` assertion `test_the_settings_route_keeps_asking_for_the_current_password_and_refuses_bad_scopes`.

## Chunks

### Chunk A: scope on app passwords

- **id:** `scope-model`
- **Skill:** api
- **Inputs:** one place hashes and matches app passwords and the shared check order — `path: packages/api/app/Services/Auth/ProtocolCredentials.php:40`
- **Done when:** `app_passwords` has `apps` (null for every app) and `owner` (null for everyone's); the service validates a scope (known apps, an owner the person reaches); the sign-in returns the matched scope on both paths; Meet Basic takes only a password with no limit on its apps.
- **Verify with:** `cmd: composer done-gate`
- **Parallel with:** none

### Chunk B: enforce the scope in DAV

- **id:** `scope-enforce`
- **Skill:** api
- **Inputs:** the homes list books and collections — `path: packages/api/app/Dav/Server/AppAddressBookHome.php:1`
- **Done when:** a DAV plugin applies every rule under "Enforcement rules" and the address book and calendar homes list only what the scope reaches; the scope is read from the object the auth backend writes.
- **Verify with:** `cmd: vendor/bin/phpunit --filter=ScopedAppPasswordTest`
- **Parallel with:** none

### Chunk C: endpoints and contract

- **id:** `scope-endpoints`
- **Skill:** api
- **Inputs:** the create endpoint and its checks — `path: packages/api/app/Http/Controllers/Api/V1/Settings/AppPasswordsController.php:1`
- **Done when:** `POST` and `GET /settings/app-passwords` take and return the scope (apps, owner, owner name, available); OpenAPI and the generated types follow.
- **Verify with:** `cmd: composer done-gate`
- **Parallel with:** none

### Chunk D: Settings UI

- **id:** `scope-ui-settings`
- **Skill:** apps-ui
- **Inputs:** the existing app-passwords flow — `path: packages/apps/src/settings-core/src/use-settings-app-passwords.ts:1`
- **Done when:** Settings → Security shows the table (apps as icons, owner, last used, a row menu to revoke), one "Create" action, and the Create dialog with a Scope menu (All Apps on top) and an Access choice.
- **Verify with:** `cmd: pnpm --dir packages/apps exec vitest run settings-core`
- **Parallel with:** `scope-ui-contacts`

### Chunk E: Apple Contacts setup in Contacts

- **id:** `scope-ui-contacts`
- **Skill:** apps-ui
- **Inputs:** the address book dialog — `path: packages/apps/src/contacts-core/src/contacts-addressbook-dialog.tsx:1`
- **Done when:** a Team address book shows the Apple Contacts row with its status tag and a Set up action; the dialog creates the password, shows the account once, and once set up opens on the account with a masked password and a regenerate action; the address book dialog shows Saving and Saved.
- **Verify with:** `cmd: pnpm --dir packages/apps exec vitest run contacts-core`
- **Parallel with:** `scope-ui-settings`

### Chunk V: Cross-chunk verify

- **id:** `scope-verify`
- **Skill:** testing
- **Inputs:** the spike showed Apple reading and writing a scoped book — `path: .agents/specs/2511-scoped-app-passwords/spike-findings.md`
- **Done when:** on the HTTPS stack Apple Contacts syncs a Team book through a scoped password (read, and a created contact reaches the Team book), the same password gets 403 elsewhere, Apple Calendar and Reminders sync a calendar and a task list through a password limited to that app, and the parent ran the done checklist.
- **Verify with:** the real Apple run on the local HTTPS stack
- **Parallel with:** none

## Test plan

- [x] API: contract first, then `ScopedAppPasswordTest` and `AppPasswordScopePluginTest`, then `composer done-gate`
- [x] UI: Vitest for the logic and the dialogs, Storybook play tests for the flows
- [ ] Real Apple Calendar and Reminders run for a password limited to Calendar or Tasks

## Doc updates (only if user wants)

- `packages/api/docs/calendars/team-collections-in-dav-home.md` and `packages/api/docs/sql-schema.md`, done.
