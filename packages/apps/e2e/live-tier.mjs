/**
 * Playwright specs that drive the live app and API.
 * `playwright.config.mjs` ignores these. `playwright.live.config.mjs` runs the
 * live tier. `playwright.chaos.config.mjs` runs the real-time chaos suite.
 * `playwright.relay.config.mjs` runs the local coturn relay tier.
 *
 * `liveTierSpecs` lists the live tier: one spec name per line (no
 * `.spec.ts`), in alphabetical order, each with a trailing comma. To add a
 * live spec, add one line in its sorted place. Two pull requests that each
 * add a spec then merge without a conflict.
 * `tools/live-e2e-webserver.test.mjs` checks the order.
 */
export const liveTierSpecs = [
  "account-reads-shared",
  "auth-password-change-signs-out",
  "background-sync-shared-pace",
  "bell-slow-class",
  "calendar-availability-public-link",
  "calendar-birthdays",
  "calendar-delete-mid-round",
  "calendar-far-week-event",
  "calendar-invitations-push",
  "calendar-late-first-load",
  "calendar-list-autosave-reload",
  "calendar-many-events-window",
  "calendar-offline-week-event",
  "calendar-push",
  "calendar-shared-caches",
  "calendar-team-availability-off-hours",
  "calendar-team-availability-offline",
  "calendar-team-availability-push",
  "calendar-team-availability-shared",
  "calendar-visible-refresh",
  "calm-reconnect",
  "contacts-detail-pass",
  "contacts-first-download",
  "contacts-first-open-count",
  "contacts-import-retry",
  "contacts-list-windowed",
  "contacts-offline-read-only",
  "contacts-open-draft-merge",
  "contacts-photo-pass",
  "contacts-push",
  "dashboard-live",
  "dashboard-notification-scope",
  "docs-collab-access-revoked",
  "docs-collab-concurrent-typing",
  "docs-collab-doorbell",
  "docs-collab-external-write",
  "docs-collab-invited-guest",
  "docs-collab-log-mixed-room",
  "docs-collab-orphan-save-412",
  "docs-collab-push-heartbeat",
  "docs-collab-racing-open",
  "docs-collab-reload-before-save",
  "docs-collab-signaling-lane",
  "docs-collab-solo-read",
  "docs-collab-suggest-save",
  "docs-comments-expired-state",
  "docs-comments-open-no-write",
  "docs-comments-push",
  "docs-docx-save-as-markdown",
  "docs-download-word",
  "docs-home-browse",
  "docs-home-sync-dot",
  "docs-import-word-file",
  "docs-inbound-sync",
  "docs-invited-guest-no-offline",
  "docs-invited-guest-open",
  "docs-offline-gaps",
  "docs-offline-sync",
  "docs-open-by-id",
  "docs-open-cached-row",
  "docs-page-break-two-tabs",
  "docs-page-engine",
  "docs-page-engine-collab",
  "docs-print",
  "docs-second-tab-principal-roster",
  "docs-share-rights-offline",
  "docs-suggestion-reaction-author",
  "docs-tags",
  "docs-version-history-push",
  "docs-version-restore",
  "drive-content-remote-edit",
  "drive-file-node-push",
  "drive-first-sync",
  "drive-first-sync-concurrent-write",
  "drive-folder-download",
  "drive-guest-large-download",
  "drive-guest-upload",
  "drive-inbound-many-files",
  "drive-inbound-swap",
  "drive-list-windowed",
  "drive-offline-home",
  "drive-offline-indicator",
  "drive-selection-download",
  "drive-share-dialog-push",
  "drive-share-push",
  "drive-tags",
  "drive-tags-bulk",
  "drive-upload-batch-dialog",
  "drive-upload-errors",
  "drive-upload-folder",
  "drive-upload-queue",
  "drive-upload-recovery",
  "inbound-sync-one-tab",
  "inbound-sync-tasks-drive",
  "meet-adhoc-two-users",
  "meet-audio-only-camera",
  "meet-call-cost-measure",
  "meet-call-doorbell",
  "meet-call-grid-measure",
  "meet-call-scroll-grid",
  "meet-call-setup-lane",
  "meet-camera-back-before-announcement",
  "meet-camera-stall",
  "meet-camera-stopped",
  "meet-chat-files",
  "meet-chat-history-catchup",
  "meet-chat-images",
  "meet-chat-jmap-writes",
  "meet-chat-link-preview",
  "meet-chat-push",
  "meet-chat-read-requests",
  "meet-chat-windowed",
  "meet-connect-time-measure",
  "meet-frames-worker-measure",
  "meet-frozen-video-avatar",
  "meet-guest-chat",
  "meet-guest-video-mirror",
  "meet-join-budget-measure",
  "meet-join-media-off",
  "meet-media-state-dc",
  "meet-mesh-channel-roster",
  "meet-mesh-send-budget",
  "meet-missing-streams-repro",
  "meet-opus-dtx",
  "meet-peer-signal",
  "meet-phone-camera-off-repro",
  "meet-push-heartbeat",
  "meet-reconnect-after-stall",
  "meet-rejoin-after-leave",
  "meet-relay-priority",
  "meet-relay-tree",
  "meet-relay-tree-measure",
  "meet-scrolled-out-tiles",
  "meet-share-paused",
  "meet-speaker-send-budget",
  "meet-speech-stats-measure",
  "meet-video-frames",
  "meet-video-frames-measure",
  "meet-video-frames-real-browser",
  "meet-video-frames-share",
  "meet-video-hints",
  "meet-video-hints-measure",
  "meet-video-mirror",
  "meet-view-hint-faults",
  "meet-webcodecs-phone-probe",
  "mesh-check-now",
  "notes-collab-access-lost",
  "notes-collab-missed-tail",
  "notes-collab-planted-state",
  "notes-collab-steady-typing",
  "notes-create-lost-response",
  "notes-jmap-writes",
  "notes-leave-within-save-delay",
  "notes-list-preview-hydrate",
  "notes-list-windowed",
  "notes-markdown-import",
  "notes-mode-off",
  "notes-new-before-notebooks-load",
  "notes-new-tab-unsaved-text",
  "notes-offline-sync",
  "notes-push-network-loss",
  "notes-push-open-note",
  "notes-relist-many-notes",
  "notes-save-in-flight",
  "notes-sharee-star",
  "notes-undo-two-users",
  "notifications-hidden-call",
  "notifications-inbox-poll",
  "notifications-inbox-push",
  "notifications-jmap-sync",
  "notifications-read-batch",
  "notifications-time-zone",
  "notifications-toast",
  "presence-collab-ice-batch",
  "presence-offline-start",
  "presence-second-tab-keeps-mesh",
  "presence-team-rooms",
  "project-collaborator-call",
  "project-collaborator-chat",
  "project-collaborator-dm",
  "project-collaborator-offline-copy",
  "project-collaborator-presence",
  "project-collaborator-shell",
  "projects-filter-two-apps",
  "projects-room-reads-shared",
  "push-mesh-interval",
  "queued-write-reload",
  "room-wake-apps",
  "room-wake-doc-tabs",
  "room-wake-drive-upload",
  "room-wake-drops",
  "room-wake-relay",
  "rtc-idle-poll",
  "rtc-signal-names-mixed",
  "server-outage",
  "settings-app-passwords-push",
  "settings-calendar-availability",
  "settings-calendar-working-hours",
  "settings-calendar-working-hours-push",
  "settings-dialog-stays-open",
  "settings-offline-clear-cache",
  "settings-offline-mode",
  "settings-team-members-push",
  "sheets-a11y",
  "sheets-app",
  "sheets-cell-type",
  "sheets-checkbox",
  "sheets-collab",
  "sheets-conditional-format",
  "sheets-filter",
  "sheets-filter-keys",
  "sheets-filter-print",
  "sheets-find",
  "sheets-grid-ops",
  "sheets-guest-csv",
  "sheets-header-row",
  "sheets-hide",
  "sheets-imported-notes",
  "sheets-list-other",
  "sheets-merge",
  "sheets-merge-fixes",
  "sheets-offline",
  "sheets-offline-open",
  "sheets-print",
  "sheets-range-validation",
  "sheets-share-revoked",
  "sheets-slow-read-keeps-content",
  "sheets-too-large",
  "sheets-touch",
  "sheets-type-mark",
  "sheets-wrap",
  "sheets-wrap-cell",
  "sheets-wrap-collab",
  "storage-device-answer-copies-memory",
  "storage-device-choice-every-signin",
  "storage-forced-signout",
  "storage-lean-chat",
  "storage-lean-contacts",
  "storage-lean-notes",
  "storage-shared-profile",
  "sync-notice-bar",
  "tasks-assignees",
  "tasks-batched-flush",
  "tasks-board-order",
  "tasks-comments-push",
  "tasks-create-lost-response",
  "tasks-ics-import",
  "tasks-inbound-sync",
  "tasks-list-pages",
  "tasks-list-progressive-off",
  "tasks-list-progressive-write",
  "tasks-list-windowed",
  "tasks-live-text",
  "tasks-orphan-save",
  "tasks-push",
  "tasks-reload-queued-create",
  "tasks-subtasks-live",
  "tasks-tags-offline",
  "tasks-thread-live",
  "teams-members-push",
  "traffic-hidden-tab-recovery",
  "two-factor",
  "two-factor-policy",
  "undo-offline",
  "versions-offline-checkpoints",
];

