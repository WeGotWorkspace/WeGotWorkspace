#!/usr/bin/env bash
# Usage: probe.sh <caller> <owner>   (password storybook-dev)
B=${B:-http://127.0.0.1:9190}; U=$1; O=$2; P=${PW:-storybook-dev}
CAL=$B/calendars/$O/default/; INBOX=$B/calendars/$O/inbox/; AB=$B/addressbooks/$O/default/; FILES=$B/files/users/$O/
NS='xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:card="urn:ietf:params:xml:ns:carddav"'
req() { # label method url depth body
  local out code n fb
  out=$(curl -s -o /dev/stdout -w '\n%{http_code}' -u "$U:$P" -X "$2" -H "Depth: $4" -H 'Content-Type: application/xml' --data "$5" "$3")
  code=$(tail -n1 <<<"$out"); n=$(grep -o '<d:href>[^<]*\.\(ics\|vcf\)<' <<<"$out" | wc -l | tr -d ' '); fb=$(grep -c '^FREEBUSY' <<<"$out")
  printf '%-28s %s  object-hrefs=%-4s freebusy-lines=%s\n' "$1" "$code" "$n" "$fb"
}
echo "== caller=$U target=$O"
req free-busy-query REPORT "$CAL" 1 "<c:free-busy-query $NS><c:time-range start=\"20000101T000000Z\" end=\"20400101T000000Z\"/></c:free-busy-query>"
req calendar-query REPORT "$CAL" 1 "<c:calendar-query $NS><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name=\"VCALENDAR\"><c:comp-filter name=\"VEVENT\"/></c:comp-filter></c:filter></c:calendar-query>"
req calendar-multiget REPORT "$CAL" 1 "<c:calendar-multiget $NS><d:prop><d:getetag/></d:prop><d:href>/calendars/$O/default/dev-seed-0019.ics</d:href></c:calendar-multiget>"
req sync-collection REPORT "$CAL" 0 "<d:sync-collection $NS><d:sync-token/><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>"
req expand-property REPORT "$CAL" 1 "<d:expand-property $NS><d:property name=\"displayname\"/></d:expand-property>"
req propfind-depth1 PROPFIND "$CAL" 1 "<d:propfind $NS><d:prop><d:getetag/></d:prop></d:propfind>"
req inbox-calendar-query REPORT "$INBOX" 1 "<c:calendar-query $NS><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name=\"VCALENDAR\"/></c:filter></c:calendar-query>"
req inbox-propfind-depth1 PROPFIND "$INBOX" 1 "<d:propfind $NS><d:prop><d:getetag/></d:prop></d:propfind>"
req addressbook-query REPORT "$AB" 1 "<card:addressbook-query $NS><d:prop><d:getetag/></d:prop></card:addressbook-query>"
req addressbook-sync REPORT "$AB" 0 "<d:sync-collection $NS><d:sync-token/><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>"
req addressbook-expand REPORT "$AB" 1 "<d:expand-property $NS><d:property name=\"displayname\"/></d:expand-property>"
req addressbook-propfind PROPFIND "$AB" 1 "<d:propfind $NS><d:prop><d:getetag/></d:prop></d:propfind>"
req files-expand REPORT "$FILES" 1 "<d:expand-property $NS><d:property name=\"displayname\"/></d:expand-property>"
req files-sync REPORT "$FILES" 0 "<d:sync-collection $NS><d:sync-token/><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>"
req files-propfind PROPFIND "$FILES" 1 "<d:propfind $NS><d:prop><d:getetag/></d:prop></d:propfind>"
