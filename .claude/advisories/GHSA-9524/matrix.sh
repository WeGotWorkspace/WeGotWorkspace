#!/usr/bin/env bash
# Usage: matrix.sh  (target admin; callers admin, member [shared Team], outsider [no Team], sharee [read share, no Team])
B=${B:-http://127.0.0.1:9190}; P=storybook-dev; T=admin; TMAIL=admin@localhost
NS='xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"'
FB="<c:free-busy-query $NS><c:time-range start=\"20000101T000000Z\" end=\"20400101T000000Z\"/></c:free-busy-query>"
CQ="<c:calendar-query $NS><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name=\"VCALENDAR\"/></c:filter></c:calendar-query>"
leak() { local n; n=$(grep -c 'SUMMARY\|\.ics<' <<<"$1"); echo "raw=$n"; }
row() { # caller label url method depth body
  local out code
  out=$(curl -s -w '\n%{http_code}' -u "$1:$P" -X "$4" -H "Depth: $5" -H 'Content-Type: application/xml' --data "$6" "$3")
  code=$(tail -n1 <<<"$out")
  printf '| %-8s | %-34s | %s | freebusy=%-4s %s |\n' "$1" "$2" "$code" "$(grep -c '^FREEBUSY' <<<"$out")" "$(leak "$out")"
}
outbox() { # caller callermail
  local now=$(date -u +%Y%m%dT000000Z) end=$(date -u -v+28d +%Y%m%dT000000Z) out code st
  out=$(curl -s -w '\n%{http_code}' -u "$1:$P" -X POST -H 'Content-Type: text/calendar; charset=utf-8' \
    --data-binary "$(printf 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//probe//EN\r\nMETHOD:REQUEST\r\nBEGIN:VFREEBUSY\r\nUID:probe-%s\r\nDTSTAMP:%s\r\nDTSTART:%s\r\nDTEND:%s\r\nORGANIZER:mailto:%s\r\nATTENDEE:mailto:%s\r\nEND:VFREEBUSY\r\nEND:VCALENDAR\r\n' "$RANDOM" "$now" "$now" "$end" "$2" "$TMAIL")" \
    "$B/calendars/$1/outbox/")
  code=$(tail -n1 <<<"$out"); st=$(grep -o '<cal:request-status>[^<]*' <<<"$out" | sed 's/.*>//')
  printf '| %-8s | %-34s | %s | status=%s freebusy=%s %s |\n' "$1" "outbox free/busy for $T" "$code" "${st:-none}" "$(grep -c '^FREEBUSY' <<<"$out")" "$(leak "$out")"
}
for c in admin:admin@localhost member:member@localhost outsider:outsider@example.test sharee:sharee@example.test; do
  u=${c%%:*}; m=${c#*:}
  row $u "REPORT free-busy-query on $T path" "$B/calendars/$T/default/" REPORT 1 "$FB"
  row $u "REPORT calendar-query on $T path" "$B/calendars/$T/default/" REPORT 1 "$CQ"
  outbox $u $m
done
SH=$(curl -s -u sharee:$P -X PROPFIND -H 'Depth: 1' "$B/calendars/sharee/" | grep -o '/calendars/sharee/[0-9a-f-]\{36\}/' | head -1)
row sharee "REPORT free-busy-query on own share" "$B$SH" REPORT 1 "$FB"
row sharee "REPORT calendar-query on own share" "$B$SH" REPORT 1 "$CQ"
