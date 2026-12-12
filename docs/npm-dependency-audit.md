# npm dependency audit (supply chain)

Audit of the npm dependencies on `main` as of 2026-12-12. The goal is a smaller supply-chain attack surface, not a smaller bundle:

- **Runtime dependencies** of `packages/apps` ship to every user's browser and run with that user's rights.
- **Dev dependencies** run on developer machines and in CI, where tokens and secrets are in reach.

Sizes below come from `pnpm list --depth Infinity` and count unique package versions. A package shared by two trees is counted in both.

| Scope | Direct | Unique packages in the tree |
|-------|--------|-----------------------------|
| `packages/apps` dependencies | 72 | about 350 |
| `packages/apps` devDependencies | 37 | about 610 |
| Root devDependencies | 8 | about 150 |
| `tools/mcp-server` | 2 + 2 | about 35 |
| `packages/openapi-types` | 1 + 2 | about 35 |
| `tools/api-e2e`, `tools/team-sim` | 1 dev each | 3 |
| Whole lockfile | | about 1180 installed for this platform |

## Guards (landed with this report)

1. **pnpm 10.** `packageManager` moves from `pnpm@9.15.4` to `pnpm@10.34.9`, pinned with its `sha512` hash so Corepack verifies the download. `pnpm/action-setup` and the Docker build read the version from that field.
2. **Install scripts only from an allowlist.** pnpm 10 does not run dependency `preinstall`, `install`, or `postinstall` scripts unless the package is in `onlyBuiltDependencies` (`pnpm-workspace.yaml`). On today's lockfile exactly one package ships such a script: `esbuild` (`node install.js`, which checks its platform binary). Playwright downloads browsers through `playwright install`, not an install script, and `fsevents` ships prebuilt. `strictDepBuilds: true` makes an install fail when a new dependency brings an unlisted script, so the script gets a review and an entry instead of being silently skipped. The repo's own `prepare` (Husky) still runs.
3. **Release age.** `minimumReleaseAge: 4320` (3 days, in minutes) keeps pnpm from resolving any version published less than 3 days ago. Most malicious npm releases are found and pulled within hours to days. The rule applies when pnpm resolves (`pnpm add`, `pnpm update`, `pnpm install` without a lockfile match). A `--frozen-lockfile` install does not re-resolve, so it never blocks CI on an existing lockfile.
4. **Dependabot cooldown.** The npm entry in `.github/dependabot.yml` gets `cooldown: default-days: 3`, so version updates never propose a release pnpm would refuse. Cooldown does not delay security updates. When a security fix is younger than 3 days, add the package to `minimumReleaseAgeExclude` in that PR and drop it again afterwards.
5. **`xlsx` vendored, with an integrity hash.** SheetJS no longer publishes `xlsx` to npm; the dependency pointed at a tarball on `cdn.sheetjs.com`, and its lockfile entry had no `integrity` hash, so every install trusted whatever the CDN served (pnpm 10 refuses such an entry). The tarball now lives in the repo at `packages/apps/vendor/xlsx-0.20.3.tgz` (`file:` dependency, as SheetJS recommends), and the lockfile carries its `sha512`. Nothing is downloaded from outside the npm registry any more. SheetJS publishes no checksum for the tarball, so the hash was checked against the copy installed from `main` since the dependency was added (same bytes; sha256 `8dc73fc3…99fe8`). 0.20.3 is the newest release on the CDN and the version the SheetJS docs point to. It is past both reading-side advisories (CVE-2023-30533, fixed in 0.19.3; CVE-2024-22363, fixed in 0.20.2). The advisory records list the npm range as open-ended because the fix never reached npm, so a scanner that matches on the npm name can still flag it. `.dockerignore` excludes `**/vendor` and now has an exception for this folder.
6. **Frozen lockfile in CI.** Every `pnpm install` in `.github/workflows/`, `.github/review-loop/`, and `docker/install/Dockerfile` already uses `--frozen-lockfile`. Three installs bypass the lockfile:
   - `tools/install-api-test-yjs.sh` installed `yjs` from the `package.json` range. It now installs the exact lockfile version, with `--ignore-scripts` and an npm `--before` date 3 days back for `yjs`'s own dependency (`lib0`).
   - `.github/review-loop/agent/action.yml` installs `@anthropic-ai/claude-code@2.1.296` and `.github/review-loop/second-agent/action.yml` installs `ajv@8.17.1`. Both pinned only the top package. #2849 adds `--ignore-scripts` and a fixed `--before` date to both (decision 6).

### Moving to pnpm 10

The bump is mostly the `packageManager` line. What else changes, and how it was checked:

