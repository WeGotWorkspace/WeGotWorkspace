Source: #2511 (body-hash: 8728ff66)
Goal: WeGotWorkspace/Product#139

# Scoped app passwords (native apps and Team address books)

Written against `origin/main` after #2511 was built (2026-12-02). API paths are relative to `packages/api/`, app paths to `packages/apps/src/`. Findings come from a throwaway spike on the local HTTPS stack (macOS 26.6.2, Apple Contacts `AddressBookCore/2732.700.1`); see [spike-findings.md](./spike-findings.md).

## Why

Apple Contacts syncs only the first address book of a CardDAV account. A Team address book listed next to the Personal one in `/addressbooks/{user}/` (#2158) is never requested: the server log shows `REPORT` for `default/` only. A second account with the Team book's URL does not help, and neither does a custom principal path: Apple keeps the credentials but not the server path, and starts again at `/.well-known/carddav` on every sync. Thunderbird, DAVx5 and the web app show all address books and are unaffected.

What worked in the spike: an app password that limits the member's CardDAV home to one Team address book. Apple then syncs that book as the account's only book, reads it, and writes to it. The member stays the acting user, so permissions and attribution are unchanged.

## Goal

An app password carries a **scope**: a set of apps, and whose things they reach. A person can limit a password to some apps (Contacts, Calendar, Tasks, Notes, Drive) and to their own things or one Team's, and add it to a native app as its own account. A Team address book offers an "Apple Contacts" setup for exactly this case.

## Decisions (product owner, 2026-12-01)

1. The scope is a **set of apps**: `contacts`, `calendar`, `tasks`, `notes`, `drive`. No set (null) means every app, including ones added later; it is what every existing password and the account password mean.
2. Calendar, Tasks and Notes are all CalDAV collections. They are told apart by the **kind** of each collection (event calendar, task list, notebook), which the server already stores per collection.
3. **Meet is not an app** a password can be limited to. Only a password with no limit on its apps signs in to Meet Basic.
4. The **owner** says whose things the apps reach: everyone's (null), the person's own (`personal`), or one Team's (`group-{slug}`). It applies to every app: a Team's things are the `team~{slug}~…` collections of the person's home and `files/groups/{slug}`; the person's own are every other collection and `files/users/{person}`.
5. Enforcement is **hard**: a scoped password cannot reach anything outside its scope, not only a filtered listing. The rules are under "Enforcement rules".
6. The password is made **on request**, never automatically: only the hash is stored, so an automatic one could never be shown.
7. In Settings → Security a password is made with a **Scope** (which apps, a checkable menu with All Apps on top) and an **Access** (all, Personal or one Team) choice. The list is a table with the app icons, the owner and when it was last used. There is one "Create" action in the section header.
8. A Team address book has an **Apple Contacts** row with a green On or red Off status tag. On means an active, available password with Contacts and exactly this book's owner exists. Its dialog makes a password limited to Contacts and that Team, shows server, username and password once, and, once set up, opens on the account with a masked password and a regenerate action that revokes the previous password of the same shape.

## Enforcement rules

A password with a set of apps and an owner may do this, and everything else answers 403:

- `OPTIONS` on any path, and `PROPFIND` on `/` and the person's own principal, so a client can find its way.
- **Contacts:** `addressbooks/{person}`, limited to the books of the owner. With Contacts as the only app and an owner chosen, the books are read only (no `DELETE`, `PROPPATCH`, sharing change or new book), `REPORT` is limited to `sync-collection`, `addressbook-query` and `addressbook-multiget`, and `MOVE` or `COPY` of a card needs the source and the destination in the same book.
- **Calendar, Tasks, Notes:** `calendars/{person}`, collection by collection, by kind and owner. The scheduling collections (inbox, outbox, notifications) go with Calendar and with the person's own things. A new collection can be made only with all three kinds and the person's own things.
- **Drive:** `files`. With an owner, only `files/users/{person}` or `files/groups/{slug}` and the two roots above them.
- `MOVE` and `COPY` of any item need the source and the `Destination` both in scope; the destination is compared after Sabre normalises it, so `%7E`, `..`, a trailing slash or another host cannot pass.
- No `REPORT` on principals (`expand-property`, `principal-property-search`, `principal-match`, `principal-search-property-set`), no `group-membership` in discovery, no canonical Team path (`addressbooks/groups/…`), no REST or JMAP API.
- The address book and calendar homes list only what the scope reaches. Someone signed in with no recorded scope is refused: "not set" never means all.

## Non-goals

- No change for Apple Calendar, Apple Reminders, Thunderbird or DAVx5 beyond what a scoped password limits.
- Meet as a scope, and renaming an app password (no endpoint yet).
- A project address book: decided when Projects get address books.

## Affected packages

- packages/api: `app_passwords` columns, the credential check, a DAV scope plugin, filtered homes, the app-password endpoints, OpenAPI.
- packages/apps: Settings → Security (table, Create dialog), the Apple Contacts row and dialog in Contacts, the address book dialog's autosave status.
- docs: `packages/api/docs/calendars/team-collections-in-dav-home.md`, `packages/api/docs/sql-schema.md`.

## Technical constraints

- Creating an app password needs the current password, or an authenticator code with two-factor on, as before. A scoped one keeps that rule.
- `ProtocolCredentials::verify` and `verifyAppPasswordOnly` return the matched scope; both sign-in paths set it (the throttled one too). Meet Basic takes only a password whose apps are null.
- The scope is request state: an object created with each DAV server, written where the password is matched (`validateUserPass`) and read by the plugin and the homes. It is not a static and not a singleton.
- The owner is stored as `personal` or `group-{slug}`. If the person leaves the Team the password still signs in but sees nothing, and the list marks it unavailable.
- The REST and JMAP APIs authenticate with a bearer token and do not accept Basic. A test pins that a scoped password gets 401 or 403 there.
- The migration is additive (`apps` null for every app, `owner` null for everyone's things); existing passwords sign in as before.

## Edge cases

- A person leaves the Team: the scoped password stops listing the Team's things at once, because the homes are computed per request. It still signs in, gets an empty home and updates its last-used time; the settings list shows it as no longer available.
- A scoped password used against another app's area, another person's data or the REST API answers 403.
- Discovery keeps working for a scoped password: `/.well-known/carddav`, `/`, `/principals/{user}/` and the person's own homes.
- Apple Contacts did not try to write to a home or a book (a Me card, say) in the real run; if it ever does, the refusal is a 403 and the account keeps syncing.
- The scoped account is added next to the person's normal account for the same username on the same server; macOS accepted it and did not merge the two.
- `revokeAll` revokes scoped passwords too.
- Only the Team's address book (not Personal) offers the Apple Contacts setup in the Contacts app.