export const liveTierSpecPattern = new RegExp(`(?:${liveTierSpecs.join("|")})\\.spec\\.ts`);

/**
 * Notes sync matrix: every action × tab setup × connectivity case (about 110
 * cases, about 90 minutes on one CI runner against Vite dev). Its own nightly
 * job in four shards, so the live tier stays short.
 */
export const notesSyncMatrixSpecPattern = /notes-sync-matrix\.spec\.ts/;

/**
 * Tasks sync matrix (#1565): every action × tab setup × connectivity case,
 * plus the inbound cases (changes token, full-list fallback, conflict check,
 * list deletes). Its own nightly job, like the Notes matrix.
 */
export const tasksSyncMatrixSpecPattern = /tasks-sync-matrix\.spec\.ts/;

/**
 * Docs sync matrix (#1563): every action × tab setup × connectivity case on a
 * Doc (create, rename, move, body edit, empty body, trash, restore, delete,
 * star, share), plus a case per fixed offline gap. Its own nightly job, like
 * the Notes matrix.
 */
export const docsSyncMatrixSpecPattern = /docs-sync-matrix\.spec\.ts/;

/**
 * Contacts sync matrix (#1565): the inbound cases (changes token on reload and
 * on reconnect, full-list fallback, queued-write conflict check). Its own
 * nightly job, like the Notes matrix.
 */
