---
name: developer
description: Context-loading guide for the WeGotWorkspace monorepo. Covers dev layout, skill routing, and critical constraints. Use when starting work, onboarding, or unsure which skill to load.
---

# WeGotWorkspace Developer

Context-loading skill for AI agents and developers working in the WeGotWorkspace monorepo. Loads relevant documentation based on your task.

## Quick decision matrix

**What are you doing?** → **Load this skill:**

| Task | Skill | Key docs |
|------|-------|----------|
| Starting work / skill routing | `developer` | [multitask.md](multitask.md), [done-checklist.md](done-checklist.md), [mcp-verification.md](mcp-verification.md), [english-only.md](english-only.md), [POLICY.md](../../POLICY.md) |
| Handoff / verify before PR | `developer` | [mcp-verification.md](mcp-verification.md), [done-checklist.md](done-checklist.md), [english-only.md](english-only.md) |
| Dev env / Docker / ports | [dev-environment](../dev-environment/SKILL.md) | `docs/dev-layout.md` |
| API / Laravel / REST / WebDAV | [api](../api/SKILL.md) | [layers.md](../api/layers.md), [testing.md](../api/testing.md) |
| Meet / RTC / room signaling | [meet](../meet/SKILL.md) | `packages/api/docs/meet-signaling.md` |
| UI primitives / CSS / styling | [apps-ui](../apps-ui/SKILL.md) | [components.md](../apps-ui/components.md), [typescript.md](../apps-ui/typescript.md) |
| Client API calls / transport errors | [client-transport](../client-transport/SKILL.md) | — |
| Live updates / push types / polls | [live-source](../live-source/SKILL.md) | [jmap-push.md](../../../docs/architecture/jmap-push.md) |
| Workspace shell / *App / *Workspace | [workspace](../workspace/SKILL.md) | [workspace-shells.md](../../../packages/apps/docs/workspace-shells.md), [feature-blueprint.md](../workspace/feature-blueprint.md), [collab-hooks.md](../workspace/collab-hooks.md), [apps-done-gate.md](../testing/apps-done-gate.md) |
| Collab / text-editor hooks (`docs-collab/`) | [workspace](../workspace/SKILL.md) | [collab-hooks.md](../workspace/collab-hooks.md), [clean-code/smells.md](../clean-code/smells.md) (React hooks) |
| Filing Goals / Epics / Tasks / Chores | [issue-filing.md](issue-filing.md) | [plain-language.md](plain-language.md), [english-only.md](english-only.md), [docs/product/](../../../docs/product/), [GOVERNANCE.md](../../../GOVERNANCE.md) |
| Planning a feature | [plan-feature](../plan-feature/SKILL.md) | [issue-filing.md](issue-filing.md), [review-findings.md](../../review-findings.md) |
| Designing a feature, a design note, or a new `docs/architecture/*.md` for an Epic (any branch, `docs/` included) | [plan-feature](../plan-feature/SKILL.md) | Add `.agents/specs/<epic>-<slug>/` (spec, plan, tasks) in the same PR — [specs/README.md](../../specs/README.md). Review history and rejected alternatives go in `plan.md` under Considered, not in the architecture doc |
| Pre-auth path, caller-input parser or upload, limiter or cache key | [security](../security/SKILL.md) | [review-findings.md](../../review-findings.md) |
| Issue acceptance criteria / "is #N done?" | [verify-issue](../verify-issue/SKILL.md) | Goal vs Task modes in that skill |
| Writing or running tests | [testing](../testing/SKILL.md) | [test-first.md](../testing/test-first.md), [ui-architecture.md](../testing/ui-architecture.md) |
| Writing or updating docs | [document](../document/SKILL.md) | — |
| Branching / commits / PRs | [git-workflow](../git-workflow/SKILL.md) | [branches.md](../git-workflow/branches.md), [pull-requests.md](../git-workflow/pull-requests.md) |
| Code quality / refactor | [clean-code](../clean-code/SKILL.md) | [smells.md](../clean-code/smells.md) |
| PR review / handoff gate | [code-review](../code-review/SKILL.md) | [done-checklist.md](done-checklist.md), [POLICY.md](../../POLICY.md) |
| Storybook stories | [storybook](../storybook/SKILL.md) | [offline-first.md](../storybook/offline-first.md), [coverage.md](../storybook/coverage.md) |
| Accessibility / WCAG | [accessibility](../accessibility/SKILL.md) | [wcag.md](../accessibility/wcag.md) |

