#!/usr/bin/env bash
# Usage: sharecopy.sh <user> <calendar-path>
B=${B:-http://127.0.0.1:9190}; P=storybook-dev; NS='xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"'
r() { local out; out=$(curl -s -w '\n%{http_code}' -u "$1:$P" -X "$2" -H "Depth: $3" -H 'Content-Type: application/xml' --data "$4" "$B$5")
  printf '| %-8s | %-22s | %s | freebusy=%s objects=%s |\n' "$1" "$6" "$(tail -n1 <<<"$out")" "$(grep -c '^FREEBUSY' <<<"$out")" "$(grep -o '\.ics<' <<<"$out" | wc -l | tr -d ' ')"; }
r "$1" REPORT 1 "<c:free-busy-query $NS><c:time-range start=\"20000101T000000Z\" end=\"20400101T000000Z\"/></c:free-busy-query>" "$2" "free-busy-query"
r "$1" REPORT 1 "<c:calendar-query $NS><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name=\"VCALENDAR\"/></c:filter></c:calendar-query>" "$2" "calendar-query"
r "$1" REPORT 0 "<d:sync-collection $NS><d:sync-token/><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>" "$2" "sync-collection"
r "$1" PROPFIND 1 "<d:propfind $NS><d:prop><d:getetag/></d:prop></d:propfind>" "$2" "propfind depth 1"