export const contactsSyncMatrixSpecPattern = /contacts-sync-matrix\.spec\.ts/;

/**
 * Calendar sync matrix (#1565): the open tab's inbound cases (changes through
 * CalendarEvent/changes, full-list fallback, queued-write conflict check). Its
 * own nightly job, like the Contacts matrix.
 */
export const calendarSyncMatrixSpecPattern = /calendar-sync-matrix\.spec\.ts/;

/**
 * Meet chat sync matrix (#1565): chat on the shared offline engine (cold
 * offline open, offline send and reload, second tab, a refused send, changes
 * through the channel token). Needs the production build for the offline
 * cases. Its own nightly job, like the Contacts matrix.
 */
export const meetChatSyncMatrixSpecPattern = /meet-chat-sync-matrix\.spec\.ts/;

/**
 * Requests per view open: each read once. Runs on the production build in the
 * nightly matrix job, because the dev server's React StrictMode runs every
 * effect twice and the counts would not be what a person's browser sends.
 */
export const viewOpenBudgetSpecPattern = /view-open-request-budget\.spec\.ts/;

/** Real-time chaos suite (#1091). Parallel, and not part of the Storybook tier. */
export const chaosTierSpecPattern = /rtc-chaos\.spec\.ts/;

/** Local coturn relay tier. One worker, and not part of pull-request CI. */
export const relayTierSpecPattern = /rtc-relay\.spec\.ts/;

/**
 * Production-build PWA tier: `vite build` plus `vite preview`, where the
 * service worker precaches every chunk, lazy app chunks included (#1628).
 * `playwright.pwa.config.mjs` runs it. Not part of the Storybook or live tier.
 */
export const pwaTierSpecPattern =
  /(drive-offline-tree|pwa-offline-before-fill|pwa-offline-reload|pwa-route-before-fill|pwa-shell-fill-offline|pwa-update-activates|pwa-update-call-guard|pwa-update-during-fill)\.spec\.ts/;

/**
 * Traffic budget measurement (#2292): several minutes per scenario against the
 * live stack. `playwright.traffic.config.mjs` runs it. Not part of the
 * Storybook or live tier. `chat-message-request-budget` (#2986) counts what
 * one chat message costs its readers.
 */
export const trafficTierSpecPattern =
  /(traffic-budget|chat-message-request-budget|tasks-request-count)\.spec\.ts/;
