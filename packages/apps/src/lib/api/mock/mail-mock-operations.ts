import { createMemoryMailImageSenders } from "@/lib/mail/mail-image-senders";
import { createMemoryMailSignatures } from "@/lib/mail/mail-signatures";
import type { MailAPIOperations } from "@/lib/models/mail-types";

/**
 * Operations for Storybook: every write succeeds at once and nothing is stored,
 * because the controller already holds the state. They exist so the undo queue
 * (execute, then revert on Undo) runs the same way it does against a backend.
 */
export function createMockMailOperations(): Required<MailAPIOperations> {
  return {
    updateThreads: async () => {},
    deleteThreads: async () => {},
    sendMessage: async () => {},
    holdMessage: () => ({ release: async () => {}, cancel: async () => {} }),
    saveDraft: async () => {},
    loadThread: async () => null,
    downloadAttachment: async () => {},
    inlineImageUrl: async () =>
      "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBAAA=",
    saveAttachmentToDrive: async ({ attachmentId, folderId }) => ({
      fileNodeId: `node-${attachmentId}`,
      name: attachmentId,
      parentId: folderId ?? "node-mail-attachments",
    }),
    loadOlder: async () => false,
    // Storybook holds all its mail: the search on this device finds everything.
    searchMail: async () => ({ threadIds: [], cursor: null, incomplete: false, offline: false }),
    subscribeNotices: () => () => {},
    imageSenders: createMemoryMailImageSenders(),
    signatures: createMemoryMailSignatures(),
    createMailbox: async ({ accountId, parentId, name }) => ({
      id: `${accountId}:f-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}`,
      accountId,
      role: null,
      name,
      parentId,
    }),
  };
}
