# Chunk A — provider spike results

Epic #401, chunk `mail-spike-providers`. Script: an untracked `spike.py` (Python `imaplib` and `smtplib`, standard library only). It never prints or stores a password. Raw rows are kept outside the repository because the greetings contain the caller's IP address.

Status: **part 1 done; part 2 done for one Dutch host (Greenhost).** Other providers can be added when test accounts are available; they do not block building.

## Part 1 — capabilities before sign-in (2026-12-22)

Command: `python3 -I spike.py probe` (TLS on port 993, greeting plus `CAPABILITY` before `LOGIN`).

| Provider | Host | Sign-in offered before login | Sync extensions advertised before login |
|----------|------|------------------------------|------------------------------------------|
| Gmail | imap.gmail.com | PLAIN, XOAUTH2, OAUTHBEARER | X-GM-EXT-1 |
| Outlook.com / Microsoft 365 | outlook.office365.com | **XOAUTH2 only, `LOGINDISABLED`** | MOVE, UIDPLUS |
| Fastmail | imap.fastmail.com | PLAIN, XOAUTH2, OAUTHBEARER | IMAP4rev2, CONDSTORE, QRESYNC, MOVE, UIDPLUS, SPECIAL-USE, SORT |
| iCloud | imap.mail.me.com | PLAIN, XOAUTH2 | none listed before login |
| TransIP | imap.transip.email | PLAIN | UIDPLUS |
| Soverin | imap.soverin.net | PLAIN, XOAUTH2, OAUTHBEARER | ENABLE (Dovecot) |
| Mijndomein | imap.mijndomein.nl | PLAIN | ENABLE (Dovecot) |
| Strato | imap.strato.com | PLAIN | MOVE, UIDPLUS, SPECIAL-USE, SORT |

### What part 1 already settles

- **Microsoft cannot connect without OAuth.** The server refuses password login (`LOGINDISABLED`, only `AUTH=XOAUTH2`). This confirms the 2026-12-22 note in Epic #401: Microsoft 365 and Outlook.com wait for phase 2.
- **Every other provider in the list accepts a password** (`AUTH=PLAIN`). Gmail and iCloud accept only an app password in practice; part 2 checks that.
- **No provider advertises IMAP THREAD before login**, so the server-side thread key from References and In-Reply-To stays the plan.
- Dovecot hosts (Soverin, Mijndomein) list only a short set before login. Dovecot normally adds CONDSTORE, QRESYNC, MOVE and SPECIAL-USE after login. Part 2 must confirm this before chunk E counts on them.

## Part 2 — signed in (Greenhost done; other providers later)

Per provider: `read` (capabilities after login, SPECIAL-USE folders, INBOX UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ, `CHANGEDSINCE`, time and round trips to fetch the newest 1,000 headers, share of messages with Message-ID, In-Reply-To, References), `write` (creates two `WGW-Spike-*` folders, appends one message, moves it, reports UIDPLUS `COPYUID`, deletes both folders), `send` (SMTP to the account itself with HTML and plain text, then counts copies in Sent and INBOX after 15 seconds). `read` runs again a day later to compare UIDVALIDITY.

| Provider | read | write | send | read a day later |
|----------|------|-------|------|------------------|
| Greenhost (Dutch host, Cyrus) | 2026-12-22 | 2026-12-22 | 2026-12-22 | not needed (see below) |
| Gmail (app password) | open | open | open | open |
| Fastmail (app password) | open | open | open | open |
| iCloud (app password) | optional | | | |

### Greenhost — `read`, 2026-12-22

Command: `python3 -I spike.py read greenhost`, plus one `LIST "" "*" RETURN (SPECIAL-USE)`. Mailbox with 9,116 messages in INBOX and 9 folders.

