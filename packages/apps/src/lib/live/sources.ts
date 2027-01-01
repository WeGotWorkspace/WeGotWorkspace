import { WAKE_ROOM_KINDS, type WakeRoomKind } from "@/lib/live/wake/wake-rooms";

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

/**
 * Tier 0 of a source (#2525 section 2.1): how peers tell this browser about a change before the
 * bell does. A `wake` names the room (or rooms) whose roster is the write's audience
 * (`tier0.wakeRoom`, #2980 "How apps plug in"); the writer's tab wakes that room after a write
 * (`src/lib/live/wake/wake-targets.ts` picks it per item). A source whose items are Team-owned
 * or Project items names both: a Project item wakes the Project room and its Team room. `own`
 * is reserved until #2523 question 10 is answered: nothing sends to it.
 */
export type LiveTier0WakeRoom = WakeRoomKind | readonly WakeRoomKind[];

export type LiveTier0Declaration =
  /** No wake: the bell (or a by-name wake from the server's `X-Wgw-Notified`) brings it. */
  | { kind: "none" }
  | { kind: "wake"; wakeRoom: LiveTier0WakeRoom }
  /** The data itself travels peer to peer (Yjs); the room it travels in also carries wakes. */
  | { kind: "content"; wakeRoom: LiveTier0WakeRoom };

export type LiveSourceDeclaration = {
  /** Push types this source rings for; must exist in the server registry. */
  pushTypes: readonly string[];
  /** Rings per pull: leading + trailing edge with this minimum gap; 0 folds only what the hub folds. */
  coalesce: { minGapMs: number };
  /** Tier 0 wake (#2983): every source says which room wakes it, or `none`. */
  tier0: LiveTier0Declaration;
};

/**
 * Why a declaration breaks the Tier 0 contract, or null. A source with a Tier 0 wake (or content)
 * must name its `wakeRoom`, one of {@link WAKE_ROOM_KINDS}; one without a wake names none.
 * Read by the conformance test for every entry of `LIVE_SOURCES`.
 */
export function liveSourceTier0Problem(declaration: LiveSourceDeclaration): string | null {
  const tier0 = declaration.tier0 as { kind?: unknown; wakeRoom?: unknown } | undefined;
  if (tier0 === undefined) return "declares no tier0";
  if (tier0.kind === "none") {
    return tier0.wakeRoom === undefined ? null : "tier0.kind none declares a wakeRoom";
  }
  if (tier0.kind !== "wake" && tier0.kind !== "content")
    return "tier0.kind is not none, wake or content";
  if (tier0.wakeRoom === undefined) return `tier0.kind ${tier0.kind} declares no tier0.wakeRoom`;
  const rooms: unknown[] = Array.isArray(tier0.wakeRoom) ? tier0.wakeRoom : [tier0.wakeRoom];
  if (rooms.length === 0) return `tier0.kind ${tier0.kind} declares no tier0.wakeRoom`;
  for (const room of rooms) {
    if (!WAKE_ROOM_KINDS.includes(room as WakeRoomKind)) {
      return `tier0.wakeRoom ${String(room)} is not one of ${WAKE_ROOM_KINDS.join(", ")}`;
    }
  }
  if (new Set(rooms).size !== rooms.length) return "tier0.wakeRoom names a room twice";
  return null;
}

export type LiveAdapterSourceDeclaration = LiveSourceDeclaration & {
  /** Seat key of the shared seat (one syncing tab per browser, the other tabs re-read the cache). */
  seatApp: "notes" | "contacts" | "calendar" | "meet-chat" | "tasks";
  /** Backup poll: runs only while push is not healthy. */
  backup: { intervalMs: number };
};

export const LIVE_ADAPTER_SOURCES = {
  Notes: {
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
    pushTypes: ["Note", "Notebook"],
    seatApp: "notes",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 10_000 },
  },
  Calendar: {
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
    pushTypes: ["CalendarEvent", "Calendar"],
    seatApp: "calendar",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 10_000 },
  },
  Contacts: {
    // Team address books (`group-{slug}`); Projects have none.
    tier0: { kind: "wake", wakeRoom: "team" },
    pushTypes: ["AddressBook", "ContactCard"],
    seatApp: "contacts",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 10_000 },
  },
  MeetChat: {
    // Team and Project channels; a DM is woken by name (`X-Wgw-Notified`).
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
    pushTypes: ["ChatChannel", "ChatMessage"],
    seatApp: "meet-chat",
    coalesce: { minGapMs: 0 },
    backup: { intervalMs: 4_000 },
  },
} as const satisfies Record<string, LiveAdapterSourceDeclaration>;

