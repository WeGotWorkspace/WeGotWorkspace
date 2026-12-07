#!/usr/bin/env bash
# Acts as admin on a test env, like a colleague in another browser (Tasks, #1665).
#
#   .claude/drafts/tasks-as-admin.sh setup               # shared list "Samen met member" + one task
#   .claude/drafts/tasks-as-admin.sh new "Titel"         # new task in that list
#   .claude/drafts/tasks-as-admin.sh rename "Titel" "Nieuwe titel"
#   .claude/drafts/tasks-as-admin.sh done "Titel"        # complete the task
#   .claude/drafts/tasks-as-admin.sh delete "Titel"      # delete the task
#   WGW_API=http://127.0.0.1:9183 .claude/drafts/tasks-as-admin.sh ...   # other API (default :9182)
set -euo pipefail
API="${WGW_API:-http://127.0.0.1:9182}/api/v1"
LIST_NAME="Samen met member"
cmd="${1:-}"; shift || true

token=$(curl -sf -X POST "$API/auth/token" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"storybook-dev"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
call() { curl -sf -X "$1" "$API$2" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "${@:3}"; }
list_id() {
  call GET /tasks/tasklists | python3 -c "import json,sys
d=json.load(sys.stdin); d=d.get('list', d) if isinstance(d, dict) else d
print(next((n['id'] for n in d if n.get('name')=='$LIST_NAME'), ''))"
}
task_id() {
  call GET "/tasks/items?taskListId=$(list_id)" | python3 -c "import json,sys
d=json.load(sys.stdin); d=d.get('list', d.get('items', d)) if isinstance(d, dict) else d
print(next((n['id'] for n in d if n.get('title')==sys.argv[1]), ''))" "$1"
}
etag() { call GET "/tasks/items/$1" | python3 -c 'import json,sys; print(json.load(sys.stdin)["etag"])'; }
json() { python3 -c 'import json,sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' "$@"; }

case "$cmd" in
  setup)
    id=$(list_id)
    if [[ -z "$id" ]]; then
      id=$(call POST /tasks/tasklists -d "$(json name "$LIST_NAME")" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
      call PATCH "/tasks/tasklists/$id" -d '{"shareWith":{"member":{"mayRead":true,"mayWrite":true,"mayShare":false,"mayDelete":false}}}' >/dev/null
      call POST /tasks/items -d "{\"taskListIds\":{\"$id\":true},\"title\":\"Welkom\"}" >/dev/null
    fi
    echo "Task list \"$LIST_NAME\" is shared with member." ;;
  new)
    call POST /tasks/items -d "$(python3 -c 'import json,sys; print(json.dumps({"taskListIds":{sys.argv[1]:True},"title":sys.argv[2]}))' "$(list_id)" "$1")" >/dev/null
    echo "$(date +%H:%M:%S) admin created \"$1\"" ;;
  rename)
    id=$(task_id "$1"); call PATCH "/tasks/items/$id" -H "If-Match: $(etag "$id")" -d "$(json title "$2")" >/dev/null
    echo "$(date +%H:%M:%S) admin renamed \"$1\" to \"$2\"" ;;
  done)
    id=$(task_id "$1"); call PATCH "/tasks/items/$id" -H "If-Match: $(etag "$id")" -d "{\"completed\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"workflowStatus\":\"completed\",\"progress\":100}" >/dev/null
    echo "$(date +%H:%M:%S) admin completed \"$1\"" ;;
  delete)
    id=$(task_id "$1"); call DELETE "/tasks/items/$id" -H "If-Match: $(etag "$id")" >/dev/null
    echo "$(date +%H:%M:%S) admin deleted \"$1\"" ;;
  *) sed -n 2,10p "$0"; exit 1 ;;
esac
