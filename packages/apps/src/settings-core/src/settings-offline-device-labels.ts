import { RAISE_FAILED } from "@/lib/offline/core/device-profile-question";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const offlineDeviceLabels = {
  deviceTitle: "This device",
  profileLabel: "Device",
  profileDescription:
    "On a shared device nothing is kept after you sign out, and notifications are off.",
  profilePlaceholder: "Not answered yet",
  profileNotSet: "Not set",
  profileOwn: "My own device",
  profileShared: "Shared device",
  sharedExplainer:
    "Nothing is saved on this device. Changes wait in this tab until you are online.",
  maxFileSizeLabel: "Maximum file size",
  maxFileSizeDescription:
    "Drive saves files on this device up to this size. Larger files stay on the server; you can still make them available offline one by one.",
  maxFileSizeOff: "Not saved automatically",
  tryAgain: "Try again",
  cancel: "Cancel",
  raiseFailed: RAISE_FAILED,
  countFailed: "Could not check what would be removed. Nothing was changed.",
  ownTitle: "Make this your own device?",
  ownDescription:
    "From now on the apps save their data on this device, so you can work offline. Offline copies of your apps will be downloaded and stored here.",
  ownConfirm: "Make it my own",
  ownDone: "This is now your own device. Your apps are saved here.",
  sharedDone: "This is now a shared device. Nothing is saved here.",
  sharedTitle: "Treat this device as shared?",
  sharedDescription: (unsent: number, uploads: number) => {
    const lost: string[] = [];
    if (unsent > 0) lost.push(plural(unsent, "unsent change", "unsent changes"));
    if (uploads > 0)
      lost.push(plural(uploads, "file still waiting to upload", "files still waiting to upload"));
    const base =
      "The files and data saved on this device will be deleted, and nothing is saved here from now on.";
    if (lost.length === 0) return base;
    return `${base} This also discards ${lost.join(" and ")}.`;
  },
  sharedConfirm: "Make it shared",
};
