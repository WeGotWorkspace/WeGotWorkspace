#!/usr/bin/env bash
# Share a Doc with `member` as `admin` via the API, so `member` gets a fresh
# "docs.shared" notification (push after the 20 s grace). Workaround while the
# share dialog cannot select a person (dropdown is inert inside the dialog).
#
#   .claude/share-with-member.sh                          # /users/admin/Isolate1673.md
#   .claude/share-with-member.sh /users/admin/Other.md
#   .claude/share-with-member.sh --sweep                  # also wait 21 s and send pushes
set -euo pipefail

API="http://127.0.0.1:9090/api/v1"
WT="/Users/woutervroege/Sites/sabre-installer-test"
SWEEP=""
DOC="/users/admin/Isolate1673.md"
for arg in "$@"; do
  if [[ "$arg" == "--sweep" ]]; then SWEEP=1; else DOC="$arg"; fi
done

TOK=$(curl -s -X POST "$API/auth/token" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"storybook-dev"}' | jq -r '.access_token // .token // empty')
[[ -n "$TOK" ]] || { echo "Login failed (is test-api running on :9090?)" >&2; exit 1; }
auth=(-H "Authorization: Bearer $TOK" -H 'Content-Type: application/json')

share=$(curl -s "${auth[@]}" "$API/files/shares?path=$DOC" | jq -c '[.data[] | select(.kind=="member")][0] // empty')
if [[ -z "$share" ]]; then
  curl -s -X POST "${auth[@]}" "$API/files/shares" \
    -d "{\"path\":\"$DOC\",\"kind\":\"member\",\"defaultAccess\":\"view\",\"shareWith\":{\"users/member\":{\"access\":\"edit\"}}}" >/dev/null
else
  id=$(jq -r .id <<<"$share")
  # Only new sharees are notified: remove member, then add them again.
  if jq -e '.shareWith["users/member"]' <<<"$share" >/dev/null; then
    upd=$(jq -r .updatedAt <<<"$share")
    share=$(curl -s -X PATCH "${auth[@]}" "$API/files/shares/$id" \
      -d "{\"updatedAt\":\"$upd\",\"shareWith\":{\"users/member\":null}}" | jq -c .data)
  fi
  upd=$(jq -r .updatedAt <<<"$share")
  curl -s -X PATCH "${auth[@]}" "$API/files/shares/$id" \
    -d "{\"updatedAt\":\"$upd\",\"shareWith\":{\"users/member\":{\"access\":\"edit\"}}}" >/dev/null
fi
echo "Shared $DOC with member; push is due in 20 s."

if [[ -n "$SWEEP" ]]; then
  sleep 21
  (cd "$WT" && tools/with-root-env.sh -- php packages/api/artisan wgw:notify:vapid-sweep)
fi
