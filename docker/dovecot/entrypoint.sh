#!/bin/sh
# Reseed every start, so `docker compose restart dovecot` resets the mailboxes.
set -eu
/usr/local/bin/wgw-imap-seed
exec dovecot -F