- **CI.** `pnpm/action-setup` reads the version from `packageManager`, so every workflow and the review loop move with it. No workflow pins its own pnpm version.
- **Docker and release builds.** `docker/install/Dockerfile` runs `corepack enable` and then `pnpm install --frozen-lockfile`; Corepack reads `packageManager` and checks the `sha512`. The release zip is built from the same install.
- **Lockfile.** Still format v9. The first write by pnpm 10 adds `libc:` fields to platform-specific packages (Rollup, esbuild, lightningcss, Tailwind oxide binaries). No versions change.
- **Install scripts.** Off by default for dependencies; see the allowlist above. The repo's own `prepare` (Husky) still runs.
- **Hoisting.** pnpm 10 no longer hoists `eslint` and `prettier` packages to the root `node_modules` by default. ESLint config and plugins resolve from `packages/apps`, and `pnpm run lint` passes.
- **Checked locally on 10.34.9:** `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run typecheck`, `pnpm --filter @wgw/apps run build`, `pnpm run check:licenses`, `pnpm run check:agent-docs`.

### What changes for developers

- Use pnpm 10. A global pnpm 10 (Homebrew, standalone) switches to the pinned version on its own (`manage-package-manager-versions` is on by default in pnpm 10). A global pnpm 9 runs as 9 and ignores the guards in `pnpm-workspace.yaml`, so upgrade the global pnpm.
- `pnpm add some-package` picks the newest version that is at least 3 days old. To take a younger release on purpose, add it to `minimumReleaseAgeExclude`.
- A dependency that gains an install script makes `pnpm install` fail and name the package. Review the script, then add the package to `onlyBuiltDependencies` (it needs the script) or `ignoredBuiltDependencies` (it works without it).

## Runtime dependencies of `packages/apps`

Columns: import sites = files under `packages/apps` that import the package (production files under `src/`, excluding tests and stories, in brackets). Transitive = unique packages below it. Last release and releases in the past year come from the npm registry. Maint. = npm maintainers on the package.

Effort is small, medium, or large. Every replace or remove row is a proposal for Wouter, not a decision.

### Proposals

| Package | Used for | Import sites | Transitive | Last release (past year) | Maint. | Proposal | Effort |
|---------|----------|--------------|------------|--------------------------|--------|----------|--------|
| `prop-types` | no import of ours, but `react-swipeable-list` imports it without declaring it; the build fails without it | 0 | 3 | 2022-01 (0) | 6 | **Keep** while `react-swipeable-list` stays; goes with it | — |
| `exceljs` | Sheets `.xlsx`/`.xlsm` import and all `.xlsx` export, including styles, data validation, conditional formats, and notes (`interop/import.ts` `readXlsx`, `interop/export.ts`) | 12 (6) | 60, the largest runtime tree: `archiver`, `unzipper`, `jszip`, `fast-csv`, `tmp`, `fs-extra`, a dozen `lodash.*` | 2023-10 (0) | 2 | **Keep (decided 2026-12-12).** Unmaintained, and the reason for the `unzipper@0.10` override. SheetJS CE cannot read or write styles, validation, or conditional formats, and an own OOXML reader would mean owning an XML parser for untrusted files in a worker without `DOMParser`. Revisit when a parser vulnerability appears or when import and export are reworked. Most of the 60 packages are Node-only and probably not in the browser bundle (not measured) | — |
| `xlsx` (SheetJS, vendored tarball) | Sheets import of `.ods`, `.numbers`, and `.xls` (`readWithSheetJs`) | 2 (1) | 0 | not on npm; 0.20.3 is the newest | — | **Keep (decided 2026-12-12).** No overlap with `exceljs`: each library handles its own formats | — |
| `tiptap-markdown` | Markdown in and out of the editor | 1 (1) | 17: `markdown-it`, `linkify-it`, `markdown-it-task-lists`, types | 2025-09 (0) | 1 | **Replace** with the official `@tiptap/markdown` (same Tiptap release train, one dependency: `marked`). Also lets the `markdown-it@14` and `linkify-it` overrides go | medium |
| `mammoth` | Docs `.docx` import | 1 (1) | 11: `jszip`, `underscore`, `@xmldom/xmldom`, `xmlbuilder`, `lop`, and small helpers | 2026-12 (6) | 1 | **Keep for now.** Maintained, one call site. A reader on `fflate` plus `DOMParser` would drop 11 packages, but `.docx` parsing is a large surface to own | large |
| `remove-markdown` | plain-text preview of a note body | 1 (1) | 0 | 2026-11 (10) | 2 | **Replaced in #2848 (decided 2026-12-12)** by `src/lib/models/strip-markdown.ts`, with 51 pinned previews written first | — |
| `class-variance-authority` | variant classes in `ui/badge`, `ui/label`, `ui/sheet` | 3 (3) | 1 | 2024-11 (0) | 1 | **Replaced in #2848 (decided 2026-12-12)** by plain variant-to-class maps, with the class strings pinned first | — |
| `react-swipeable-list` | swipe actions in list rows | 2 (2) | 0 (plus `prop-types`, which it imports without declaring) | 2024-10 (0) | 1 | **Keep (decided 2026-12-12).** Rebuilding swipe isn't worth it. Revisit if it breaks or when list rows are reworked. It is the only reason `prop-types` is installed | — |
| `scroll-timeline-polyfill` | `animation-timeline: view()` for Docs comments where the browser lacks it | 1 (1) | 0 | 2024-05 (0) | 1 | **Remove when** every supported browser ships scroll-driven animations natively. It is already loaded only on demand | small |
| `@js-temporal/polyfill` | Temporal in calendar code | 128 (72) | 1 | 2025-03 (0) | 3 | **Remove when** every supported browser ships `Temporal`. The 72 production imports would move to a single shim in `src/lib` first | medium |
| `tiptap-pagination-plus` | page layout in Docs | 1 (1) | 2 | 2026-04 (15) | 1 | **Keep, watch.** Community package with one maintainer, running inside the editor with document content. Vendoring it into `src/lib` is the fallback | medium |
| `tiptap-track-changes` | suggestions in Docs | 10 (6) | 2 | 2026-03 (4) | 1 | **Keep, watch.** Same risk profile as `tiptap-pagination-plus` | medium |
| `rrule` | recurrence expansion in the calendar engine | 2 (1) | 1 (`tslib`) | 2023-11 (0) | 2 | **Keep.** Unmaintained but small, one adapter file, and RFC 5545 recurrence is hard to own. Revisit if a Temporal-based library matures | large |
| `@tailwindcss/vite`, `tailwindcss`, `vite-tsconfig-paths` | build tooling | 0 production imports (config and CSS only) | 24, 0, 5 | maintained | 1–3 | **Move to devDependencies.** Nothing reaches the browser except generated CSS. Classification only; the attack surface at build time stays | small |

