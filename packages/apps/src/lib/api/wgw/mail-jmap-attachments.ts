import { toApiRelativePath } from "@/lib/api/wgw/wgw-jmap-client";
import { wgwFetch } from "@/lib/api/wgw/http";
import { attachmentDownloadUrl } from "@/lib/api/wgw/mail-jmap-writes";
import { looksOffline } from "@/lib/api/wgw/mail-jmap-session";
import { saveBlob } from "@/lib/files/save-blob";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";
import type { MailAPIOperations, MailSavedToDrive } from "@/lib/models/mail-types";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { MailError } from "@/lib/offline/mail/mail-error";

/** A file of a message as the source knows it, by the id the UI hands out. */
export type MailKnownAttachment = { accountId: string; blobId: string; name: string; type: string };

export type MailAttachmentDeps = {
  /** The files of the bodies read so far. */
  attachments: ReadonlyMap<string, MailKnownAttachment>;
  /** One JMAP request; answers the method responses by call id. */
  call: (calls: JmapInvocation[]) => Promise<Map<string, [string, unknown]>>;
  /** The session's download URL template. */
  downloadUrl: () => string | Promise<string>;
};

/** The session's download URL; a reload that could not reach the session connects first. */
export const sessionDownloadUrl =
  (client: Pick<JmapClient, "isConnected" | "connect" | "session">) => async () => {
    if (!client.isConnected) await client.connect();
    return client.session.downloadUrl;
  };

/**
 * What the UI does with a file of a message (#401): save it to the device, copy it into
 * Drive on the server (`MailAttachment/copyToDrive`, item 6), or hand out a `blob:` URL of an
 * image its HTML shows by `cid:` (the caller revokes it). A copy needs a connection.
 */
export function mailAttachmentOperations({
  attachments,
  call,
  downloadUrl,
}: MailAttachmentDeps): Pick<
  Required<MailAPIOperations>,
  "downloadAttachment" | "saveAttachmentToDrive" | "inlineImageUrl"
> {
  const known = (attachmentId: string): MailKnownAttachment => {
    const file = attachments.get(attachmentId);
    if (!file) throw new MailError("notFound");
    return file;
  };

  const fetchPart = async (attachmentId: string) => {
    const file = known(attachmentId);
    const template = await downloadUrl();
    const res = await wgwFetch(toApiRelativePath(attachmentDownloadUrl(template, file)));
    if (!res.ok) throw new MailError("serverFail");
    return { blob: await res.blob(), name: file.name };
  };

  const downloadAttachment = async (attachmentId: string) => {
    const { blob, name } = await fetchPart(attachmentId);
    saveBlob(blob, name);
  };

  const inlineImageUrl = async (attachmentId: string) =>
    URL.createObjectURL((await fetchPart(attachmentId)).blob);

  const saveAttachmentToDrive = async (input: {
    attachmentId: string;
    folderId: string | null;
  }): Promise<MailSavedToDrive> => {
    const file = known(input.attachmentId);
    if (!readBrowserOnline()) throw new MailError("offline");
    let responses: Map<string, [string, unknown]>;
    try {
      responses = await call([
        [
          "MailAttachment/copyToDrive",
          {
            accountId: file.accountId,
            blobId: file.blobId,
            name: file.name,
            parentId: input.folderId,
          },
          "d",
        ],
      ]);
    } catch (error) {
      if (looksOffline(error)) throw new MailError("offline");
      throw error;
    }
    const [name, args] = responses.get("d") ?? ["error", { type: "serverFail" }];
    if (name === "error") {
      const failure = args as { type?: string; description?: string };
      throw new MailError(failure.type ?? "serverFail", failure.description);
    }
    const saved = args as Partial<MailSavedToDrive>;
    if (!saved.fileNodeId || !saved.parentId) throw new MailError("serverFail");
    return {
      fileNodeId: saved.fileNodeId,
      name: saved.name || file.name,
      parentId: saved.parentId,
    };
  };

  return { downloadAttachment, saveAttachmentToDrive, inlineImageUrl };
}
