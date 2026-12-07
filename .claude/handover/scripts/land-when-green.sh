#!/usr/bin/env bash
# Usage: land-when-green.sh <PR> <sha>
# Waits until every check on <sha> is done. If all green and wgw-review-loop approved exactly <sha>,
# pins auto-merge at <sha> and waits for the merge. Prints one final verdict line.
set -u
S="$(cd "$(dirname "$0")" && pwd)"
cd /Users/woutervroege/Sites/sabre-installer
n=$1; H=$2
r=$(bash "$S/wait-all-green.sh" "$n" "$H" | tail -1)
echo "checks: $r"
[ "$r" = GREEN ] || { echo "STOP $r"; exit 0; }
s=$(gh pr view "$n" --json headRefOid,reviews -q '"\(.headRefOid) \(([.reviews[]|select(.author.login=="wgw-review-loop")]|last|"\(.state)@\(.commit.oid)"))"')
[ "$s" = "$H APPROVED@$H" ] || { echo "STOP not approved at head: $s"; exit 0; }
gh pr merge "$n" --auto --merge --match-head-commit "$H" >/dev/null 2>&1 || true
echo "pinned #$n at ${H:0:9}"
bash "$S/wait-merged.sh" "$n" | tail -1
