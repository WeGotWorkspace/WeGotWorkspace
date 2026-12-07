#!/usr/bin/env bash
# Usage: wait-approved.sh <PR> <expected-head-sha>
# Exits with a one-word verdict once the PR is approved at that head with green build,
# or when something changes (head, changes requested, needs-human, build failure).
set -u
cd /Users/woutervroege/Sites/sabre-installer
n=$1; want=$2
for i in $(seq 1 150); do
  s=$(gh pr view "$n" --json headRefOid,reviews,statusCheckRollup,labels -q '[.headRefOid, (([.reviews[]|select(.author.login=="wgw-review-loop")]|last|"\(.state)@\(.commit.oid)") // "none"), (([.statusCheckRollup[]|select(.name=="build")]|last|.conclusion) // "none"), ([.labels[].name]|join(",")+"-")]|join(" ")' 2>/dev/null)
  echo "$(date +%H:%M) #$n $s"
  read -r head review build labels <<<"$s"
  [ -z "$head" ] && { sleep 60; continue; }
  [ "$head" != "$want" ] && { echo "HEAD-CHANGED $head"; exit 0; }
  [ "$review" = "APPROVED@$want" ] && [ "$build" = "SUCCESS" ] && { echo READY; exit 0; }
  [ "$review" = "CHANGES_REQUESTED@$want" ] && { echo CHANGES; exit 0; }
  case "$labels" in *needs-human*) echo NEEDS-HUMAN; exit 0;; esac
  [ "$build" = "FAILURE" ] && { echo FAIL; exit 0; }
  sleep 60
done
echo TIMEOUT
