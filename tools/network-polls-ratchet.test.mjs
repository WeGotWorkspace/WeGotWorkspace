import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Ratchet for client timers, version 2 (#2298, #2587, Epic #2525). Every timer
 * that can repeat in `packages/apps/src` needs an entry below with a gate and a
 * reason. A new timer without an entry fails, and so does an entry that no
 * longer matches anything, so the list cannot go stale.
 *
 * What counts as a timer (the scan is on source text, comments skipped):
 * - every `setInterval(` (the entry also states how many there are in the file);
 * - every constant named `*_POLL_*`, `*_TICK_*`, `*_INTERVAL_*` or `*_RESYNC_*`
 *   ending in `_MS` (names with `MIN_` or `TIMEOUT` are limits, not timers);
 * - every recursive timer loop: a function or method whose own body calls
 *   `setTimeout(` or `scheduleTimeout(` with a callback that calls the function
 *   again (`loop(name)` in the key).
 *
 * Each entry carries a machine-readable gate:
 * - `push-down`: runs only while push is not healthy (the doorbell pattern,
 *   docs/architecture/jmap-push.md#doorbell-pattern);
 * - `no-network`: sends no request (cross-tab pings, local reads);
 * - `local-ui`: a clock, animation or throttle for the screen, no request;
 * - `mailbox`: the room mailbox of a WebRTC peer (cadence set by poll-cadence);
 * - `signaling-lane`: the signaling lane's own timer;
 * - `always`: sends requests with no push gate. The count of these entries may
 *   only go down (ALWAYS_BUDGET); a new one needs a registry entry that rings
 *   instead (`.agents/skills/live-source/SKILL.md`), not a bigger budget.
 *
 * It reads source text, so it lives in tools/ (run by `ci:quality:apps`), not in
 * the app's vitest suite, which must not assert on source text. The single hook
 * rule (`useJmapStateChange` only inside `lib/live`) is in
 * `live-source-callers.test.mjs`.
 */
const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "apps",
  "src",
);

const GATES = [
  "push-down",
  "no-network",
  "local-ui",
  "mailbox",
  "signaling-lane",
  "always",
];

/** The most `always` entries allowed. Lower it when one is gated or removed; never raise it. */
const ALWAYS_BUDGET = 17;

const TIMER_CONSTANT =
  /\bconst\s+((?:[A-Z0-9]+_)*(?:POLL|TICK|INTERVAL|RESYNC)(?:_[A-Z0-9]+)*_MS)\b/g;
const SET_INTERVAL = /\bsetInterval\s*\(/g;
const NOT_A_TIMER_NAME = /(?:^|_)(?:MIN|TIMEOUT)(?:_|$)/;

/** `file::constant`, `file::setInterval` or `file::loop(name)` → [gate, why, count?]. */
const ALLOWED = {
  "sheets-core/stories/sheet-grid.stories.tsx::setInterval": [
    "no-network",
    "Storybook demo peer typing into the in-memory spreadsheet, no network",
  ],
  "sheets-core/stories/sheets-story-scope.tsx::setInterval": [
    "no-network",
    "Storybook demo peers typing into the in-memory spreadsheet, no network",
  ],
  "docs-core/src/collab/use-docs-threads-source.ts::DOCS_THREADS_POLL_MS": [
    "push-down",
    "Docs threads backup pull, runs only while push is down (use-push-pulled-list)",
  ],
  "lib/offline/core/sw-update.ts::setInterval": [
    "no-network",
    "a worker update reload that waits out a call: checks the page's leave guards and idle state, sends no request",
  ],
  "lib/live/use-push-backup-poll.ts::setInterval": [
    "push-down",
    "the one backup poll of every inbound sync, armed only while push is not healthy (#2296)",
  ],
  "notes-core/src/use-notes-live-inbound.ts::NOTES_CHANGES_POLL_MS": [
    "push-down",
    "Notes /changes backup poll, only while push is not healthy",
  ],
  "notes-core/src/use-notes-api.ts::setInterval": [
    "always",
    "Notes list refresh at NOTES_CHANGES_POLL_MS for the on-screen list",
  ],
  "calendar-core/src/calendar-refresh.ts::CALENDAR_BACKGROUND_POLL_MS": [
    "push-down",
    "Calendar event and invitations backup poll, armed only while push is down",
  ],
  "lib/offline/contacts/use-contacts-live-inbound.ts::CONTACTS_CHANGES_POLL_MS":
    ["push-down", "Contacts /changes backup poll while push is down"],
  "lib/offline/tasks/tasks-inbound-sync.ts::TASKS_INBOUND_POLL_MS": [
    "push-down",
    "Tasks inbound backup poll while push is down",
  ],
  "meet-core/src/use-meet-chat-live-inbound.ts::CHAT_CHANGES_POLL_MS": [
    "push-down",
    "Meet chat /changes backup poll while push is down",
  ],
  "notifications-core/src/notifications-provider.tsx::NOTIFICATIONS_INBOX_POLL_MS":
    ["push-down", "inbox poll while push is down"],
  "lib/jmap-client/adapter/JmapInboundAdapter.ts::setInterval": [
    "push-down",
    "the inbound adapter's poll timer, driven by startPolling(ms) from each app",
  ],
  "lib/jmap-client/adapter/JmapInboundAdapter.ts::WIPE_RESYNC_RETRY_MS": [
    "push-down",
    "one retry timer, armed only while a wipe mark is set and the full re-list failed; no push may come to redo it",
  ],
  "admin-core/src/use-admin-update-poll.ts::UPDATE_PROGRESS_POLL_MS": [
    "always",
    "update status while an update runs; no push type exists for it",
  ],
  "admin-core/src/use-admin-update-poll.ts::UPDATE_IDLE_POLL_MS": [
    "always",
    "update status check on the admin page, once a minute",
  ],
  "meet-core/src/use-meet-channel-call-activity.ts::MEET_CALL_ACTIVITY_POLL_MS":
    [
      "push-down",
      "backup poll of who is in a channel call; runs only while push is down, `MeetCall` rings it otherwise (#2295)",
    ],
  "wegotworkspace/src/dashboard/dashboard.tsx::setInterval": [
    "local-ui",
    "no network: re-renders the dashboard once a minute so ended meetings drop off",
  ],
  "meet-core/src/use-meet-elapsed-label.ts::setInterval": [
    "local-ui",
    "local call clock: ticks the call timer once a second while joined, no network",
  ],
  "meet-core/src/meet-stats-beacon.ts::MEET_STATS_INTERVAL_MS": [
    "no-network",
    "dev-only measurement beacon, off unless `?meetStats=` opts a tuning build in; never runs in a release build",
  ],
  "meet-core/src/meet-stats-beacon.ts::setInterval": [
    "no-network",
    "dev-only measurement beacon: a frame scan and the summary timer, only in an opted-in tuning build",
    2,
  ],
  "meet-core/src/use-meet-invite-probe.ts::setInterval": [
    "always",
    "Meet invite probe while the invite page waits",
  ],
  "meet-core/src/use-meet-inbound-media-hints.ts::setInterval": [
    "always",
    "Meet media hints for the open call",
  ],
  "lib/rtc/session/poll-cadence.ts::COLLAB_ALONE_POLL_INTERVAL_MS": [
    "mailbox",
    "room mailbox cadence when alone in a Docs room",
  ],
  "lib/rtc/session/poll-cadence.ts::COLLAB_STABLE_POLL_INTERVAL_MS": [
    "mailbox",
    "room mailbox cadence once peers are linked",
  ],
  "lib/rtc/session/poll-cadence.ts::MEET_IDLE_POLL_INTERVAL_MS": [
    "mailbox",
    "room mailbox floor for idle Meet rooms",
  ],
  "lib/rtc/session/poll-cadence.ts::HIDDEN_IDLE_POLL_INTERVAL_MS": [
    "mailbox",
    "room mailbox cadence for a hidden tab",
  ],
  "lib/rtc/session/poll-cadence.ts::DOORBELL_HEARTBEAT_POLL_INTERVAL_MS": [
    "mailbox",
    "room mailbox heartbeat while the room doorbell covers changes",
  ],
  "presence-core/src/presence-rtc-session.ts::ACTIVE_STEADY_POLL_MS": [
    "mailbox",
    "presence mailbox while a peer is dialing (the short fast poll)",
  ],
  "presence-core/src/presence-rtc-session.ts::ALONE_STEADY_POLL_MS": [
    "mailbox",
    "presence mailbox cadence when alone",
  ],
  "presence-core/src/presence-rtc-session.ts::IDLE_STEADY_POLL_MS": [
    "mailbox",
    "presence mailbox cadence with linked peers",
  ],
  "presence-core/src/presence-provider.tsx::setInterval": [
    "always",
    "presence boot recheck and team check timers",
    2,
  ],
  "text-editor-core/docs-collab/docs-collab-http-wire.ts::YJS_HTTP_POLL_MS": [
    "always",
    "Yjs HTTP fallback poll in fast mode (a peer is syncing)",
  ],
  "text-editor-core/docs-collab/docs-collab-http-wire.ts::YJS_HTTP_IDLE_POLL_MS":
    ["always", "Yjs HTTP fallback poll in idle mode"],
  "text-editor-core/docs-collab/docs-collab-http-sync.ts::setInterval": [
    "always",
    "Yjs HTTP resync of due documents",
  ],
  "thread-ui/src/use-thread-live.ts::THREAD_POLL_MS": [
    "push-down",
    "push-down: open comment thread backup poll, armed only while push is down; `ThreadEntry` rings it otherwise (#2581)",
  ],
  "lib/offline/drive/upload/drive-upload-runner.ts::DRIVE_UPLOAD_SPACE_POLL_MS":
    ["always", "storage space probe while an upload is blocked on quota"],
  "lib/offline/drive/upload/drive-upload-leave-warning.ts::setInterval": [
    "no-network",
    "last-tab check for the upload leave warning; no network",
  ],
  "lib/api/wgw/session-keeper.ts::setInterval": [
    "always",
    "session keep-alive ping",
  ],
  "presence-core/src/principal-tab-sync.ts::setInterval": [
    "no-network",
    "no network: cross-tab election ping",
    2,
  ],
  "text-editor-core/docs-collab/docs-collab-tab-sync.ts::setInterval": [
    "no-network",
    "no network: cross-tab election ping",
    2,
  ],
  "lib/cross-tab/cross-tab-lock.ts::CROSS_TAB_LOCK_POLL_MS": [
    "no-network",
    "no network: Web Lock fallback poll",
  ],
  "lib/cross-tab/cross-tab-lock.ts::setInterval": [
    "no-network",
    "no network: lock fallback timer",
  ],
  "lib/offline/core/sw-shell-fill-message.ts::setInterval": [
    "no-network",
    "no network: a message to the service worker once a minute that keeps the one-time background fill of app code going (#3275); the fill paces itself (SHELL_FILL_PACE, at most 12 a minute) and the timer stops once the worker reports done",
  ],
  "lib/rtc/session/push-heartbeat-peers.ts::setInterval": [
    "no-network",
    "no network: rewrites this tab's push-heartbeat peers in localStorage every 20 s",
  ],
  "text-editor-core/src/text-editor-print.ts::PRINT_IMAGE_POLL_MS": [
    "no-network",
    "no network: waits for images before printing (setTimeout)",
  ],
  "hooks/use-failed-outbox-count.ts::setInterval": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "notes-core/src/use-notes-pending-sync.ts::setInterval": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "notes-core/src/use-notes-pending-sync.ts::POLL_INTERVAL_MS": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "calendar-core/src/use-calendar-pending-sync.ts::setInterval": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "contacts-core/src/use-contacts-pending-sync.ts::setInterval": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "tasks-core/src/use-tasks-pending-sync.ts::setInterval": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "calendar-core/src/use-calendar-pending-sync.ts::POLL_INTERVAL_MS": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "contacts-core/src/use-contacts-pending-sync.ts::POLL_INTERVAL_MS": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "hooks/use-failed-outbox-count.ts::POLL_INTERVAL_MS": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "tasks-core/src/use-tasks-pending-sync.ts::POLL_INTERVAL_MS": [
    "no-network",
    "no network: reads the local outbox",
  ],
  "calendar-core/src/calendar-notice-bar.tsx::setInterval": [
    "local-ui",
    "no network: redraws a time stamp",
  ],
  "lib/calendar-elements/CalendarTimelineView/CalendarTimelineView.ts::setInterval":
    ["local-ui", "no network: moves the now line"],
  "meet-core/src/meet-relay-tree.ts::setInterval": [
    "no-network",
    "no network: relay tree ticks read local WebRTC stats and send data channel frames to peers",
    3,
  ],
  "meet-core/src/meet-mesh-send-budget.ts::setInterval": [
    "no-network",
    "no network: samples the local WebRTC send estimate once a second while joined without a relay tree, and re-fits the mesh links' send caps",
  ],
  "meet-core/src/use-meet-now-clock.ts::setInterval": [
    "local-ui",
    "no network: clock",
  ],
  "meet-core/src/use-meet-speech-levels.ts::setInterval": [
    "local-ui",
    "no network: audio level sampling",
  ],
  "meet-core/src/use-meet-tile-budget.ts::setInterval": [
    "local-ui",
    "no network: judges the tile budget every 4 s from stats the call already read (#2815)",
  ],
  "meet-core/src/use-meet-call-grid-order.ts::setInterval": [
    "local-ui",
    "no network: while the call grid holds more people than the first screen, moves the speaker into view on each 100 ms level sample",
  ],
  "lib/presence/project-room-views.ts::setInterval": [
    "no-network",
    "refreshes this tab's open-channel stamp in localStorage so other tabs see it as live, no network",
  ],
  "meet-core/src/use-peer-stream-presence.ts::setInterval": [
    "local-ui",
    "no network: stream presence check",
  ],
  "meet-core/src/use-meet-workspace-shell.tsx::setInterval": [
    "local-ui",
    "no network: animation",
  ],
  "meet-core/src/meet-call-broadcast.ts::setInterval": [
    "no-network",
    "no network: BroadcastChannel sweep",
  ],
  "meet-core/src/meet-call-mini-player.tsx::setInterval": [
    "local-ui",
    "no network: clock",
  ],
  "meet-core/src/meet-session-camera.ts::setInterval": [
    "no-network",
    "no network: the camera watch's clock while in a call (#2959)",
  ],
  "meet-core/src/meet-view-heartbeat.ts::setInterval": [
    "no-network",
    "no network: repeats each link's view hint over its data channel while in a call, so a lost frame heals (#2463)",
  ],
  "meet-core/stories/meet-peer-mix.fixtures.ts::setInterval": [
    "local-ui",
    "Storybook fixture: paints a fake camera canvas, no server",
  ],
  "meet-core/src/meet-camera-watch.ts::setInterval": [
    "no-network",
    "no network: reads the camera's RTP encoder stats to find a stalled camera (#2959)",
  ],
  "meet-core/src/meet-rtc-session.ts::setInterval": [
    "no-network",
    "no network: re-applies a share's encoding when its capture size changes, only while sharing; the relay tree's and the mesh send budget's clocks",
    3,
  ],
  "lib/rtc/frames/stories/frames-lip-sync-harness.ts::setInterval": [
    "no-network",
    "Storybook lip sync measurement: beep, camera and stats timers over loopback peers, no server",
    5,
  ],
  "lib/rtc/frames/frames-encode-host.ts::setInterval": [
    "no-network",
    "a share's idle repeat in the codec worker: re-encodes the last screen frame, no request",
  ],
  "lib/rtc/frames/frames-decode-worker-core.ts::loop(pump)": [
    "no-network",
    "paces decoded video frames in the worker, no request",
  ],
  "lib/rtc/frames/frames-video-in.ts::loop(close)": [
    "no-network",
    "one-shot fallback that closes the renderer when the codec worker never confirms its close, no request",
  ],
  "lib/rtc/frames/frames-faults.ts::loop(drain)": [
    "no-network",
    "fault-injection pacing of data channel frames, no request",
  ],
  "meet-core/src/meet-relay-tree.ts::FRAMES_TICK_MS": [
    "no-network",
    "video frame tick over data channels, no request",
  ],
  "meet-core/src/meet-relay-frames-carrier.ts::SLOW_TICK_MS": [
    "no-network",
    "once-a-second step inside the frames tick (codec choice, lip sync stats), no request",
  ],
  "meet-core/src/meet-frames-flowing.ts::FLOW_POLL_MS": [
    "local-ui",
    "no network: counts a camera-off tile's decoded frames so the picture shows before the camera-on announcement (#2801)",
  ],
  "meet-core/src/meet-frames-flowing.ts::setInterval": [
    "local-ui",
    "no network: decoded-frame count and stall check",
  ],
  "meet-core/src/meet-frames-stall.ts::loop(check)": [
    "local-ui",
    "no network: re-arming timeout that compares the last presented frame time to find a stalled video (#3027)",
  ],
  "meet-core/src/meet-stream-video.tsx::setInterval": [
    "local-ui",
    "no network: video metrics",
    2,
  ],
  "calendar-core/src/use-team-availability-refresh.ts::TEAM_AVAILABILITY_TICK_MS":
    [
      "push-down",
      "team availability backup refresh, armed only while push is down; `TeamAvailability` rings it otherwise (#2520)",
    ],
  "presence-core/src/presence-team-rooms.ts::TEAM_CHECK_INTERVAL_MS": [
    "always",
    "team room membership recheck every 5 minutes; wake-only decision for Team rooms keeps it",
  ],
  "presence-core/src/presence-provider.tsx::AUTH_RECHECK_INTERVAL_MS": [
    "always",
    "boot recheck every 3 s until a member session exists; stops once booted",
  ],
  "lib/api/wgw/session-keeper.ts::INTERVAL_MS": [
    "always",
    "session keep-alive ping interval",
  ],
  "text-editor-core/docs-collab/docs-collab-http-wire.ts::YJS_HTTP_RESYNC_MS": [
    "always",
    "Yjs HTTP fallback full resync interval",
  ],
  "text-editor-core/docs-collab/docs-collab-tab-sync.ts::TAB_PING_INTERVAL_MS":
    ["no-network", "cross-tab election ping"],
  "presence-core/src/principal-tab-sync.ts::PRINCIPAL_TAB_PING_INTERVAL_MS": [
    "no-network",
    "cross-tab election ping",
  ],
  "meet-core/src/meet-relay-tree.ts::CHILD_TICK_MS": [
    "no-network",
    "relay tree tick over data channels",
  ],
  "meet-core/src/use-meet-now-clock.ts::MEET_NOW_TICK_MS": [
    "local-ui",
    "clock",
  ],
  "meet-core/src/meet-call-broadcast.ts::SWEEP_INTERVAL_MS": [
    "no-network",
    "BroadcastChannel sweep",
  ],
  "lib/offline/drive/upload/drive-upload-live-bytes.ts::NOTIFY_INTERVAL_MS": [
    "local-ui",
    "throttle of upload progress notifications (250 ms), no request",
  ],
  "admin-core/src/use-admin-update-poll.ts::loop(schedule)": [
    "always",
    "same update status poll as UPDATE_*_POLL_MS (scheduled with setTimeout)",
  ],
  "hooks/list-item-focus.ts::loop(attempt)": [
    "local-ui",
    "retries focusing a list row after render",
  ],
  "lib/rtc/session/mesh-poll-loop.ts::loop(schedule)": [
    "mailbox",
    "the room mailbox poll loop of a WebRTC peer (cadence in poll-cadence.ts)",
  ],
  "lib/rtc/session/mesh-poll-loop.ts::loop(signalLane)": [
    "signaling-lane",
    "re-arms the signaling lane while the room is active",
  ],
  "presence-core/src/presence-store.ts::loop(scheduleTypingExpiry)": [
    "local-ui",
    "expires a typing indicator",
  ],
  "presence-core/src/presence-store.ts::loop(scheduleChannelTypingExpiry)": [
    "local-ui",
    "expires a channel typing indicator",
  ],
  "text-editor-core/docs-collab/docs-collab-http-sync.ts::loop(updatePollMode)":
    ["always", "Yjs HTTP fallback poll mode switch (fast or idle)"],
  "text-editor-core/docs-collab/docs-collab-principal-reuse.ts::loop(tick)": [
    "no-network",
    "defers a principal data channel connect, no request",
  ],
  "text-editor-core/src/text-editor-print.ts::loop(check)": [
    "no-network",
    "waits for images before printing",
  ],
};

const TIMER_CALL = /\b(?:setTimeout|scheduleTimeout)\s*\(/g;
const DECLARATION =
  /(?:\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(|\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(|^\s*(?:private\s+|public\s+|protected\s+|async\s+|static\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{;=]+)?\{)/gm;
const NOT_A_METHOD = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "function",
  "return",
]);

/**
 * Names of functions or methods whose own body schedules a timer that calls the
 * function again: a poll loop built from `setTimeout`.
 * @param {string} text @returns {string[]}
 */
export function recursiveTimerLoops(text) {
  const names = new Set();
  for (const match of text.matchAll(DECLARATION)) {
    const name = match[1] ?? match[2] ?? match[3];
    if (!name || NOT_A_METHOD.has(name)) continue;
    const open = text.indexOf(
      "{",
      match.index + match[0].length - (match[3] ? 1 : 0),
    );
    if (open < 0) continue;
    let depth = 0;
    let end = -1;
    for (let i = open; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) continue;
    const body = text.slice(open, end);
    const safe = name.replace(/\$/g, "\\$");
    const callsAgain = new RegExp(`\\b${safe}\\s*\\(`);
    const passesItself = new RegExp(
      `\\b(?:setTimeout|scheduleTimeout)\\s*\\(\\s*${safe}\\b`,
    );
    for (const timer of body.matchAll(TIMER_CALL)) {
      const rest = body.slice(timer.index);
      if (callsAgain.test(rest.slice(0, 260)) || passesItself.test(rest)) {
        names.add(name);
        break;
      }
    }
  }
  return [...names];
}

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "node_modules" ? [] : sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.(test|spec)\.tsx?$/.test(entry.name))
      return [];
    return [path];
  });
}

