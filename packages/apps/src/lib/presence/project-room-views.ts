import { sharedDeviceSignedOut } from "@/lib/offline/core/shared-device-local-storage";
import {
  projectIdOfFilter,
  readProjectFilter,
  subscribeProjectFilter,
} from "@/lib/projects/project-filter";

/**
 * Which Project views are open in this browser (#2841 chunk D-apps), so the tab that holds the
 * presence rooms joins a Project room while one is: the suite's Project filter on one Project
 * (shared by every tab already), or a Project channel open in Meet in any tab. Open channels are
 * kept per tab, each under its own localStorage key; an entry not refreshed for {@link STALE_MS} (a tab
 * that crashed) no longer counts.
 */
export const OPEN_CHANNELS_STORAGE_KEY = "wgw.presence.openChannels";

const CHANGE_EVENT = "wgw-presence-open-channels";

const REFRESH_MS = 60_000;

const STALE_MS = 150_000;

type Entry = { channel: string; at: number };

const tabId = Math.random().toString(36).slice(2, 10);

const ownKey = `${OPEN_CHANNELS_STORAGE_KEY}.${tabId}`;

function isEntryKey(key: string | null): key is string {
  return key !== null && key.startsWith(`${OPEN_CHANNELS_STORAGE_KEY}.`);
}

function parseEntry(raw: string | null): Entry | null {
  try {
    const entry: unknown = JSON.parse(raw ?? "null");
    const { channel, at } = (entry ?? {}) as Partial<Entry>;
    return typeof channel === "string" && typeof at === "number" ? { channel, at } : null;
  } catch {
    return null;
  }
}

/** This tab writes only its own key, so tabs never overwrite each other's entry. */
function writeOwn(channel: string | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (channel === null || sharedDeviceSignedOut()) localStorage.removeItem(ownKey);
    else localStorage.setItem(ownKey, JSON.stringify({ channel, at: Date.now() }));
  } catch {
    // Storage full or blocked: this tab's channel just does not count.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Channel ids open in Meet in any live tab of this browser. */
export function readOpenChannelIds(): Set<string> {
  const ids = new Set<string>();
  if (typeof localStorage === "undefined") return ids;
  const now = Date.now();
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!isEntryKey(key)) continue;
    const entry = parseEntry(localStorage.getItem(key));
    if (entry !== null && now - entry.at <= STALE_MS) ids.add(entry.channel);
  }
  return ids;
}

/** The Project the suite filter narrows to, if one. */
export function readFilteredProjectId(): string | null {
  return projectIdOfFilter(readProjectFilter());
}

/**
 * Marks a channel open in this tab until the returned release runs. One channel per tab: Meet
 * shows one at a time.
 */
export function holdOpenChannel(channelId: string): () => void {
  writeOwn(channelId);
  const refresh = setInterval(() => writeOwn(channelId), REFRESH_MS);
  const onHide = () => writeOwn(null);
  const onShow = (event: PageTransitionEvent) => {
    if (event.persisted) writeOwn(channelId);
  };
  window.addEventListener("pagehide", onHide);
  window.addEventListener("pageshow", onShow);
  return () => {
    clearInterval(refresh);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("pageshow", onShow);
    writeOwn(null);
  };
}

/** Calls back when the Project filter or the open channels change, in this tab or another. */
export function subscribeProjectRoomViews(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (isEntryKey(event.key)) listener();
  };
  const unsubscribeFilter = subscribeProjectFilter(listener);
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    unsubscribeFilter();
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}
