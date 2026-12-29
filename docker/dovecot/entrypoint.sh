#!/bin/sh
# Reseed every start, so `docker compose restart dovecot` resets the mailboxes.
set -eu
/usr/local/bin/wgw-imap-seed
# Submission on 465 (implicit TLS) delivers to local test users; see smtp-relay.py.
python3 /usr/local/bin/wgw-smtp-relay &
exec dovecot -F
