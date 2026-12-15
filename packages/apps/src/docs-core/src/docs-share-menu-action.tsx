import { FileCode, FileText, SquareArrowOutUpRight } from "lucide-react";
import { inviteMenuItem, printMenuItem, shareMenuItems } from "@/lib/share-menu/share-menu-items";
import type { DocsHeaderAction } from "@/docs-core/src/docs-header-actions";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import type { DocsDownloadState } from "@/docs-core/src/use-docs-download";

export type DocsShareMenuActionInput = {
  labels: Pick<
    DocsUILabels,
    "share" | "inviteOthers" | "downloadMarkdown" | "downloadWord" | "print"
  >;
  /** Opens the share dialog. Omitted when this Doc cannot be shared from here. */
  invite?: { onClick: () => void; label?: string };
  /** Omitted when the shell offers no downloads (for example a snapshot preview). */
  download?: DocsDownloadState;
  onPrint: () => void;
  /** The menu opened (true) or closed (false): build the print frame ahead of the tap. */
  onMenuOpenChange?: (open: boolean) => void;
  /** No editor yet, or the source view is open: no downloads or Print. */
  contentUnavailable: boolean;
};

/**
 * The Doc header's Share menu, in three groups: Invite others, the downloads, Print.
 * Wide screens show the label next to the icon. PDF (#1617) adds its download after Word.
 */
export function docsShareMenuHeaderAction({
  labels,
  invite,
  download,
  onPrint,
  onMenuOpenChange,
  contentUnavailable,
}: DocsShareMenuActionInput): DocsHeaderAction {
  const contentDisabled = contentUnavailable || Boolean(download?.busy);
  const items = shareMenuItems({
    invite: invite
      ? inviteMenuItem({ label: labels.inviteOthers, onClick: invite.onClick })
      : undefined,
    downloads: download
      ? [
          ...(download.downloadMarkdown
            ? [
                {
                  id: "download-markdown",
                  label: labels.downloadMarkdown,
                  icon: <FileCode />,
                  disabled: contentDisabled,
                  onClick: download.downloadMarkdown,
                },
              ]
            : []),
          {
            id: "download-word",
            label: labels.downloadWord,
            icon: <FileText />,
            disabled: contentDisabled,
            onClick: download.downloadWord,
          },
        ]
      : [],
    print: printMenuItem({ label: labels.print, onClick: onPrint, disabled: contentDisabled }),
  });
  return {
    id: "share",
    label: invite?.label ?? labels.share,
    icon: <SquareArrowOutUpRight />,
    // After the Suggest switch, before the review toggle.
    placement: "end",
    showLabel: true,
    className: "docs-workspace__share-button",
    // Invite others still works in source view; without it the whole menu is unavailable.
    disabled: !invite && contentDisabled,
    items,
    onMenuOpenChange,
  };
}
