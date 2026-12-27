Source: #3040 (body-hash: c1df8a23)

# End-to-end encrypted vault in Drive: key design, recovery, devices and first clients

Technical translation of #3040 (Epic #3031, milestone "E2EE vault: ready to build"). It also answers every question of #3047 (how vault files are kept on devices) and chooses the approach that #3043 (verifiable web code) asks for. Written against `origin/main` on 2026-12-27. Design only: the PR that adds these files changes no code. Building is the later milestone "E2EE vault v1".

The product decisions in this spec were taken by the product lead on 2026-12-27: D1 to D7 before the spec was written, and D8 to D15, the answers to the spec's first eight open questions, after review (both in comments on #3040). They are marked **Decided by product lead 2026-12-27**. Everything else is a technical default chosen here and open to review; the remaining technical questions are in [Open questions](#open-questions).

## Goal

A vault is a Drive folder whose file contents and file names only its members can read. WeGotWorkspace (the SaaS operator, or the host of a self-hosted install) stores and relays ciphertext and never holds a key that opens it. Members work in the web app and in the native files client from day one, can co-edit Docs and Sheets live inside the vault, can recover from a lost device, and, when the vault's admin left organisation escrow on, the organisation can recover a member who lost everything.

In one paragraph: every file version gets a random content key. Content keys are wrapped by the vault key of the current epoch. Vault keys are wrapped for each member's identity key, a hybrid ML-KEM-768 + X25519 key pair, and, when escrow is on, for the organisation's escrow key. Each device holds the member's identity private keys encrypted under a key that never leaves the device. A random personal recovery key opens a server-held copy of the identity private keys. Names are encrypted with the vault key; sizes and the tree stay visible. Docs and Sheets in a vault exchange encrypted Yjs updates; the server relays and stores opaque bytes.

## Non-goals

