import { afterEach, describe, expect, it, vi } from "vitest";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import { mailAttachmentOperations } from "@/lib/api/wgw/mail-jmap-attachments";
import { MailError } from "@/lib/offline/mail/mail-error";

const online = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  readBrowserOnline: () => online.value,
}));

const attachments = new Map([
  [
    "team-acc:mb-42",
    { accountId: "team-acc", blobId: "mb-42", name: "Invoice.pdf", type: "application/pdf" },
  ],
]);

function operationsWith(call: (calls: unknown) => Promise<Map<string, [string, unknown]>>) {
  return mailAttachmentOperations({
    attachments,
    call: vi.fn(call),
    downloadUrl: () => "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
  });
}

afterEach(() => {
  online.value = true;
});

describe("saveAttachmentToDrive", () => {
  it("sends MailAttachment/copyToDrive for the attachment's account, blob and name", async () => {
    const call = vi.fn(
      async () =>
        new Map<string, [string, unknown]>([
          [
            "d",
            [
              "MailAttachment/copyToDrive",
              {
                accountId: "team-acc",
                fileNodeId: "fn-1",
                name: "Invoice (2).pdf",
                parentId: "fn-p",
              },
            ],
          ],
        ]),
    );
    const ops = mailAttachmentOperations({ attachments, call, downloadUrl: () => "" });

    const saved = await ops.saveAttachmentToDrive({
      attachmentId: "team-acc:mb-42",
      folderId: null,
    });

    expect(call).toHaveBeenCalledWith([
      [
        "MailAttachment/copyToDrive",
        { accountId: "team-acc", blobId: "mb-42", name: "Invoice.pdf", parentId: null },
        "d",
      ],
    ]);
    expect(saved).toEqual({ fileNodeId: "fn-1", name: "Invoice (2).pdf", parentId: "fn-p" });
  });

  it("passes a picked folder's id as parentId", async () => {
    const call = vi.fn(
      async () =>
        new Map<string, [string, unknown]>([
          ["d", ["MailAttachment/copyToDrive", { fileNodeId: "fn-1", parentId: "fn-x" }]],
        ]),
    );
    const ops = mailAttachmentOperations({ attachments, call, downloadUrl: () => "" });
    const saved = await ops.saveAttachmentToDrive({
      attachmentId: "team-acc:mb-42",
      folderId: "fn-x",
    });
    expect(call).toHaveBeenCalledWith([
      ["MailAttachment/copyToDrive", expect.objectContaining({ parentId: "fn-x" }), "d"],
    ]);
    // No name in the answer: the file's own name.
    expect(saved.name).toBe("Invoice.pdf");
  });

  it("rejects with the JMAP method error type", async () => {
    const ops = operationsWith(
      async () =>
        new Map<string, [string, unknown]>([
          ["d", ["error", { type: "overQuota", description: "There is no room left in Drive." }]],
        ]),
    );
    await expect(
      ops.saveAttachmentToDrive({ attachmentId: "team-acc:mb-42", folderId: null }),
    ).rejects.toMatchObject({ type: "overQuota" });
  });

  it("rejects an attachment it does not know as notFound, without a call", async () => {
    const call = vi.fn();
    const ops = mailAttachmentOperations({ attachments, call, downloadUrl: () => "" });
    await expect(
      ops.saveAttachmentToDrive({ attachmentId: "nope", folderId: null }),
    ).rejects.toBeInstanceOf(MailError);
    expect(call).not.toHaveBeenCalled();
  });

  it("rejects as offline without a connection, without a call", async () => {
    online.value = false;
    const call = vi.fn();
    const ops = mailAttachmentOperations({ attachments, call, downloadUrl: () => "" });
    await expect(
      ops.saveAttachmentToDrive({ attachmentId: "team-acc:mb-42", folderId: null }),
    ).rejects.toMatchObject({ type: "offline" });
    expect(call).not.toHaveBeenCalled();
  });

  it("turns a request that never reached the server into offline", async () => {
    const ops = operationsWith(async () => {
      throw new JmapRequestError("network");
    });
    await expect(
      ops.saveAttachmentToDrive({ attachmentId: "team-acc:mb-42", folderId: null }),
    ).rejects.toMatchObject({ type: "offline" });
  });

  it("keeps a server error as it is", async () => {
    const failure = new JmapRequestError("Bad gateway", { status: 502 });
    const ops = operationsWith(async () => {
      throw failure;
    });
    await expect(
      ops.saveAttachmentToDrive({ attachmentId: "team-acc:mb-42", folderId: null }),
    ).rejects.toBe(failure);
  });
});