/** @returns {Map<string, number>} key → how many timers of that key the source has */
function found() {
  const keys = new Map();
  const add = (key, count = 1) => keys.set(key, (keys.get(key) ?? 0) + count);
  for (const file of sourceFiles(SRC)) {
    const rel = relative(SRC, file).split("\\").join("/");
    const text = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    for (const match of text.matchAll(TIMER_CONSTANT))
      if (!NOT_A_TIMER_NAME.test(match[1])) add(`${rel}::${match[1]}`);
    const intervals = [...text.matchAll(SET_INTERVAL)].length;
    if (intervals > 0) add(`${rel}::setInterval`, intervals);
    for (const name of recursiveTimerLoops(text)) add(`${rel}::loop(${name})`);
  }
  return keys;
}

const matches = found();

test("every client timer has a justification", () => {
  assert.deepEqual(
    [...matches.keys()].filter((key) => !(key in ALLOWED)).sort(),
    [],
    "Add the new timer to ALLOWED with a gate and a reason (see the Doorbell pattern in docs/architecture/jmap-push.md and .agents/skills/live-source/SKILL.md).",
  );
});

test("no allowlist entry outlives its timer", () => {
  assert.deepEqual(
    Object.keys(ALLOWED).filter((key) => !matches.has(key)),
    [],
    "Remove entries whose timer is gone.",
  );
});

