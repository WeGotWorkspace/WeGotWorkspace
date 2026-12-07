import { useSyncExternalStore } from "react";

/** Where a reply thread opens in the Meet chat: beside the chat, or under its message. */
export type MeetThreadDisplay = "panel" | "inline";

export const MEET_THREAD_DISPLAY_DEFAULT: MeetThreadDisplay = "panel";

export const meetThreadDisplayLabels = {
  label: "Open threads in",
  hint: "Where a reply thread opens in the main chat. Saved on this device.",
  panel: "Side panel",
  inline: "Under the message",
  settingsSaveError: "Could not save Meet settings",
} as const;

const STORAGE_KEY = "wgw.meet.threadDisplay";
const CHANGE_EVENT = "wgw-meet-thread-display";

export function isMeetThreadDisplay(value: unknown): value is MeetThreadDisplay {
  return value === "panel" || value === "inline";
}

export function readMeetThreadDisplay(): MeetThreadDisplay {
  if (typeof localStorage === "undefined") return MEET_THREAD_DISPLAY_DEFAULT;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isMeetThreadDisplay(stored) ? stored : MEET_THREAD_DISPLAY_DEFAULT;
  } catch {
    return MEET_THREAD_DISPLAY_DEFAULT;
  }
}

/** Store the choice; false when storage rejects it (private mode, full quota). */
export function writeMeetThreadDisplay(display: MeetThreadDisplay): boolean {
  if (typeof localStorage === "undefined") return false;
  let stored = true;
  try {
    if (display === MEET_THREAD_DISPLAY_DEFAULT) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, display);
  } catch {
    stored = false;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
  return stored;
}

export function subscribeMeetThreadDisplay(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useMeetThreadDisplay(): MeetThreadDisplay {
  return useSyncExternalStore(
    subscribeMeetThreadDisplay,
    readMeetThreadDisplay,
    () => MEET_THREAD_DISPLAY_DEFAULT,
  );
}
