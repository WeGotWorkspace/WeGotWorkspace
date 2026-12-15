import { formatListDay, formatListTime } from "@/lib/datetime/format-list-date";
import type { VersionDaypart, VersionRowLabel } from "./version-history-list";

/** Copy of the version history panel, views and notices (Epic #2399; sentence case). */
export const versionHistoryLabels = {
  title: "Version history",
  openHistory: "Version history",
  close: "Close version history",
  filterLabel: "Show versions",
  filterAll: "All",
  filterNamed: "Named only",
  current: "Current",
  nameVersion: "Name version",
  name: "Name",
  onThisDevice: "On this device",
  notSentYet: (n: number) => `${n} ${n === 1 ? "version" : "versions"} not sent yet`,
  versions: (n: number) => `${n} ${n === 1 ? "version" : "versions"}`,
  loadOlder: "Load older",
  loading: "Loading versions…",
  loadFailed: "Version history could not be loaded.",
  retry: "Try again",
  empty: "No versions yet.",
  emptyNamed: "No named versions yet.",
  availableWhenOnline: "Available when online",
  gap: (from: string, to: string | null) =>
    to
      ? `Some changes between ${from} and ${to} were not recorded`
      : `Some changes after ${from} were not recorded`,
  rowMenu: "Version actions",
  rename: "Rename",
  removeName: "Remove name",
  copyText: "Copy text",
  copied: "Copied",
  restore: "Restore",
  restoreThis: "Restore this version",
  cancel: "Cancel",
  compareWith: "Compare with",
  compareNow: "Now",
  comparePrevious: "Previous",
  confirmRestore: (when: string) => `Restore ${when} as current?`,
  confirmRestoreHint: "You can go back to the previous version in history.",
  restored: "Restored",
  undo: "Undo",
  undoAfterEdit:
    "You edited after the restore, so Undo is off. The version before it is in history.",
  alreadyCurrent: "This is already the current version",
  savedWhenOnline: "Saved as soon as you're back online",
  restoreNeedsConnection: (ext: string) =>
    ext ? `Restoring .${ext} files needs a connection` : "Restoring this file needs a connection",
  versionUnreadable: "This version can't be shown.",
  restoreFailed: "The version could not be restored.",
  nameFailed: "The version could not be named.",
  namePrompt: "Version name",
  namePlaceholder: "For example: Sent to client",
  save: "Save",
  peerRestored: (name: string, when: string) => `${name} restored the version of ${when}`,
  restoredWhileAway: (name: string, when: string) =>
    `While you were offline, ${name} restored ${when}`,
  restoredWhileAwayMany: (n: number) =>
    `While you were offline, the file was restored ${n === 2 ? "twice" : `${n} times`}`,
  view: "View",
  restoredFrom: (when: string | null) =>
    when ? `Restored from ${when}` : "Restored from an earlier version",
  madeOffline: "Made offline",
  beforeOverwrite: "Before overwrite",
  beforeRestore: "Before restore",
  firstVersion: "First version",
  cellsChanged: (n: number) => `${n} ${n === 1 ? "cell" : "cells"} changed`,
  rowsAdded: (n: number) => `${n} ${n === 1 ? "row" : "rows"} added`,
  rowsRemoved: (n: number) => `${n} ${n === 1 ? "row" : "rows"} removed`,
  noChanges: "No changes",
  sheetChanged: "Changed",
  back: "Back to versions",
} as const;

/** "3 Dec" or "Today": the day part of a version's time. */
/** A group heading's part of the day ("Yesterday" · "Late afternoon"). */
export const versionDaypartLabels: Record<VersionDaypart, string> = {
  lateNight: "Late night",
  earlyMorning: "Early morning",
  morning: "Morning",
  earlyAfternoon: "Early afternoon",
  lateAfternoon: "Late afternoon",
  evening: "Evening",
  lateEvening: "Late evening",
};

export function versionDay(ms: number): string {
  return formatListDay(ms);
}

/** "3 Dec, 14:31" (or "Today, 14:31"): a version in one phrase. */
export function versionWhen(ms: number): string {
  return `${formatListDay(ms)}, ${formatListTime(ms)}`;
}

export function versionRowLabelText(label: VersionRowLabel): string {
  switch (label.kind) {
    case "restored_from":
      // "Restored from Beta scope", else "Restored from Today, 18:18".
      return versionHistoryLabels.restoredFrom(
        label.name ?? (label.time === null ? null : versionWhen(label.time)),
      );
    case "offline":
      return versionHistoryLabels.madeOffline;
    case "before_overwrite":
      return versionHistoryLabels.beforeOverwrite;
    case "before_restore":
      return versionHistoryLabels.beforeRestore;
    case "genesis":
      return versionHistoryLabels.firstVersion;
  }
}