/** Sources with their own pull and backup poll (they keep those where they are). */
const LIVE_PULL_SOURCES = {
  // `call-active` / `meet-join-hint` already travel in the Team and Project rooms (presence).
  MeetCallActivity: {
    pushTypes: ["MeetCall"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
  },
  // An invitation is personal: the server names the invitees (`X-Wgw-Notified`). The inbox has
  // its own type since #3228; its state also moves when the invitee's event copy does.
  CalendarInvitations: {
    pushTypes: ["CalendarSchedulingNotification"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "none" },
  },
  // Rides the bell read; mentions and replies name their people (`X-Wgw-Notified`).
  NotificationsInbox: {
    pushTypes: ["Notification"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "none" },
  },
  // Team folders (`/groups/{slug}`) and Project folders.
  DriveFileNodes: {
    pushTypes: ["FileNode"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
  },
  // `ThreadEntry` rings on every comment, reply, edit and reaction in any readable scope. A pull
  // (`/changes`) is in the worker governor's background class (#2291); the gap is this source's
  // own brake (#2581).
  // Task comments wake the list's Team or Project room; Docs and Sheets threads (their own feed)
  // wake the document's room as well.
  ThreadEntry: {
    pushTypes: ["ThreadEntry"],
    coalesce: { minGapMs: 2_000 },
    tier0: { kind: "wake", wakeRoom: ["team", "project", "doc"] },
  },
  Tasks: {
    pushTypes: ["Task", "TaskList"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
  },
  // Project and ProjectCollaborator share one push state (urn:wgw:jmap:projects, #3226).
  Projects: {
    pushTypes: ["Project", "ProjectCollaborator"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "wake", wakeRoom: ["team", "project"] },
  },
  // Mail (#401): the server rings when a fetch or a write changes a mail account the user may use.
  Mail: { pushTypes: ["Email"], coalesce: { minGapMs: 0 }, tier0: { kind: "none" } },
  // Personal account security lists (#3229): only the user's own sessions change them.
  AppPasswords: { pushTypes: ["AppPassword"], coalesce: { minGapMs: 0 }, tier0: { kind: "none" } },
  McpGrants: { pushTypes: ["McpGrant"], coalesce: { minGapMs: 0 }, tier0: { kind: "none" } },
  // Every save of a text file moves its open head, so this rings while someone types: the gap
  // keeps an open history panel to one page pull per two seconds (#3225).
  Versions: {
    pushTypes: ["FileVersion"],
    coalesce: { minGapMs: 2_000 },
    tier0: { kind: "none" },
  },
  // Share dialogs and Shared with me (#3223). A share names its sharees (`X-Wgw-Notified`);
  // a member's shared roots also arrive as FileNode changes.
  FileShares: {
    pushTypes: ["FileShare"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "none" },
  },
  // The caller's own profile and settings (#3221). Personal: a save in another tab or device,
  // an admin's role change or a Team join reaches it through the bell; no peer wakes it.
  UserSettings: {
    pushTypes: ["UserSettings"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "none" },
  },
  // Personal calendar settings (#3228): only the owner writes them, so no room hears of it.
  CalendarSettings: {
    pushTypes: ["WorkingHours", "AvailabilitySettings", "CalendarReplyMailbox"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "none" },
  },
  // Team rosters (#3227): the member headers and the members dialog; a member write wakes the Team room.
  Teams: {
    pushTypes: ["Team"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "wake", wakeRoom: "team" },
  },
  // Admin Users and Teams (#3230): only admins get these types; other admin tabs re-read the lists.
  AdminDirectory: {
    pushTypes: ["AdminUser", "AdminTeam"],
    coalesce: { minGapMs: 1_000 },
    tier0: { kind: "none" },
  },
  // The admin page (#3231): the update and search-reindex jobs, and the updater's backups. The
  // server rings every admin; no peer wakes them.
  AdminJobs: { pushTypes: ["AdminJob"], coalesce: { minGapMs: 0 }, tier0: { kind: "none" } },
  AdminBackups: { pushTypes: ["AdminBackup"], coalesce: { minGapMs: 0 }, tier0: { kind: "none" } },
} as const satisfies Record<string, LiveSourceDeclaration>;

export const LIVE_SOURCES = {
  ...LIVE_ADAPTER_SOURCES,
  ...LIVE_PULL_SOURCES,
} as const satisfies Record<string, LiveSourceDeclaration>;

export type LiveAdapterSourceName = keyof typeof LIVE_ADAPTER_SOURCES;
export type LiveSourceName = keyof typeof LIVE_SOURCES;

/**
 * Wake coverage of this build (#2523 section 8, #2984). `all-ui-writes` when every source passes
 * the Tier 0 contract: each names the room its UI writes wake, or is personal and woken by name
 * from the server's `X-Wgw-Notified` (`kind: "none"`). Only then may the doorbell use the
 * server's slow class; one source without a declaration turns it off for the whole browser.
 */
export const LIVE_WAKE_COVERAGE: "all-ui-writes" | "partial" = Object.values(LIVE_SOURCES).every(
  (declaration) => liveSourceTier0Problem(declaration) === null,
)
  ? "all-ui-writes"
  : "partial";
