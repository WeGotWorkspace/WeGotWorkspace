#!/usr/bin/env bash
# Usage: wait-all-green.sh <PR> <sha> — waits until every check on the PR is completed; prints GREEN, RED (with names) or HEAD-CHANGED.
cd /Users/woutervroege/Sites/sabre-installer
n=$1; want=$2
for i in $(seq 1 120); do
  s=$(gh pr view $n --json headRefOid,statusCheckRollup -q '"\(.headRefOid) \([.statusCheckRollup[]|select(.status!="COMPLETED")]|length) \([.statusCheckRollup[]|select(.conclusion=="FAILURE" and (.name|test("second-review|waits for the review loop")|not))|.name]|join(";"))"' 2>/dev/null)
  read -r head pending failed <<<"$s"
  [ -z "$head" ] && { sleep 60; continue; }
  [ "$head" != "$want" ] && { echo "HEAD-CHANGED $head"; exit 0; }
  [ "$pending" = 0 ] && { [ -z "$failed" ] && echo GREEN || echo "RED $failed"; exit 0; }
  sleep 60
done
echo TIMEOUT
