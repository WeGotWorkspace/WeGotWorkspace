# Spike findings — Apple Contacts and Team address books

Local HTTPS stack (`https://wegotworkspace.localhost`), macOS 26.6.2, Apple Contacts `AddressBookCore/2732.700.1`, user `member` in one Team. 2026-12-01. The spike code is not committed.

| Setup | What the server log showed |
|-------|----------------------------|
| Normal account, home lists `default` and `team~team~default` | `REPORT /addressbooks/member/default/` only; the Team book is never requested |
| Second account with the Team book's URL as server | One `PROPFIND` on the Team book, then principal, home and `default/` again; no `REPORT` on the Team book |
| Custom principal `/spike/team/` with its own home | Followed during account creation; Apple does not store the path and rediscovers from `/.well-known/carddav` on later syncs; the Team book was never requested |
| App password whose name was `scope:team~team~default`, home limited to that book | `PROPFIND` and `REPORT` on `team~team~default/`; a contact added with `curl` appeared in Contacts within a second; a contact created in Apple Contacts arrived as `PUT` 201 and sat in the Team address book |

The scope was a name prefix and only filtered the home. It did not yet block other paths; the spec makes that a hard restriction.
