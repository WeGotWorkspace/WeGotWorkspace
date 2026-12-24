# Agent instructions (WeGotWorkspace)

## Non-negotiables

**API greenfield:** Work under `packages/api/` is a new Laravel app matching OpenAPI — no legacy PHP in tree. Do not restore `packages/api/src/`, `*Kernel`, `MailApi`, or dual autoload. Full guidance: [`.agents/skills/api/`](.agents/skills/api/).

**Git:** Do not `git commit` or open PRs unless the user explicitly asks. Open every PR as a draft (`gh pr create --draft`). Commits touching `packages/apps/**` run the local apps done gate before push (Husky pre-push: typecheck, contract, Storybook Vitest, coverage). Vitest unit and jsdom run in CI. [`.agents/skills/git-workflow/`](.agents/skills/git-workflow/).

**Verification:** Before handoff, call `run_apps_done_gate` / `run_api_done_gate` via the **wgw-verify** MCP server when available ([developer/mcp-verification.md](.agents/skills/developer/mcp-verification.md)). Use bash (`pnpm test:*-done-gate`) only as fallback.

**English-only:** Specs, plans, docs, GitHub issues (including Goals), and issue/PR comments are **English** even when the user writes Dutch. [english-only.md](.agents/skills/developer/english-only.md).

**Plain-language issues:** Goals are plain English for customers and the product lead, with no technical content. Every Epic, Task, Chore, and Bug opens with a three-line `Summary` (What / Who notices / If we wait) in plain English; the technical part below it is written for a medior developer. [plain-language.md](.agents/skills/developer/plain-language.md).

**File size:** A new counted source file over 800 lines is a merge block unless its baseline entry carries an approved reason. A baselined file is a merge block when its line count grows, or when it shrinks and the stored integer was not lowered.

## Start here

Load **[developer](.agents/skills/developer/)** for dev layout, skill routing, multitask handoffs, and links to package-specific depth. **Policy vs CI:** [.agents/POLICY.md](.agents/POLICY.md). **Done verification:** [developer/done-checklist.md](.agents/skills/developer/done-checklist.md); MCP tools: [developer/mcp-verification.md](.agents/skills/developer/mcp-verification.md); issue AC: [verify-issue](.agents/skills/verify-issue/).

## Spec-first (feat/ branches and feature design)

**Goal** = user outcome, filed in [WeGotWorkspace/Product](https://github.com/WeGotWorkspace/Product) (every issue there is a Goal; never `Source:`). **Task/Epic** = implementable AC. **Specs = how** (repo): `.agents/specs/<N>-<slug>/` with `spec.md` → `plan.md` → `tasks.md`.

| Work | Spec required? |
|------|----------------|
| `feat/` branch | **Yes** — derive `spec.md` from **Task/Epic** (`Source: #N (body-hash: …)`); without issue: `Source: ad-hoc` |
| Feature design on **any** branch, `docs/` included: designing a feature, a design note, or a new `docs/architecture/*.md` for an Epic | **Yes** — load [plan-feature](.agents/skills/plan-feature/) and add `.agents/specs/<epic>-<slug>/` (spec, plan, tasks) in the same PR. CI: `pnpm run check:agent-docs` |
| Other `fix/`, `chore/`, `docs/`, `refactor/`, `test/` work | Optional |
| Single-file fix | No |

Design review history and rejected alternatives go in `plan.md` under **Considered**, not in the architecture doc. The architecture doc states the design as decided and links its spec folder.

See [.agents/specs/README.md](.agents/specs/README.md). File issues with [developer/issue-filing.md](.agents/skills/developer/issue-filing.md). Plan with [plan-feature](.agents/skills/plan-feature/); verify drift + AC with [verify-issue](.agents/skills/verify-issue/).

## Skills index

Agent skills live in [`.agents/skills/`](.agents/skills/) (tool-agnostic [Agent Skills](https://agentskills.io/) format). **Naming:** unprefixed directory names only — no `wgw-` skill prefixes.

| Skill | When to use |
|-------|-------------|
| [developer](.agents/skills/developer/) | Starting work, onboarding, skill routing, multitask — [issue-filing.md](.agents/skills/developer/issue-filing.md) for Goals/Epics/Tasks/Chores; [english-only.md](.agents/skills/developer/english-only.md) for specs, docs, and GitHub language |
| [dev-environment](.agents/skills/dev-environment/) | Docker, ports, Storybook proxy, troubleshooting |
| [api](.agents/skills/api/) | `packages/api` — REST, auth, storage, WebDAV, tests |
| [meet](.agents/skills/meet/) | Meet UI, RTC, room signaling |
| [apps-ui](.agents/skills/apps-ui/) | UI primitives, CSS variables, components, TypeScript |
| [client-transport](.agents/skills/client-transport/) | Client API calls in `lib/api/wgw` — typed errors with an HTTP status for the offline outbox |
| [live-source](.agents/skills/live-source/) | New live source: push type, registry entry, `lib/live` declaration, conformance tests, `live:new`, timer ratchet |
| [workspace](.agents/skills/workspace/) | *App, *Workspace, workspace shell — [workspace-shells.md](packages/apps/docs/workspace-shells.md), [feature-blueprint.md](.agents/skills/workspace/feature-blueprint.md), [collab-hooks.md](.agents/skills/workspace/collab-hooks.md) (text-editor-core / docs-collab), [apps-done-gate.md](.agents/skills/testing/apps-done-gate.md) |
| [plan-feature](.agents/skills/plan-feature/) | Scoping features, parallel chunk plans; file issues via [issue-filing.md](.agents/skills/developer/issue-filing.md) |
| [security](.agents/skills/security/) | Pre-auth paths, caller-input parsers and uploads, cache or limiter keys from caller input |
| [verify-issue](.agents/skills/verify-issue/) | GitHub issue acceptance criteria — fetch, map, verify, report before handoff/PR |
| [testing](.agents/skills/testing/) | PHPUnit, Vitest, e2e, done-when checklists |
| [document](.agents/skills/document/) | README, API docs, dev-layout updates |
| [clean-code](.agents/skills/clean-code/) | Review checklist — [smells.md](.agents/skills/clean-code/smells.md) before handoff |
| [code-review](.agents/skills/code-review/) | PR/handoff gate — issue AC, smells, done-checklist, policy |
| [storybook](.agents/skills/storybook/) | Offline-first catalog, mock vs live tiers, `.stories.tsx` |
| [accessibility](.agents/skills/accessibility/) | WCAG 2.x UI compliance |
| [git-workflow](.agents/skills/git-workflow/) | Branching, commits, PRs, CI gates |

## Code quality

Load [clean-code](.agents/skills/clean-code/) when building or refactoring; [code-review](.agents/skills/code-review/) before handoff or PR review. Scan [smells.md](.agents/skills/clean-code/smells.md) on touched files. Domain skills override when more specific.

## Multitask

Parallel agents: plan with [plan-feature](.agents/skills/plan-feature/), split per [developer/multitask.md](.agents/skills/developer/multitask.md), cross-chunk review via [developer/multitask-verifier.md](.agents/skills/developer/multitask-verifier.md), verify issue AC with [verify-issue](.agents/skills/verify-issue/) when scoped to a GitHub issue, then [testing](.agents/skills/testing/) and [done-checklist](.agents/skills/developer/done-checklist.md).
