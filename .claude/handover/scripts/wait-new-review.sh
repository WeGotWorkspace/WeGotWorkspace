#!/usr/bin/env bash
# Usage: wait-new-review.sh <PR> — waits for a review-loop review newer than the current count.
cd /Users/woutervroege/Sites/sabre-installer
n=$1
base=$(gh pr view $n --json reviews -q '[.reviews[]|select(.author.login=="wgw-review-loop")]|length')
for i in $(seq 1 120); do
  s=$(gh pr view $n --json reviews,headRefOid -q '"\([.reviews[]|select(.author.login=="wgw-review-loop")]|length) \(.headRefOid[0:9]) \([.reviews[]|select(.author.login=="wgw-review-loop")]|last|.state)"')
  read -r cnt head st <<<"$s"
  [ "$cnt" -gt "$base" ] && { echo "NEW $st head=$head"; exit 0; }
  sleep 60
done
echo TIMEOUT
