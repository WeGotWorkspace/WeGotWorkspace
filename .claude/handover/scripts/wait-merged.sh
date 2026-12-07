#!/usr/bin/env bash
# Usage: wait-merged.sh <PR>  — waits until the PR merges, or stops if the queue drops it.
set -u
cd /Users/woutervroege/Sites/sabre-installer
n=$1
for i in $(seq 1 120); do
  st=$(gh pr view "$n" --json state -q .state 2>/dev/null)
  q=$(gh api graphql -f query='{repository(owner:"WeGotWorkspace",name:"WeGotWorkspace"){mergeQueue(branch:"main"){entries(first:20){nodes{state pullRequest{number}}}}}}' -q '[.data.repository.mergeQueue.entries.nodes[]|"#\(.pullRequest.number)=\(.state)"]|join(",")' 2>/dev/null)
  echo "$(date +%H:%M) #$n $st | $q"
  [ "$st" = MERGED ] && { echo MERGED; exit 0; }
  case "$q" in *"#$n=UNMERGEABLE"*) echo UNMERGEABLE; exit 0;; esac
  if [ "$st" = OPEN ]; then case "$q" in *"#$n="*) ;; *) echo DROPPED; exit 0;; esac; fi
  sleep 60
done
echo TIMEOUT
