# Database schema (installer-owned)

Greenfield Laravel code uses **Eloquent models** on the **`wgw`** connection. Domain `Services` must not call `DB::connection('wgw')->table()` — use `app/Models/*` instead.

## Source of truth

Product schema is defined in **`database/migrations/wgw/`** and applied by `WgwSchemaMigrator` during:

- Fresh install (`InstallerDatabaseInstaller`)
- In-place updates (`UpdateRunner` → `running_migrations` step)

Sabre Cal/Card/Locks/PropertyStorage tables are still loaded from driver-specific SQL bundles under `resources/installer/sql/{sqlite,mysql}/` inside migration `2026_06_06_000030_wgw_apply_sabre_sql_bundles.php` until fully ported to Blueprint.

Legacy `app_migrations` (versions 1–9) remains on upgraded installs as audit history; active tracking uses Laravel's `migrations` table on the `wgw` connection.

## Eloquent models

All models use [`UsesWgwConnection`](app/Models/Concerns/UsesWgwConnection.php) (`getConnectionName(): 'wgw'`).

Larastan only reads `Schema::create` and `Schema::table`. Tables created through `$this->wgw()` in `database/migrations/wgw` are invisible to it. Declare each column with `@property` on the model, in the same change that adds the column. `App\Models\User` is the pattern.

