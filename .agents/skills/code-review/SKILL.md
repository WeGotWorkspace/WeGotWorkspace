---
name: code-review
description: PR and handoff review checklist — issue acceptance criteria, smells scan, policy vs CI, done-checklist verification. Use when reviewing diffs, preparing merge-ready work, or asked to code-review.
---

# Code review

Lightweight gate before handoff or PR — not a second copy of domain skills.

## Order

0. **Issue-linked work:** [verify-issue](../verify-issue/SKILL.md) — Goal vs Task/Epic mode, spec body-hash drift (`SYNC OK` or re-sync), then acceptance criteria report (`ISSUE_SATISFIED` or documented partial) before technical gates below. `feat/` must not close a Goal as the sole `fixes #` issue.
0b. **Technical scope:** when `.agents/specs/<N>-*/spec.md` exists, confirm implementation matches spec goal, non-goals, affected packages, and edge cases — **AC still comes from the issue**, not spec.
0c. **Plan proof:** when `plan.md` exists, run the plan checks in [verify-issue](../verify-issue/SKILL.md) (Invariants `None` against this diff, test-file grep or command read per invariant row, cited source supports each What exists / Inputs claim). Do not cite `tasks.md` status or a chunk status line.
0d. **Security:** when the diff adds or changes a pre-auth path, an upload or parser of caller-supplied input, or a cache or limiter key derived from caller input, the [security](../security/SKILL.md) checklist is answered in the handoff. Unanswered is a block.
1. **[clean-code/smells.md](../clean-code/smells.md)** — scan touched files (required).
2. **[developer/done-checklist.md](../developer/done-checklist.md)** — run commands for packages you changed.
3. **[POLICY.md](../../POLICY.md)** — new work must meet policy rows; do not treat baseline/backlog gaps as excuses for new violations.
4. **[git-workflow](../git-workflow/SKILL.md)** — no commits or PRs unless the user asked; signed commits on `main`.

## Domain depth (load when relevant)

| Area | Skill |
|------|-------|
| API / OpenAPI / layers | [api](../api/SKILL.md) |
| UI / operations DI / CSS | [apps-ui](../apps-ui/SKILL.md), [workspace](../workspace/SKILL.md) |
| Stories / coverage | [storybook](../storybook/SKILL.md) |
| Tests / red-green | [testing](../testing/SKILL.md) |
| Pre-auth, caller-input parsers, limiter keys | [security](../security/SKILL.md) |

## Blockers vs nits

- **Block:** spec drift unresolved (`DRIFT:` from [verify-issue](../verify-issue/SKILL.md)), unmet issue acceptance criteria, implementation outside spec non-goals, policy violation in new code, missing tests for new behavior, secrets, legacy API PHP, live HTTP in panes, Dutch prose in specs/plans/docs or in GitHub text the agent wrote ([english-only.md](../developer/english-only.md)), **tests that read source or CSS files to assert on their text** ([testing/test-first.md](../testing/test-first.md)).
- **Block (plan proof):** Invariants `None` on a diff that leaves `docs/` and `.agents/`; an invariant row whose test file or assertion is missing on the PR tip; a What exists or Inputs claim whose citation does not support it; a security checklist left unanswered on a pre-auth path, a caller-input parser or upload, or a caller-derived cache or limiter key.
- **Block (test order, review only):** new behavior or a bugfix whose test commit does not precede the fix commit. Check `git log`. Not a CI gate.
- **Block (file size):** A new counted source file over 800 lines is a merge block unless its baseline entry carries an approved reason. A baselined file is a merge block when its line count grows, or when it shrinks and the stored integer was not lowered. A change to `tools/file-size-baseline.tsv` needs code-owner review. CI `check-growth` fails when a count rises or a row is added, unless that row's reason gains an approval marker: `approved #<issue>` (an issue that approves the exception) or the `rebaseline <date> <reason>` marker that `pnpm ratchet:rebaseline` writes. A marker that was already on the row does not approve new growth. Check that the issue really approves it; a marker is not a label bypass. See [clean-code/smells.md](../clean-code/smells.md).
- **Block (hook size, CI):** An exported `use*` hook in `packages/apps/src` with a body over 200 lines or more than 4 `useEffect` or `useLayoutEffect` calls is a merge block unless it is on the hook-size baseline. A baselined hook is a merge block when either number grows, or when it shrinks and the baseline was not lowered. `pnpm check:hook-size` enforces this in `ci:quality:apps`; after a split, `pnpm hook-ratchet:update` lowers or deletes the row. A change that raises or adds a row in `tools/hook-size-baseline.tsv` needs code-owner review. See [clean-code/smells.md](../clean-code/smells.md) React hooks section.
- **Block (bundle size, CI):** A change that grows the gzip size of the app entry, an app route or all app JS by more than 1% or 2 KiB (whichever is larger) over `tools/bundle-size-baseline.json` is a merge block. A shrink past that margin is only a warning; lower the baseline with `pnpm run bundle-size:update`. `pnpm run check:bundle-size` enforces this in the CI `build` job; after a chunk got smaller, `pnpm run bundle-size:update` lowers the baseline. A change that raises a number or adds a key in `tools/bundle-size-baseline.json` needs a `reason` and code-owner review. See [specs/2780-perf-budget/spec.md](../../specs/2780-perf-budget/spec.md).
- **Review prompt (apps hooks, not a merge blocker):** in **new or changed** hook files, ask about > 2 unrelated concerns in one hook (Yjs, TipTap, DOM, draft UI, etc.) and a state + ref mirror of the same value without an explanatory comment. The author splits or explains in the PR/handoff (link a follow-up issue only with explicit user approval).
  - High test count or line coverage **does not** excuse unmaintainable structure — flag it.
  - Collab/text-editor hooks: expected layout in [workspace/collab-hooks.md](../workspace/collab-hooks.md).
- **Nit:** pre-existing debt outside the diff — note or link an issue; do not expand scope.

## Multitask merges

After parallel chunks:

1. Parent spawns a read-only **verifier subagent** when [multitask-verifier.md](../developer/multitask-verifier.md) applies (shared contracts, 2+ build chunks, full-stack).
2. Parent runs full [done-checklist](../developer/done-checklist.md) commands.
3. This skill's order (verify-issue when applicable → smells → done-checklist → policy) is the verifier's script — do not duplicate checklists in verifier prompts; link to those docs.
