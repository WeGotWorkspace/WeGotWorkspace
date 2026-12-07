#!/usr/bin/env bash
# PR #1729 on its own install (app http://127.0.0.1:4193, API :9193).
# Same options as push-scope-seed.sh: (none) | --list | --no-sweep | --capture
exec env WGW_TEST_WT=/Users/woutervroege/Sites/sabre-installer/.claude/worktrees/1606-push-scope-d81787 \
  WGW_TEST_API=http://127.0.0.1:9193/api/v1 \
  /Users/woutervroege/Sites/sabre-installer/.claude/push-scope-seed.sh "$@"