| Table | Model | Notes |
|-------|--------|--------|
| `users` | `App\Models\User` | Sabre HTTP Basic (`digest` bcrypt). `origin` is `local` (default), `federated`: a person who signs in from another workspace (Epic #2569), or `guest`: an invited external guest (Epic #2840). A federated row is named `fed-` and a guest row `gst-`, each plus 16 random characters; neither has a password that verifies or an email, and the local password and DAV paths treat both as an unknown user. A guest signs in with an email link only (`guest_identities`). |
| `principals` | `App\Models\Principal` | DAV principals, profile `email` / `displayname` |
| `groupmembers` | `App\Models\GroupMember` | Group membership join |
| `app_settings` | `App\Models\AppSetting` | Key/value site settings (string PK `name`) |
| `api_refresh_tokens` | `App\Models\ApiRefreshToken` | JWT refresh tokens (`token_hash` PK). `family_id` is one login chain. `rotated_at` + `successor_hash` record a rotation; `successor_token` is the APP_KEY ciphertext of that successor and is cleared after the 60s replay window. `parent_family_id` names the browser session an installed web app forked from (`POST /auth/fork`); reuse of a stolen token in that parent also revokes the fork. |
| `native_devices` | `App\Models\NativeDevice` | Devices signed in with a native client. `id` is the `family_id` of the device's refresh tokens; the device is signed in while that family is live. A family without a row is a browser session. Rows go when they were unused for twice the refresh lifetime. |
| `native_auth_codes` | `App\Models\NativeAuthCode` | Authorization codes of a native client: sha256 only, 60 seconds, single use (`consumed_at`). `access_token_epoch` is the one the person signed in under; `device_id` is the device the code made, signed out when the code comes back. |
| `api_password_reset_tokens` | `App\Models\ApiPasswordResetToken` | Hashed one-time password-reset tokens (`token_hash` PK) |
| `api_revoked_tokens` | `App\Models\ApiRevokedToken` | Revoked JWT JTIs |
| `app_passwords` | `App\Models\AppPassword` | Named app passwords for DAV and Meet Basic (#2271). Only `token_hash` (sha256 of the password with whitespace stripped) is stored; a match is one lookup on `(username, token_hash)`. `revoked_at` ends one; `last_used_at` / `last_used_client` are written at most once per five minutes. `users.dav_password_used_at` records the last Basic sign-in with the account password. `service` (`all` by default, or `carddav`, `caldav`, `files`, `meet`) and `collection` (an address book id, only with `carddav`) limit what the password reaches (#2511). |
| `user_mfa` | `App\Models\UserMfa` | One authenticator per user (#2273). `totp_secret` is APP_KEY ciphertext, read only by `UserMfaService::readSecret()` (503 `mfa_unavailable` when it no longer decrypts). A row without `enabled_at` is a setup in progress and does not count as on. `last_used_step` is the 30-second step of the last accepted code; a code of that step or older is refused. |
| `mfa_recovery_codes` | `App\Models\MfaRecoveryCode` | Ten per user, stored as sha256 of the 16 lowercase hex characters (dashes and spaces stripped). `used_at` marks a spent code; a new set deletes the old one. |
| `auth_challenges` | `App\Models\AuthChallenge` | Second sign-in step (#2273). `id_hash` is sha256 of the 64-hex id the client holds. `kind` `login` or `replace`, `client` `spa` or `oauth`; valid for 10 minutes and 5 wrong codes; `consumed_at` makes it single use. `pending_secret` (APP_KEY ciphertext) is the new authenticator of a `replace` challenge. |
| `app_update_history` | `App\Models\AppUpdateHistory` | In-place update audit log |
| `app_migrations` | `App\Models\AppMigration` | Legacy schema version audit (upgraded installs) |
| `meet_peers` | `App\Models\MeetPeer` | Meet signaling peers (composite key; optional `browser_id` for same-device leftover eviction; `caps` + `net` from join; `idx_meet_peers_seen` for pruning) |
| `meet_messages` | `App\Models\MeetMessage` | Meet signaling messages (`idx_meet_msg_created` for retention pruning) |
| `meet_reservations` | `App\Models\MeetReservation` | Reserved Meet rooms (`id` = room code; `owner_principal`; `created_by`; nullable `expires_at`; `activated_at` when first joinable) |
| `collab_peers` | `App\Models\CollabPeer` | Collab signaling peers (`access` defaults to `read` and is written only by join, so a row that skipped it cannot edit; `caps`, `net`, `browser_id`; `room_path` is the canonical room stored at join, so the push heartbeat can re-check the share since `room` is only its hash; `idx_collab_peers_seen`) |
| `collab_messages` | `App\Models\CollabMessage` | Collab signaling messages, including live Yjs updates in `payload` (`idx_collab_msg_created` for retention pruning). Rows older than 600 s are deleted by a sampled request-time prune and by `wgw:rtc:prune` every five minutes (#3038). |
| `search_documents` | `App\Models\SearchDocument` | Unified search index documents: Drive files (source `file` or `note`) and contacts (`carddav`). Calendar objects (events, tasks, notes, chat, comments) are not indexed (#3035). CardDAV rows carry `collection_id` (address book) and `object_id` (card); search returns them only while both are live for the caller. Rows with NULL ids stay hidden until the next reindex. |
| `search_terms` | `App\Models\SearchTerm` | Search token weights (FK → `search_documents`) |
| `drive_starred_items` | `App\Models\DriveStarredItem` | Per-user starred drive paths. `idx_drive_starred_path` covers prefix rewrite and delete (`path` / `path/%`) so those updates are not a full-table lock. |
| `drive_shares` | `App\Models\DriveShare` | Path shares. `public_token_hash` is SHA-256 for link lookup; `public_token_cipher` is Laravel-encrypted (APP_KEY) so the owner can redisplay the link. Plaintext `public_token` stays nullable and empty. Public links stay until revoked (or until the share's own `expires_at`). A share is in force only while its owner reaches the shared path: their own `/users/{name}` tree, or the `/groups/{slug}` tree of a group they are a member of. A share made on a group folder stops working while its owner is out of that group: its grants, email invites and public link resolve to nothing, and it is left out of the owner's share lists. Nothing is deleted, and re-adding the owner to the group restores it. While the owner's account is disabled, all of their shares are dormant in the same way; enabling the account restores them. Reach is checked per group (the group named in the path), not per subfolder. Deleting a group revokes every share on `/groups/{slug}` and below (`revoked_at`, guest sessions ended), so a new group with the same slug starts without them, even when the original owner joins it. Deleting a user likewise revokes every share they own and every share on `/users/{name}` and below. `down()` copies the cipher back into `public_token` before dropping the new columns and aborts if decrypt fails. |
| `drive_share_grants` | `App\Models\DriveShareGrant` | Member, group, and email grants. `invite_token_hash` is SHA-256; `invite_token_cipher` is Laravel-encrypted so the invite response can redisplay the token. Email invites set `invite_expires_at` (14 days). Deleting a user removes the member grants made to that user; deleting a group removes the group grants made to it, so a new account or group with the same name does not inherit them. Plaintext `invite_token` stays nullable and empty. `down()` copies the cipher back into `invite_token` before dropping the new columns and aborts if decrypt fails. |
| `calendar_rsvp_tokens` | `App\Models\CalendarRsvpToken` | Public iMIP RSVP tokens (`token_hash` SHA-256, event uid + attendee mailto + expiry) |
| `calendar_subscriptions` | `App\Models\CalendarSubscription` | Live ICS/webcal subscriptions (subscribing username, owner principal of the calendar (personal or Team) + calendar uri, normalized source URL). Unique on owner principal + calendar uri, because uris are only unique per principal |
| `calendar_feed_tokens` | `App\Models\CalendarFeedToken` | Published ICS/webcal feed tokens of one calendar (`token_hash` SHA-256; `token_cipher` Laravel-encrypted with APP_KEY so the URL can be re-shown — not hash-only like RSVP; `mode` is `full` or `busy`; `calendarid` FK → `calendars.id` ON DELETE CASCADE). A feed belongs to the calendar: every principal who may publish it sees and revokes the same feed. Indexed, not unique, because tokens issued before feeds were per calendar keep working. |
| `calendar_share_dismissals` | `App\Models\CalendarShareDismissal` | Per-user hide of an inbound ACL share (`username` + Sabre `calendarid`). Owner `shareWith` is unchanged; restore deletes the row. |
| `calendarobjects` | `App\Models\CalendarObject` | CalDAV objects (`VEVENT` / `VTODO` / `VJOURNAL` blobs; Calendars REST + Tasks REST + Notes REST + Chat). Not copied into search. Note items, Docs comment/suggestion threads, and chat messages are `VJOURNAL`. Unique index `calendarid_uid` on (`calendarid`, `uid`) is the Notes identity key (Decision 4 in [notes.md](../../../docs/architecture/notes.md)). |
| `calendarobject_fact_state` | — | The etag each object's `calendarobject_facts` were read from (#3036): `calendarobject_id` (PK), `etag`. A row whose etag differs from `calendarobjects.etag`, or a missing row, marks the object for `App\Services\Calendars\CalendarObjectFacts::refresh()`. |
| `calendarobject_facts` | — | Lookups that replace text scans on `calendardata` (#3036): `calendarobject_id`, `kind` (`alarm`, `meet_room`, `uid`), `value_hash` (SHA-256 of the room code or component UID; of the empty string for `alarm`). No readable copy of calendar data. Index `(kind, value_hash)`; unique `(calendarobject_id, kind, value_hash)`. Filled by `CalendarObjectFacts`; `wgw:dav-facts:prune` (daily) removes rows of deleted objects. |
| `calendarobject_alarm_checks` | — | When the reminder scan next reads each object with an alarm (#3068): `calendarobject_id` (PK), `etag`, `next_check_at` (Unix time of the next alarm, null when none is left; indexed). `App\Services\Notify\AlertDueScheduler` reads only objects whose time is in its window and objects whose etag changed or that have no row; `wgw:dav-facts:prune` (daily) removes rows of deleted objects. |
| `calendars` | `App\Models\Calendar` | CalDAV calendar collection root (`components` includes `VTODO` for task lists and `VJOURNAL` for note notebooks) |
| `note_stars` | `App\Models\NoteStar` | Per-user note stars: `id`; `username` (string 255); `calendar_object_id` (unsigned int, FK → `calendarobjects.id` ON DELETE CASCADE); `note_uid` (string 200). Unique `(username, calendar_object_id)`; index on `note_uid`. |
| `task_yjs_state` | `App\Models\TaskYjsState` | Live-text Yjs state of one task's title and description (#2208): `calendar_object_id` (FK → `calendarobjects.id` ON DELETE CASCADE), `vtodo_uid` (the VTODO's own UID), `state` (MEDIUMBLOB on MySQL), `object_etag`, `content_etag`. Unique `(calendar_object_id, vtodo_uid)`. |
| `calendarinstances` | `App\Models\CalendarInstance` | Per-principal calendar instances (Calendars REST reads; Tasks REST `TaskList.id` = instance `uri`) |
| `cards` | `App\Models\Card` | CardDAV vCards (search indexer joins). `uid` is the normalized vCard UID (`CardUid`: no `urn:uuid:`, lower-case; hashed past 255 bytes), written by `App\Dav\Server\WgwCardBackend` on every card write. Unique `(addressbookid, uid)` (RFC 6352 §5.1, #1609) and `(addressbookid, uri)` on both engines. |
| `card_kinds` | — | The RFC 9553 kind of each vCard, for the ContactCard/query `kind` filter (#3036): `card_id` (PK), `etag`, `kind` (null when the card names none or cannot be read). Filled by `App\Services\Contacts\CardKindIndex` when the etag changes; `wgw:dav-facts:prune` removes rows of deleted cards. |
| `card_search_text` | — | The folded searchable text of each vCard, for the ContactCard/query `text` filter (#3087): `card_id` (PK), `etag`, `search_text` (name, nicknames, emails, phones with their digits, organisations; one per line; null when the card has none). Filled by `App\Services\Contacts\CardTextIndex` when the etag changes; `wgw:dav-facts:prune` removes rows of deleted cards. |
| `addressbooks` | `App\Models\Addressbook` | CardDAV address books (Contacts REST reads) |
| `addressbook_shares` | `App\Models\AddressBookShare` | RFC 9670 AddressBook shareWith grants (`addressbookid` + `principaluri` + Sabre access 2/3). No calendarinstances analog. |
| `addressbook_share_dismissals` | `App\Models\AddressBookShareDismissal` | Per-user hide of an inbound address-book share (`username` + `addressbookid`). Owner shareWith is unchanged; restore deletes the row. |
| `oidc_flows` | `App\Models\OidcFlow` | One OIDC authorization request (Epic #2569, relying-party layer). `flow_hash` is the SHA-256 of the 256-bit flow id that only the browser's HttpOnly cookie holds (unique). `state` and `nonce` are random; `code_verifier` and `context` (the purpose's JSON) are encrypted. Lives 10 minutes (`expires_at`); `consumed_at` is set by one conditional update, so a flow runs once. `max_age` is set when the flow demanded a recent sign-in at the provider. Rows older than a day are deleted when the next flow starts. |
| `oidc_issuers` | `App\Models\OidcIssuer` | Cache per approved OIDC issuer: validated discovery `metadata` and the `jwks` key set, with fetch times. `metadata_claimed_at` and `jwks_claimed_at` are the durable refetch cap: a refetch must first win a conditional update that is older than 30 s (discovery) or 300 s (keys), so PHP-FPM forgetting process memory cannot lift the cap. |
| `calendar_reply_mailboxes` | `App\Models\CalendarReplyMailbox` | One IMAP mailbox per user that invitation replies are read from (#1589): host, login, encrypted password, folder, trusted receiving server, cursor and last status. Deleting a user removes the row. Replaced `mail_user_credentials` from the removed mail client. |
| `docs_thread_index` | `App\Models\DocsThreadIndex` | Path index for Docs comment/suggestion VJOURNAL threads (`uid` + `doc_path` + kind). Indexes: unique `uid`; `(calendarid, doc_path)` hot path; standalone `doc_path` for rename/delete; `(calendarid, change_id)`. `doc_path` is varchar(512) for MySQL utf8mb4 index limits. |
| `notifications` | `App\Models\Notification` | Suite notify inbox (one row per principal + event). `wgw:notify:prune` deletes rows older than 90 days, with their deliveries, every day. |
| `notification_deliveries` | `App\Models\NotificationDelivery` | Short-lived local/VAPID delivery attempts |
| `notification_markers` | `App\Models\NotificationMarker` | Per-principal inbox change counter (`principal` unique). Create, supersede, read and clear of a `notifications` row bump it; it is the `Notification` JMAP push state (#1660). A missing row is 0. |
| `jmap_file_node_root_markers` | `App\Models\JmapFileNodeRootMarker` | Change counter per Drive root (account root or share root; `root_hash` = SHA-256 of `root_key`, unique). Every Drive index write bumps the roots its key falls under; the `FileNode` push hash covers the user's `root → marker` pairs (#1660). A missing row is 0. |
| `push_subscriptions` | `App\Models\PushSubscription` | Web Push subscriptions (principal + endpoint). `scopes`: space-separated manifest ids of the apps that posted it (`/` replaces all; null = unknown, receives everything) (#1606) |
| `rtc_relay_events` | `App\Models\RtcRelayEvent` | One row per relay request (`channel`, `actor`, `reason`, `outcome`). No room name, no addresses; 30-day retention |
| `jmap_blobs` | `App\Models\JmapBlob` | Envelope blobs (`jb-` = first 40 hex of `sha256`, per account). `in_use_until` is set while a FileNode attach streams a copy, so a concurrent attach copies instead of moving; `upload_count` counts the uploads of the same bytes, and an attach moves only while it is 1 ([jmap-blob-assembly.md](files/jmap-blob-assembly.md)) |
| `jmap_file_nodes` | `App\Models\JmapFileNode` | FileNode index. `content_sha256` is the true sha256 of the bytes; null only for directories, legacy rows, and `hash_pending` files discovered on disk |
| `jmap_file_node_departures` | `App\Models\JmapFileNodeDeparture` | One row per node a move re-keyed: `node_id`, the `from_key` it left and the move's `seq`. `FileNode/changes` reports a node whose key at `sinceState` was visible and whose key now is not as `destroyed` (#2036). Pruned with the tombstones; pruning raises the same horizon |
| `jmap_content_hash_jobs` | `App\Models\JmapContentHashJob` | Resumable hash of one hash-pending file (`basis` size:mtime, `hashed_bytes`, serialized `HashContext` + `hash_build`, `locked_until` lease) |
| `jmap_blob_assemblies` | `App\Models\JmapBlobAssembly` | Blob assembly extension: declared `size_bytes`, `received_bytes`, `next_index`, running hash (`hash_state`, `hash_build`, `hashed_bytes`), `final_sha256` stored before commit, `status`, `locked_until` lease, own `expires_at` |
| `jmap_blob_assembly_parts` | `App\Models\JmapBlobAssemblyPart` | Accepted parts per assembly (`part_index` → `blob_id`); a retried index is a no-op |
| `jmap_blob_claims` | `App\Models\JmapBlobClaim` | Parts an open assembly claimed (`Wgw-Assembly-Id`); the GC and part cleanup keep them |
| `jmap_attach_staging` | `App\Models\JmapAttachStaging` | Attach copies split across `FileNode/set` calls (`target_hash` = sha256 of the target key for the unique index; `copied_bytes`) |
| `jmap_download_tickets` | `App\Models\JmapDownloadTicket` | Download tickets: `secret_hash` (sha256), bound `username` + `blob_id` + `session_family`, sliding `last_seen_at`, `absolute_expires_at` |
| `link_preview_images` | `App\Models\LinkPreviewImage` | Outside link preview images and site icons (#2492). `id` is the hex SHA-256 of the bytes and names the file `link-preview-images/{id[0..2]}/{id}` on the data disk. Every write takes a cache lock, reads `SUM(bytes)` and evicts rows until the new image fits under 1 GB: rows with no `embedded_at` first, then embedded ones, oldest `last_used_at` first within each. `last_used_at` is set on store and bumped when a sent message embeds the image; `embedded_at` is set the first time one does; `wgw:link-previews:prune` deletes rows unused for 180 days. |
| `partners` | `App\Models\Partner` | The host's record of one trusted home workspace (Epic #2569). `address` is the origin; `live_address` equals it until the partner is `removed`, then NULL, so the unique index lets the same address be added again as a new row. `status`: `pending`, `approved`, `suspended`, `removed`. `registration`: `metadata_document` or `manual` (then `client_id` and the encrypted `client_secret_encrypted`). `discovery` is the validated subset of the home's discovery document, fetched once when the admin adds the address. |
| `federated_identities` | `App\Models\FederatedIdentity` | One person at one partner, unique on `(partner_id, subject)` with a case-sensitive `subject` (the home's `sub`). `username` is the local `fed-` user, unique. `state`: `active`, `suspended`, `ended`, `blocked` (`invited` is only listed from open invitations). `home_address` is display only and never used for sign-in. `home_refresh_token` is encrypted. |
| `federation_invites` | `App\Models\FederationInvite` | An admin's invitation for `home_username` at a partner, with the Team slugs to join. Only `token_hash` (sha256 of a 256-bit token) is stored; the token works once, for 14 days. `pending_username` equals `home_username` while open and is NULL afterwards, so there is at most one open invitation per person and partner. |
| `guest_identities` | `App\Models\GuestIdentity` | One invited external guest (Epic #2840): the `gst-` `username` (unique) behind an email. `email_normalized` (trimmed, lower case) is unique and never copied into `principals.email`, so a guest takes no local email slot and email never links a guest to a local or federated account. `display_name` is at most 64 characters. `state`: `active` or `blocked`. `last_sign_in_ip_hash` (HMAC of the client address) exempts the guest's own address from the per-email sign-in link limit. |
| `guest_sign_in_links` | `App\Models\GuestSignInLink` | Sign-in links of guests: `token_hash` (sha256 of a 256-bit token), `username`, `expires_at` (15 minutes), `used_at` set by one conditional update, so a link signs in once. A new link replaces all earlier rows of that guest. |
| `project_collaborators` | `App\Models\ProjectCollaborator` | An external person (`origin = guest` or `federated`) a team admin added to one Project (Epic #2841), unique on `(project_id, username)`. Access to the Project's resources is computed on read from this table and `project_resources`; nothing is written to `calendarinstances`, `groupmembers` or DAV ACLs. Rows go when the collaborator is removed and when the Project is archived, purged or its Team deleted. The `id` is the grant version: a re-added collaborator gets a new one. |
| `federation_clients` | `App\Models\FederationClient` | Manual clients of the home identity provider (Epic #2569): generated `client_id`, `secret_hash` (sha256, null for a public client), JSON redirect and post-logout URIs, `backchannel_logout_uri`, one `origin`. Looked up by id, never fetched. |
| `federation_client_metadata` | `App\Models\FederationClientMetadata` | Validated client metadata documents of https `client_id`s, keyed by `sha256(client_id)`; refetched after an hour. |
| `federation_fetch_attempts` | `App\Models\FederationFetchAttempt` | One row per metadata fetch attempt, keyed by `sha256(origin)`: the per-origin cap (10 a minute) counts these rows, so a second PHP-FPM process sees the first one's attempts. Rows older than an hour are pruned on write. |
| `federation_grants` | `App\Models\FederationGrant` | One person's consent for one client: `username`, `client_id`, `host_origin`, `first_used_at`, `last_used_at`, `revoked_at`, `scopes` (JSON list of the consented scopes; a request for a scope not in it needs consent again), plus `last_sid`, `last_auth_time`, `last_amr` of the latest sign-in. A revoked grant refuses new code exchanges and refresh. |
| `federation_auth_codes` | `App\Models\FederationAuthCode` | Authorization codes: `code_hash` (sha256), bound to client, redirect URI, PKCE challenge and nonce; 60 s; `consumed_at` is set by one conditional update. |
| `federation_refresh_tokens` | `App\Models\FederationRefreshToken` | Hashed rotating refresh tokens of a grant: `seq` orders the chain, `presented_at` marks a token the host has used, `superseded_at` marks an unpresented newest token that a retry of the previous one replaced (presenting it revokes the grant). The previous token is valid until the newest is first presented; reuse of an older one revokes the grant. |

`users.federation_uid` (ULID, unique, created on first use) is the source of the pairwise `sub`; `federation_secret` (app setting, not in `SettingKeys::all()`) is its HMAC key.

Sabre-owned tables (`locks`, `propertystorage`, `calendarchanges`, …) have no app models yet; access them through Sabre backends or add models when a domain needs direct queries.

## PDO exception boundaries

`\PDO` / `getPdo()` is allowed only for **SabreDAV** and **update SQL backup dumps**:

| Area | Why PDO remains |
|------|-----------------|
| `InstallerSeeder` (Sabre Cal/Card init) | Sabre `CalPDO` / `CardPDO` backends require `\PDO` |
| `UpdateRunner::backupDatabase()` | Table-by-table SQL dump during in-place update backup |
| `Services/Settings/GroupDirectoryService` | Sabre `PrincipalBackend` |
| `Services/Admin/AdminUserProvisionerService` | Sabre Cal/Card teardown on user delete |
| `Services/Auth/SabreCredentialValidator` | Sabre `PDOBasicAuth` |
| `Dav/SabreServerFactory` | Sabre server PDO bridge |
| `WgwConnectionConfigurator::applyFromPdo()` | Unit-test bridge for legacy schema fixtures only |

Installer connectivity, user probes, and install readiness use `WgwDatabaseProbe` (`DB` + Eloquent on `wgw`).

## Connection

`config/database.php` `connections.wgw` is populated from `WGW_DB_*` in `packages/api/.env` at boot (`WgwServiceProvider`). Prefer models with `UsesWgwConnection`; use `DB::connection('wgw')` only when Eloquent is not practical (migrations, installer cutover).

## Adding a table

1. Add a migration under `database/migrations/wgw/` using `WgwMigration` + `Schema::hasTable()` guards.
2. Bump `WgwSchemaMigrator::CURRENT_SCHEMA_VERSION` to the new `database/migrations/wgw/` file count, and extend that migrator test’s expected-table list.
3. Add `app/Models/{Name}.php` with `UsesWgwConnection` and documented `$fillable`.
4. Use the model from `app/Services/{Domain}/` — no `DB::table()`.
5. Extend `tests/Architecture/WgwSchemaParityTest.php` expected table list.
6. Add a feature or database test on `WgwDatabaseTestCase` (SQLite). MySQL parity is covered automatically — every `WgwDatabaseTestCase` descendant is part of the `MySQLParity` testsuite that CI runs against MySQL (see Tests → CI tiers below).

## Tests

- **Harness:** `WgwDatabaseTestCase` + `WgwTestDatabase` run `migrate:fresh` on `database/migrations/wgw/` (replaces hand-rolled `SqliteWgwSchema`).
- **Drivers:** default SQLite (`:memory:`); set `WGW_TEST_DRIVER=mysql` with `WGW_TEST_MYSQL_*` env vars for MySQL.
- **CI tiers (tiered MySQL strategy):**
  - **PR / push — SQLite (full):** `api-quality` runs `composer done-gate` over the entire suite on SQLite.
  - **Merge queue / push — MySQL (parity subset):** `api-mysql` runs `composer test:mysql:parity` — the `MySQLParity` testsuite (every `WgwDatabaseTestCase` descendant + `WgwSchemaParityTest` + the installer MySQL install test, ~525 tests). This catches DB-dialect regressions before every merge without running all ~789 tests twice. A pull request runs it only with the `run-full-ci` label.
  - **main / nightly — MySQL (full):** `.github/workflows/ci-mysql-full.yml` runs the entire suite on MySQL in 3 file shards (`composer test:mysql:shard`; locally `composer test:mysql` runs it in one go) on pushes to `main` and on a nightly cron. This is the full MySQL safety net.
  - Local full stack: `composer done-gate:full` (SQLite suite + full MySQL driver run).
  - **Parallel shards:** both tiers run as matrices to cut wall-clock (`api-quality` in 2 shards, `api-mysql` in 4); `scripts/phpunit-shard.php` splits the testsuite files round-robin. `api-quality` passes `DONE_GATE_SHARD=I/N` (shard 1 keeps guard, PHPStan, and Architecture); `api-mysql` passes `WGW_PHPUNIT_SHARD=I/N` via `composer test:mysql:parity:shard`. Unset locally → full gate, unchanged.
- **`MySQLParity` testsuite:** defined in its own config `phpunit-mysql-parity.xml` (kept separate from `phpunit.xml` so the default `composer test`/done-gate runs don't emit "file already added to another suite" warnings for the overlapping selection). It includes `tests/Feature` (minus the non-DB `Front`, `System`, `Ui` groups), `tests/Database`, the three DB-backed `tests/Unit` cases, and `tests/Architecture/{WgwSchemaParityTest,RoleAccessMatrixTest}`. New DB-backed feature tests are picked up automatically; DB-backed tests added elsewhere should be added to the testsuite. The `<php>` env block must mirror `phpunit.xml`.
- **Parity:** `tests/Architecture/WgwSchemaParityTest.php` asserts expected tables per driver.
- **Architecture:** `tests/Architecture/GreenfieldArchitectureTest.php` + `scripts/greenfield-guard.php`.
- **Cutover:** `tests/Unit/Installer/WgwSchemaMigratorTest.php` covers fresh migrate, idempotency, and legacy `app_migrations` v0–5.
