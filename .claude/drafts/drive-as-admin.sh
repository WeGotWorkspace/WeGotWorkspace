#!/usr/bin/env bash
# Acts as admin on a test env over WebDAV, like a colleague or a desktop client (Drive, #1663).
#
#   .claude/drafts/drive-as-admin.sh setup                 # folder "Gedeeld met member", shared with member (edit), with Welkom.md
#   .claude/drafts/drive-as-admin.sh new "Naam.md"         # new file in that folder
#   .claude/drafts/drive-as-admin.sh mkdir "Map"           # new subfolder
#   .claude/drafts/drive-as-admin.sh rename "Oud.md" "Nieuw.md"
#   .claude/drafts/drive-as-admin.sh delete "Naam.md"
#   WGW_API=http://127.0.0.1:9183 .claude/drafts/drive-as-admin.sh ...   # other API (default :9182)
#   WGW_USER=member WGW_FOLDER="Eigen map" ...             # act as another user, in their own folder
set -euo pipefail
BASE="${WGW_API:-http://127.0.0.1:9182}"
USER_NAME="${WGW_USER:-admin}"
FOLDER="${WGW_FOLDER:-Gedeeld met member}"
cmd="${1:-}"; shift || true

enc() { python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1]))' "$1"; }
dav_url() { echo "$BASE/files/users/$USER_NAME/$(enc "$FOLDER")${1:+/$(enc "$1")}"; }
dav() { curl -sf -u "$USER_NAME:storybook-dev" -X "$1" "${@:2}" >/dev/null; }

case "$cmd" in
  setup)
    curl -s -o /dev/null -u "$USER_NAME:storybook-dev" -X MKCOL "$(dav_url)/" || true
    dav PUT "$(dav_url Welkom.md)" --data-binary $'# Welkom\n'
    if [[ "$USER_NAME" == "admin" ]]; then
      token=$(curl -sf -X POST "$BASE/api/v1/auth/token" -H 'Content-Type: application/json' \
        -d '{"username":"admin","password":"storybook-dev"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
      body=$(python3 -c 'import json,sys; print(json.dumps({"path": "/users/admin/" + sys.argv[1], "kind": "member", "defaultAccess": "view", "shareWith": {"member": {"access": "edit"}}}))' "$FOLDER")
      curl -s -o /dev/null -X POST "$BASE/api/v1/files/shares" -H "Authorization: Bearer $token" \
        -H 'Content-Type: application/json' -d "$body" || true
    fi
    echo "Folder \"$FOLDER\" of $USER_NAME is ready." ;;
  new) dav PUT "$(dav_url "$1")" --data-binary "Nieuw bestand $1"$'\n'; echo "Created $1" ;;
  mkdir) dav MKCOL "$(dav_url "$1")/"; echo "Created folder $1" ;;
  rename) dav MOVE "$(dav_url "$1")" -H "Destination: $(dav_url "$2")"; echo "Renamed $1 to $2" ;;
  delete) dav DELETE "$(dav_url "$1")"; echo "Deleted $1" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
