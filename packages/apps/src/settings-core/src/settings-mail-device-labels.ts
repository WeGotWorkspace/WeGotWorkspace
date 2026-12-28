import type { MailFullWindow, MailPreviewWindow } from "@/lib/offline/core/storage-policy";

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Settings → Offline, "Mail" (#401 chunk H): what this device keeps of each mailbox. */
export const mailDeviceLabels = {
  title: "Mail",
  previews: "List and search",
  full: "Whole messages",
  previewOptions: {
    "1y": "Last year",
    "2y": "Last 2 years",
    "5y": "Last 5 years",
    "10y": "Last 10 years",
    all: "All mail",
  } satisfies Record<MailPreviewWindow, string>,
  fullOptions: {
    "1m": "Last month",
    "3m": "Last 3 months",
    "1y": "Last year",
    all: "All mail",
  } satisfies Record<MailFullWindow, string>,
  /** Under List and search: what is kept now. */
  storedPreviews: (previews: number, size: string) =>
    `${count(previews, "message", "messages")} · ${size}`,
  /** Under Whole messages: how many can be read offline. */
  storedBodies: (bodies: number) => `${bodies.toLocaleString()} readable offline · no attachments`,
  shrinkTitle: (mailbox: string) => `Remove older mail of ${mailbox} from this device?`,
  shrinkDescription: (previews: number, bodies: number) => {
    const parts = [
      previews > 0 ? count(previews, "message", "messages") : null,
      bodies > 0 ? `the text of ${count(bodies, "message", "messages")}` : null,
    ].filter(Boolean);
    const what = parts.join(" and ");
    return `${what.charAt(0).toUpperCase()}${what.slice(1)} will be removed from this device. Everything stays in the mailbox itself.`;
  },
  shrinkConfirm: "Remove from this device",
  cancel: "Cancel",
  countFailed: "Could not check what would be removed. Nothing was changed.",
  saveFailed: "Could not change what this device keeps.",
};
