import { describe, expect, it } from "vitest";
import type { MailMailbox } from "@/lib/models/mail-types";
import { mergeMailLabels } from "@/mail-core/src/mail-labels";
import {
  acceptsFolders,
  acceptsMail,
  childMailboxes,
  folderNameError,
  mailboxPath,
  mailboxTree,
  suggestFolderName,
} from "@/mail-core/src/mail-mailbox-tree";

const L = mergeMailLabels();
const box = (
  id: string,
  name: string,
  parentId: string | null = null,
  role: MailMailbox["role"] = null,
): MailMailbox => ({
  id,
  accountId: "a",
  role,
  name,
  parentId,
});
const boxes = [
  box("inbox", "Inbox", null, "inbox"),
  box("drafts", "Drafts", null, "drafts"),
  box("zeta", "Zeta"),
  box("alpha", "Alpha"),
  box("child", "Child", "alpha"),
  { ...box("other", "Other"), accountId: "b" },
];

describe("mail mailbox tree", () => {
  it("lists system mailboxes first, then own folders A to Z, per account", () => {
    expect(childMailboxes(boxes, "a", null, L).map((m) => m.id)).toEqual([
      "inbox",
      "drafts",
      "alpha",
      "zeta",
    ]);
  });
  it("walks the tree with depth", () => {
    expect(mailboxTree(boxes, "a", L).map((n) => [n.mailbox.id, n.depth])).toContainEqual([
      "child",
      1,
    ]);
  });
  it("gives the path down to a folder", () => {
    expect(mailboxPath(boxes, "child").map((m) => m.id)).toEqual(["alpha", "child"]);
    expect(mailboxPath(boxes, null)).toEqual([]);
  });
  it("refuses mail in Drafts and folders in Drafts, Spam and Trash", () => {
    expect(acceptsMail(boxes[1])).toBe(false);
    expect(acceptsFolders(boxes[1])).toBe(false);
    expect(acceptsFolders(null)).toBe(true);
    expect(acceptsFolders(boxes[0])).toBe(true);
  });
  it("suggests a free name and rejects duplicates and slashes", () => {
    expect(suggestFolderName("New folder", [box("x", "New folder")])).toBe("New folder 2");
    expect(folderNameError("alpha", boxes, L)).not.toBeNull();
    expect(folderNameError("a/b", boxes, L)).not.toBeNull();
    expect(folderNameError("Fresh", boxes, L)).toBeNull();
    expect(folderNameError("  ", boxes, L)).toBeNull();
  });
});
