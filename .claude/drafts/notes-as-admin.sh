#!/usr/bin/env bash
# Acts as admin on the #1846 test env (API :9182), like a colleague in another browser.
#
#   .claude/drafts/notes-as-admin.sh setup            # shared notebook "Gedeeld met member" + one note
#   .claude/drafts/notes-as-admin.sh new "Titel"      # new note in that notebook
#   .claude/drafts/notes-as-admin.sh tag "Titel" boodschappen   # add a tag (letters a-z and -)
#   .claude/drafts/notes-as-admin.sh archive "Titel"  # archive the note
#   .claude/drafts/notes-as-admin.sh delete "Titel"   # delete the note
#   .claude/drafts/notes-as-admin.sh show "Titel"     # print the text the server has (any notebook of member's shared with admin, or admin's own)
set -euo pipefail
API="${WGW_API:-http://127.0.0.1:9182}/api/v1"
BOOK_NAME="Gedeeld met member"
cmd="${1:-}"; shift || true

token=$(curl -sf -X POST "$API/auth/token" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"storybook-dev"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
call() { curl -sf -X "$1" "$API$2" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "${@:3}"; }

book_id() {
  call GET /notes/notebooks | python3 -c "import json,sys
d=json.load(sys.stdin); d=d.get('list', d) if isinstance(d, dict) else d
print(next((n['id'] for n in d if n.get('name')=='$BOOK_NAME'), ''))"
}
note_id() {
  call GET "/notes/items?notebookId=$(book_id)" | python3 -c "import json,sys
d=json.load(sys.stdin); d=d.get('list', d.get('items', d)) if isinstance(d, dict) else d
print(next((n['id'] for n in d if n.get('title')==sys.argv[1]), ''))" "$1"
}
etag() { curl -sfI "$API/notes/items/$1" -H "Authorization: Bearer $token" | awk -F': ' 'tolower($1)=="etag"{print $2}' | tr -d '\r'; }
patch() { call PATCH "/notes/items/$1" -H "If-Match: $(etag "$1")" -d "$2" >/dev/null; }

case "$cmd" in
  setup)
    id=$(book_id)
    if [[ -z "$id" ]]; then
      id=$(call POST /notes/notebooks -d "{\"name\":\"$BOOK_NAME\"}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
      call PATCH "/notes/notebooks/$id" -d '{"shareWith":{"member":{"mayRead":true,"mayWrite":true,"mayShare":false,"mayDelete":false}}}' >/dev/null
      call POST /notes/items -d "{\"notebookId\":\"$id\",\"title\":\"Welkom\",\"body\":\"Deze tekst moet blijven staan.\"}" >/dev/null
    fi
    echo "Notebook \"$BOOK_NAME\" is shared with member." ;;
  new)
    call POST /notes/items -d "$(python3 -c 'import json,sys; print(json.dumps({"notebookId":sys.argv[1],"title":sys.argv[2],"body":"Van admin."}))' "$(book_id)" "$1")" >/dev/null
    echo "$(date +%H:%M:%S) admin created \"$1\"" ;;
  tag)
    id=$(note_id "$1"); patch "$id" "{\"categoriesAdd\":[\"$2\"]}"
    echo "$(date +%H:%M:%S) admin tagged \"$1\" with $2" ;;
  archive)
    id=$(note_id "$1"); patch "$id" '{"status":"CANCELLED"}'
    echo "$(date +%H:%M:%S) admin archived \"$1\"" ;;
  delete)
    id=$(note_id "$1"); call DELETE "/notes/items/$id" -H "If-Match: $(etag "$id")" >/dev/null
    echo "$(date +%H:%M:%S) admin deleted \"$1\"" ;;
  show)
    id=$(note_id "$1")
    [[ -z "$id" ]] && { echo "no note \"$1\" in \"$BOOK_NAME\""; exit 1; }
    call GET "/notes/items/$id" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("body",""))'
    echo "--- $(date +%H:%M:%S) server copy of \"$1\"" ;;
  *) sed -n 2,10p "$0"; exit 1 ;;
esac
