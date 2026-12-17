# Server support for the native client WeGotDrive

Derived from [spec.md](./spec.md). Six chunks, built one after the other.

## Goal

Same as the [spec](./spec.md#goal). Each chunk lands on its own and leaves the web apps unchanged.

## Budget

Draws from the request budget per address: a shared host may block an address above about 60 requests a minute. Displaces nothing in the browser budget; native devices get numbers of their own.

## Non-goals

- The client, the Settings screen for devices, and the push relay.
- Changes to the web apps.

## What exists

- A file's `modified` is its mtime on disk, so it is the time of the upload. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeMapper.php:25`
- `expectedBlobId` guards an update with a compare-and-swap claim. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeVersionCheck.php:65`
- The change feed is one global sequence with tombstones and a record of moves. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeDepartures.php:18`
- The event source answers at once and the client reconnects after `retry:`. `path: packages/api/app/Http/Controllers/Api/V1/Jmap/JmapEventSourceController.php:17`
- The budget header tells the browser's request governor its numbers. `path: packages/api/app/Support/TrafficBudget.php:14`
- Refresh tokens rotate within a family, with a short grace for a lost answer. `path: packages/api/app/Services/Auth/AuthTokenService.php:96`
- Passport signs in MCP clients only; its tokens are not accepted on the REST or JMAP routes. `path: packages/api/routes/ai.php:37`

## Considered

Considered: storing the client's time in a new column, next to the disk mtime — rejected, because WebDAV, downloads and zips would keep showing the upload time.
Considered: putting `modified` behind the version-check capability — rejected, because a client could then not tell an older server apart.
Considered: ending a page of changes only between two sequence numbers — rejected, because one folder copy writes more changes under one number than a page may hold.
Considered: the OAuth server that MCP uses, for native sign-in — rejected, because its tokens carry MCP scopes, are refused on JMAP, and are all revoked when an admin turns MCP off.

## Affected packages

- packages/api | docs

## Dependencies

1. `native-mtime`, `native-conditional-destroy`, `native-changes-paging` and `native-discovery` need nothing from each other. They are stacked because they edit the same capability text in the OpenAPI file and the same `FileNode/set` service.
2. `native-traffic-profile` adds its numbers to the contract test of `native-discovery`.
3. `native-auth-token` puts its endpoints in the document of `native-discovery`.

## Open decisions

None for the server. The client's spec keeps its own list.

## Invariants

- `FileNode/set` without `modified` behaves as before. A wrong change gives web uploads an odd time or refuses them. Proof: `cmd: cd packages/api && vendor/bin/phpunit --filter JmapFileNodeClientModifiedTest`
- `destroy` without `expectedBlobId` behaves as before. A wrong change stops the Drive from deleting. Proof: `cmd: cd packages/api && vendor/bin/phpunit --filter JmapFileNodeConditionalDestroyTest`
- `FileNode/changes` without `maxChanges` still answers with everything at once. A wrong change leaves the web apps with half a delta. Proof: `cmd: cd packages/api && vendor/bin/phpunit --filter JmapFileNodeChangesPagingTest`
- Walking the pages ends in the same tree as one answer, also when files change between pages. A wrong change loses a file on a synced Mac. Proof: `cmd: cd packages/api && vendor/bin/phpunit --filter JmapFileNodeChangesPagingTest`
- The refresh cookie flow of the web apps still works, and a browser answer never carries a refresh token in its body. A wrong change logs every browser out or hands the token to scripts. Proof: `cmd: cd packages/api && vendor/bin/phpunit --filter NativeSignInTest`
- After each chunk, main still works without the next chunk. Proof: `cmd: composer --working-dir=packages/api done-gate`

## Chunks

### Chunk I: Client modified time

- **id:** `native-mtime`
- **Skill:** api
- **Inputs:** mtime is the upload time — `path: packages/api/app/Services/Jmap/FileNodes/FileNodeMapper.php:25`
- **Done when:** `modified` on create and update becomes the file's mtime, more than a day ahead becomes now, and the Session advertises it. Version check and version history behave as before.
- **Verify with:** `composer --working-dir=packages/api done-gate`
- **Parallel with:** none

### Chunk J: Conditional destroy

- **id:** `native-conditional-destroy`
- **Skill:** api
- **Inputs:** the claim of a guarded write — `path: packages/api/app/Services/Jmap/FileNodes/FileNodeVersionCheck.php:65`
- **Done when:** a destroy can name the version it saw and answers `versionMismatch` per node instead of deleting a newer one.
- **Verify with:** `composer --working-dir=packages/api done-gate`
- **Parallel with:** none

### Chunk K: Paged changes

- **id:** `native-changes-paging`
- **Skill:** api
- **Inputs:** the feed and the record of moves — `path: packages/api/app/Services/Jmap/FileNodes/FileNodeDepartures.php:18`
- **Done when:** `maxChanges` is honoured with `hasMoreChanges` and a state to continue from, and the query only reads rows under the caller's roots.
- **Verify with:** `composer --working-dir=packages/api done-gate`
- **Parallel with:** none

### Chunk M: Discovery and contract version

- **id:** `native-discovery`
- **Skill:** api
- **Inputs:** public routes today — `path: packages/api/routes/api.php:101`
- **Done when:** a public document gives the workspace name, contract version, minimum client version and sign-in endpoints; the JMAP Session carries the contract version; a contract test lists the calls the client uses.
- **Verify with:** `composer --working-dir=packages/api done-gate`
- **Parallel with:** none

### Chunk L: Native clients in the traffic budget

- **id:** `native-traffic-profile`
- **Skill:** api
- **Inputs:** the push limiter — `path: packages/api/app/Http/RateLimiting/JmapPushRateLimiters.php:33`
- **Done when:** the server announces an interval and a wake jitter that grow with the number of native devices on one address, a native device has its own bucket, the docs describe sharing one address, and an office of 15 Macs with two domains each stays at or under 60 requests in any minute.
- **Verify with:** `composer --working-dir=packages/api done-gate` and the office scenario counted in the server log
- **Parallel with:** none

### Chunk H: Native sign-in

- **id:** `native-auth-token`
- **Skill:** security
- **Inputs:** refresh families — `path: packages/api/app/Services/Auth/AuthTokenService.php:96`
- **Done when:** a native client signs in with an authorization code and PKCE through the existing login page, gets both tokens in the body under a device label, refreshes with the token in the body, and the person can list and revoke devices over the API. The cookie flow is unchanged.
- **Verify with:** `composer --working-dir=packages/api done-gate`
- **Parallel with:** none

## Test plan

- [ ] Feature tests per chunk, with the refusals next to the happy path.
- [ ] Sign-in as an attacker: expired, revoked, replayed, another person's device, a missing label, a wrong verifier, a foreign redirect.
- [ ] The office scenario over HTTP against a local server.
