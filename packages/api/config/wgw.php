<?php

declare(strict_types=1);

use App\Services\Installer\WgwInstallEnv;
use App\Support\ApiUrlBuilder;
use App\Support\UpdateFeedDefaults;

return [
    'install_root' => env('WGW_APP_ROOT'),
    'data_dir' => env('WGW_DATA_DIR'),
    /** True while the current wgw connection came from an installer probe, not runtime env. */
    'installer_db_applied' => false,
    /** Explicit release feed. Empty or the stable default means: follow update_channel. */
    'update_feed_url' => env('WGW_UPDATE_FEED_URL', UpdateFeedDefaults::MANIFEST_URL),
    /** Update channel: `stable` (default), `beta`, or `edge` (builds from main; not for production data). */
    'update_channel' => env('WGW_UPDATE_CHANNEL', UpdateFeedDefaults::CHANNEL_STABLE),

    /**
     * Version history of text files (Epic #2399). `record` off stops new
     * versions (a kill switch for an incident, and the benchmark baseline);
     * history already stored stays readable.
     */
    'versions' => [
        'record' => filter_var(env('WGW_VERSIONS_RECORD', true), FILTER_VALIDATE_BOOL),
    ],

    /**
     * Incremental collab saves (#2446). `epochs` off (phase 1): loads answer
     * `mode: fold`, appends and compactions are refused, and old clients keep
     * saving full state. On (phase 2): appends and compaction work, and an
     * old-style load or save of a document with a log or past `e0` is refused.
     */
    'collab' => [
        'epochs' => filter_var(env('WGW_COLLAB_EPOCHS', false), FILTER_VALIDATE_BOOL),
    ],

    /**
     * JMAP envelope blob store (RFC 8620 §6). maxSizeUpload is advertised on
     * the Session resource and enforced on POST /jmap/upload; PHP-level
     * limits (post_max_size) still apply upstream.
     */
    'jmap' => [
        'max_size_request' => (int) env('WGW_JMAP_MAX_SIZE_REQUEST', 5_000_000),
        'max_size_upload' => (int) env('WGW_JMAP_MAX_SIZE_UPLOAD', 25_000_000),
        'blob_ttl_hours' => (int) env('WGW_JMAP_BLOB_TTL_HOURS', 24),
        // RFC 9404 maxSizeBlobSet in octets. Unset, empty or "null" means no
        // limit per file: free disk space is the only bound.
        'max_size_blob_set' => env('WGW_JMAP_MAX_SIZE_BLOB_SET'),
        // Step budget = max_execution_time (0 → step_unlimited_seconds) × share × throughput.
        'step_time_share' => (float) env('WGW_JMAP_STEP_TIME_SHARE', 0.5),
        'step_throughput_bytes' => (int) env('WGW_JMAP_STEP_THROUGHPUT_BYTES', 8 * 1024 * 1024),
        'step_unlimited_seconds' => (int) env('WGW_JMAP_STEP_UNLIMITED_SECONDS', 60),
        // Wall time one assembly step may take before it stops taking more
        // work; capped at the time share of max_execution_time (#2249).
        'step_max_seconds' => (float) env('WGW_JMAP_STEP_MAX_SECONDS', 5),
        'assembly_ttl_hours' => (int) env('WGW_JMAP_ASSEMBLY_TTL_HOURS', 24),
        // Files discovered on disk up to this size are hashed during the walk.
        'discovery_hash_max_bytes' => (int) env('WGW_JMAP_DISCOVERY_HASH_MAX_BYTES', 4 * 1024 * 1024),
        // Share of /jmap/upload and Blob/upload requests that run bounded cleanup.
        'maintenance_share' => (float) env('WGW_JMAP_MAINTENANCE_SHARE', 0.05),
        'download_ticket_idle_minutes' => (int) env('WGW_JMAP_DOWNLOAD_TICKET_IDLE_MINUTES', 30),
        'download_ticket_lifetime_hours' => (int) env('WGW_JMAP_DOWNLOAD_TICKET_LIFETIME_HOURS', 24),
        // Octets the guests of one share link may send in 24 hours (#1715),
        // charged from Content-Length before a part is read. 0 = no budget.
        'guest_upload_bytes_per_day' => (int) env('WGW_GUEST_UPLOAD_BYTES_PER_DAY', 10 * 1024 * 1024 * 1024),
    ],
    /**
     * Browser traffic budget (shared hosting, #2291): the service worker of every
     * browser paces the suite's background requests to these numbers, which it
     * reads from the `X-WGW-Traffic-Budget` header on API answers. A shared
     * host's firewall counts all tabs and devices behind one IP, so a ZIP
     * install defaults to the strict `shared` profile. `standard` is the default
     * on the Docker channel (also Kubernetes, which uses the image) and `off`
     * turns pacing off. Each number overrides its profile; all are clamped to
     * 0-10000; 0 turns pacing off for the per-minute numbers, and a burst of 0
     * is applied as 1.
     *
     * @see docs/realtime-capacity.md
     */
    'traffic' => [
        'profile' => env('WGW_TRAFFIC_PROFILE', env('WGW_INSTALL_CHANNEL') === 'docker' ? 'standard' : 'shared'),
        'background_per_minute' => env('WGW_TRAFFIC_BACKGROUND_PER_MINUTE'),
        'bulk_per_minute' => env('WGW_TRAFFIC_BULK_PER_MINUTE'),
        'burst' => env('WGW_TRAFFIC_BURST'),
        // All native clients behind one address together, for the doorbell and for what follows it.
        'native_doorbell_per_minute' => env('WGW_TRAFFIC_NATIVE_DOORBELL_PER_MINUTE'),
        'native_work_per_minute' => env('WGW_TRAFFIC_NATIVE_WORK_PER_MINUTE'),
    ],
    /**
     * JMAP event source (RFC 8620 §7.3, #1660), short-burst only: every
     * response ends at once. `retry_ms` is the reconnect interval sent to the
     * client; raise it on a slow host. `mesh_ms` is the slow class a linked
     * browser uses (#2984). `server_timing` adds a `Server-Timing`
     * header with the time per state source (for load tests, off by default).
     */
    'jmap_push' => [
        'retry_ms' => (int) env('WGW_JMAP_PUSH_RETRY_MS', 3000),
        // Slow class while a browser is linked to its rooms (#2984, App\Support\BellCadence):
        // unset = 15 s on the `shared` traffic profile, none on the others. Clamped to retry..45 s.
        'mesh_ms' => env('WGW_BELL_MESH_MS'),
        'server_timing' => (bool) env('WGW_JMAP_PUSH_SERVER_TIMING', false),
    ],
    /**
     * A JMAP call or upload slower than this many milliseconds logs
     * `jmap.slow_request` with its method names and its database and storage
     * time (#2244). 0 turns the log off.
     */
    'slow_request_log_ms' => (int) env('WGW_SLOW_REQUEST_LOG_MS', 2000),
    /** Install channel: `docker` (image pull + setup.sh) or `zip` / unset (Admin web updater). */
    'install_channel' => env('WGW_INSTALL_CHANNEL'),
    /** Extra Host names, comma-separated, trusted in addition to the APP_URL host. */
    'trusted_hosts' => env('WGW_TRUSTED_HOSTS'),

    /**
     * Calendar reply mailboxes (#1589): allow an IMAP host on a private or
     * loopback address, and a certificate the system CA store does not trust.
     * For a mail server on the same network as the install, and for local e2e.
     */
    'imip_allow_private_hosts' => (bool) env('WGW_IMIP_ALLOW_PRIVATE_HOSTS', false),

    /**
     * Mail image proxy cache (#401): files on the data disk, least recently used out first.
     * Empty path: `<wgw_data root>/cache/mail-images`. The cap must fit the host's disk.
     */
    'mail_image_cache_path' => (string) env('WGW_MAIL_IMAGE_CACHE_PATH', ''),
    'mail_image_cache_bytes' => (int) env('WGW_MAIL_IMAGE_CACHE_BYTES', 500 * 1024 * 1024),

    /**
     * Installer autofill / headless env (read via {@see WgwInstallEnv}).
     * Set in packages/api/.env or Docker api.env on the wgw-install-config volume.
     *
     * @see docs/install-docker.md#installer-environment-wgw_install_
     */
    'install' => [
        'headless' => env('WGW_INSTALL_HEADLESS', false),
        'db_driver' => env('WGW_INSTALL_DB_DRIVER'),
        'db_sqlite_path' => env('WGW_INSTALL_DB_SQLITE_PATH'),
        'db_host' => env('WGW_INSTALL_DB_HOST'),
        'db_port' => env('WGW_INSTALL_DB_PORT'),
        'db_database' => env('WGW_INSTALL_DB_DATABASE'),
        'db_user' => env('WGW_INSTALL_DB_USER'),
        'db_password' => env('WGW_INSTALL_DB_PASSWORD'),
        'base_uri' => env('WGW_INSTALL_BASE_URI'),
        'base_uri_auto' => env('WGW_INSTALL_BASE_URI_AUTO', false),
        'timezone' => env('WGW_INSTALL_TIMEZONE'),
        'admin_username' => env('WGW_INSTALL_ADMIN_USERNAME'),
        'admin_email' => env('WGW_INSTALL_ADMIN_EMAIL'),
        'admin_password' => env('WGW_INSTALL_ADMIN_PASSWORD'),
        'admin_display_name' => env('WGW_INSTALL_ADMIN_DISPLAY_NAME'),
        'enable_files' => env('WGW_INSTALL_ENABLE_FILES'),
        'enable_calendars' => env('WGW_INSTALL_ENABLE_CALENDARS'),
        'enable_contacts' => env('WGW_INSTALL_ENABLE_CONTACTS'),
        'show_browser_ui' => env('WGW_INSTALL_SHOW_BROWSER_UI'),
    ],

    'auth_realm' => env('WGW_AUTH_REALM', 'SabreDAV'),

    'jwt' => [
        'issuer' => env('WGW_API_JWT_ISSUER', 'wegotworkspace-api'),
        'audience' => env('WGW_API_JWT_AUDIENCE', 'wegotworkspace-clients'),
        'kid' => env('WGW_API_JWT_KID', 'wgw-rs256-v1'),
        'private_key' => env('WGW_API_JWT_PRIVATE_KEY'),
        'public_key' => env('WGW_API_JWT_PUBLIC_KEY'),
        'private_key_path' => env('WGW_API_JWT_PRIVATE_KEY_PATH'),
        'public_key_path' => env('WGW_API_JWT_PUBLIC_KEY_PATH'),
        'previous_kid' => env('WGW_API_JWT_PREVIOUS_KID'),
        'previous_public_key' => env('WGW_API_JWT_PREVIOUS_PUBLIC_KEY'),
        'previous_public_key_path' => env('WGW_API_JWT_PREVIOUS_PUBLIC_KEY_PATH'),
        'access_ttl' => (int) env('WGW_API_JWT_ACCESS_TTL', 3600),
        'refresh_ttl' => (int) env('WGW_API_JWT_REFRESH_TTL', 1209600),
    ],

    'vapid' => [
        'subject' => env('WGW_VAPID_SUBJECT', 'mailto:noreply@example.com'),
        'public_key' => env('WGW_VAPID_PUBLIC_KEY'),
        'private_key' => env('WGW_VAPID_PRIVATE_KEY'),
    ],

    /**
     * Urgent Web Push (#1670): sent right after the write's response. At most
     * this many subscriptions per event, all in parallel, within one deadline;
     * the rest goes out on the next cron sweep. Change only to measure.
     */
    'push' => [
        'urgent' => [
            'max_subscriptions' => (int) env('WGW_PUSH_URGENT_MAX_SUBSCRIPTIONS', 20),
            'timeout_ms' => (int) env('WGW_PUSH_URGENT_TIMEOUT_MS', 1500),
        ],
    ],

    /**
     * Public SPA origin for {@see ApiUrlBuilder::appPath()} (reset mail, /logout).
     * Leave unset in production (SPA and API share a host). Local `pnpm dev` uses the Vite
     * origin from {@code WGW_PUBLIC_WEB_URL} or {@code WGW_VITE_DEV_PORT} in repo-root {@code .env.local}.
     */
    'public_web_url' => env('WGW_PUBLIC_WEB_URL'),
    'vite_dev_port' => env('WGW_VITE_DEV_PORT'),

    /**
     * Public MCP / OAuth origin for local tunnels (ngrok, Tailscale Funnel, …).
     * Honored only when {@code APP_ENV} is not production. Production already has a
     * public site origin and ignores this even if set. No trailing slash.
     * Each developer uses their own tunnel — do not commit a live ngrok host.
     *
     * @see docs/env.md
     */
    'mcp' => [
        'public_origin' => env('WGW_MCP_PUBLIC_ORIGIN'),
    ],

    /**
     * Contacts domain limits. Per-card caps stay on VObjectPayloadGuard
     * (512 KiB / 512 properties). The import body may be larger than one card
     * (photo address books); effective limit is min(this, post_max_size).
     */
    'contacts' => [
        'import_max_bytes' => (int) env('WGW_CONTACTS_IMPORT_MAX_BYTES', 8_388_608),
    ],

    /**
     * Signaling housekeeping. Pruning stale peers and expired mailbox rows is a
     * room-wide sweep, so it rides one request in `prune_one_in` instead of
     * every poll; `wgw:rtc:prune` (every five minutes) sweeps the rest and enforces the 30-day
     * retention on the relay and metrics tables. Set to 1 to prune on every
     * request (tests).
     */
    'rtc' => [
        'prune_one_in' => (int) env('WGW_RTC_PRUNE_ONE_IN', 20),
        'turn_ttl_seconds' => env('WGW_RTC_TURN_TTL_SECONDS', 3600),
        // Per signed-in actor. The relay e2e suite shares one admin across
        // Meet, Docs, and refresh inside a minute, so that process raises this.
        'relay_requests_per_minute' => (int) env('WGW_RTC_RELAY_REQUESTS_PER_MINUTE', 6),
    ],
];
