/**
 * What each live source listens to, in one place (#2586, Epic #2525 chunk 5).
 * A source states its push types, its coalescing gap and, for adapter-pulled
 * apps, its seat and backup poll; `useLiveSource` (adapter) and `useLivePull`
 * (any other pull) do the rest. The types must exist in the server registry
 * (`Push/Sources/*PushSource.php`). Nothing outside this folder calls
 * `useJmapStateChange` (`tools/live-source-callers.test.mjs`).
 *
 * Cursor storage keys, the SSE wire format and the backup cadences are
 * unchanged by this declaration: it names them, it does not move them.
 */

export type LiveSourceDeclaration = {
  /** Push types this source rings for; must exist in the server registry. */
  pushTypes: readonly string[];
  /** Rings per pull: leading + trailing edge with this minimum gap; 0 folds only what the hub folds. */
  coalesce: { minGapMs: number };
};

export type LiveAdapterSourceDeclaration = LiveSourceDeclaration & {
  /** Seat key of the shared seat (one syncing tab per browser, the other tabs re-read the cache). */
  seatApp: "notes" | "contacts" | "calendar" | "meet-chat" | "tasks";
  /** Backup poll: runs only while push is not healthy. */
  backup: { intervalMs: number };
};

export const LIVE_ADAPTER_SOURCES = {
  Notes: {
    pushTypes: ["Note", "Notebook"],
    seatApp: "notes",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 10_000 },
  },
  Calendar: {
    pushTypes: ["CalendarEvent", "Calendar"],
    seatApp: "calendar",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 10_000 },
  },
  Contacts: {
    pushTypes: ["AddressBook", "ContactCard"],
    seatApp: "contacts",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 10_000 },
  },
  MeetChat: {
    pushTypes: ["ChatChannel", "ChatMessage"],
    seatApp: "meet-chat",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 4_000 },
  },
} as const satisfies Record<string, LiveAdapterSourceDeclaration>;

/** Sources with their own pull and backup poll (they keep those where they are). */
const LIVE_PULL_SOURCES = {
  MeetCallActivity: { pushTypes: ["MeetCall"], coalesce: { minGapMs: 0 } },
  CalendarInvitations: { pushTypes: ["CalendarEvent"], coalesce: { minGapMs: 0 } },
  NotificationsInbox: { pushTypes: ["Notification"], coalesce: { minGapMs: 0 } },
  DriveFileNodes: { pushTypes: ["FileNode"], coalesce: { minGapMs: 0 } },
  // `ThreadEntry` rings on every comment, reply, edit and reaction in any readable scope, and a
  // pull is a JMAP-class request the governor does not delay, so the gap is the only brake (#2581).
  ThreadEntry: { pushTypes: ["ThreadEntry"], coalesce: { minGapMs: 2_000 } },
  Tasks: { pushTypes: ["Task", "TaskList"], coalesce: { minGapMs: 0 } },
  Projects: { pushTypes: ["Project"], coalesce: { minGapMs: 0 } },
} as const satisfies Record<string, LiveSourceDeclaration>;

export const LIVE_SOURCES = {
  ...LIVE_ADAPTER_SOURCES,
  ...LIVE_PULL_SOURCES,
} as const satisfies Record<string, LiveSourceDeclaration>;

export type LiveAdapterSourceName = keyof typeof LIVE_ADAPTER_SOURCES;
export type LiveSourceName = keyof typeof LIVE_SOURCES;
