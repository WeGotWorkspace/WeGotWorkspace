# Fresh install e2e

This smoke is **not** part of `composer done-gate` or the apps done gate. It proves a release ZIP can be installed through the first-run UI.

## Local run

Build a release ZIP first (`pnpm run build`, then `node tools/build-wegotworkspace-release.mjs`). The ZIP must already contain `packages/api/vendor/`. If that directory is missing, the harness exits non-zero.

```bash
CHANNEL=zip DB=sqlite pnpm test:install-e2e
CHANNEL=zip DB=mariadb pnpm test:install-e2e
CHANNEL=docker DB=sqlite pnpm test:install-e2e
CHANNEL=docker DB=mariadb pnpm test:install-e2e
```

`CHANNEL` is `zip` or `docker`. `DB` is `sqlite` or `mariadb`. Docker cells build `docker/install/Dockerfile.runtime` locally when `WGW_INSTALL_E2E_IMAGE` is unset. They never build `docker/install/Dockerfile`.

## Upgrade from v0.1.99

`pnpm test:upgrade-e2e` (`tools/e2e-upgrade.sh`) installs the published v0.1.99 image by manifest-list digest, seeds an admin, a second user, a calendar event, a note, a task, a drive file, and a contact, then recreates the container on the same volumes. Change the baseline with `WGW_UPGRADE_FROM_IMAGE` (digest form). The default digest is at the top of the script. The host port is ephemeral unless `WGW_E2E_UPGRADE_PORT` is set.

Two current images are tested:

- The merge queue runs `upgrade-e2e` before every merge (a pull request runs it only with the `run-full-ci` label). That job builds `docker/install/Dockerfile.upgrade-target` from `packages/api` and the front controller. Composer runs with `--no-dev --ignore-platform-reqs --no-scripts`. A green job means schema migrate and the seeded rows survived. It does not mean the release ZIP upgrades cleanly.
- A push to `main` on installer paths also runs the install workflow's `upgrade` job. That job sets `WGW_UPGRADE_TO_IMAGE` to the candidate image built from the release ZIP.

Verification uses `POST /api/v1/auth/token` and sends that JWT on JMAP `Calendar/get`, `CalendarEvent/get`, `Note/get`, `FileNode/get`, `ContactCard/get`, and `Task/get`. The v0.1.99 baseline has no Task methods, so the seed creates the task with that release's REST `POST /tasks/items`; the current image reads it back with `Task/get` (the REST task routes were removed in #3170). WebDAV `PROPFIND` and CalDAV/CardDAV `REPORT` use HTTP Basic, which is the DAV login. CalDAV reports cover the default calendar (`VEVENT`), `notes-general` (`VJOURNAL`), and `tasks-inbox` (`VTODO`). Chat and DM collections stay out of the fixture. Mail is not part of the fixture.

`composer install` runs only when you set `WGW_INSTALL_E2E_DEV_COMPOSER=1` for a local tree that is not a release ZIP. CI never sets that flag.

## CI

- Push to `main` on installer paths runs all four cells and the candidate upgrade job. None of them block merge.
- A tag runs `install-gate` (`zip-sqlite`) before publish, and `install-observe` (the other three) without blocking publish.
- Promote a cell by editing the `RELEASE_GATE_CELLS` env in `.github/workflows/release.yml` after **2 consecutive** green runs on `main`, `workflow_dispatch`, or a tag. Observe cells are the other three, derived from that list. The list must not be empty (`zip-sqlite` stays in it); an empty list fails the workflow instead of skipping publish. A red run, including a red observe cell, resets that cell.
- The first-run installer does not verify `manifest.sig`. An unsigned ZIP on `main` can still complete the wizard. The updater does require a signature, and tag builds fail if the signing key or `manifest.sig` is missing.
- Run one prerelease tag (`vX.Y.Z-rc.N`) before the first stable tag. That checks `fail_on_unmatched_files` against the eight release files and confirms `:latest` does not move. Do that before a stable `vX.Y.Z`.

## Images

The build job always pushes a new amd64 image to the private package `ghcr.io/wegotworkspace/wegotworkspace-candidate` (tag `sha-<commit>`), including when a tag workflow is re-run. Cells pull that digest. After the gate, `imagetools` copies the tested amd64 digest and the arm64 digest onto `ghcr.io/wegotworkspace/wegotworkspace:<version>`. `:latest` moves only for a stable `vX.Y.Z` tag.

Cell jobs need `packages: read` and `docker login ghcr.io` with `GITHUB_TOKEN`. They do not receive repository secrets. The promote job reads `wegotworkspace-candidate` and writes `wegotworkspace`. Grant Actions access on **both** packages (package settings → Manage Actions access). Deleting old candidate versions needs the **Admin** role on `wegotworkspace-candidate`, not only write. A package first pushed with `GITHUB_TOKEN` links to this repo. The existing release package may not be linked. That setting is once, outside the workflow file. The production signing key is passed only when `sign_release` is true, which is tag builds. Path-filtered `main` builds are unsigned.

Candidate tags older than 7 days are deleted. Published releases keep their own blobs.

Edge builds (`X.Y.Z-edge.N` on `ghcr.io/wegotworkspace/wegotworkspace`) older than 14 days are deleted by the edge workflow's cleanup job (`tools/ghcr-prune-edge-images.mjs`). A version that also carries `edge`, `latest`, a release tag or any other tag is kept. The per-platform and attestation manifests of a deleted edge index go with it, unless a kept image references them. Untagged versions that no deleted edge index references are left alone. This needs the **Admin** role for Actions on `wegotworkspace` too. Run `node tools/ghcr-prune-edge-images.mjs --dry-run` with a `read:packages` token to preview.

## Re-running an old tag

Use **Re-run all jobs**. **Re-run failed jobs** skips the build job. The failed cell then looks for a ZIP artifact that expires after 1 day and a candidate digest that cleanup may have removed after 7 days.
