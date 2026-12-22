# Chunk A — provider spike results

Epic #401, chunk `mail-spike-providers`. Script: an untracked `spike.py` (Python `imaplib` and `smtplib`, standard library only). It never prints or stores a password. Raw rows are kept outside the repository because the greetings contain the caller's IP address.

Status: **part 1 done, part 2 started.** Part 1 needs no account. Part 2 (signed-in reads, a move and a send per provider) has a read of one Dutch host; the rest waits for test accounts.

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

## Part 2 — signed in (open)

Per provider: `read` (capabilities after login, SPECIAL-USE folders, INBOX UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ, `CHANGEDSINCE`, time and round trips to fetch the newest 1,000 headers, share of messages with Message-ID, In-Reply-To, References), `write` (creates two `WGW-Spike-*` folders, appends one message, moves it, reports UIDPLUS `COPYUID`, deletes both folders), `send` (SMTP to the account itself with HTML and plain text, then counts copies in Sent and INBOX after 15 seconds). `read` runs again a day later to compare UIDVALIDITY.

| Provider | read | write | send | read a day later |
|----------|------|-------|------|------------------|
| Greenhost (Dutch host, Cyrus) | 2026-12-22 | open | open | open |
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
