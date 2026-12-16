import type { VersionHistoryFilter } from "./version-history-list";

/** The panel's last filter, remembered per device (spec § UI behaviour, Panel). */
const STORAGE_KEY = "wgw.versionHistory.filter";

export function readVersionHistoryFilter(): VersionHistoryFilter {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "named" ? "named" : "all";
  } catch {
    return "all";
  }
}

export function writeVersionHistoryFilter(filter: VersionHistoryFilter): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, filter);
  } catch {
    // Private mode or a full quota: the filter lasts for this visit only.
  }
}
