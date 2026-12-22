# Chunk A — provider spike results

Epic #401, chunk `mail-spike-providers`. Script: an untracked `spike.py` (Python `imaplib` and `smtplib`, standard library only). It never prints or stores a password. Raw rows are kept outside the repository because the greetings contain the caller's IP address.

Status: **part 1 of 2.** Part 1 needs no account. Part 2 (signed-in reads, a move and a send per provider) waits for test accounts.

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

| Provider | Done | Notes |
|----------|------|-------|
| Gmail (app password) | no | |
| Fastmail (app password) | no | |
| A Dutch shared host | no | |
| iCloud (app password) | optional | |