test("the number of setInterval calls in a file matches its entry", () => {
  const wrong = [];
  for (const [key, count] of matches)
    if (key.endsWith("::setInterval") && key in ALLOWED) {
      const expected = ALLOWED[key][2] ?? 1;
      if (expected !== count)
        wrong.push(`${key}: ${count} found, entry says ${expected}`);
    }
  assert.deepEqual(
    wrong,
    [],
    "A second setInterval in a listed file needs its own count in the entry.",
  );
});

test("every entry has a known gate and a reason", () => {
  for (const [key, [gate, why]] of Object.entries(ALLOWED)) {
    assert.ok(GATES.includes(gate), `${key}: unknown gate ${gate}`);
    assert.ok(why.trim() !== "", key);
  }
});

test("a push-down timer is started by code that reads the push state", () => {
  const PUSH_AWARE =
    /usePushBackupPoll|useLiveSource|useLivePull|usePushPulledList|useJmapPushConnected|useJmapStateChange|pushHealthy|isPushHealthy|jmapPush/;
  const texts = sourceFiles(SRC).map((file) => ({
    rel: relative(SRC, file).split("\\").join("/"),
    text: readFileSync(file, "utf8"),
  }));
  const aware = texts.filter(({ text }) => PUSH_AWARE.test(text));
  const blind = Object.entries(ALLOWED)
    .filter(([, [gate]]) => gate === "push-down")
    .map(([key]) => key.split("::"))
    .filter(([rel, name]) => {
      if (aware.some((file) => file.rel === rel)) return false;
      const base = rel
        .replace(/\.tsx?$/, "")
        .split("/")
        .pop();
      // Another push-aware file starts it: it uses the constant or imports the module.
      return !aware.some(
        ({ text }) =>
          text.includes(`/${base}"`) ||
          (name !== "setInterval" && text.includes(name)),
      );
    })
    .map(([rel, name]) => `${rel}::${name}`);
  assert.deepEqual(
    blind,
    [],
    "A timer marked push-down must be started by the backup poll or read the push state; name the gate honestly otherwise.",
  );
});

test("timers without a push gate stay inside the budget", () => {
  const always = Object.entries(ALLOWED).filter(
    ([, [gate]]) => gate === "always",
  );
  assert.ok(
    always.length <= ALWAYS_BUDGET,
    `${always.length} always-on timers, budget ${ALWAYS_BUDGET}. Ring the source instead of polling it (.agents/skills/live-source/SKILL.md).`,
  );
  assert.ok(
    always.length >= ALWAYS_BUDGET,
    `Only ${always.length} always-on timers left: lower ALWAYS_BUDGET to ${always.length} so the gain stays.`,
  );
});
