#!/bin/sh
# Writes the test mailboxes as Maildir++ with a fixed dovecot-uidlist per
# folder, so UIDVALIDITY, UIDs and INTERNALDATE are the same on every run.
# Any existing mail under /srv/mail is removed first. Runs before Dovecot
# starts (entrypoint.sh); Dovecot rebuilds its indexes from these files.
#
# The layout is documented in packages/api/docs/mail/imap-test-server.md and
# mirrored as constants in packages/api/tests/Support/ImapTestSeed.php: keep
# the three in step.
set -eu

MAIL_ROOT=/srv/mail
BASE_EPOCH=$(date -u -d '2026-12-01 09:00:00' +%s)

# UIDVALIDITY per folder (the same for both users).
UIDVALIDITY_INBOX=1765000001
UIDVALIDITY_SENT=1765000002
UIDVALIDITY_DRAFTS=1765000003
UIDVALIDITY_TRASH=1765000004
UIDVALIDITY_JUNK=1765000005
UIDVALIDITY_ARCHIVE=1765000006
UIDVALIDITY_PROJECTS=1765000007
UIDVALIDITY_PROJECTS_CLIENTS=1765000008

rm -rf "${MAIL_ROOT:?}"/*
mkdir -p "$MAIL_ROOT"

# --- Maildir writer ---------------------------------------------------------

CUR_DIR=''
CUR_UIDVALIDITY=''
CUR_GUID=''
CUR_LIST=''
CUR_NEXT=1

# begin_mailbox <user> <name> <uidvalidity>
begin_mailbox() {
    if [ "$2" = INBOX ]; then
        CUR_DIR="$MAIL_ROOT/$1/Maildir"
    else
        # Maildir++: "Projects/Clients" is stored as ".Projects.Clients".
        CUR_DIR="$MAIL_ROOT/$1/Maildir/.$(printf '%s' "$2" | tr / .)"
    fi
    mkdir -p "$CUR_DIR/cur" "$CUR_DIR/new" "$CUR_DIR/tmp"
    if [ "$2" != INBOX ]; then
        : > "$CUR_DIR/maildirfolder"
    fi
    CUR_UIDVALIDITY=$3
    CUR_GUID=$(printf '%s/%s' "$1" "$2" | md5sum | cut -c1-32)
    CUR_LIST=''
    CUR_NEXT=1
}

# add_message <uid> <hours after BASE_EPOCH> <maildir flags, sorted: D F R S T>
# The message itself comes on stdin, with LF line ends.
add_message() {
    if [ "$1" -ne "$CUR_NEXT" ]; then
        echo "seed: UID $1 out of order (expected $CUR_NEXT) in $CUR_DIR" >&2
        exit 1
    fi
    epoch=$((BASE_EPOCH + $2 * 3600))
    base="$epoch.M${1}P1.wgw-seed"
    file="$CUR_DIR/cur/$base:2,$3"
    # Stored with CRLF line ends, as a real provider stores RFC 5322 mail.
    sed 's/$/\r/' > "$file"
    touch -d "@$epoch" "$file"
    CUR_LIST="$CUR_LIST$1 :$base
"
    CUR_NEXT=$(($1 + 1))
}

end_mailbox() {
    {
        printf '3 V%s N%s G%s\n' "$CUR_UIDVALIDITY" "$CUR_NEXT" "$CUR_GUID"
        printf '%s' "$CUR_LIST"
    } > "$CUR_DIR/dovecot-uidlist"
}

# rfc_date <hours after BASE_EPOCH>
rfc_date() {
    date -u -d "@$((BASE_EPOCH + $1 * 3600))" -R
}

# --- Seed for one user --------------------------------------------------------

# seed_user <owner local part> <owner display name> <peer local part> <peer display name>
seed_user() {
    owner="$1@example.test"
    owner_name=$2
    peer="$3@example.test"
    peer_name=$4
    mid="$1@example.test"
    thread1="<wgw-seed-thread-1.$mid>"
    thread2="<wgw-seed-thread-2.$mid>"
    thread3="<wgw-seed-thread-3.$mid>"

    begin_mailbox "$owner" INBOX "$UIDVALIDITY_INBOX"

    # UID 1: thread message 1 (read).
    add_message 1 0 S <<MSG
From: $peer_name <$peer>
To: $owner_name <$owner>
Subject: Quarterly plan
Date: $(rfc_date 0)
Message-ID: $thread1
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Here is the first draft of the quarterly plan.
MSG

    # UID 2: thread message 3, the reply to the owner's answer in Sent (unread).
    add_message 2 2 '' <<MSG
From: $peer_name <$peer>
To: $owner_name <$owner>
Subject: Re: Quarterly plan
Date: $(rfc_date 2)
Message-ID: $thread3
In-Reply-To: $thread2
References: $thread1 $thread2
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Thanks, the budget line is fixed now.
MSG

    # UID 3: flagged and unread.
    add_message 3 3 F <<MSG
From: $peer_name <$peer>
To: $owner_name <$owner>
Subject: Flagged reminder
Date: $(rfc_date 3)
Message-ID: <wgw-seed-flagged.$mid>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Please review before Friday.
MSG

    # UID 4: HTML only (read).
    add_message 4 4 S <<MSG
From: Newsletter <news@example.test>
To: $owner_name <$owner>
Subject: HTML only
Date: $(rfc_date 4)
Message-ID: <wgw-seed-html.$mid>
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8

<!DOCTYPE html><html><body><h1>Monthly update</h1><p>This message has <b>no</b> plain text part.</p></body></html>
MSG

    # UID 5: multipart/alternative (unread).
    add_message 5 5 '' <<MSG
From: $peer_name <$peer>
To: $owner_name <$owner>
Subject: Plain and HTML
Date: $(rfc_date 5)
Message-ID: <wgw-seed-alternative.$mid>
MIME-Version: 1.0
Content-Type: multipart/alternative; boundary="wgw-seed-alt"

--wgw-seed-alt
Content-Type: text/plain; charset=utf-8

Plain text version.
--wgw-seed-alt
Content-Type: text/html; charset=utf-8

<p>HTML <i>version</i>.</p>
--wgw-seed-alt--
MSG

    # UID 6: over 1 MB, with a base64 attachment (read). Written to a file
    # first: add_message in a pipeline would run in a subshell and lose its
    # UID bookkeeping.
    large=$(mktemp)
    {
        cat <<MSG
From: $peer_name <$peer>
To: $owner_name <$owner>
Subject: Large attachment
Date: $(rfc_date 6)
Message-ID: <wgw-seed-large.$mid>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="wgw-seed-mixed"

--wgw-seed-mixed
Content-Type: text/plain; charset=utf-8

The attachment is about 1.2 MB.
--wgw-seed-mixed
Content-Type: application/octet-stream; name="large.bin"
Content-Disposition: attachment; filename="large.bin"
Content-Transfer-Encoding: base64

MSG
        yes 'WeGotWorkspace IMAP test server large attachment 0123456789' | head -c 900000 | base64 -w 76
        printf -- '--wgw-seed-mixed--\n'
    } > "$large"
    add_message 6 6 S < "$large"
    rm -f "$large"

    end_mailbox

    begin_mailbox "$owner" Sent "$UIDVALIDITY_SENT"
    # UID 1: thread message 2, the owner's answer.
    add_message 1 1 S <<MSG
From: $owner_name <$owner>
To: $peer_name <$peer>
Subject: Re: Quarterly plan
Date: $(rfc_date 1)
Message-ID: $thread2
In-Reply-To: $thread1
References: $thread1
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Looks good. Can you fix the budget line?
MSG
    end_mailbox

    begin_mailbox "$owner" Drafts "$UIDVALIDITY_DRAFTS"
    add_message 1 7 DS <<MSG
From: $owner_name <$owner>
To: $peer_name <$peer>
Subject: Agenda for Monday
Date: $(rfc_date 7)
Message-ID: <wgw-seed-draft.$mid>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

1. Plan
2. Budget
MSG
    end_mailbox

    begin_mailbox "$owner" Trash "$UIDVALIDITY_TRASH"
    add_message 1 8 S <<MSG
From: Newsletter <news@example.test>
To: $owner_name <$owner>
Subject: Old newsletter
Date: $(rfc_date 8)
Message-ID: <wgw-seed-trash.$mid>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Last month's news.
MSG
    end_mailbox

    begin_mailbox "$owner" Junk "$UIDVALIDITY_JUNK"
    add_message 1 9 '' <<MSG
From: Prize Office <prize@example.test>
To: $owner_name <$owner>
Subject: You have won
Date: $(rfc_date 9)
Message-ID: <wgw-seed-junk.$mid>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Claim your prize.
MSG
    end_mailbox

    begin_mailbox "$owner" Archive "$UIDVALIDITY_ARCHIVE"
    # A message filed away from INBOX.
    add_message 1 10 S <<MSG
From: Billing <billing@example.test>
To: $owner_name <$owner>
Subject: Invoice November
Date: $(rfc_date 10)
Message-ID: <wgw-seed-archived.$mid>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Your invoice for November.
MSG
    end_mailbox

    begin_mailbox "$owner" Projects "$UIDVALIDITY_PROJECTS"
    end_mailbox

    begin_mailbox "$owner" Projects/Clients "$UIDVALIDITY_PROJECTS_CLIENTS"
    add_message 1 11 S <<MSG
From: $peer_name <$peer>
To: $owner_name <$owner>
Subject: Client kickoff
Date: $(rfc_date 11)
Message-ID: <wgw-seed-nested.$mid>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Kickoff notes for the client project.
MSG
    end_mailbox
}

seed_user alice 'Alice Example' bob 'Bob Example'
seed_user bob 'Bob Example' alice 'Alice Example'

chown -R vmail:vmail "$MAIL_ROOT"
echo "seed: mailboxes written for alice@example.test and bob@example.test"