- **Server:** Cyrus IMAP (advertises `XCONVERSATIONS`, `X-REPLICATION`). Password login over TLS works; login took 255 ms.
- **Before login it shows almost nothing** (`UIDPLUS IDLE LITERAL+ NAMESPACE`). **After login it has everything chunk E wants:** CONDSTORE, QRESYNC, MOVE, UIDPLUS, SPECIAL-USE, OBJECTID, ESEARCH, SORT, `THREAD=REFERENCES`, `PREVIEW=FUZZY`, COMPRESS=DEFLATE. So capabilities must always be read after login, never from the greeting.
- **`SPECIAL-USE` is advertised, but no folder carries a role flag**, also not with `RETURN (SPECIAL-USE)`. Sent, Drafts, Trash, Junk and Archive exist only by name (`INBOX.Sent`, `INBOX.Trash`, …). The adapter needs a name fallback for roles, and the account settings need a way to correct a role.
- **Folders live under `INBOX.` with `.` as separator** (Cyrus personal namespace). Display names must strip the namespace prefix; nested folders work (`INBOX.Test.Inner`).
- **`LOGINDISABLED` appears after login.** Cyrus lists it once the session is authenticated. The adapter must not read it as "this server refuses passwords" after login.
- **UIDVALIDITY of INBOX is 1434620090** (a timestamp from June 2015): stable for years on this host.
- **CONDSTORE works:** `EXAMINE INBOX (CONDSTORE)` returns HIGHESTMODSEQ 397400, and `UID FETCH … (FLAGS) (CHANGEDSINCE n)` answers OK with only the changed row. Flag sync on this host does not need the recent-window fallback.
- **First fill:** the newest 1,000 messages (flags, date, size, seven header fields, MODSEQ) in 4 round trips of 250, 2.3 s in total.
- **Threading headers:** all 1,000 have Message-ID, 30 have In-Reply-To, 44 have References. Most of this INBOX is one-off mail, so most threads have one message. The subject-plus-participants fallback matters little here; Gmail and Fastmail runs will show more replies.

### Greenhost — `write`, 2026-12-22

Command: `python3 -I spike.py write greenhost`. Created two folders, appended one message, moved it, deleted both folders.

- **New folders must go under `INBOX.`.** A top-level `CREATE` is refused; `INBOX.WGW-Spike-…` works. The adapter creates folders under the personal namespace prefix from `NAMESPACE`.
- **APPENDUID and COPYUID work.** `APPEND` answered `[APPENDUID 1797972426 1]`, and `UID MOVE` answered `[COPYUID 1797972427 1 1]`. After our own append or move, the adapter knows the new UID without a search, so the Email id can follow the message.
- **A new folder gets a fresh UIDVALIDITY** (the creation time). A folder deleted and created again under the same name therefore never reuses old ids; `cannotCalculateChanges` covers it.
- MODSEQ counts per user across folders (397,400 in INBOX, 397,406 in the new folder after a few writes).

### Greenhost — `send`, 2026-12-22

Command: `python3 -I spike.py send greenhost`, one message from the account to itself with an HTML and a plain-text part. The script's own check failed on its `EXAMINE` step; the counts below come from a read-only check two minutes later.

- **SMTP submission works** with the same login (STARTTLS on 587).
- **Greenhost does not put a copy in Sent.** After two minutes `INBOX.Sent` had 0 copies, INBOX had 1. The adapter must `APPEND` the sent message to Sent for this provider (with `\Seen`).
- **IMAP `SEARCH SUBJECT` did not find the new message**, while `SEARCH HEADER Message-ID` did. Cyrus answers text search from a search index that is updated after delivery (`SEARCH=FUZZY`). `Email/query` text filters through IMAP search may therefore miss the newest mail for a while; header lookups by Message-ID are reliable.

### Is a second read a day later needed?

Not for Greenhost: the INBOX UIDVALIDITY dates from 2015, so it is stable. The day-later read stays useful for providers we have not seen yet, and it does not block chunks B, D and U.

### What this changes in the plan

- Chunk B: folder roles by name when `SPECIAL-USE` gives no flags; folder creation under the `NAMESPACE` prefix; capabilities read only after login.
- Chunk C: account settings let the user correct a folder role (Sent, Drafts, Trash, Junk, Archive).
- Chunk E: Email id follows a move through `COPYUID`; `Email/query` text search is documented as possibly behind for new mail.
- Chunk F: Sent copy by `APPEND` unless the provider makes one itself; the spike shows both behaviors exist (Gmail is known to copy, Greenhost does not), so the adapter detects it per account once (send, then look for the Message-ID in Sent) and stores the result.
