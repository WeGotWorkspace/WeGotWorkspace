import type { MailFullWindow, MailPreviewWindow } from "@/lib/offline/core/storage-policy";

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Settings → Mail, "On this device" (#401 chunk H): what this device keeps of each mailbox. */
export const mailDeviceLabels = {
  title: "On this device",
  previews: "Messages in the list",
  previewsDescription:
    "Sender, subject and the first line, so the list and search work without a connection.",
  full: "Whole messages",
  fullDescription:
    "The text of each message, to read it without a connection. Attachments are never kept.",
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
  stored: (previews: number, bodies: number, size: string) =>
    `Now kept here: ${count(previews, "message", "messages")}, ${count(bodies, "with its text", "with their text")}; about ${size}.`,
  noneYet: "Open Mail once on this device to choose what it keeps.",
  shared:
    "This is a shared device: no mail is kept here. Mail is read from the server while it is open.",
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