### Keep

| Package(s) | Used for | Import sites (prod) | Transitive | Note |
|------------|----------|---------------------|------------|------|
| `react`, `react-dom` | UI | 1162 (909), 8 (8) | 0 | — |
| `@radix-ui/react-*` (12) | primitives in `src/ui` | 1–4 each | up to 34 each, mostly shared `@radix-ui/*` and `@floating-ui/*` | wrapped once in `src/ui`, so swapping one is contained |
| `@tiptap/*` (17), `@tiptap/y-tiptap` | editor | 1–103 | `@tiptap/pm` holds the ProseMirror packages | `@tiptap/y-tiptap` has no import but is a peer of the collaboration extensions. The root `overrides` pin `@tiptap/core` and `@tiptap/pm` to 3.33.0 while the extensions are 3.35.1; check whether that pin is still needed |
| `yjs`, `y-protocols`, `y-indexeddb`, `lib0` | collaboration | 253 (116), 40 (18), 38 (13), 5 (3) | 0–2 | one maintainer for the whole Yjs family; `y-indexeddb` last released 2023-11 |
| `dexie` | offline store | 25 (17) | 0 | — |
| `@tanstack/react-router` | routing | 80 (43) | 11 | — |
| `react-hook-form`, `@hookform/resolvers`, `zod` | forms and schemas | 11, 8, 10 | 0, 12, 0 | `@hookform/resolvers` pulls types for every schema library it supports |
| `lucide-react` | icons | 330 (290) | 2 | one npm maintainer on a very high-traffic package: the release age matters most here |
| `lit`, `@lit/context` | calendar web components | 29 (25), 9 (7) | 4, 2 | deliberate architecture (`docs/architecture/calendar-react-lit.md`) |
| `docx`, `fflate` | Docs `.docx` export, zip | 1, 12 (3) | 4, 0 | `docx` already depends on `fflate` |
| `@formulajs/formulajs` | Sheets formulas | 3 (2) | 2 | — |
| `yaml` | YCSV | 4 (4) | 0 | — |
| `@atlaskit/pragmatic-drag-and-drop` | Tasks board drag and drop | 3 (3) | 3 | — |
| `react-day-picker` | date picker | 1 (1) | 5 | — |
| `sonner` | toasts | 8 (6) | 3 | — |
| `clsx`, `tailwind-merge` | class names | 3, 1 | 0 | — |
| `uqr` | 2FA QR code | 1 (1) | 0 | — |
| `tw-animate-css` | CSS animations | 1 (CSS) | 0 | CSS only, no JavaScript |
| `@wgw/openapi-types` | API types | 74 (61) | workspace | ours |