## Dev layout

See [dev-environment](../dev-environment/SKILL.md) for commands, URLs, and troubleshooting. Summary: `pnpm dev` → API http://127.0.0.1:9080 and the full app http://127.0.0.1:5173. Storybook is opt-in (`pnpm dev:storybook`, http://127.0.0.1:6006). Turborepo owns JavaScript; Composer owns Laravel — [`docs/dev-layout.md`](../../../docs/dev-layout.md).

## Critical warnings

1. **API is greenfield Laravel** — no legacy PHP in tree; reimplement from OpenAPI → [api](../api/SKILL.md)
2. **No auto-commits** — only commit when the user asks → [git-workflow](../git-workflow/SKILL.md)
3. **UI styling: BEM classes + `@apply` in CSS** — not long Tailwind in TSX or raw CSS properties; primitives stay context-agnostic → [apps-ui](../apps-ui/SKILL.md)
4. **File I/O via Flysystem** — single storage layer for REST and WebDAV → [storage-flysystem.md](../api/storage-flysystem.md)
5. **Hook size is a CI check** — An exported `use*` hook in `packages/apps/src` with a body over 200 lines or more than 4 `useEffect` or `useLayoutEffect` calls is a merge block unless it is on the hook-size baseline. A baselined hook is a merge block when either number grows, or when it shrinks and the baseline was not lowered. `pnpm check:hook-size` enforces it in `ci:quality:apps`; after a split, run `pnpm hook-ratchet:update` to lower the row in `tools/hook-size-baseline.tsv`. More than 2 unrelated concerns in one hook and state + ref duplication are review prompts, not merge blockers: when a feature adds concerns to one hook, do a structure pass before handoff ([clean-code/smells.md](../clean-code/smells.md) React hooks section; collab layout in [collab-hooks.md](../workspace/collab-hooks.md)).
6. **New top-level SPA routes need API allowlist** — adding `/share`, `/tasks`, or any new first path segment in `wegotworkspace-routes.tsx` requires the same prefix on `UiStaticServer` + `FrontRoutingTest` (otherwise production falls through to SabreDAV). Architecture test `SpaShellRouteAllowlistTest` enforces the contract; Playwright e2e stays out of done gates.
7. **English-only artifacts** — specs, plans, docs, GitHub issues/Goals/comments are English even when the user writes Dutch → [english-only.md](english-only.md)
8. **Review findings before planning or a security or invariant chunk** — read rows in [review-findings.md](../../review-findings.md) whose `promoted-to` is empty. A plan review counts as review feedback. Append one English line per new recurring finding, then fix. Promote a repeated finding into a skill or lint. Promote a security finding on the first occurrence.
9. **Counted source files stay at or under 800 lines** — A new counted source file over 800 lines is a merge block unless its baseline entry carries an approved reason. A baselined file is a merge block when its line count grows, or when it shrinks and the stored integer was not lowered. Hooks also follow the stricter hook-size check (rule 5).

## Multitask

When running parallel agents, see [multitask.md](multitask.md) for chunk splitting, handoffs, and post-parallel verification. After parallel builds merge, spawn a read-only verifier per [multitask-verifier.md](multitask-verifier.md) when chunks share contracts or boundaries. For issue-scoped work, run [verify-issue](../verify-issue/SKILL.md) before declaring done. Before declaring done: [done-checklist.md](done-checklist.md). Policy vs CI: [POLICY.md](../../POLICY.md).

## When NOT to use this skill

- Deep API work: load **api** directly
- UI refactoring: load **apps-ui** or **workspace** directly
- Simple one-off questions: ask directly without loading skills

## Related documentation

- Root: [AGENTS.md](../../../AGENTS.md)
- API done gate: `packages/api/docs/api-done-gate.md`
- Apps done gate: [testing/apps-done-gate.md](../testing/apps-done-gate.md)
- OpenAPI contract: `packages/api/openapi/openapi.json`
