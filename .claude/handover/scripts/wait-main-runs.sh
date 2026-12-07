#!/usr/bin/env bash
# Usage: wait-main-runs.sh <sha>  — waits until every workflow run on main for <sha> is completed, prints them.
set -u
cd /Users/woutervroege/Sites/sabre-installer
H=$1
for i in $(seq 1 150); do
  out=$(gh run list --branch main --commit "$H" --json name,status,conclusion,databaseId -q '.[]|"\(.databaseId) \(.name)|\(.status)|\(.conclusion)"')
  if [ -n "$out" ] && ! grep -vqF '|completed|' <<<"$out"; then echo "$out"; exit 0; fi
  sleep 60
done
echo TIMEOUT; echo "$out"
