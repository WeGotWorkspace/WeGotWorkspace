/**
 * Images uploaded in this tab whose message the server has not stored yet (#701 JMAP
 * writes): the upload is a blob of the sender's own, and the message create copies it
 * into the channel. Until the answer names its node, the sender's bubble shows the image
 * from the file kept here. Only the newest few are kept; an older one is on the server.
 */
const MAX_PENDING = 40;

const pending = new Map<string, Blob>();

export function rememberPendingChatImage(blobId: string, image: Blob): void {
  pending.delete(blobId);
  pending.set(blobId, image);
  while (pending.size > MAX_PENDING) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

export function pendingChatImage(blobId: string | undefined): Blob | undefined {
  return blobId ? pending.get(blobId) : undefined;
}
