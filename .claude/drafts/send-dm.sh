#!/usr/bin/env bash
# Send admin a DM as member on a test env, like a colleague would.
# Each run creates one new notification in admin's bell.
#
#   .claude/drafts/send-dm.sh            # message "test 12:34:56"
#   .claude/drafts/send-dm.sh "hallo"    # own text
#   WGW_API=http://127.0.0.1:9181 .claude/drafts/send-dm.sh   # other API (default :9181, #1789)
set -euo pipefail
API="${WGW_API:-http://127.0.0.1:9181}/api/v1"
text="${1:-test $(date +%H:%M:%S)}"

token=$(curl -sf -X POST "$API/auth/token" -H 'Content-Type: application/json' \
  -d '{"username":"member","password":"storybook-dev"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
channel=$(curl -sf -X POST "$API/chat/dms" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -d '{"principal":"admin"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
id=$(python3 -c 'import random,time
A="0123456789ABCDEFGHJKMNPQRSTVWXYZ"; t=int(time.time()*1000); h=""
for _ in range(10): h=A[t%32]+h; t//=32
print(h+"".join(random.choice(A) for _ in range(16)))')
body=$(python3 -c 'import json,sys; print(json.dumps({"id": sys.argv[1], "body": sys.argv[2]}))' "$id" "$text")
curl -sf -o /dev/null -X POST "$API/chat/channels/$channel/messages" \
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d "$body"
echo "$(date +%H:%M:%S) DM sent to admin: \"$text\""
