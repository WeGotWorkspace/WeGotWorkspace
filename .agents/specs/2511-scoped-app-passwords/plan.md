# Scoped app passwords (Team address books in Apple Contacts)

Derived from [spec.md](./spec.md). Chunk layout for sequential implementation; the UI chunk waits for the product owner's review.

## Goal

An app password gets a scope (service plus optional collection), enforced in the DAV layer, and a Team address book gets an "Add to Apple Contacts" action that creates one scoped to that book.

## Budget

Draws from the Pioneer programme (native clients). Displaces nothing: the Team collections in the DAV home (#2158) stay as they are.

## Non-goals

- A scoped password for calendars, tasks, files or Meet in the interface.
- Any change for clients that already show every address book.

## What exists

- App passwords are created and verified in one service, and only the sha256 of the normalized secret is stored. `path: app/Services/Auth/AppPasswordService.php:73`
- The Basic check order is app password first, then account password, shared by DAV and Meet. `path: app/Services/Auth/ProtocolCredentials.php:40`
- The throttled path accepts only an app password. `path: app/Services/Auth/ProtocolCredentials.php:71`
- Creating an app password needs the current password, or an authenticator code with two-factor on. `path: app/Http/Controllers/Api/V1/Settings/AppPasswordsController.php:35`
- A member's address book home lists their own books and the books of their Teams as `team~{slug}~{uri}`. `path: app/Dav/Server/AppAddressBookHome.php:32`
- DAV Basic auth sets the principal in the auth backend; the server registers its plugins in one factory. `path: app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:29`, `path: app/Dav/SabreServerFactory.php:76`
- Spike result: with the home limited to one Team book, Apple Contacts requested that book (`PROPFIND`, `REPORT`) and sent a contact it created as `PUT` 201. `path: .agents/specs/2511-scoped-app-passwords/spike-findings.md`
- Settings already has an app-passwords list and creation flow. `path: packages/apps/src/settings-core/src/use-settings-app-passwords.ts`

## Considered

Considered: a DAV-only user per Team, a `.mobileconfig`, a custom principal path per Team book, and a scoped app password per person. A DAV-only user per Team shares one password, puts every change under one name and needs rotating when someone leaves. A `.mobileconfig` and a custom principal path cannot pick a book, because Apple discards the path and rediscovers from the well-known URL on every sync (spike). A scoped app password per person keeps the member as the acting user, ends with their Team access, and is chosen.

Nextcloud has the same one-address-book limit on macOS and, as far as a search of its forum and admin manual shows, no app password limited to one service or one address book: its app password is a per-device password for the whole account, which is what this server already had. A search is not proof that Nextcloud lacks it. This scope is therefore our own design, which is why the enforcement is a hard restriction and not only a filtered listing.

## Affected packages

- packages/api | packages/apps | docs

## Dependencies

1. Chunk A (columns, credential check, contract) before B.
2. Chunk B (scope plugin) before C: a scope that is stored but not enforced would hand out full access under a scoped name, so C merges only after B.
3. Chunk D (interface) needs C. Chunk V runs last.

## Open decisions

- [ ] Chunk D: the dialog and its wording wait for the product owner's UI review.

## Invariants

- Existing app passwords and account passwords sign in exactly as before. A wrong change locks out every native client. Proof: `path: tests/Feature/Auth/AppPasswordTest.php` and `path: tests/Feature/Dav/DavBasicAuthThrottleTest.php`.
- A member's own unscoped DAV home still lists their books and their Teams' books. A wrong change hides Team books from Thunderbird and DAVx5. Proof: `path: tests/Feature/Dav/TeamCollectionsInDavHomeTest.php`.
- A scoped password never reaches a collection outside its scope, directly, through the canonical Team path, or by moving or copying a card. A wrong change leaks the member's other data through a password meant for one book. Proof: new `path: tests/Feature/Dav/ScopedAppPasswordTest.php` assertions for calendars, files, the canonical `addressbooks/groups/...` path, another member's book, a `MOVE` out of the book, a `DELETE` of the book, `REPORT` on principals and a sign-in through the throttled path.
- Creating a scoped password still needs the current password or a code. Proof: `path: tests/Feature/Auth/AppPasswordTest.php` assertion `test_create_requires_the_account_password`, extended with a scope.
- After chunk A, main still works without chunk B: unscoped passwords behave as before and a scope column defaults to `all`. Proof: `cmd: composer done-gate`.

## Chunks

### Chunk A: scope on app passwords

- **id:** `scope-model`
- **Skill:** api
- **Inputs:** one place hashes and matches app passwords, and `matches` reads only the id and hash today, so it must also return the scope — `path: app/Services/Auth/AppPasswordService.php:125`; the shared check order — `path: app/Services/Auth/ProtocolCredentials.php:40`
- **Done when:** `app_passwords` has `service` (default `all`) and `collection` (nullable); `AppPasswordService::create` takes a scope and validates it (a collection only with service `carddav`, stored as the address book's id, and only if the member reaches that book); `ProtocolCredentials` returns the matched scope; Meet Basic refuses a password whose service is not `meet` or `all`; OpenAPI describes the scope on create and list.
- **Verify with:** `composer done-gate`
- **Parallel with:** none

### Chunk B: enforce the scope in DAV

- **id:** `scope-enforce`
- **Skill:** api
- **Inputs:** the home lists books and Team books — `path: app/Dav/Server/AppAddressBookHome.php:32`; plugins are registered in one factory — `path: app/Dav/SabreServerFactory.php:76`
- **Done when:** a DAV plugin reads the scope from the auth backend and applies every rule under "Enforcement rules" in the spec: the filtered home, `PROPFIND` and `REPORT` limits, `MOVE` and `COPY` with source and `Destination` both in the book, the book itself read only, no `REPORT` on principals, the canonical Team path refused, and a `carddav` password without a collection limited to CardDAV; `all` is untouched. `ScopedAppPasswordTest` covers each rule, with the password arriving both normally and while the protocol sign-in limit is reached (so both ways in carry the scope), an `OPTIONS` that must not answer 403, including a `MOVE` out of the book and a `DELETE` of the book, and a scoped password on the REST and JMAP APIs.
- **Verify with:** `php artisan test --filter=ScopedAppPasswordTest`
- **Parallel with:** none

### Chunk C: endpoints

- **id:** `scope-endpoints`
- **Skill:** api
- **Inputs:** the create endpoint and its checks — `path: app/Http/Controllers/Api/V1/Settings/AppPasswordsController.php:35`
- **Done when:** `POST /settings/app-passwords` accepts the scope and keeps the current-password or code rule; `GET` returns the scope and whether the collection is still reachable.
- **Verify with:** `composer done-gate`
- **Parallel with:** none (after `scope-enforce`)

### Chunk D: Add to Apple Contacts

- **id:** `scope-ui`
- **Skill:** apps-ui
- **Inputs:** the existing app-passwords flow — `path: packages/apps/src/settings-core/src/use-settings-app-passwords.ts`
- **Done when:** a Team address book offers "Add to Apple Contacts"; the dialog asks for the current password or code, creates a scoped password named for the Team, and shows server, username and password once with the steps; the settings list shows the scope. Needs the product owner's review before merge.
- **Verify with:** `pnpm --dir packages/apps exec vitest run settings-core` and Storybook mock tier
- **Parallel with:** none

### Chunk V: Cross-chunk verify

- **id:** `scope-verify`
- **Skill:** testing
- **Inputs:** the spike showed Apple reading and writing a scoped book — local stack log, 2026-12-01
- **Done when:** on the HTTPS stack Apple Contacts syncs a Team book through a scoped password (read, and a created contact reaches the Team book), the same password gets 403 on calendars and files, the scoped account added next to the member's normal account for the same username on the same server is accepted and not merged, Contacts shows no error when its writes to the home or the book are refused, and the verifier returns `PASS` or `PASS_WITH_NITS`, with the parent having run the done checklist.
- **Verify with:** the real Apple Contacts run on `wegotworkspace.localhost`
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI, then a failing `ScopedAppPasswordTest`, then implement, then `composer done-gate`
- [ ] UI: mock-tier Storybook for the dialog, Vitest for the model
- [ ] Real Apple Contacts run as in chunk V

## Doc updates (only if user wants)

- `packages/api/docs/calendars/team-collections-in-dav-home.md`: note that Apple Contacts shows one address book per account and point to the scoped password.
