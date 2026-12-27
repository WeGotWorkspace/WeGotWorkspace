# End-to-end encrypted vault in Drive: key design, recovery, devices and first clients

Derived from [spec.md](./spec.md). Build chunks for the three preparation tasks of Epic #3031 (#3041, #3042, #3043) and for the later milestone "E2EE vault v1". This PR builds nothing.

## Goal

Make the vault buildable: files stored under IDs, a folder flag that turns server reading off, verifiable web code, then the vault itself (crypto core, identities and devices, membership and keys, files and names, encrypted collab, escrow, removal and wipe) in both the web app and the native files client. See spec.md for the design and the product decisions D1 to D15.

## Budget

Draws from the "E2EE vault: ready to build" milestone (#3041, #3042, #3043) and then the "E2EE vault v1" milestone. Displaces: server content indexing, version diffs, MCP access, server zip and thumbnails, dedup and y-indexeddb persistence for vault folders only. Adds per vault request one key store read (cached in the client per session) and one name list call per vault opened. Web bundle: the post-quantum code (X-Wing, ML-DSA) is loaded only when a vault is opened, not in the main bundle.

## Non-goals

- See spec.md, Non-goals.

## What exists

- Drive storage keys are the visible path. `path: packages/api/app/Storage/StoragePaths.php:58` (`virtualToStorageKey`)
- File nodes already have a stable `node_id` and a `parent_node_id`. `path: packages/api/database/migrations/wgw/2026_08_13_000220_wgw_create_jmap_file_nodes.php:18`, `:22`
- Collab runs as PHP request and response over a WebRTC mesh with HTTP signaling, with no Yjs server process. `path: packages/api/app/Services/Collab/DocCollabSignalingService.php:19`
- The HTTP mailbox checks shape, size and rate of Yjs updates and never decodes them; it refuses updates from read peers. `path: packages/api/app/Services/Collab/CollabYjsMailbox.php:20`, `:34`
- Awareness is not relayed over HTTP. `path: packages/api/app/Services/Rtc/Signaling/RtcSignalingPolicy.php:94`
- Collab room ids encode the path; peers store the plaintext path. `path: packages/api/app/Services/Rtc/RoomIdCodec.php:12`, `packages/api/database/migrations/wgw/2026_11_21_000955_wgw_collab_peers_room_path.php:22`
- Collab saves send rendered text plus the full Yjs state, framed. `path: packages/apps/src/lib/collab/docs-collab-server-io.ts:206`, `packages/api/app/Services/Collab/FramedPayload.php:9`
- The server writes the sidecar as opaque bytes, then indexes the text and records a version. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:214`, `:232`
- `doc_yjs_state` holds hashes only. `path: packages/api/database/migrations/wgw/2026_10_18_000650_wgw_create_doc_yjs_state.php:31`
- The browser picks y-indexeddb or memory for a collab room per storage policy. `path: packages/apps/src/lib/collab/collab-room-backend.ts:15`
- A localStorage registry keeps pending room paths. `path: packages/apps/src/lib/collab/docs-collab-pending-registry.ts:1`
- Sheets gzip the sidecar on the client. `path: packages/apps/src/lib/collab/collab-sidecar-gzip.ts:1`
- Comment threads are plaintext VJOURNAL with an anchor quote. `path: packages/api/app/Services/Docs/DocsThreadRepository.php:82`
- MCP `docs_read` and `docs_write` read and write plaintext. `path: packages/api/app/Mcp/Tools/DocsReadTool.php:61`, `packages/api/app/Mcp/Tools/DocsWriteTool.php:86`
- Server reads of file bytes listed by #3042 (content search, version diffs, MIME sniffing, blob reuse, chat image checks, MCP, zip). `path: packages/api/app/Services/Search/SearchIndexerService.php:349` (the issue cites `:473` at an older commit)
- The CSP is enforcing with `script-src 'self' 'wasm-unsafe-eval'`, and the served shell has no inline script. `path: packages/api/app/Support/SecurityHeaderPolicy.php:40`, `packages/api/app/Support/WebRootDeny.php:144`
- The service worker precaches the build with Workbox. `path: packages/apps/src/sw.ts:3`
- The device storage policy has profiles (`own`, `shared`) and a per-app `maxFileSizeBytes`. `path: packages/apps/src/lib/offline/core/storage-policy.ts:30`, [storage-policy.md](../../../docs/architecture/storage-policy.md)
- The native client signs in with PKCE and has a device row whose sign-out stops it at once. [native-clients.md](../../../docs/architecture/native-clients.md)
- Guests are users with `origin = guest` and sign in by email link. [2840 spec](../2840-external-guests/spec.md)
- Product decisions D1 to D7, and D8 to D15 (the answers to Q1 to Q8). [#3040 comment of 2026-12-27](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3040)
- Incremental collab saves (#2446) are specified but not built, and keep the server Yjs-blind. `path: .agents/specs/2446-incremental-collab-saves/spec.md:16`

## Considered

Considered: the existing Drive share model and the collab ticket plus update guard (kept: write rights stay server-enforced, the vault adds keys, not a second permission system); the #349 design (kept the envelope, key store, epochs, progressive enrolment and recovery step; dropped password-derived keys, WebDAV placeholders and the readable client index, see spec.md "Taken over from #349").

Also considered and rejected:

- A key derived from the account password: rejected because SSO users and guests have no password and a server copy under a password can be guessed offline. Device keys plus a random recovery key instead.
- Classical X25519 only, adding post-quantum later: rejected, the programme was triggered by elliptic-curve weaknesses and wrapped keys stored now could be opened later.
- A home-made hybrid combiner: rejected for X-Wing inside HPKE.
- Document keys derived from the vault key (HKDF over node id): rejected, a rotation would silently change the key under existing snapshots; a wrapped random key with a generation is explicit.
- Distributing the document key between peers over WebRTC (#340): rejected, a member editing alone could not open the document.
- A blind index for name search: rejected by D3.
- Hiding sizes with padding: not in v1 (D3), spec Q10.
- An isolated origin (a separate vault subdomain) for vault screens: not chosen, it does not help against served code, which is the real risk; #3043 tooling does.
- Starting the vault in the native client only (#3043 option D): rejected by D2.

## Affected packages

- packages/api
- packages/apps
- packages/openapi-types
- native files client (`files-client`, other repository)
- release tooling and a browser extension (new)
- docs

## Dependencies

1. #3041 (files under an ID) and #3042 (folder flag without server reading) can start now, in parallel. Neither depends on an open question.
2. #3043 (verifiable web code) can start now, in parallel; it does not touch Drive.
3. The product lead signs off D1 (recovery) before this spec merges.
4. Milestone "E2EE vault v1" starts after #3041, #3042 and #3043 are closed. Its first chunk is the crypto core; identities and devices next; then membership and keys; then files and names, collab, escrow and removal in parallel; native client work follows each server and web chunk it uses.

## Open decisions

The product questions Q1 to Q8 were decided by the product lead on 2026-12-27 and are now D8 to D15 in spec.md. Q9 and Q13 block only the chunk named; #3041, #3042 and #3043 are not blocked. Q10 to Q12 are later work and block nothing.

- [ ] Q9 Crypto libraries per platform and their audit status. Blocks `v-crypto-core`.
- [ ] Q13 The vault name in push notifications. Blocks `v-collab` (push wording only; the bell is decided).
- [x] D1 to D7: decided by the product lead on 2026-12-27 (spec.md, Product decisions). D1 still needs the formal sign-off on this PR.
- [x] D8 to D15 (were Q1 to Q8): decided by the product lead on 2026-12-27. They add `v-convert`, on-demand decryption in `v-native`, the strict vault setting and the creation setting in `v-membership`, and neutral mention notifications in `v-collab`.

## Invariants

- Files outside vaults keep their paths, renames, moves, shares, stars and search after #3041. A wrong migration loses a link between a node and its bytes. Proof: `path: packages/api/tests/Feature/Drive/StorageByNodeIdMigrationTest.php` assertion `test_every_node_resolves_to_its_bytes_after_migration` (new), and `cmd: pnpm test:api-done-gate`.
- After #3041 the files disk holds no user-visible name. A path left in a storage key leaks names to backups. Proof: `path: packages/api/tests/Feature/Drive/StorageKeysHoldNoNamesTest.php` assertion `test_no_storage_key_contains_a_node_name` (new).
- A folder without the #3042 flag behaves exactly as today: search, diffs, sniffing, dedup, chat checks, MCP and zip. Proof: `cmd: pnpm test:api-done-gate`.
- In a folder with the #3042 flag the server never reads file bytes. A feature that still reads them shows garbage or leaks. Proof: `path: packages/api/tests/Feature/Drive/OpaqueFolderTest.php` assertion `test_no_feature_reads_bytes_in_an_opaque_folder` (new; one case per feature in #3042).
- The release build is reproducible and every script has SRI. A non-deterministic build makes the manifest unverifiable. Proof: `cmd: pnpm --dir packages/apps build:verify` (new; builds twice and compares hashes, checks SRI on every script and style in `index.html`).
- A decrypted copy made for another app is never deleted while open or with an upload pending; saves are uploaded as new versions; a changed leftover at client start is uploaded (or kept as a conflict version) before it is deleted; otherwise the copy is removed after close or the timeout. A copy that stays makes the device rule false; one deleted too early loses edits. Proof: `cmd: files-client test suite, case "vault open-in-app copy is removed after close, after timeout and after a crash"` (new, native client repository).
- Converting a folder creates the vault first, ends every share below it, refuses plain writes while it runs, replaces each file conditionally, deletes a file's old versions and derived data only after its vault version is stored, encrypts Docs sidecars and comment threads, and resumes on another device after an interruption. Proof: `path: packages/api/tests/Feature/Vault/VaultConversionTest.php` assertion `test_conversion_leaves_no_share_version_or_derived_data` (new).
- No vault plaintext reaches IndexedDB, localStorage, the service worker cache or y-indexeddb in the browser. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` (extended with a vault domain that must write nothing durable), and `path: packages/apps/e2e/vault-no-plaintext-at-rest.spec.ts` assertion `vault session leaves no sentinel in any browser store` (new).
- The server stores no vault name or content in plaintext. Proof: `path: packages/api/tests/Feature/Vault/VaultSentinelTest.php` assertion `test_no_table_or_disk_file_contains_the_sentinel` (new; a client fixture uploads a file, a doc save and comments with a sentinel name and body; every table and the disk are searched).
- Keys are wrapped only for members whose membership entry verifies. A client that trusts the server's member list wraps for an injected member. Proof: `path: packages/apps/src/lib/crypto/vault-membership.test.ts` assertion `refuses to wrap for an unsigned member` (new).
- Keys are wrapped for escrow only when a vault manager signed that escrow key into the vault's chain, and resets are accepted only with the escrow signing key the chain also pins. A client that trusts the directory's escrow key wraps every epoch for a key the server planted. Proof: `path: packages/apps/src/lib/crypto/vault-escrow.test.ts` assertion `refuses to wrap for an escrow key the chain does not name` (new).
- An epoch without a wrap for every enrolled member, and for the chain's escrow key when escrow is on and not paused, is refused; a paused vault rotates without one. Proof: `path: packages/api/tests/Feature/Vault/VaultEpochTest.php` assertion `test_an_epoch_missing_a_member_wrap_is_refused` (new).
- Device approval encrypts only to the authenticated transfer key, and rotation seals only to transfer keys the key log lists as remaining. Proof: `path: packages/apps/src/lib/crypto/device-approval.test.ts` assertion `a key revealed after the nonce that does not match the commitment is refused` (new).
- A removed member gets no key for content written after removal. Proof: `path: packages/apps/src/lib/crypto/vault-rotation.test.ts` assertion `content after removal uses an epoch the removed identity cannot unwrap` (new).
- Collab for non-vault documents is unchanged. Proof: `path: packages/apps/src/lib/collab/docs-collab-persistence.test.ts` (unchanged, must stay green) and `cmd: pnpm test:apps-done-gate`.
- Every chunk leaves main working without the next one; vault UI stays behind a feature flag until `v-native` and `v-collab` land. Proof: `cmd: pnpm test:api-done-gate && pnpm test:apps-done-gate`.

## Chunks

### Chunk P1: Store Drive files under an ID (#3041)

- **id:** `p1-storage-by-id`
- **Skill:** api, testing
- **Inputs:** storage key from the path — `path: packages/api/app/Storage/StoragePaths.php:58`; node ids exist — `path: packages/api/database/migrations/wgw/2026_08_13_000220_wgw_create_jmap_file_nodes.php:18`; the tables that hold paths are listed in #3041.
- **Done when:** #3041 acceptance criteria hold: the files disk holds no user-visible names, names live in one table; the migration is chunked and resumable (shared hosting); collab sidecars follow the node id. Spec section 11.
- **Verify with:** `pnpm test:api-done-gate`; the two #3041 invariants above.
- **Parallel with:** `p2-opaque-folder`, `p3-verifiable-web`

### Chunk P2: A folder without server-side reading (#3042)

- **id:** `p2-opaque-folder`
- **Skill:** api, security, testing
- **Inputs:** the server reads listed in #3042, for example `path: packages/api/app/Services/Search/SearchIndexerService.php:349`; collab save indexing — `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:232`; MCP reads — `path: packages/api/app/Mcp/Tools/DocsReadTool.php:61`.
- **Done when:** #3042 acceptance criteria hold; in addition, collab saves in a flagged folder skip indexing and keep versions as whole blobs, and MCP tools refuse flagged nodes with a clear error. Spec D7 and section 9.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Drive/OpaqueFolderTest.php`; `pnpm test:api-done-gate`.
- **Parallel with:** `p1-storage-by-id`, `p3-verifiable-web`

### Chunk P3: Verifiable web code (#3043)

- **id:** `p3-verifiable-web`
- **Skill:** security, document
- **Inputs:** enforcing CSP without inline script — `path: packages/api/app/Support/SecurityHeaderPolicy.php:40`; Workbox precache — `path: packages/apps/src/sw.ts:3`.
- **Done when:** reproducible build of `packages/apps` checked in CI; SRI on every script and style; a release manifest signed with the release key and recorded in a public transparency log; a verification extension (Chromium and Firefox) and a CLI that check a running instance against the logged manifest; the approach documented for customers. Spec section 10. This is the recommendation; the review of this PR may change it, and #3043 is updated first if so.
- **Verify with:** `pnpm --dir packages/apps build:verify`; the CLI run against a staging instance reports a match, and reports a mismatch after one byte of a served script is changed.
- **Parallel with:** `p1-storage-by-id`, `p2-opaque-folder`

### Chunk V1: Crypto core (E2EE vault v1)

- **id:** `v-crypto-core`
- **Skill:** security, testing
- **Inputs:** algorithms and envelope — spec section 1; hierarchy — spec section 2; library choice — Open decisions Q9.
- **Done when:** `packages/apps/src/lib/crypto/` offers HPKE with X-Wing, composite Ed25519 + ML-DSA-65 signatures, AES-256-GCM segmented streams, the envelope format and the key store formats; the same test vectors pass in the web core and the native client; the post-quantum code is a lazily loaded chunk.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/crypto`; shared vector suite in the native client.
- **Parallel with:** none

### Chunk V2: Identities, devices, recovery and the key log

- **id:** `v-identity`
- **Skill:** api, apps-ui, security, testing
- **Inputs:** spec sections 3 and 5; device rows for native clients — [native-clients.md](../../../docs/architecture/native-clients.md); storage profiles — `path: packages/apps/src/lib/offline/core/storage-policy.ts:30`.
- **Done when:** enrolment with the blocking recovery key step; device keys per platform; device approval by QR fingerprint or a commit-then-reveal short code; recovery through the recovery key pair and the sealed server copy; the browser device registry; the per-organisation key log with signed entries, one-head compare-and-set, head checks and pinning; safety numbers; signed "device added" (with the transfer key and label) and "device removed" entries; the person confirms lost devices from a list built only from signed log fields before every rotation, including after recovery; an identity reset retires every pre-reset device; unwrap-only keys are never pruned in v1; identity rotation on device removal, signed by the old and new key, sealed to the transfer keys of the remaining devices as computed from the log, carrying rotated-away KEM keys unwrap-only, with the recovery copy re-sealed and, for escrow admins, the escrow key rotated.
- **Verify with:** `pnpm test:api-done-gate`; `pnpm test:apps-done-gate`; e2e enrolment, second device approval and recovery.
- **Parallel with:** none

### Chunk V3: Vault membership, keys and sharing

- **id:** `v-membership`
- **Skill:** api, apps-ui, security, testing
- **Inputs:** spec sections 2, 4 and 7.
- **Done when:** vault creation, open to any member unless an organisation setting limits it to admins or named people (D13), with no plan gate in SaaS; no shares on nodes inside a vault (D11); the per-vault "native client or verified browser only" setting, off by default, with the web app's extension check and the message to use the app or install the extension (D12); signed membership chain with one-head compare-and-set and signatures checked against the key current at that log position; the generic key store; epochs with the chain and a complete wrap set; progressive enrolment; guest members; internal links and the "request access" flow; removal with lazy rotation by compare-and-set; vault settings.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/crypto/vault-membership.test.ts src/lib/crypto/vault-rotation.test.ts`; `pnpm test:api-done-gate`.
- **Parallel with:** none

### Chunk V4: Files, names and search

- **id:** `v-files`
- **Skill:** api, apps-ui, workspace, testing
- **Inputs:** spec sections 11 and 12; storage by ID from `p1-storage-by-id`; the folder flag from `p2-opaque-folder`.
- **Done when:** upload and download with segmented encryption over the chunked upload API; whole-blob versions; encrypted names and metadata; the name list endpoint; local name search merged into the search UI; vaults absent from WebDAV; the browser's own viewer and download with a warning (D8); move out and copy between vaults. Moving a file in uses the per-file path of `v-convert`.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Vault/VaultSentinelTest.php`; e2e `vault-no-plaintext-at-rest.spec.ts`.
- **Parallel with:** `v-collab`, `v-escrow`, `v-wipe`

### Chunk V5: End-to-end encrypted co-editing

- **id:** `v-collab`
- **Skill:** workspace, api, security, testing
- **Inputs:** collab today — spec section 9 and What exists (mailbox, room ids, saves, backends, pending registry, gzip); #2446 keeps the server Yjs-blind — `path: .agents/specs/2446-incremental-collab-saves/spec.md:16`.
- **Done when:** document keys with generations; encrypted sync, awareness and mailbox payloads; node-id room ids and `room_path`; encrypted sidecar and body saves; memory-only rooms and no pending registry for vaults; in-session rollback check; MCP refusal; comments, suggestions and mentions encrypted with the document key, the mentioning client naming the mentioned users, and the neutral mention notification "You were mentioned in a document in vault X" worded on the device (D9; push wording per Q13). Split into a pure lib part (frame encryption, key generations) and an orchestrator part, per [collab-hooks.md](../../skills/workspace/collab-hooks.md).
- **Verify with:** `pnpm test:apps-done-gate`; e2e two members co-edit a vault Doc and a vault Sheet over data channels and over the HTTP fallback, and the sentinel test finds nothing on the server.
- **Parallel with:** `v-files`, `v-escrow`, `v-wipe`

### Chunk V6: Organisation escrow

- **id:** `v-escrow`
- **Skill:** api, apps-ui, security, testing
- **Inputs:** spec section 6.
- **Done when:** escrow seed creation on an admin's device with the offline kit, deriving the escrow key pair and the escrow signing key pair; the seed wrapped for every escrow admin; escrow admins, added and removed; seed rotation on admin removal or a lost kit; both escrow fingerprints signed into each vault's membership chain by a manager; identity resets counter-signed with the escrow signing key over the account and new public keys, and accepted automatically only where the chain pins that signing key (D15); with fingerprint display and a blocking warning on change; escrow wraps per vault with the default on; turning escrow off deletes the wraps; recovery of a reset identity; member-visible log entries for every escrow use.
- **Verify with:** `pnpm test:api-done-gate`; e2e recovery of a member who lost every device and the recovery key.
- **Parallel with:** `v-files`, `v-collab`, `v-wipe`

### Chunk V7: Removal signal and local wipe

- **id:** `v-wipe`
- **Skill:** api, workspace, testing
- **Inputs:** spec section 8; the offline wipe — `path: packages/apps/src/lib/offline/core/offline-wipe.ts:140` (`wipeOfflineAccountData`).
- **Done when:** the server's "removed" answer for vault requests; the web client drops keys and memory; the native client deletes its ciphertext store and keys and confirms; the same after device removal, sign-out everywhere and a disabled account.
- **Verify with:** `pnpm test:apps-done-gate`; native client test of the wipe.
- **Parallel with:** `v-files`, `v-collab`, `v-escrow`

### Chunk V8: Native files client

- **id:** `v-native`
- **Skill:** security, testing
- **Inputs:** spec sections 5 and 8; the native contract — [native-clients.md](../../../docs/architecture/native-clients.md).
- **Done when:** the crypto core vectors pass; Keychain or Keystore device keys; offline ciphertext store under the device storage policy; thumbnails, Quick Look, Spotlight and Windows Search indexing off for vault folders; File Provider ciphertext placeholders with decryption on demand into a short-lived, backup-excluded copy; saves by the other app uploaded as new versions; the copy removed only when no app has it open and no upload is pending, with a timeout after that; changed leftovers at client start uploaded or kept as a conflict version before deletion (D8); `NativeContract::VERSION` raised so old clients skip vault nodes.
- **Verify with:** the native client's test suite; a manual check that no vault name or content appears in Spotlight or the thumbnail cache, and that no decrypted copy is left after a file is closed.
- **Parallel with:** follows `v-identity`, `v-membership` and `v-files`

### Chunk V9: Turning a folder into a vault

- **id:** `v-convert`
- **Skill:** api, apps-ui, workspace, security, testing
- **Inputs:** spec D11 and D14; the folder flag from `p2-opaque-folder`; version blobs — `path: packages/api/app/Services/Versions/VersionBlobs.php:33` (blob keys under `versions/<documentId>/`); backup expiry from WeGotWorkspace/saas-infra#38 and Epic #3030.
- **Done when:** the vault (epoch 1, membership chain from the folder's current members, escrow signed in) created before any file is encrypted; a confirm dialog that lists every share below the folder and ends them; the folder marked "converting" so plain writes get a conflict and writers keep a local copy, plus If-Match on each replace; client-side encryption of every file with visible progress, chunked and resumable on any member's device; Docs and Sheets rewritten into the vault collab format and their threads encrypted and keyed by node id; per file, old versions and search, AI and thumbnail data deleted only after the vault version is stored (the dialog said so first); server reading off per converted node and for the folder at the end; the dialog states when backup copies expire; the same flow per file when a file is moved into a vault.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Vault/VaultConversionTest.php`; e2e conversion interrupted halfway and resumed on a second device.
- **Parallel with:** follows `v-files`, `v-collab` and `v-escrow`; parallel with `v-wipe`

### Chunk V: Cross-chunk verify

- **id:** `v-verify`
- **Skill:** testing, security
- **Inputs:** [multitask-verifier.md](../../skills/developer/multitask-verifier.md).
- **Done when:** verifier `PASS` or `PASS_WITH_NITS`, the sentinel tests pass, and the parent ran the [done checklist](../../skills/developer/done-checklist.md).
- **Verify with:** `pnpm test:api-done-gate && pnpm test:apps-done-gate`
- **Parallel with:** none

## Test plan

- [ ] Shared crypto test vectors for every primitive and format, run in the web core and the native client.
- [ ] Sentinel tests on the server (every table, the files disk, logs) and in the browser (every store).
- [ ] Membership and rotation tests that run against a hostile server fixture: an injected member, a removed entry in the key log, an old snapshot served again.
- [ ] e2e: enrolment, device approval, recovery key, escrow recovery, removal and wipe, co-editing over WebRTC and over the HTTP fallback.
- [ ] Non-vault regression: `pnpm test:api-done-gate`, `pnpm test:apps-done-gate`.

## Doc updates (only if user wants)

- `docs/architecture/vault.md` when `v-crypto-core` starts, stating the design as decided and linking this spec folder.
- A customer-facing security page: what the vault protects against, escrow, and how to verify the web code.
