Source: #2511 (body-hash: c11c16aa)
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
3. A scope has two parts: a **service** (`all`, `carddav`, `caldav`, `files`, `meet`) and an optional **collection**. Existing and new unscoped passwords stay `all` with no collection.
4. Enforcement is **hard**: a scoped password cannot reach anything outside its scope, not only a filtered listing.
5. The interface offers only CardDAV with a Team address book. Calendar and tasks are not offered (nothing is wrong there); the model and the enforcement still support them.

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
- The scope is request state. It is read by one DAV plugin; nothing else in the server knows about it.
- A scoped password never works with the cookie/UI gate (`SabreUiAuthGate`) and never with the account-password path.
- An address book scope names the book as the member sees it in the home (`team~{slug}~{uri}` per `TeamCollectionName`, or the member's own book URI). If the member no longer reaches that book, the home is empty for that password and the password is effectively dead; it does not fall back to another book.
- Rate limiting and the throttled `verifyAppPasswordOnly` path keep working for scoped passwords.
- The scope never widens access: it is an intersection with what the member may already do.
- OpenAPI changes first: `POST /settings/app-passwords` takes an optional `scope`, and the list returns it.

## Edge cases

- A person leaves the Team: the scoped password stops listing the book at once, because the home is computed per request. The row stays until revoked; the list shows it as no longer available.
- A Team address book is renamed or deleted: same result, an empty home.
- A scoped password used against `/calendars/`, `/files/`, the JMAP or REST API, or another member's collection answers 403.
- Discovery must keep working for a scoped password: `/.well-known/carddav`, `/`, `/principals/{user}/` and `/addressbooks/{user}/` stay reachable, with the home showing only the scoped book.
- Apple's own `PUT`, `DELETE` and `REPORT` on the scoped book work as for the member.
- `revokeAll` revokes scoped passwords too.
- An app password created before this change reads as scope `all`, no collection.