## Dev dependencies

### Heaviest trees

| Package | Unique packages below it | Note |
|---------|-------------------------|------|
| `vite-plugin-pwa` | about 245 | almost all of it is `workbox-build`: Babel, Rollup plugins, `ajv`, `terser`. The app uses `injectManifest` with its own `src/sw.ts`, so `workbox-build` only fills the precache manifest. A small Vite plugin that writes the manifest would drop most of this tree; large |
| `@chromatic-com/storybook` | about 137, almost all shared with Storybook itself | **Removed in #2845** (Chromatic is not used), with the CI job and docs. Only 3 packages actually left the lockfile: `@chromatic-com/storybook`, `chromatic`, `@neoconfetti/react` |
| `@storybook/addon-vitest` | about 89 | Storybook tests in Vitest browser mode |
| `eslint` with plugins | about 75 + 15–18 per plugin | `typescript-eslint` is shared between them |
| `@commitlint/cli` | about 67 | commit-message lint in a Husky hook. A short script against the Conventional Commits regex would do the same |
| `jscpd` | about 61 | duplicate-code ratchet, held on v4 on purpose |
| `@storybook/react-vite` | about 35 | — |
| `openapi-typescript` | about 32 | type generation |
| `@modelcontextprotocol/sdk` | about 30 | `tools/mcp-server` |

### Unused

[knip](https://knip.dev) (one-off run, not added to the repo) reports:

| Package | Workspace | Finding |
|---------|-----------|---------|
| `prop-types` | `packages/apps` dependencies | false positive: `react-swipeable-list` imports it without declaring it, and the production build fails without it |
| `@types/mdast` | `packages/apps` devDependencies | unused. Added for the Milkdown editor, which is gone. Removed in a separate PR |
| `concurrently` | root | false positive: the `dev` and `preview` scripts call it inside a quoted shell string |
| `estree` (unlisted) | `packages/apps/scripts/eslint-import-boundaries.mjs` | JSDoc type import only; comes in through `@types/estree` from ESLint |

Every other dev dependency is referenced from a config file, a script, or Storybook's `addons` list.

## Composer (`packages/api`)

No changes here. `composer.json` has 10 direct requirements and 6 dev requirements; the lockfile holds 105 production and 66 dev packages. Composer never runs install scripts from dependencies, only the root project's, and `allow-plugins` permits a single plugin (`php-http/discovery`). Installs use `composer.lock`. Composer has no release-age setting; Dependabot `cooldown` on the Composer entry would give the same delay for version updates. The largest single surface is `laravel/framework` with its Symfony components, which the API is built on.

## GitHub Actions

Found during the audit: the workflows and review-loop actions referenced 23 external actions, all by tag (`actions/checkout@v7`), none by commit SHA. Whoever controls an action's repository can move a tag to new code, which then runs in our CI with its secrets. #2849 pins every external action to a full commit SHA with the release as a comment. `tools/check-action-pins.mjs` fails CI on a new tag-pinned `uses:`, and Dependabot (now also covering `.github/review-loop/*`) bumps the SHA and comment together. This repository's own reusable workflows stay on `@main`.

## Open questions for Wouter

1. ~~`exceljs` plus `xlsx`: one spreadsheet library or both?~~ Decided 2026-12-12: keep both. They cover different formats, and SheetJS CE lacks the styles, validation, and conditional formats that `exceljs` provides.
2. `tiptap-markdown` to `@tiptap/markdown`: Markdown round-trips in Notes and Docs would need a check, so it touches visible behavior.
3. ~~Is Chromatic in use?~~ Decided 2026-12-12: no. Removed in #2845. The lockfile shrinks by 3 packages, not 137: the rest of its tree is Storybook, which stays.
4. ~~`class-variance-authority`, `remove-markdown`, `react-swipeable-list`?~~ Decided 2026-12-12: the first two are replaced in #2848; `react-swipeable-list` (with `prop-types`) stays until it breaks or list rows are reworked.
5. ~~`cooldown` for the Composer, GitHub Actions, and Docker entries in Dependabot as well?~~ Decided 2026-12-12: yes, 3 days each, in #2849.
6. ~~Pin the dependencies of the two review-loop npm installs (`@anthropic-ai/claude-code`, `ajv`)?~~ Decided 2026-12-12: both install with `--ignore-scripts` and a fixed `--before` date, in #2849. Claude Code's only install script copies its native binary from the platform package; the action links that binary itself.
7. pnpm 11 and 12 exist. This change stays on pnpm 10 because the lockfile format and settings are unchanged from 9; a later major is its own change.
