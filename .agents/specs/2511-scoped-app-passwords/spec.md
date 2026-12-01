Source: #2511 (body-hash: 38a5480e)
Goal: WeGotWorkspace/Product#139

# Scoped app passwords (Team address books in Apple Contacts)

Written against `origin/main` at `6d8d2f6e0` (2026-12-01). API paths are relative to `packages/api/`, app paths to `packages/apps/src/`. Findings come from a throwaway spike on the local HTTPS stack (macOS 26.6.2, Apple Contacts `AddressBookCore/2732.700.1`); nothing from the spike was committed.

## Why

Apple Contacts syncs only the first address book of a CardDAV account. A Team address book listed next to the Personal one in `/addressbooks/{user}/` (#2158) is never requested: the server log shows `REPORT` for `default/` only. A second account with the Team book's URL does not help, and neither does a custom principal path: Apple keeps the credentials but not the server path, and starts again at `/.well-known/carddav` on every sync. Thunderbird, DAVx5 and the web app show all address books and are unaffected. Apple Calendar and Reminders show every calendar and list, so they need nothing.

What worked in the spike: an app password that limits the member's CardDAV home to one Team address book. Apple then syncs that book as the account's only book, reads it, and writes to it (a contact created in Apple Contacts arrived as `PUT` 201 in the Team book). The member stays the acting user, so permissions and attribution are unchanged.

## Goal

An app password carries a **scope**: a service and an optional collection. The first version lets a person create, per Team address book, an app password for CardDAV that sees and reaches that one address book only, and add it as a separate account in Apple Contacts. The scope model is general so another service or collection kind can follow without a redesign, but the interface offers only the contacts case.

## Decisions (product owner, 2026-12-01)

1. The scope is **per address book**, not one contacts password per user: Apple shows one book per account, so one password per Team book per person.
2. The password is created **on request**, from a button on the Team address book, not automatically for everyone. Only the hash of an app password is stored, so an automatically created one could never be shown.
3. A scope has two parts: a **service** (`all`, `carddav`, `caldav`, `files`, `meet`) and an optional **collection**. Existing and new unscoped passwords stay `all` with no collection. In this version a collection is accepted only with `carddav`, and then it is an address book; what a collection means for another service is decided by the spec that adds it.
4. Enforcement is **hard**: a scoped password cannot reach anything outside its scope, not only a filtered listing. The rules are under "Enforcement rules".
5. The interface offers three choices when creating a password: all apps, Contacts, and Calendars, Tasks & Notes. A Team (or Personal) address book can be picked, only with Contacts. Files and Meet are not offered in the interface; the model and the enforcement still support them. Service `caldav` reaches calendars, task lists and notebooks together, because Notes are VJOURNAL in CalDAV; telling them apart would need the server to look at the kind of each collection (a later step).
6. The collection is stored as the address book's **id**, not its home name (`team~{slug}~{uri}`), so a rename of the Team or the book does not silently kill the password. The home name is looked up on each request. On create the book may be named with the id the web app uses (`default`, `group-{slug}`, `shared-{n}`); the server stores the database id.

## Enforcement rules

A password with service `carddav` and an address book collection may do exactly this, and everything else answers 403:

- `OPTIONS` on any path (a capability probe that changes nothing; Apple sends it on the member's principal) and `HEAD` on cards.
- `PROPFIND` on `/`, on the member's own principal, on the member's address book home (listing only the scoped book) and on the scoped book and its cards. The well-known redirect stays.
- `REPORT` only on the scoped book: `sync-collection`, `addressbook-query`, `addressbook-multiget`. No `REPORT` on `/principals/` or on the member's principal (`expand-property`, `principal-property-search`, `principal-match`, `principal-search-property-set`), and no listing of the principal collection, so no colleague or Team data leaks through discovery.
- `GET`, `PUT` and `DELETE` on cards inside the scoped book.
- `MOVE` and `COPY` only when the source **and** the `Destination` header are both inside the scoped book. Moving a card to another book, the member's own or a Team's, is refused.
- On the book itself: read only. No `DELETE` of the book, no `PROPPATCH` (name, colour, settings), no sharing changes, and no `MKCOL` of a new address book in the home. Apple needs to read and write contacts, not manage the book, so a leaked password cannot wipe or reshape the Team book.
- The canonical Team path (`addressbooks/groups/{slug}/...`) is refused.

A `carddav` password with no collection reaches CardDAV only, discovery of its own account included (`/`, the member's own principal and home). `all` is unchanged.

## Non-goals

- No change for Apple Calendar, Apple Reminders, Thunderbird or DAVx5.
- No interface for a scoped CalDAV, files or Meet password in this version.
- No scope for the Personal address book: the normal account already shows it as the first book.
- No new credential type: a scoped password is still an app password of the same user.
- Project address books: same mechanism, decided when Projects get address books.

## Affected packages

- packages/api: `app_passwords` columns, the credential check, a DAV scope plugin, the app-password endpoints, OpenAPI.
- packages/apps: an "Add to Apple Contacts" action on a Team address book, and the scope shown in the app-password list.
- docs: `packages/api/docs/calendars/team-collections-in-dav-home.md` (client note), user-facing setup text.

## Technical constraints

- Creating an app password already needs the current password or an authenticator code with two-factor on (`AppPasswordsController::store`). A scoped one keeps that rule.
- `ProtocolCredentials::verify` and `verifyAppPasswordOnly` return a bool today. Both must also say which app password matched, so the scope can reach the DAV layer; they are shared with Meet Basic, so a scoped password whose service is not `meet` or `all` is refused there.
- The scope is request state: a field on the DAV auth backend, set where the password is matched (`validateUserPass`), read by one DAV plugin. `validateUserPass` has two ways in, the normal `verify()` and the throttled `verifyAppPasswordOnly()`, and the scope is set in both: a scope set in one only would give a throttled sign-in full access. It is not a static and not a singleton, so it cannot leak between requests. Nothing else in the server knows about it.
- A scoped password never works with the cookie/UI gate (`SabreUiAuthGate`) and never with the account-password path.
- An address book scope stores the book's id. Each request resolves it to the book the member sees in the home (`team~{slug}~{uri}` per `TeamCollectionName`, or the member's own book URI). If the member no longer reaches that book, the home is empty for that password and the password is effectively dead; it does not fall back to another book.
- Rate limiting and the throttled `verifyAppPasswordOnly` path keep working for scoped passwords.
- The scope never widens access: it is an intersection with what the member may already do.
- The REST and JMAP APIs authenticate with a bearer token and do not accept Basic. A test pins that a scoped password gets 401 or 403 there, so it keeps failing if that ever changes.
- OpenAPI changes first: `POST /settings/app-passwords` takes an optional `scope`, and the list returns it.

## Edge cases

- A person leaves the Team: the scoped password stops listing the book at once, because the home is computed per request. The password still signs in, gets an empty home and still updates its last-used time. That is intended: the settings list shows it as "no longer available" so it does not look like a bug. The row stays until revoked.
- A Team or its address book is renamed: nothing changes, because the scope stores the id. The book is deleted: the home is empty.
- A scoped password used against `/calendars/`, `/files/`, the JMAP or REST API, or another member's collection answers 403.
- Discovery must keep working for a scoped password: `/.well-known/carddav`, `/`, `/principals/{user}/` and `/addressbooks/{user}/` stay reachable, with the home showing only the scoped book.
- Apple's own `PUT`, `DELETE` of a card and `REPORT` on the scoped book work as for the member.
- Apple may try to write a property on the home or the book (for example the Me card). Those writes are refused under the read-only rule; the real Apple run in chunk V checks that Contacts still syncs and shows no error.
- The scoped account is added next to the member's normal account for the same username on the same server. macOS may reject or merge a second account like that; the real Apple run checks it explicitly.
- `revokeAll` revokes scoped passwords too.
- An app password created before this change reads as scope `all`, no collection.
