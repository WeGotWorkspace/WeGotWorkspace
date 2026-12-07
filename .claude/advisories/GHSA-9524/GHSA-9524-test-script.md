# GHSA-9524-fp62-2fc7: test script (local only, do not post on GitHub)

Fix branch: `fix/ghsa-9524-caldav-report-read` on the private advisory fork. It has been merged with main as of 2026-11-09 and includes Team availability (#1955/#1959).

Test users:
- `admin` and `member`, password `storybook-dev`.
- Steps 1–4 add `outsider` (no Team) and `sharee` (read share of admin's calendar), with the same password.

Set `$B` to the API origin of your test stack, for example `B=http://127.0.0.1:9090`. Run all commands from this folder unless a step says otherwise.

## 0. Check out the fix
1. Fetch the branch and check it out (or switch your test worktree to that branch), then restart the API:
   ```bash
   git fetch https://github.com/WeGotWorkspace/WeGotWorkspace-ghsa-9524-fp62-2fc7 fix/ghsa-9524-caldav-report-read && git checkout FETCH_HEAD
   ```
2. Apply the availability migrations if your test database predates #1955. Run this from `packages/api`, with `DB` pointing at the stack's `wgw-content/db.sqlite`:
   ```bash
   WGW_DB_DATABASE=$DB php artisan migrate --database=wgw --path=database/migrations/wgw --force
   ```
3. `/.well-known/caldav` redirects to `APP_URL`. If `APP_URL` in `.env` names a different port than the one you test on, client discovery goes to the wrong place. Start the API with `APP_URL=$B` in that case.

## 1. Seed the Team cases (once)
Run each helper from `packages/api` of the test worktree. Pass the path of this folder as `H`:
```bash
WGW_DB_DATABASE=$DB php $H/helpers/run.php $H/helpers/seed.php
```
Each helper does one thing:
- `seed.php`: creates `outsider` and `sharee`, and puts `admin` and `member` in Team **Probe**.
- `share.php`: shares admin's `default` calendar read-only with `sharee` and prints the share URI. Run it before sharee joins a Team (see step 4).
- `team2.php`: puts `sharee` in Team **Probe 2** with admin. Use it for step 4.
- `switch.php`: turns a user's availability switch on or off, for example `WHO=admin ON=1 WGW_DB_DATABASE=$DB php $H/helpers/run.php $H/helpers/switch.php`. The switch has no UI on main yet; the API route is `PUT /api/v1/calendars/availability`.

## 2. Free/busy and event lists of another user are refused
1. As **member**, ask for admin's busy times straight from the calendar:
   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -u member:storybook-dev -X REPORT -H 'Depth: 1' -H 'Content-Type: application/xml' \
     --data '<c:free-busy-query xmlns:c="urn:ietf:params:xml:ns:caldav"><c:time-range start="20260101T000000Z" end="20280101T000000Z"/></c:free-busy-query>' \
     $B/calendars/admin/default/
   ```
   Expect **403**. Before the fix this returned 200 with FREEBUSY lines. As **admin**, expect **200**.
2. Run `B=$B bash probe.sh member admin` and `B=$B bash probe.sh admin admin`.
   - member: every calendar and inbox row is **403**.
   - admin: 200/207.
   - Address book and files rows for another user are 404, which was already the case before the fix.

## 3. Team availability: the answer comes from the outbox, never from the calendar
Run `B=$B bash matrix.sh` twice: once after `WHO=admin ON=1` and once after `WHO=admin ON=0`. Expected:

| Caller | REPORT on admin's calendar | Outbox free/busy for admin, switch on | Switch off |
|---|---|---|---|
| admin (self) | 200/207 | 2.0 Success, busy periods | 3.7 (unknown) |
| member (shared Team) | 403 | 2.0 Success, busy periods, no titles | 3.7 |
| outsider (no Team) | 403 | 3.7 | 3.7 |
| sharee (share, no Team) | 403 | 3.7 | 3.7 |

The `raw=` column must be 0 for everyone except admin.

## 4. A sharee only reads their own copy
1. While sharee is in no Team, run `B=$B bash sharecopy.sh sharee /calendars/sharee/<share-uri>/`. Expect **404** on every row: main hides a share whose owner no longer shares a Team with the sharee (#1915).
2. Run `team2.php` to put sharee in a Team with admin, then run `sharecopy.sh` again. Expect 200/207 with admin's events on the sharee's own copy.
   - On admin's path, sharee still gets 403 (`matrix.sh`).
   - Outbox free/busy now follows admin's switch.

## 5. Scripted client (optional; I ran this, 13/13 pass)
`helpers/smoke.py` uses the Python `caldav` package. It covers:
- discovery via `/.well-known/caldav` and the calendar list;
- full and incremental sync, including create and delete;
- the free-busy REPORT on your own calendar;
- the sharee seeing and syncing the shared calendar;
- the member's outbox free/busy for admin;
- the member being refused on admin's calendar.

Run it like this:
```bash
python3 -m venv /tmp/cv && /tmp/cv/bin/pip install caldav && B=$B /tmp/cv/bin/python -I helpers/smoke.py
```
It expects admin's switch on, member in a Team with admin, and sharee in a Team with admin.

## 6. Apple Calendar on the Mac (you do this part)
1. Calendar → Settings → Accounts → **+** → Other CalDAV Account.
   - Account type: **Manual**. User name `admin`, password `storybook-dev`.
   - Server address: your stack, for example `127.0.0.1` with port `9090` and SSL off (or `http://127.0.0.1:9090/`).
   - If Calendar insists on a path, use `/principals/admin/`.
2. The account appears with admin's calendars and events, and no warning triangle.
3. Create, edit and delete an event in Apple Calendar. Each change shows up in the web app. A change made in the web app shows up in Apple Calendar after a refresh (⌘R).
4. Add a second account for **member** in the same way. Member's own calendars appear, and none of admin's do (unless admin shared one with member).
5. **Free/busy of a colleague:** as member, create an event and add `admin@localhost` as an invitee, then open **Availability**.
   - With admin's switch **on** (and member in a Team with admin): busy blocks appear, without titles.
   - With admin's switch **off**: no busy blocks.
   - With `outsider@example.test` as invitee: no busy blocks.
   - No error dialog should appear in any of these cases.
6. **Non-shared calendar:** Apple Calendar has no way to open another user's calendar by URL, so the refusal is covered by `probe.sh` and `matrix.sh`. Check that Calendar shows no account error after a refresh. It only reads its own principal's calendars, inbox and outbox.
7. **Invitations:** from Apple Calendar as admin, invite member. Member sees the invitation in the web app and can accept, and admin sees the reply in Apple Calendar.
8. Optional: a read-only share from admin to member (member in a Team with admin) appears in member's Apple Calendar account and its events load.

## Notes
- **All-day events:** an all-day event shows as busy 00:00–24:00 UTC rather than the owner's local day. That belongs to #1959, not this fix.
- **Existence check:** a guessed event name still gets 403 rather than 404. This was already the case before the fix.
