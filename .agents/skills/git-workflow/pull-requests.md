# Pull requests

Only open a PR when the user explicitly asks (e.g. "open a PR", "create a pull request").

**Always open it as a draft.** A draft is the holding pen: CI runs, and the PR stays out of the merge queue until the user asks to land it. Do not run `gh pr ready` or enable auto-merge on your own.

## Before push

**Apps (`packages/apps/**`):** Husky pre-push runs the local apps done gate when apps files changed in the push range (typecheck, OpenAPI contract, Storybook smoke, coverage). Vitest unit and jsdom run in CI. Run the local gate manually if hooks were skipped.

**Full stack before merge-ready PR** (when touching API or apps):

```bash
pnpm run ci:quality
```

For API contract work also run `pnpm test:api-done-gate` — see [testing](../testing/SKILL.md) and [developer/done-checklist.md](../developer/done-checklist.md).

Ensure commits are **signed** (required for merge to `main`).

**CI validates PR tip only** — `apps-quality` / `api-quality` run on branch HEAD. Intermediate commits may fail the done gate until fix-forward; do not treat old SHAs as merge blockers when HEAD is green ([#250](https://github.com/WeGotWorkspace/wegotworkspace/issues/250)).

**Test commit before the fix commit** for new behavior and bugfixes. Review checks `git log` and can run the test commit. This is a review rule, not a required check. Merge commits keep that order visible on `main`. A preserved behavior is proven by a test that asserts the old contract, not by a green suite that never mentions it.

## Push branch

```bash
git push -u origin HEAD
```

## Create PR (GitHub CLI)

```bash
gh pr create --draft --title "type(scope): short description" --body "$(cat <<'EOF'
## Summary
…

## Test plan
- [ ] …

EOF
)"
```

`--draft` is required. The Cursor hook rejects `gh pr create` without it.

**English only** for the PR title, body, and every review comment — even if the user prompt is Dutch ([english-only.md](../developer/english-only.md)).

Use the repo template sections where applicable — see [`.github/pull_request_template.md`](../../../.github/pull_request_template.md):

- **Summary** — what and why ([document](../document/SKILL.md) feature summary template)
- **Type of change** — check one box
- **How to test** — concrete steps ([testing](../testing/SKILL.md) commands)
- **Checklist** — local test, docs, tests updated
- **API changes** — only if `packages/api` touched (OpenAPI, `pnpm check:api-types`, feature tests)
- **Notes for reviewers** — trade-offs, follow-ups

PR title: same Conventional Commits style as commit subject when possible.

## Required CI (branch protection on `main`)

Branch protection on `main` requires these checks:

- `build` (CI)
- `apps-e2e` (CI)
- `SAST (CodeQL JS/TS)`
- `SAST (Semgrep PHP)`
- `Secrets (Gitleaks)`
- `SCA (Trivy)`

`SAST (Psalm PHP)` runs in the security workflow and is not a required status check.

CI has two tiers. A pull request runs the fast checks (`mcp-server`, `api-quality`, `apps-quality`, `build`, `chromatic`, and the security workflow). The heavy jobs (`apps-e2e`, `api-mysql`, `upgrade-e2e`, `install-zip-sqlite`) run in the merge queue; `apps-e2e` and `api-mysql` also run on pushes to `main`. The queue only waits for required checks, so `build` waits for `api-mysql`, `upgrade-e2e`, and `install-zip-sqlite` and fails when one of them failed. On a pull request those three are skipped, and `apps-e2e` reports success without running, so the required checks are met. To run the heavy jobs on a pull request, for example when it changes e2e specs, migrations, or the installer, add the `run-full-ci` label. It takes effect on the next CI run the review-loop gate lets through (a human push or a hand-over label); adding the label alone starts nothing.

Fix failing checks before expecting merge.

## Merging PRs

`main` uses a **merge queue**. Required checks run again on a temporary `merge_group` branch that already contains `main` and any pull requests ahead in the queue. Do not update a branch onto `main` by hand just to make it mergeable.

A merge that skips the queue, such as a merge from a private fork, skips these checks. [`main-quality-guard.yml`](../../../.github/workflows/main-quality-guard.yml) runs the repo-wide ratchets and the fast PHP static checks on every push to `main`, and on a failure opens or comments on the issue titled `main fails a quality check after a push`.

### Red main

`main` can go red with no code change: a new advisory is published for a dependency and the Security workflow (Trivy lockfile scan) starts to fail on the next push or nightly run. The merge queue stays green, so the failure is easy to miss (unzipper, 2026-12-07 to 2026-12-09).

- [`security-signal.yml`](../../../.github/workflows/security-signal.yml) opens or comments on the issue titled `main fails the Security workflow` after a failed push or nightly Security run on `main`, and comments once when a run passes again. It assigns the issue to the code owner, so GitHub always notifies them. It never closes the issue.
- [`main-quality-guard.yml`](../../../.github/workflows/main-quality-guard.yml) does the same for the repo-wide ratchets, on its own issue.
- `pnpm release:publish` refuses to release from a commit whose workflows are not all green or finished (`tools/github/main-green.mjs`). Skipped runs pass.
- **Owner:** whoever is cutting the next release, or the first person or session that sees the issue. It is not left for someone else. Open the fix as a pull request the same day.
- **Dependabot:** security updates are on and open a pull request for a vulnerable dependency. They cannot change an `overrides` entry in the root `package.json`. When the finding is a pinned override, bump the override by hand (the unzipper fix did this).
- Never add an id to `.trivyignore` to get a release out. An accepted exception needs a dated reason and a revisit date, in that file.

**Default: merge commit, via the queue.** Preserve branch commits on `main` — feature work is split into small, auditable Conventional Commits; squashing collapses that history.

Only when the user asks to land the PR:

```bash
gh pr ready <number>
gh pr merge <number> --auto --merge
```

Skip `gh pr ready` when the PR is already ready for review. `--auto` adds it to the queue once its own required checks are green. The queue then runs `merge_group` checks and merges.

Queue settings: merge method **merge**, build concurrency **5**, only merge non-failing pull requests, minimum group size **1**, maximum group size **5**, status check timeout **120 minutes**. Each queued pull request gets its own `merge_group` run; the group size only decides how many green entries merge at once.

Add `--delete-branch` only when the user asks to delete the remote branch after merge. The repo already deletes the head branch on merge.

### When to use squash or rebase

Use **`--squash`** or **`--rebase`** only when the user explicitly requests it, or when the branch is intentionally a single commit (e.g. a one-line hotfix with no meaningful intermediate history).

**Do not** default to `--squash` because GitHub allows it or because a prior merge used squash. **Do not** infer squash from recent PR history — agents have mixed strategies in the past.

### Before enqueueing

1. Confirm CI is green on the PR head (`gh pr checks <number>`).
2. Confirm the PR is not `DIRTY` (`gh pr view <number> --json mergeable,mergeStateStatus`). `BEHIND` is fine — the queue tests the pull request on top of current `main`.
3. Use the enqueue commands above unless the user overrides.

### Recognizing merge style on `main`

| Style | `main` commit message | Parents |
|-------|----------------------|---------|
| Merge commit (default) | `Merge pull request #N from …` | 2 |
| Squash | `title (#N)` | 1 |

## Agent rules

- **Do not** add Cursor attribution to PR titles or bodies (`Made with Cursor`, `Made-with: Cursor`, `Co-authored-by: Cursor`, etc.). CI and project hooks reject it.
- **Do not** push or open PRs unless the user asks.
- **Always** pass `--draft` to `gh pr create`. Do not mark ready or enqueue unless the user asks to land the PR.
- **Do not** force-push `main`.
- **Do not** skip hooks (`--no-verify`) unless the user explicitly requests it.
- **Do not** amend commits unless user requests it and amend rules are satisfied (unpushed, your commit, etc.).
- Use `gh` for all GitHub tasks (PR, checks, issues).
- **English only** for issue/PR text and comments — [english-only.md](../developer/english-only.md).
- **Enqueue with `--auto --merge` by default** — see [Merging PRs](#merging-prs). Never use `--squash` unless the user asks.
- **Issue linking:** `feat/` PRs close a **Task or Epic** (`fixes #N` / `closes #N`) — never a Goal alone as the sole closing issue. Spec `Source:` follows the same rule — [issue-filing.md](../developer/issue-filing.md), [verify-issue](../verify-issue/SKILL.md).

## After PR

User may ask to address review comments or CI failures — fix on the same branch, push, re-run checks.