- Building any of it (#3040 non-goal).
- Calendars, contacts, notes, chat and mail in a vault (#3031 out of scope).
- Server-side encryption at rest with a key we hold: Epic #3030.
- Public links with the key in the URL fragment, and controlled public links (later; see D6).
- Content search inside a vault (later, client-side encrypted index; see D3).
- Turning a vault back into a plain folder (#348). Turning an existing folder into a vault is in v1 (D14).
- Hiding file sizes, the folder tree, timestamps the server sets, or who is a member.
- Defending a device that is unlocked and in use by an attacker, or a member who copies what they can read (the "analog hole"). Both stay outside the threat model, as #349 stated.

## Affected packages

- `packages/api`: key directory and transparency log, device registry for browsers, vault membership and key store tables and endpoints, vault node rules (no WebDAV, no server reading), collab room rules for vault documents, MCP refusals, OpenAPI.
- `packages/apps`: crypto core (`lib/crypto/`), enrolment, unlock, recovery and device approval UI, vault upload/download, name decryption and local name search, encrypted collab transport and saves, escrow admin UI, verification of the running build.
- Native files client (repository `files-client`): the same crypto core and key formats, offline ciphertext store, OS integration rules.
- Release tooling: reproducible build, signed release manifest, browser verification extension (#3043).
- `docs`: an architecture doc `docs/architecture/vault.md` when building starts (not in this PR).

## Threat model

| Attacker | Protected? | How |
|---|---|---|
| Someone with the server's disks, database or backups (including us) | Yes: contents and names | Only ciphertext and wrapped keys are stored. No key that opens them is on the server. |
| The operator running modified server code that is not served to clients (API, collab relay, storage) | Yes: contents and names. No: availability, metadata (sizes, tree, times, who and when) | Clients verify signatures on keys, memberships and the vault's escrow key (sections 3, 4 and 6). A key seen for the first time is trusted on first use until someone compares safety numbers or the escrow fingerprint, so a server that plants a key before anyone compares is caught only by that comparison. Rollback and dropping of messages are only partly detectable (sections 9 and 11). |
| The operator serving modified web app code | Only for members who verify the build (section 10) or use the native client | #3043. In the browser this is the weakest point and is said so in the product. |
| A removed member | Only for files added after removal | Lazy rotation (D5). What they could read before stays possibly copied. |
| A lost or stolen device, locked | Yes | Local data is ciphertext under a device key in Keychain or Keystore (D4). |
| A device unlocked and in use by an attacker | No | Non-goal. |
| The employer | No, when escrow is on | Escrow is the organisation's key (D1). With escrow off, the employer cannot read the vault either. |

## Product decisions

### D1. Recovery: personal recovery key plus per-vault organisation escrow, default on

**Decided by product lead 2026-12-27.** Each member has a personal recovery key. Per vault, the admin who sets it up chooses whether the organisation holds an escrow key; the default is on. WeGotWorkspace never holds a key, in SaaS or self-hosted.

What it means:

- A member who loses every device can recover alone with their recovery key.
- A member who also lost the recovery key can be recovered by the organisation, but only for vaults with escrow on. In a vault with escrow off, that member's access is lost for good; the other members still have the files.
- With escrow on, the vault protects against us, not against the employer. The vault settings say so in one line.

Mechanics are in section 5 and section 6. The product lead must sign off this choice before the spec PR is merged (#3040 acceptance criterion).

### D2. First clients: web app and native files client at the same time

**Decided by product lead 2026-12-27.** Both clients get the vault in v1. Consequence: #3043 (verifiable web code) is on the critical path. The approach chosen for #3043 is in section 10 and is a recommendation for review.

### D3. Names hidden, sizes and tree visible, name search on the client

**Decided by product lead 2026-12-27.**

- File and folder names are encrypted. This needs #3041 (files stored under an ID).
- Sizes and the tree (which node is in which folder) stay visible in v1.
- Name search keeps working: the client (web and native) loads the vault's encrypted name list, decrypts it in memory, searches locally, and shows the hits merged with server results in the one search UI.
- No readable names are written to disk in the browser.
- No blind index and no searchable encryption.
- Content search inside a vault comes later as a client-side index. Today's server content indexing does not apply to vault files.

### D4. Devices: ciphertext offline in native clients, online only in the browser

**Decided by product lead 2026-12-27**, and refined the same day by D8 (opening vault files in other apps). The rule for every vault client:

> Vault content is readable on a device only while a member has it open, and the client removes that copy afterwards.

- Native clients may keep vault files offline, as ciphertext only. The device key lives in Keychain with Data Protection (Apple) or Keystore (Android). Files are decrypted when a member opens them, in memory or, for another app, into a short-lived copy (D8).
- Thumbnails, Quick Look previews, Spotlight and Windows Search indexing are off for vault folders. The File Provider (or its Windows counterpart) keeps only ciphertext placeholders for closed files.
- The browser has no offline vault in v1: online only.
- A removed member's client wipes its local vault copy at the next contact with the server.
- Said honestly to customers: copies that another app makes by itself while a file is open (autosave, crash recovery) are outside the client's control and are protected by the device's disk encryption, as for any end-to-end encrypted drive.

How each client meets the rule is in section 8.

### D5. Removing a member: lazy rotation

**Decided by product lead 2026-12-27.** Server access ends at once. The vault gets a new key for files added or changed later; existing files keep their key. A "re-encrypt everything" action, run on a remaining member's device, is a later feature. The product says honestly that a former member may have kept what they could read.

### D6. Links: internal links by file ID only

**Decided by product lead 2026-12-27.** Internal links (by node ID) work in v1. They grant nothing: a non-member who opens one sees "request access". No public links with the key in the URL fragment in v1; outsiders are added as guest members. Controlled public links (expiry, password, admin overview) come later.

### D7. What a vault does without in v1, and the one exception

**Decided by product lead 2026-12-27.** A vault does without: content search, version diffs, AI and MCP tools, server-made zip downloads and thumbnails, and dedup by hash. Versions are kept as whole encrypted blobs.

Exception: **live co-editing of Docs and Sheets is in v1, end-to-end encrypted.** Yjs updates and snapshots are encrypted on the client; the collab server only relays and stores opaque bytes. This moves E2EE collaboration (ISMS ACT-83) from "later" into vault v1. Design in section 9.

### D8. Opening vault files in other apps (was Q1)

**Decided by product lead 2026-12-27.**

- **Native client:** exposes vault files to other apps (Finder, Explorer, Word and so on) on demand. Closed files are ciphertext placeholders. Opening one decrypts it into a short-lived copy in an app-private folder excluded from backups. When the other app saves, the client encrypts the copy and uploads it as a new vault version (new content key, section 12). The client removes the copy only when no app has it open and no upload is pending; the short timeout applies only then. A leftover found at client start (after a crash) is uploaded first if it changed since it was decrypted, or kept as a conflict version, and only then deleted. Spotlight and Windows Search indexing and thumbnails stay off for vault folders. This is why D4's rule speaks of "while a member has it open".
- **Browser:** vault files open in the app's own viewer. Downloading is an explicit action with a warning that the file then lives outside the vault.
- A per-vault strict mode "own viewer only" may come later.

### D9. Comments, suggestions and mentions in vault Docs and Sheets (was Q2)

**Decided by product lead 2026-12-27.** They are encrypted with the document key. The server learns only that a member was mentioned (the mentioning client names the mentioned users) and sends a neutral notification: "You were mentioned in a document in vault X". The client decrypts the text when the member opens it. Details in section 9.

### D10. Escrow recovery needs one admin (was Q3)

**Decided by product lead 2026-12-27.** One escrow admin can recover a member in v1. Every use is shown to the members of that vault. Approval by two admins may come later as an option.

### D11. No separate sharing inside a vault (was Q4)

**Decided by product lead 2026-12-27.** Subfolders and files in a vault cannot have their own shares or members; a smaller group means a separate vault. Turning an existing folder into a vault first ends every share on its subfolders and files, after a confirm dialog that lists them (D14).

### D12. "Native client or verified browser only" per vault (was Q5)

**Decided by product lead 2026-12-27.** A vault setting, off by default, that allows only the native client or a browser with the verification extension (#3043). A plain browser that opens such a vault is told to use the app or install the extension. Section 10.

### D13. Who may create a vault (was Q6)

**Decided by product lead 2026-12-27.** Any member may create a vault. An organisation setting lets admins limit that to admins, or to people they name. In SaaS, vaults are free for everyone, with no plan gate or limit.

### D14. Turning an existing folder into a vault (was Q7)

**Decided by product lead 2026-12-27.** Allowed in v1:

1. Shares below the folder end first, after the confirm dialog of D11.
2. The converting device encrypts every file, with visible progress; the work is chunked and resumable (shared-hosting constraint).
3. Old versions are deleted. The dialog says so beforehand, so people can save them first.
4. Search, AI and thumbnail data for those files is removed on the server.
5. The dialog states when backup copies expire (#38): until then the server's backups still hold the old plaintext.

How it runs (technical):

- **The vault exists before any file is encrypted.** The converting device creates epoch 1 and the membership chain from the people who have access to the folder (progressive enrolment for those without keys), with escrow on by default and both escrow fingerprints signed into the chain. The confirm dialog names members who have not set up vault keys yet: they cannot open converted files until they do. A device that resumes the conversion uses that vault key from the key store.
- **No write is lost.** From the start the server marks the folder "converting" and refuses plain writes to nodes in it with a conflict; open plain Docs and Sheets rooms close, and a pending offline save or upload stays on the writer's device as a local copy, not discarded. Each replace is also conditional on the version that was encrypted (If-Match); if the file changed anyway, it is encrypted again.
- **Per file, in this order:** encrypt and store the vault version (a Doc or Sheet is rewritten into the vault collab format: encrypted body, encrypted sidecar, document key; its comment threads are encrypted with the document key and re-keyed by node id); encrypt its name; replace the current version; only then delete its old versions and derived data. An interruption never loses history that was not yet replaced.
- **Server reading** (#3042 flag) is off for each node as soon as it is converted, and for the whole folder when the conversion ends; unconverted nodes stay readable as today until then.

Moving a single file into a vault works the same way, per file.

### D15. A reset identity is accepted automatically (was Q8)

**Decided by product lead 2026-12-27.** An identity recovered through escrow by an admin is accepted by other members' clients automatically. They see a notice naming who recovered it and the position of the reset in the key log (the date shown next to it comes from the server and is marked as such), backed by the signed key log. Strict vaults (D12) may require confirmation later.

How this stays safe against a modified server (technical, sections 3 and 6): the reset entry names the account and the new identity public keys, and is counter-signed with the escrow signing key, which comes from the same seed as the escrow key a manager signed into the vault's chain. A client accepts the reset automatically only in vaults whose chain names both that escrow key and that escrow signing key and whose escrow is not paused, and only after verifying the counter-signature with the signing public key whose fingerprint is in that vault's chain, never with a key the directory currently publishes. It then moves the pin of the named account only. In a vault with escrow off or paused, or that names another escrow key, the recovered member is not accepted automatically and waits for a manager to re-invite them, as for any escrow-off vault. Acceptance moves the pin to the new key, clears a "verified" mark from an earlier safety-number comparison, and shows the notice; members can compare safety numbers again.

## Technical design

### 1. Algorithms

Technical defaults, not product choices. Hybrid post-quantum from the start, because this programme was triggered by reported weaknesses in elliptic-curve cryptography: every public-key operation must stay safe if either the classical or the post-quantum half breaks.

| Use | Algorithm | Why |
|---|---|---|
| Key encapsulation (wrapping a key for a person, a device or the escrow key) | HPKE (RFC 9180) base mode with the hybrid KEM X-Wing (ML-KEM-768 + X25519, `draft-connolly-cfrg-xwing-kem`), HKDF-SHA256, AES-256-GCM | One standard combiner instead of a home-made one; secure if either ML-KEM-768 or X25519 holds. |
| Signatures (identity keys, device approvals, membership changes, key-log entries) | Composite Ed25519 + ML-DSA-65: both signatures are made, both must verify | Same "either half holds" rule as the KEM. Signatures are not at risk from "store now, decrypt later", but a forged membership change would be, at the time it is made. |
| Content, names, Yjs updates, key wrapping under a symmetric key | AES-256-GCM | Native in WebCrypto, CryptoKit and Android; 256-bit keys keep a margin against quantum search. |
| Key derivation from a random secret | HKDF-SHA256 | All secrets in this design are random 256-bit values, never passwords (section 5), so no slow KDF is needed. |
| Hashes in logs and manifests | SHA-256 | |

Every ciphertext carries a versioned envelope header (taken over from #336): magic bytes, format version, suite id, key id (which key wraps or encrypts it), and for streams the segment size. A client refuses a suite id it does not know instead of guessing. New suites are added by version, never by changing the meaning of an existing id.

Library choice per platform, and whether each has been audited, is open: [Q9](#open-questions).

### 2. Key hierarchy

```text
member identity key pair (hybrid KEM + hybrid signing), one per person
  └── wraps ── vault key, epoch n (random 256-bit), one per vault per epoch
                 ├── wraps ── vault key, epoch n-1 (chain back to epoch 1)
                 ├── encrypts ── names and per-node metadata of nodes written in epoch n
                 ├── wraps ── content key (random 256-bit), one per file version
                 │              └── encrypts ── the file bytes (segmented AES-256-GCM)
                 └── wraps ── document key (random 256-bit), one per Doc or Sheet per generation
                                └── encrypts ── Yjs updates, awareness, snapshots (section 9)
escrow seed (32 bytes), one per organisation when any vault uses escrow; held in the offline kit and wrapped for each escrow admin
  ├── derives (HKDF) ── organisation escrow key pair (hybrid KEM)
  │                       └── wraps ── vault key, epoch n, of each vault with escrow on
  └── derives (HKDF) ── escrow signing key pair (Ed25519 + ML-DSA-65)
                          └── counter-signs ── identity resets (D15)
device key (symmetric, never leaves the device), one per device
  └── encrypts ── the member's identity private keys (KEM and signing) on that device
device transfer key pair (hybrid KEM), one per device, public key in its signed "device added" log entry,
private key stored on the device encrypted under the device key
  └── receives ── the identity bundle at approval, and a new one when the identity rotates (section 5)
personal recovery key (random 256-bit, kept by the person)
  └── derives (HKDF) ── recovery key pair (hybrid KEM, deterministic from the recovery key)
                          └── its public key seals ── a server-held copy of the identity private keys
```

Choices made here:

- **"Folder key" is the vault key.** The decision names a folder key. In v1 a vault has one membership, set on its top folder, so subfolders do not get keys of their own: every node in the vault uses the vault key of the epoch it was written in. Subfolders never have their own members or shares (D11).
- **A content key per file version, not per file.** Every upload or save is a new random key. Versions are whole encrypted blobs (D7), so a new version never has to reuse a nonce under an old key, and lazy rotation (D5) follows by itself: anything written after a removal uses the new epoch.
- **Epoch chain.** Each new vault key wraps the previous one. A new member is wrapped only the current vault key and can open every older epoch through the chain. A removed member knows the old epochs, which is what D5 accepts, but not the new one.
- **Recovery copy sealed to a public key.** The recovery key does not encrypt the server copy directly. HKDF turns it into the seed of an X-Wing key pair, whose public key is part of the signed enrolment log entry (and repeated in every identity rotation entry). The server copy of the identity private keys, KEM and signing, is HPKE-sealed to that public key. Any of the person's devices can therefore re-seal the copy after an identity rotation (section 5) without knowing the recovery key, and a lost device cannot open the new copy. Re-sealing and recovery use only the recovery public key from the signed log, never one the server hands out separately, so a modified server cannot swap in its own recovery key and receive the rotated identity.
- **Identity bundle.** Wherever this spec says identity private keys are stored, sealed or sent (device storage, the recovery copy, device approval, rotation), the bundle holds both the KEM and the signing private keys, together with the identity public keys. A device accepts a bundle only when those public keys match the identity it is joining as named in the key log. After a rotation the bundle also carries every rotated-away KEM private key of that identity, marked unwrap-only: a device or a recovery that joins after a rotation can still open vault epochs that were wrapped for an older identity key and have not been lazily rotated yet. Rotated-away signing keys are not carried; they are never used again. In v1 unwrap-only keys are never dropped, not from device bundles and not from the recovery copy: deciding that no vault still needs one would depend on a vault list the server supplies, and a wrong list would break recovery. The cost is 32 bytes per rotation, because an X-Wing private key is kept as its 32-byte seed. Pruning is later and needs a proof that does not rely on the server's vault list.
- **Generic key store**, taken over from #336: one table of wrapped keys (`resource_type`, `resource_id`, `principal`, `key_id`, `wrapped_key`, `envelope_version`). Resource types: `vault_epoch`, `content`, `document`. Principals: a user's identity key id, the escrow key id, or a vault epoch. No plaintext key is ever stored on the server.

### 3. Identity keys, distribution and verification

Each person who uses a vault has one identity: a hybrid KEM key pair (others wrap vault keys for it) and a hybrid signing key pair (they sign what they change). It is made on their first device at enrolment (section 5).

**Distribution.** The server publishes identity public keys in a key directory. A client never takes a public key from the directory without checking it as follows.

**Key log (key transparency, minimal form).** Every change to the directory (a new identity, a device added, a device removed, an identity rotation, an identity reset, an escrow key and its rotation, an escrow admin added or removed) is an entry in an append-only log per organisation. Each entry is signed by the key that authorises it (see below) and holds the hash of the previous entry. The server publishes the head hash. Clients:

- remember, per organisation, the last head they saw and check that each new head extends it (no entry removed or rewritten);
- remember, per person, the identity key they last used (pinning) and show a warning when it changes;
- verify each entry's signature before using the key in it.

**Checking old entries.** Each entry's signature is checked against the identity public key that was current at that point of the log. A device that joins later (for example by recovery) verifies old entries from the public keys in the log; it does not need any rotated-away signing private key.

**One head, compare-and-set.** The server appends an entry only if the entry's previous hash is the current head, the same compare-and-set as vault epochs (section 7). Two clients that append at once cannot fork the log: the loser gets a conflict, re-reads the head, checks its entry still applies, and retries. The vault membership chain (below) follows the same rule.

A server that shows different logs to different people (a split view) is not caught by this alone; that needs gossip between clients or an external witness, which is later. Members who want certainty compare safety numbers (below).

**Who signs what.**

| Entry | Signed by |
|---|---|
| New identity (first enrolment) | The new identity key itself (self-signed). Trust comes from the safety number or from the first use being pinned. Written together with a "device added" entry for the first device. |
| Device added (every device: the first one at enrolment, approved devices, a device set up by recovery or by identity reset) | The identity signing key. The entry carries the device's transfer public key and its label (as typed or proposed on that device); for an approved device, only the transfer key and label that the QR code or short code authenticated (section 5). |
| Device removed | The entry names the transfer-key fingerprint of the matching "device added" entry. Signed by the identity signing key, on the device that does the rotation, written in the same append as the rotation entry. The set of devices to remove never comes from the server: the device lists the person's devices from the key log, showing only fields from the signed "device added" entries (the signed label, the transfer-key fingerprint as the identifier, and the entry's position in the log), and the person confirms which are gone. Labels and dates from the server registry are never shown in that list. A removal that the person or an admin asked for in the registry while no device was available is shown in that list as a suggestion, not applied by itself, so a server that withholds or invents a removal is visible. |
| Recovery with the recovery key | Nothing new for the identity: the key is the same. The recovered device writes its own "device added" entry, with its transfer public key and label, signed by the identity key the recovery key opened. It then shows the device list from the key log and the person confirms which devices are gone; it writes the signed "device removed" entries for those and the rotation entry in one append (section 5). Using the recovery key while the person still holds another device removes nothing that the person did not confirm. |
| Identity rotation (after a device is removed, section 5) | Both the old identity key (on a remaining or recovered device) and the new one. Other members' clients move their pin to the new key without a warning, because the old key vouches for it, and wrap new epochs only for the new key from then on. The entry also carries the recovery public key (unchanged), the hash of the re-sealed recovery copy, and the fingerprints of the transfer keys the new bundle was sealed to, so each device can check it is in that set and a removed device is not. |
| Identity reset (all devices and the recovery key lost; escrow recovery) | The entry names the account and the new KEM and signing public keys. It is signed by the new identity key and counter-signed, over the same fields, with the organisation's escrow signing key (section 6) by the escrow admin who did the recovery; a signature by an escrow admin's identity key alone is not enough, because admin status is only the server's word. Written together with a "device added" entry for the new device. A reset retires every device of the old identity: the remaining set of the new identity contains only devices added after the reset entry, so no pre-reset transfer key can ever receive a bundle. Acceptance is per vault: other members' clients accept it automatically, with the notice "the identity of X was recovered by escrow admin Y" and the reset's position in the key log (D15), only in vaults whose membership chain names both that escrow key and that escrow signing key, whose escrow is not paused, and after verifying the counter-signature with the pinned signing key. In every other vault X is left out until a manager re-invites them. |
| Organisation escrow key, its rotation, adding or removing an escrow admin | An escrow admin's identity key. This alone is not trusted for wrapping: admin status is the server's word, so each vault manager also signs the escrow key into the vault's membership chain (section 6). |

**Safety numbers.** Each pair of members can compare a short number derived from both identity keys, in person or over a call, as in Signal. A member whose number was compared shows "verified"; a later change of that key shows a blocking warning instead of a soft one. Two changes do not: a rotation signed by the old key (it vouches for the new one), and an escrow reset accepted under D15, which moves the pin, clears "verified" and shows the D15 notice.

**Membership is signed too.** The server could otherwise add a member (or a fake user) to a vault and wait for clients to wrap the vault key for it. Every change to a vault's member list is an entry signed by a vault manager's identity key, chained like the key log. A client wraps keys only for members whose addition it can verify back to the vault's creation entry. Appends use one head with compare-and-set, as the key log does. A manager's signature is checked against the identity key that was current for that manager at that point of the key log, so an identity rotation later does not invalidate older membership entries, and an entry signed with a key that was already rotated away is refused. An organisation admin who is not a vault member cannot add themselves cryptographically; they can only reach a vault through escrow, which is logged (section 6).

### 4. Vault membership, sharing and roles

- Membership is set on the vault's top folder. Roles follow today's Drive rights: read, comment, write, and manage (who may add and remove members). Nothing inside the vault can be shared separately (D11); the share dialog on a node inside a vault points to the vault's members.
- **Creating a vault:** any member, unless an organisation admin limited it to admins or named people (D13). No plan gate in SaaS.
- **Adding a member**: a manager's client verifies the new member's identity key (section 3), wraps the current vault key for it, and posts the signed membership entry and the wrapped key together. The server stores them only together.
- **Members without keys yet** (progressive enrolment, from #339): a person can be invited before they have enrolled. They are listed as "waiting for setup"; once they enrol, the next online manager's client wraps the key for them. One member without keys never blocks the vault.
- **Guest members**: guests (`users.origin = guest`, Epic #2840) sign in with an email link and have no password. They enrol like anyone else: identity key, device key, recovery key. Their identity is shown with a "guest" badge, and the share dialog nudges the inviter to compare safety numbers, because an email-link sign-in is a weaker proof of who they are. Guests are never escrow admins. Escrow covers guests when it is on.
- **Read and comment members** hold the vault key like writers do. Who may change content stays enforced by the server (it refuses uploads and saves from readers), not by cryptography. A reader with a modified client could make ciphertext that decrypts, but the server will not store or relay it as a write. This matches today's update guard model for collab.
- **Internal links** (D6) are `/drive/node/<node id>` style links. Opening one runs the normal access check; a non-member gets "request access", and a manager who approves goes through "adding a member". A Drive "request access" flow does not exist yet and is part of v1 (plan, chunk `v-membership`).

### 5. Devices, enrolment, unlock and personal recovery

**Unlock does not depend on the account password.** Federated (SSO) users and guests have no password, and a password-derived key would be open to offline guessing from the server copy (#337 asked for strength rules for that reason). Instead:

- **Device key.** Each device makes a random symmetric device key that never leaves it:
  - macOS and iOS: Keychain, `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`, protected by the Secure Enclave where the device has one.
  - Android: Keystore, hardware-backed where available, user authentication required to use it.
  - Windows, when the native client ships there (today it is macOS first, `docs/architecture/native-clients.md`): a CNG key in the TPM through the Platform Crypto Provider, falling back to DPAPI bound to the user where there is no TPM.
  - Browser: a non-extractable WebCrypto AES-GCM key in IndexedDB, only on a device whose storage profile is `own` (`docs/architecture/storage-policy.md`). On a `shared` profile, or with Drive storage `off`, nothing is kept: keys live in tab memory and every new session must unlock again with an approval or the recovery key.
- The identity private keys (the bundle of section 2) are stored on the device encrypted under the device key. That is key material, not vault content, so the browser may keep it in IndexedDB on an `own` device without breaking D4. The vault content itself stays online only in the browser.
- **Device registry.** Every device that holds an identity key is listed (browser devices get rows next to `native_devices`), with a label and last use. The person can remove one; an admin can remove one for a person.

**Enrolment (first device).** The client makes the identity key pairs, the device's transfer key pair and the personal recovery key, then shows a blocking step: "Save your recovery key. We cannot recover it for you." The step needs the person to type back part of the key or confirm a download; it is not a settings toggle (#337). The server receives the identity public keys, the recovery public key (section 2), the self-signed log entry with the "device added" entry carrying the first device's transfer public key and label, and the identity private keys sealed to the recovery public key.

**Recovery key format.** 256 random bits, shown as groups of characters from an unambiguous alphabet with a checksum, offered as a printable sheet and as a file. It is not derived from anything the person chose.

**A new device, two ways.**

1. **Approval from a device the person already has.** The new device makes its transfer key pair (section 2); that key is the one approval authenticates, so there is no separate one-time key to bind. The existing device sees a request listing the new device's label, and the person authenticates the transfer public key in one of two ways:
   - **QR code (default when the existing device has a camera):** the new device shows a QR code holding the full SHA-256 fingerprint of its transfer public key and its label; the existing device scans it and compares the full fingerprint with the key the server delivered, and the label in the QR code with the label in the request.
   - **Short code (when there is no camera):** commit-then-reveal short authentication string, as in ZRTP and Bluetooth numeric comparison. The new device first sends a commitment (hash of its transfer public key, its label and a random nonce); only after the server has delivered that commitment does the existing device send its own random nonce; then the new device reveals its key, label and nonce, which the existing device checks against the commitment. Both devices show a 6-digit code derived from both nonces, the key and the label. Because the new side is committed before it sees the other nonce, a server cannot try keys until the codes match; its one chance to guess succeeds with probability one in a million.

   The existing device encrypts the identity bundle only to the transfer key that the QR code or the short code authenticated, and signs a "device added" entry carrying exactly that key and the label that was authenticated with it, never the label the server delivered. The server only carries the encrypted bundle. The new device accepts the bundle only if its public keys match the identity named in the key log.
2. **Recovery key.** The new device makes its transfer key pair, fetches the server copy, checks its hash against the latest enrolment or rotation entry of that identity in the key log (an older copy, which a server could serve to hand back a rotated-away identity, is refused), derives the recovery key pair from the recovery key, checks the derived public key against the one in the log, opens the copy, and signs its own "device added" entry, with its transfer public key and label, with the recovered identity key.

**Lost device.** Removing a device from the registry stops its tokens at once (today's native device sign-out). The lost device still knows the identity private key and the vault keys it had. So removing a device also rotates the person's identity key: a remaining device makes the new key pairs, signs the rotation entry with the old and the new key (section 3), re-seals the server recovery copy to the recovery public key from the log, writes a signed "device removed" entry for the lost device, seals the new identity bundle to the transfer public key of every other remaining device, and starts a lazy rotation in every vault the person is in, exactly as for a removed member (section 7). The remaining devices are computed from the key log alone: every device added after the identity's latest reset, with a signed "device added" entry and no later signed "device removed" entry. The server's registry is never asked. Before every rotation, and on every key-holding device's device screen, the list shown to the person is that log-derived list, so a lost device that was never removed in the log is visible and can be removed. If the person is an escrow admin, the rotation also rotates the escrow key (section 6), because the lost device could open the escrow private key, and the new escrow seed is wrapped for the person's new identity, so they can still both unwrap and counter-sign. Each other remaining device fetches its sealed bundle at next use, checks the public keys against the rotation entry, and from then on signs and receives new wraps only with the new identity. Every device keeps the rotated-away private keys only to unwrap epochs made before the rotation, never to sign. If the person has no remaining device, they rotate after recovering with the recovery key.

**Admin sign-out of a person** (sign-out everywhere, disabled account) ends server access; the clients wipe at next contact (section 8). It does not delete the person's keys.

### 6. Organisation escrow

**Shape.** One escrow key pair per organisation (per tenant in SaaS, never global across tenants), made when the first vault with escrow on is created, or earlier by an admin in the organisation's security settings.

- The escrow key pair is made on the device of an organisation admin, who becomes the first **escrow admin**. The escrow seed (below), from which both escrow private keys come, is wrapped for each escrow admin's identity key and stored on the server, so every escrow admin can both unwrap vault keys and counter-sign resets. It is also offered once as an offline escrow kit (printable and file, same alphabet and checksum as a recovery key) for the organisation to keep in a safe. The kit holds one 32-byte seed. HKDF derives from it both the X-Wing escrow key pair (X-Wing keys are generated from a 32-byte seed) and an escrow signing key pair (Ed25519 + ML-DSA-65), used only to counter-sign identity resets (D15).
- WeGotWorkspace never sees the escrow private key. In SaaS, our staff cannot become escrow admins of a customer organisation.
- Adding another escrow admin is done by an existing one, who wraps the escrow seed for the new admin and signs the log entry. Every wrap of escrow material for an escrow admin is the seed: at creation, when an admin is added, when escrow rotates, and when an escrow admin's identity rotates. A wrap of the escrow KEM key alone is treated as incomplete.
- **Removing an escrow admin, or reporting the offline kit lost,** rotates the escrow key: a remaining escrow admin's device makes a new escrow seed, and so a new escrow key pair, a new escrow signing key pair and a new offline kit, wraps the new seed for the remaining escrow admins, and signs the log entry. The server deletes the wraps of the old escrow seed. Each escrow-on vault then needs its manager to sign both new fingerprints into the membership chain (next paragraph); until that happens the vault shows "escrow paused: waiting for a manager", and new epochs carry no escrow wrap (the chain still names the old escrow key, which the paused state marks as withdrawn). When a manager signs the new key, that vault starts a lazy rotation (section 7) whose new epoch is wrapped for the new escrow key, and the old escrow wraps of that vault are deleted. The cost is operational: with a single escrow admin, any lost device of that admin pauses escrow in every escrow-on vault until each vault's manager signs the new escrow key in; escrow recovery is unavailable in a vault until its manager has done so. The vault settings and the managers' notifications say so. As with D5, the former admin or kit holder may have kept the old escrow key and so can still open what was wrapped for it before; the settings say so.

**Per vault.** When escrow is on for a vault (the default, D1), every vault epoch key is also wrapped for the escrow public key, by the client that makes the epoch.

**Root of trust for the escrow key.** A log entry signed by "an escrow admin" is not enough, because who is an organisation or escrow admin is only the server's word; a modified server could make up an admin and an escrow key, and every client would wrap every epoch for it. So:

- When a vault is created with escrow on, and whenever escrow is turned on or the escrow key rotates, a vault manager's client signs the fingerprints of the escrow public key and of the escrow signing public key into the vault's membership chain.
- Clients wrap only for the escrow key named in the vault's chain, never for whatever the directory currently says.
- The vault settings list the escrow admins and show the fingerprints of the escrow key and the escrow signing key, so a manager can compare it with an escrow admin out of band, as with safety numbers. The manager's client shows both fingerprints and the admins' names before signing.
- A change of the escrow key in the directory that no manager has signed yet shows a blocking warning to the vault's managers, not a silent switch. When the vault manager turns escrow off, the escrow wraps of that vault are deleted on the server; the UI says that an escrow admin who already used them may have kept keys. Turning escrow on later makes the next online manager wrap all epochs for escrow.

**Recovery with escrow.** A person who lost every device and their recovery key:

1. An admin resets the person's vault identity. The person enrols a new identity (new keys, new recovery key) on a new device.
2. An escrow admin's client counter-signs the identity reset entry with the escrow signing key, then, for each vault of that person whose chain names that escrow key and is not paused, unwraps the current vault key with the escrow key, checks the person is still a member, and wraps the vault key for the new identity key.
3. Vaults with escrow off or paused are listed to the person as lost; other members can re-invite them, which wraps the current key and therefore opens all epochs again through the chain.

Every use of the escrow key leaves a log entry that the vault's members see in the vault's activity, naming the escrow admin. One escrow admin is enough in v1 (D10).

Turning the escrow off only stops new wraps. It does not unshare anything the escrow admin already read. The settings say so.

### 7. Removing a member and rotating

**Decided by product lead 2026-12-27** (D5); mechanics:

1. A manager removes the member. The server ends their access at once, deletes the key store rows wrapped for them, records a signed membership entry, and marks the vault "rotation pending".
2. The next remaining member's client that opens the vault (any member with write or manage) makes vault key epoch n+1, wraps it for every remaining member that has keys and for the chain's escrow key when on, wraps epoch n under n+1, and posts it. The server accepts it only if the vault is still at epoch n (compare-and-set), so two clients racing produce one epoch.
3. **Complete wrap set.** The server refuses epoch n+1 unless it carries a wrap for every current member's identity key that is current in the key log (a wrap for a rotated-away key does not count) and, when escrow is on and not paused, for the escrow key the vault's membership chain names (section 6); a paused vault rotates without an escrow wrap, so a removal during the pause is never blocked. A member whose identity was reset and who is not accepted in this vault (D15: escrow off, paused, or another escrow key) is not counted and stays out until a manager re-invites them; the rotating client checks this against the signed chain, so a server cannot force a wrap for a reset key. Members still "waiting for setup" are wrapped later (section 4). The rotating client checks the same list against the signed membership chain, not the server's list. A remaining member's client that cannot unwrap the current epoch with its own key reports it and asks a manager's client to wrap it again; it does not fall back to writing with an older epoch.
4. While rotation is pending, clients do not write new content with epoch n: the client that wants to write does the rotation first.
5. Existing files keep their keys. Docs and Sheets start a new document key generation at their next save (section 9).
6. "Re-encrypt everything" later re-encrypts old content keys and blobs from a remaining member's device, chunked and resumable, because of the shared-hosting constraint (no queue workers, 30 to 60 second requests).

### 8. Devices and the rule "readable only while open" (#3047)

Answers to #3047, one by one:

| Question in #3047 | Answer |
|---|---|
| Offline at all in the first clients? | Native: yes, ciphertext only (D4). Browser: no, online only in v1 (D4). |
| Never written readable to IndexedDB, y-indexeddb, the service worker cache or a temp file? | Browser: never; vault plaintext only in memory (JS heap, `Blob` URLs revoked after use); vault Docs and Sheets use the in-memory collab backend (`collab-room-backend.ts`), never y-indexeddb; vault API responses are excluded from service worker caching; nothing about a vault goes into `localStorage`, including the pending-save room registry (`wgw:collab-pending-rooms`), which would otherwise hold a room name. Native: decrypted to memory, or, when a member opens a vault file in another app, into a short-lived copy; saves are uploaded as new versions, and the copy is removed only when no app has it open and no upload is pending (D8). Closed files handed to the OS are ciphertext placeholders. |
| Where does the device key live? | Keychain with Data Protection (Apple), Keystore (Android). Browser: a non-extractable key on an `own` device, and it only protects identity keys, not vault content (section 5). |
| Native side effects | Off for vault folders: thumbnails, Quick Look previews, Spotlight and Windows Search indexing. Vault folders appear in Finder and Explorer through the File Provider with ciphertext placeholders; a file is decrypted on demand when opened and the decrypted copy is removed only when no app has it open and no upload is pending, with a short timeout after that (D8). Copies another app makes itself (autosave, recovery) are covered by disk encryption only. |
| A removed member's device | At the next contact the server answers vault requests with a "removed" signal; the client deletes its local ciphertext, keys and caches for that vault, then confirms. The same happens after device removal, account sign-out everywhere and a disabled account. A device that never contacts the server again keeps ciphertext, which it can still open only with keys it already had (D5 honesty). |

Further rules:

- The offline copy in native clients follows the device storage policy (#2642), including `maxFileSizeBytes`, as #3047 asks: a vault does not get its own size setting.
- Crash reports, logs and analytics from any client never include vault names or content. Tests assert this for the web client's error reporter.
- The browser opens vault files in the app's own viewer. Download is the one exit there: an explicit action with a warning that the file then lives outside the vault (D8). Like printing, it is allowed.
- The short-lived copy for another app: an app-private folder excluded from backups and from indexing. Saves by the other app are encrypted and uploaded as new versions. The copy is removed only when no app has it open (File Provider close or eviction signal) and no upload is pending, with a short timeout after that; it is never deleted while open. At client start, leftovers are uploaded if changed (or kept as a conflict version) before they are deleted.

### 9. End-to-end encrypted co-editing of Docs and Sheets

**Decided by product lead 2026-12-27** that this is in v1 (D7). How collab works today, from reading `main`:

- Peers form a WebRTC mesh with HTTP signaling, all in plain PHP request and response; there is no Yjs or websocket server process (`DocCollabSignalingService.php:19`; shared hosting, which rules out one open connection per browser, is at `docs/architecture/jmap-push.md:22`).
- Sync and awareness frames travel on data channels (`use-docs-collab-mesh.ts:153`). When a channel is not up within 5 seconds (`docs-collab-http-wire.ts:12`), Yjs updates go through the server mailbox in `collab_messages` as base64 in JSON (`CollabYjsMailbox.php:20`). The server checks shape, size (64 KiB) and rate, and refuses updates from read peers; it never decodes them. Awareness is not relayed over HTTP (`RtcSignalingPolicy.php:94`).
- Room ids are `f_` + base64url of the path (`RoomIdCodec.php:12`); `collab_peers.room_path` stores the path in plaintext (`2026_11_21_000955_wgw_collab_peers_room_path.php:22`).
- Saves: the client renders the document text (`.md`, `.txt`, `.csv`, `.ycsv`) and sends it framed together with the full `Y.encodeStateAsUpdate` (`docs-collab-server-io.ts:206`, `FramedPayload.php:9`). The server writes the text, and the Yjs state to the hidden sidecar `.{name}.yjs` (`CollabSidecarPaths.php:37`, `DocCollabDocumentService.php:214`), then indexes the text for search and records a version (`DocCollabDocumentService.php:232`). Sheets gzip the sidecar on the client (`collab-sidecar-gzip.ts:1`).
- `doc_yjs_state` holds only hashes (sha256 of the text, sha1 of the sidecar) for external-write detection (`2026_10_18_000650_wgw_create_doc_yjs_state.php:31`). No compaction exists; every save is a full snapshot.
- In the browser, rooms persist in y-indexeddb, or in memory on shared devices and `off` storage (`collab-room-backend.ts:15`).
- The server never parses Yjs. Word export and Markdown conversion run in the browser (`.agents/specs/1618-docs-word-download/spec.md:10`). What needs plaintext on the server is the text body: search indexing, versions with text, external-write hashes, MCP `docs_read`/`docs_write`/`drive_read`, and the comment threads (`DocsThreadRepository.php:82`, `docs_thread_index.doc_path`).

That the server is already Yjs-blind makes E2EE collab a change at the edges, not a new architecture.

**Document key.** Each vault Doc or Sheet has a document key: random, 256-bit, wrapped by the vault key of the current epoch, stored in the key store under `resource_type = document` with a generation number. Random and wrapped, not derived from the vault key, so a rotation does not silently change it and old snapshots stay readable with the generation they name. A new generation starts:

- after a vault rotation (section 7), at the next save by a member who has the new epoch;
- after 2^31 messages under one generation (a nonce safety limit for random 96-bit GCM nonces; in practice never reached).

**What is encrypted.**

| Data | Today | In a vault |
|---|---|---|
| Yjs sync step 1 (state vector), step 2 and update messages on the data channel | plain binary tail | AES-256-GCM with the document key; random nonce; associated data = vault id, node id, document generation, message type, sender peer id |
| Awareness (names, cursors, selections) | plain on the data channel | same encryption as updates |
| HTTP mailbox `yjs` / `yjs-sv` payload `u` | base64 of plain bytes | base64 of the encrypted frame. Server code unchanged: it already treats `u` as opaque. The 64 KiB cap is on the JSON mailbox payload (`CollabYjsMailbox.php:45`), and today's splitter fills frames up to 63 KiB encoded (`docs-collab-http-wire.ts:8`). For vault rooms the splitter works before encryption and sizes each piece so that the encrypted frame, with envelope header, nonce, tag and base64, still fits under that cap. |
| Sidecar snapshot (`.yjs`) | plain Yjs state (gzipped for Sheets) | Yjs state, gzipped for Sheets, then encrypted with the document key; envelope header names the generation |
| Rendered body (`.md`, `.ycsv`, …) | plain text, indexed and versioned | an ordinary vault file version: new content key, segmented encryption. Native clients and downloads open it like any vault file. |
| Comment threads, suggestions and mentions | plain VJOURNAL on the server, `anchorText` quotes the document | Body, anchor quote and anchor offsets encrypted with the document key (D9). Thread ids, authors and times stay visible. Vault threads are keyed by node id: `docs_thread_index.doc_path` and the VJOURNAL `X-WGW-DOC-PATH` hold the node id, never a path (`packages/api/app/Services/Docs/Conversion/DocsThreadJournalConverter.php:21`). The server does not parse mentions from the body (it cannot); the mentioning client sends the mentioned usernames next to the ciphertext, and the server notifies only those who are current members of the vault. |

**Room ids and signaling.** Vault rooms are keyed by node id (`n_` + node id), never by path, and `collab_peers.room_path` stores the node id for them. `CollabJoinAuthorizer` checks vault membership by node id. The signed collab ticket (`CollabTicketCodec.php:8`) and the client-side update guard stay as they are; they decide who may write, and the server still refuses `yjs` mailbox messages from read peers. Signaling messages (SDP, ICE) stay in plaintext; the E2E layer does not trust DTLS fingerprints that the server could swap.

**Saves.** The client sends, framed as today: the encrypted body as a new file version, and the encrypted sidecar. The server writes both as opaque bytes. For vault nodes it does not call search indexing, does not keep text in versions (whole encrypted blobs, D7), and does not read either part. `doc_yjs_state` keeps working on ciphertext hashes: an external write (a native client uploading a new body version) changes the body hash, and the web client then decrypts the new body and rebuilds Yjs from it locally, as it does today (`replaceDocumentWithExternalText`, `docs-collab-external-write.ts:77`).

**Snapshots and compaction are client work.** Every save is already a full snapshot, so v1 needs no compaction. When incremental saves (#2446) arrive, the client that holds the document decrypts the stored updates, merges them, and uploads a new encrypted base; the server only stores and deletes blobs by id, which #2446 already plans (`.agents/specs/2446-incremental-collab-saves/spec.md:39`).

**Browser persistence.** No y-indexeddb for vault rooms (D4): unsaved edits live only in the tab. The save queue (2 seconds debounce, at most 3) stays; closing a tab with unsaved vault edits asks first.

**What the server can still do and see.** Who is in a room and when (it authorises joins), message sizes and timing, node ids, ciphertext sizes. It can delay, drop or replay messages and serve an older snapshot. Replaying Yjs updates is harmless (they are idempotent). Dropping or rolling back is detected only in part: each snapshot names the document generation and the client keeps, in memory, the highest state vector it saw this session, so a snapshot that goes back during a session is refused. Across sessions a rollback is not detected in v1.

**Authors.** All members share the document key, so a member with a modified client could make updates that look like another member's Yjs client id. Signing every update is too costly for typing; v1 does not prevent it, as today the update guard trusts the ticket's peer id.

**Exports and conversions.** Word download, Markdown conversion and Word import already run in the browser and keep working on the decrypted document. Server-side conversion of vault files does not exist and is not added.

**MCP and AI.** `docs_read`, `docs_write`, `drive_read` and `docs_search` refuse vault nodes with a clear error ("this file is in an end-to-end encrypted vault"), and the server search index has no vault documents to find. This belongs to the folder flag of #3042.

**Notifications.** Under #3034 notification rows store references only. For vault documents the server cannot word the line (it cannot read the document name, the comment or the vault's name, which is an encrypted folder name like any other, D3); the row carries the node id and the vault id. The bell in the web app and the native client, which hold the vault key, word it as decided in D9: "You were mentioned in a document in vault X", and decrypt the document name and comment text when the member opens it. Web Push is worded without the keys, so it cannot name the vault; its wording is [Q13](#open-questions).

### 10. Verifiable web code (#3043): recommendation

**Flagged for review.** D2 puts the web app on the critical path. In the browser, the vault protects against us only while the code we serve is the code we published. The options from #3043:

| Option | What it proves | Cost | Weak spot |
|---|---|---|---|
| A. Signed release manifest + Subresource Integrity | Each script and style loaded by `index.html` matches a hash in a manifest we signed | Low: Vite can emit SRI; CSP is already enforcing with `script-src 'self' 'wasm-unsafe-eval'` and no inline script (`SecurityHeaderPolicy.php:40`, `WebRootDeny.php:144`) | `index.html` itself is served by us: a changed `index.html` can change the hashes. Alone, it proves nothing against the server. |
| B. Reproducible builds | Anyone can rebuild a release from the source tag and get the same files | Medium: pin toolchain, deterministic chunk names, no build timestamps | Proves the published manifest matches the source, not that a given browser got those files. |
| C. Browser extension that checks hashes (as Meta's Code Verify for WhatsApp Web) | That the files this browser loaded match the published manifest for that release | Medium: one extension for Chromium and Firefox, Safari later | Only for people who install it. |
| D. Vault in the native client only | No served code | None for the web | Breaks D2. |

**Recommendation: A + B + C together, plus a transparency log.**

1. Reproducible build of `packages/apps`, checked in CI by building twice.
2. A release manifest (version, hash of every file including `index.html`) signed with the project's release key and recorded in a public transparency log (Sigstore Rekor), so a manifest made only for one tenant would be visible.
3. SRI on every script and style, CSP stays enforcing.
4. A verification extension that compares every loaded file with the logged manifest for the version the page claims, and shows green, red or unknown.
5. The vault screens show the build's manifest hash and a "how to verify" link; a CLI lets an auditor check a running instance.

What we tell customers: with the extension or the native client, the vault protects against us; in a plain browser it protects against a stolen database or backup, and against us only as long as nobody changes the code we serve. A vault manager can require "native client or verified browser only" for a vault (D12): the web app checks for the extension's signal before unlocking such a vault and otherwise tells the person to use the app or install the extension. The server enforces nothing here (it cannot tell a verified browser from a lying one); the check protects members against served code, not against the members themselves. Self-hosted installs serve their own code; there the operator is the customer and the same tools let their auditors check it.

### 11. Names, metadata and search

- **Stored per node** (vault key of the node's epoch, AES-256-GCM, associated data = vault id, node id, epoch key id and a name version that grows with every rename, so a name cannot be moved to another node): name, media type, client-side modified time. The client remembers, in memory, the highest name version it saw per node this session and refuses an older one, so a server that serves an old name to roll back a rename is caught within a session; across sessions this is not detected in v1, as for snapshots (section 9). The server keeps: node id, parent node id, size of the ciphertext, server timestamps, version count, owner and members.
- Files are stored under their node id (#3041); a vault node never has a readable name in `jmap_file_nodes`, `storage_key`, `drive_shares`, `drive_starred_items`, `search_documents`, `docs_thread_index`, VJOURNAL thread properties such as `X-WGW-DOC-PATH`, notifications or logs.
- **Name list endpoint**: one call returns, for a vault, every node id with its parent and its encrypted name. The client decrypts in memory and keeps no copy on disk in the browser; the native client may keep the encrypted list in its ciphertext store.
- **Search UI**: the client runs the local name search over the decrypted list and merges the hits into the existing search results; vault hits are marked with the vault. No server content index, no blind index (D3).
- **Server features off** for vault folders through the #3042 flag: content search, version diffs, MIME sniffing, blob reuse by sha256, chat image checks, MCP tools, server zip.
- **No WebDAV for vaults.** #349 served vault files over WebDAV with a placeholder body (#345). This spec keeps vaults out of WebDAV entirely: DAV clients cannot decrypt, and a placeholder body would look like data loss. The native files client uses JMAP, as it does today (`docs/architecture/native-clients.md`).

### 12. File content encryption

- Segmented AES-256-GCM, 1 MiB plaintext segments, nonce = segment counter with a final-segment flag (the STREAM construction), so segments cannot be reordered, dropped or cut off at the end undetected. Associated data on every segment binds vault id, node id and version id, so the server cannot serve one file's or one version's bytes as another's. The content key is new per version, so counter nonces never repeat.
- Segments are independent of upload parts: the client encrypts in 1 MiB segments and the existing chunked upload path (#1500) splits the ciphertext into its adaptive part sizes (`drive-upload-part-size.ts`, which can go down to 256 KiB). Large files are encrypted and uploaded piece by piece without holding the file in memory.
- Whole-blob versions (D7); no dedup by hash (D7): equal files in different vaults or versions look different.

## Edge cases

- **Member is in many vaults and loses a device**: one identity rotation, then lazy rotation in each vault, done by whoever opens each vault next.
- **Two managers remove members at the same time**: compare-and-set on the membership chain head and on the epoch; the losing client re-reads and retries from the new state.
- **A person is the only member of a vault with escrow off, loses one device (the identity rotates), then loses the other before reopening the vault, and recovers with the recovery key**: the recovered bundle carries the rotated-away KEM private key, unwrap-only, so the not-yet-rotated epoch still opens (section 2). Nothing is lost.
- **An escrow admin loses a device**: identity rotation plus escrow key rotation (sections 5 and 6).
- **An escrow admin leaves the organisation, or the offline escrow kit is lost**: escrow key rotation (section 6); escrow pauses in each vault until a manager signs the new escrow key in; then lazy rotation. What the old key could open stays possibly opened.
- **A rotating client posts an epoch that leaves a member out**: the server refuses it (complete wrap set, section 7); a remaining member whose client still cannot unwrap the current epoch gets it wrapped again by a manager.
- **Last manager leaves**: the server refuses removing the last manager; an organisation admin can make another member a manager only by a membership entry signed by a remaining manager, or through escrow (logged).
- **Vault with escrow off and every member lost every key**: the content is gone for good. The vault settings show this risk when escrow is turned off.
- **Moving a file from normal Drive into a vault**: as a conversion of one file (D14): the client downloads, encrypts and uploads it as a new vault file, deletes the original and its old versions, and the server removes its search, AI and thumbnail data. The dialog says the server had it in plaintext and when backup copies expire (#38).
- **Someone writes to a plain file in a folder that is being converted**: the server refuses it with a conflict and the writer keeps a local copy; a write that slipped in before the folder was marked fails the conditional replace and the file is encrypted again (D14).
- **Converting a folder whose conversion is interrupted** (tab closed, device offline): the conversion resumes from the last finished file on the same or another member's device; until it ends the folder shows "converting" and already-converted files are vault files.
- **Moving a file out of a vault**: the client decrypts and uploads a plaintext copy; the dialog says it leaves the vault's protection.
- **Copy between two vaults**: the client re-encrypts under the target vault; content keys are never shared between vaults.
- **Guest whose invitation link expired before enrolment**: stays "waiting for setup"; a new invitation does not change any key.
- **Removed member still in a live editing session**: the server ends their peer at the next poll or ticket refresh (every request re-checks access, `DocCollabSignalingService.php:149`); the other peers drop the data channel when the roster no longer lists the peer, and the next save starts a new document generation.
- **Old app version opening a vault** (installed native client before the vault exists): the server marks vault nodes so that old clients that cannot read the envelope skip them; the native contract version (`NativeContract::VERSION`) is raised.
- **Browser tab with an unlocked vault on a device that gets removed**: at the next request the server answers "removed"; the tab drops its keys and decrypted data from memory.

## Taken over from #349, and consciously dropped

| From | Kept | Dropped, and why |
|---|---|---|
| #336 key derivation and envelope | Versioned envelope on every ciphertext; generic key store table; no plaintext key stored | Argon2id and PBKDF2 from a passphrase: no secret in this design comes from a password (section 5), so there is nothing to stretch. |
| #337 enrolment and recovery | Blocking "save your recovery key" step; escrow per tenant, never global; encrypted identity private keys on the server for new devices | Passphrase strength rules: the server copy is encrypted with a random 256-bit recovery key, not a passphrase. |
| #339 members and revocation | Epochs; removal bumps the epoch at once; progressive enrolment; no queue workers | Eager re-key of old files on removal: D5 chose lazy rotation; re-encrypt everything is later. |
| Shared-hosting constraint | Every long operation is client-triggered, chunked and resumable | Nothing dropped. |
| #340 collab encryption | Encrypt body and sidecar at the client boundary; no persistent server process; no server reindex on save | Distributing the content key over WebRTC between peers: the document key is wrapped in the key store instead, so a member editing alone can still open the document. |
| #345 WebDAV signalling | Old clients must not mistake vault nodes for plain files | Serving vaults over WebDAV with a placeholder body (section 11). |
| #346 enablement model | An organisation setting that can limit who creates vaults (D13) | Admin "required" policy and per-user opt-in. |
| #347 guest links | | Key in the URL fragment: no public links in v1 (D6); guests are members. |
| #348 turning a vault off | | Later. Turning a folder into a vault is in v1 (D14). |
| #342 to #344 client-side content index | | Later (D3). Names only in v1. |

## Open questions

The product questions Q1 to Q8 were answered by the product lead on 2026-12-27 and are now D8 to D15. What remains is technical and has no product impact. None of these blocks #3041, #3042 or #3043; each is tied to the build chunk it blocks in `plan.md`.

9. **Q9. Libraries per platform.** Web: X-Wing and ML-DSA are not in WebCrypto in every browser; candidates are `@noble/post-quantum` with `@noble/curves`, and an HPKE library that accepts an external KEM. Apple: CryptoKit offers ML-KEM, ML-DSA and an X-Wing HPKE suite in its newest OS releases only (to verify against the minimum OS the native client supports). Android: Bouncy Castle. Decide per platform, with test vectors shared across all three, and check audit status.
10. **Q10. Ciphertext size padding.** Sizes are visible by decision; padding sizes to buckets would hide exact sizes at a storage cost. Not needed for D3; noted for later.
11. **Q11. Split-view detection for the key log.** Gossip of log heads between members' clients, or an external witness. Later; v1 relies on pinning and safety numbers.
12. **Q12. Device keys in browsers without hardware backing.** A non-extractable WebCrypto key can still be used by malware in that browser profile. Accepted under the threat model (an unlocked device in use is out of scope); noted so the security page states it.

Raised by the answers above, with product impact:

13. **Q13. The vault name in push notifications.** D9's wording names the vault ("in vault X"), but vault names are encrypted (D3), so a Web Push or native push sent by the server cannot contain it; only the bell, worded on a device that holds the vault key, can. Options: (a) push says "in a vault" and the bell says "in vault X"; (b) the native client wakes on push and words the notification locally (possible on Apple and Android with a notification service extension; not in the browser); (c) keep vault top-folder names readable to the server. Recommendation: (a) in v1, (b) for native clients when push to native clients is built. Needs the product lead.
