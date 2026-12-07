/**
 * What each app listens to, in one place (#2586, Epic #2525 chunk 5). An app
 * states its push types, how it pulls, its backup poll, its cadence class and
 * its staleness tolerance; `useLiveSource` does the rest. The types must exist
 * in the server registry (`Push/Sources/*PushSource.php`).
 *
 * Cursor storage keys, the SSE wire format and the backup cadences are
 * unchanged by this declaration: it names them, it does not move them.
 */

export type LivePullKind = "jmap-adapter" | "pulled-list" | "rest-changes" | "inbox" | "custom";
export type LiveCadenceClass = "interactive" | "ambient" | "lazy";
export type LiveSeat = "shared" | "per-tab" | "none";
export type LiveTier0 = {
  kind: "none" | "wake" | "content";
  /** Which UI writes the writer's tab names to every audience member. */
  coverage: "all-ui-writes" | "partial" | "none";
};

export type LiveSourceDeclaration = {
  /** Push types this app rings for; must exist in the server registry. */
  pushTypes: readonly string[];
  pull: LivePullKind;
  /** Where the pull keeps its position: the adapter's own memory, a meta key, or none. */
  cursor: "adapter-memory" | `meta:${string}` | "none";
  /** `shared`: one syncing tab per browser; the other tabs re-read the cache. */
  seat: LiveSeat;
  /** Seat key of the shared seat (the `SharedInboundApp` name). */
  seatApp?: "notes" | "contacts" | "calendar" | "meet-chat" | "tasks";
  tier0: LiveTier0;
  /** Rings per pull: leading + trailing edge with this minimum gap; 0 folds only what the hub folds. */
  coalesce: { minGapMs: number };
  /** Backup poll: runs only while push is not healthy. */
  backup: { class: LiveCadenceClass; intervalMs: number };
  cadence: LiveCadenceClass;
  /** Staleness (seconds) for changes no wake covers (DAV clients, server jobs). Mandatory. */
  toleranceSec: number;
  offline: "cache-then-pull";
};

export const LIVE_SOURCES = {
  Notes: {
    pushTypes: ["Note", "Notebook"],
    pull: "jmap-adapter",
    cursor: "adapter-memory",
    seat: "shared",
    seatApp: "notes",
    tier0: { kind: "wake", coverage: "partial" },
    coalesce: { minGapMs: 0 },
    backup: { class: "ambient", intervalMs: 10_000 },
    cadence: "ambient",
    toleranceSec: 30,
    offline: "cache-then-pull",
  },
  Calendar: {
    pushTypes: ["CalendarEvent", "Calendar"],
    pull: "jmap-adapter",
    cursor: "adapter-memory",
    seat: "shared",
    seatApp: "calendar",
    tier0: { kind: "wake", coverage: "partial" },
    coalesce: { minGapMs: 0 },
    backup: { class: "ambient", intervalMs: 10_000 },
    cadence: "ambient",
    toleranceSec: 30,
    offline: "cache-then-pull",
  },
  Contacts: {
    pushTypes: ["AddressBook", "ContactCard"],
    pull: "jmap-adapter",
    cursor: "adapter-memory",
    seat: "shared",
    seatApp: "contacts",
    tier0: { kind: "wake", coverage: "partial" },
    coalesce: { minGapMs: 0 },
    backup: { class: "ambient", intervalMs: 10_000 },
    cadence: "ambient",
    toleranceSec: 30,
    offline: "cache-then-pull",
  },
  MeetChat: {
    pushTypes: ["ChatChannel", "ChatMessage"],
    pull: "jmap-adapter",
    cursor: "adapter-memory",
    seat: "shared",
    seatApp: "meet-chat",
    tier0: { kind: "wake", coverage: "all-ui-writes" },
    coalesce: { minGapMs: 0 },
    backup: { class: "interactive", intervalMs: 4_000 },
    cadence: "interactive",
    toleranceSec: 30,
    offline: "cache-then-pull",
  },
} as const satisfies Record<string, LiveSourceDeclaration>;

export type LiveSourceName = keyof typeof LIVE_SOURCES;
