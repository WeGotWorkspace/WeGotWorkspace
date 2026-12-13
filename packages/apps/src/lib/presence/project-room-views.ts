import {
  projectIdOfFilter,
  readProjectFilter,
  subscribeProjectFilter,
} from "@/lib/projects/project-filter";

/**
 * Which Project views are open in this browser (#2841 chunk D-apps), so the tab that holds the
 * presence rooms joins a Project room while one is: the suite's Project filter on one Project
 * (shared by every tab already), or a Project channel open in Meet in any tab. Open channels are
 * kept per tab under one localStorage key; an entry not refreshed for {@link STALE_MS} (a tab
 * that crashed) no longer counts.
 */
export const OPEN_CHANNELS_STORAGE_KEY = "wgw.presence.openChannels";

const CHANGE_EVENT = "wgw-presence-open-channels";

const REFRESH_MS = 60_000;

const STALE_MS = 150_000;

type Entry = { channel: string; at: number };

const tabId = Math.random().toString(36).slice(2, 10);

function readEntries(): Record<string, Entry> {
  if (typeof localStorage === "undefined") return {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OPEN_CHANNELS_STORAGE_KEY) ?? "{}");
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, Entry>) : {};
  } catch {
    return {};
  }
}

function writeOwn(channel: string | null): void {
  if (typeof localStorage === "undefined") return;
  const now = Date.now();
  const entries = readEntries();
  for (const [id, entry] of Object.entries(entries)) {
    if (now - entry.at > STALE_MS) delete entries[id];
  }
  if (channel === null) delete entries[tabId];
  else entries[tabId] = { channel, at: now };
  try {
    localStorage.setItem(OPEN_CHANNELS_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage full or blocked: this tab's channel just does not count.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Channel ids open in Meet in any live tab of this browser. */
export function readOpenChannelIds(): Set<string> {
  const now = Date.now();
  const ids = new Set<string>();
  for (const entry of Object.values(readEntries())) {
    if (typeof entry?.channel === "string" && now - entry.at <= STALE_MS) ids.add(entry.channel);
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
  window.addEventListener("pagehide", onHide);
  return () => {
    clearInterval(refresh);
    window.removeEventListener("pagehide", onHide);
    writeOwn(null);
  };
}

/** Calls back when the Project filter or the open channels change, in this tab or another. */
export function subscribeProjectRoomViews(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === OPEN_CHANNELS_STORAGE_KEY) listener();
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
