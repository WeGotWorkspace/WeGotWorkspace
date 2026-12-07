#!/usr/bin/env bash
# Test helper for PR #1729 (push per installed app). Puts four due alerts in
# member's inbox on the test install and runs the push sweep:
#   Docs test     (docs)     → /docs?file=report.md
#   Folder test   (docs)     → /drive   (goes to the Drive app, not Docs)
#   Chat test     (chat)     → /meet/channels/general
#   Calendar test (calendar) → /calendar
#
#   .claude/push-scope-seed.sh            # seed + sweep now
#   .claude/push-scope-seed.sh --list     # only show member's subscriptions
#   .claude/push-scope-seed.sh --no-sweep # seed only (cron/sweep later)
#   .claude/push-scope-seed.sh --capture  # add fake /docs and /drive app
#       subscriptions (as an iPhone would), sweep with a sender that only
#       prints who gets what, then remove the fake rows. Nothing is sent.
set -euo pipefail
WT="${WGW_TEST_WT:-/Users/woutervroege/Sites/sabre-installer-test}"
DB="$WT/apps/wegotworkspace/wgw-content/db.sqlite"
now=$(date -u '+%Y-%m-%d %H:%M:%S'); due=$(date -u -v-1M '+%Y-%m-%d %H:%M:%S')
seed() {
  local id did
  id=$(uuidgen | tr -d - | cut -c1-26 | tr a-z A-Z); did=$(uuidgen | tr -d - | cut -c1-26 | tr a-z A-Z)
  sqlite3 "$DB" "insert into notifications (id, principal, event_id, domain, action, title, body, navigate, tag, dedupe_key, created_at) values ('$id','member','$id','$1','$2','$4','Scope test $(date +%H:%M)','$3',NULL,'scopetest:$id','$now'); insert into notification_deliveries (id, notification_id, principal, channel, due_at, created_at) values ('$did','$id','member','local','$due','$now');"
}
if [[ "${1:-}" == "--list" ]]; then
  sqlite3 -header -column "$DB" "select substr(endpoint, 1, 45) as endpoint, coalesce(scopes, '(unknown)') as scopes, updated_at from push_subscriptions where principal = 'member';"
  exit 0
fi
seed docs thread_activity "/docs?file=report.md" "Docs test"
seed docs shared "/drive" "Folder test"
seed chat mentioned "/meet/channels/general" "Chat test"
seed calendar invite "/calendar" "Calendar test"
echo "Seeded 4 alerts for member."
sqlite3 -header -column "$DB" "select substr(endpoint, 1, 45) as endpoint, coalesce(scopes, '(unknown)') as scopes, updated_at from push_subscriptions where principal = 'member';"
if [[ "${1:-}" == "--capture" ]]; then
  API="${WGW_TEST_API:-http://127.0.0.1:9090/api/v1}"
  TOK=$(curl -s -X POST "$API/auth/token" -H 'Content-Type: application/json' \
    -d '{"username":"member","password":"storybook-dev"}' | jq -r '.access_token // .token // empty')
  [[ -n "$TOK" ]] || { echo "member sign-in failed" >&2; exit 1; }
  sub() { curl -s -X "$1" "$API/notifications/push/subscriptions" -H "Authorization: Bearer $TOK" \
    -H 'Content-Type: application/json' -d "$2"; }
  for app in docs drive; do
    sub POST "{\"endpoint\":\"https://fcm.googleapis.com/fcm/send/scope-test-$app\",\"keys\":{\"p256dh\":\"x\",\"auth\":\"y\"},\"scope\":\"/$app\"}" | jq -c '{scopes}'
  done
  (cd "$WT" && WGW_TEST_WT="$WT" tools/with-root-env.sh -- php /Users/woutervroege/Sites/sabre-installer/.claude/push-scope-capture.php)
  for app in docs drive; do
    sub DELETE "{\"endpoint\":\"https://fcm.googleapis.com/fcm/send/scope-test-$app\"}" >/dev/null
  done
  echo "Fake rows removed. The capture sweep marked these alerts sent; nothing reached a device."
elif [[ "${1:-}" != "--no-sweep" ]]; then
  (cd "$WT" && tools/with-root-env.sh -- php packages/api/artisan wgw:notify:vapid-sweep)
fi
