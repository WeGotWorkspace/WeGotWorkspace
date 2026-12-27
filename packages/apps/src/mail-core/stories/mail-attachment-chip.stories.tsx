import "@/mail-core/src/mail-workspace.css";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderInput, HardDriveDownload } from "lucide-react";
import { expect, fn, userEvent, within } from "storybook/test";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import { MailAttachmentsAllButton } from "@/mail-core/src/mail-attachments-all-button";
import { L } from "./mail-story-shared";

const saveToDrive = fn();
const saveToDrivePick = fn();

const driveMenu = (many: boolean, offline = false) => [
  {
    id: "save-to-drive",
    label: many ? L.saveAllToDrive : L.saveToDrive,
    icon: <HardDriveDownload aria-hidden />,
    disabled: offline,
    description: offline ? L.saveToDriveNeedsConnection : undefined,
    onClick: saveToDrive,
  },
  {
    id: "save-to-drive-pick",
    label: many ? L.saveAllToDrivePick : L.saveToDrivePick,
    icon: <FolderInput aria-hidden />,
    disabled: offline,
    description: offline ? L.saveToDriveNeedsConnection : undefined,
    onClick: saveToDrivePick,
  },
];

const attachment = {
  id: "a1",
  name: "Quarterly invoice.pdf",
  sizeBytes: 184_320,
  contentType: "application/pdf",
};

const meta = {
  title: "Features/Mail/Components/Attachment chip",
  component: MailAttachmentChip,
  parameters: { layout: "padded" },
  args: {
    attachment,
    downloadLabel: L.download,
    onOpen: fn(),
    menu: driveMenu(false),
    menuLabel: L.attachmentMore(attachment.name),
  },
} satisfies Meta<typeof MailAttachmentChip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A click on the tile downloads it; the corner menu holds Save to Drive, Save as… and Download. */
export const SaveToDrive: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /^Download Quarterly invoice/ }));
    await expect(args.onOpen).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: L.attachmentMore(attachment.name) }));
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole("menuitem", { name: L.saveToDrive }));
    await expect(saveToDrive).toHaveBeenCalled();
  },
};

/** Without a connection the Drive items are off, with a hint. */
export const Offline: Story = { args: { menu: driveMenu(false, true) } };

/** A file in compose: no menu, a remove button instead. */
export const InCompose: Story = {
  args: { menu: undefined, onOpen: undefined, onRemove: fn() },
};

/** A message with several files: Download all, with Save all to Drive beside it. */
export const AllAttachments: Story = {
  render: () => (
    <div className="mail-message__attachments">
      <MailAttachmentChip
        attachment={attachment}
        downloadLabel={L.download}
        onOpen={fn()}
        menu={driveMenu(false)}
        menuLabel={L.attachmentMore(attachment.name)}
      />
      <MailAttachmentChip
        attachment={{ ...attachment, id: "a2", name: "Site photo.jpg", sizeBytes: 2_400_000 }}
        downloadLabel={L.download}
        onOpen={fn()}
        menu={driveMenu(false)}
        menuLabel={L.attachmentMore("Site photo.jpg")}
      />
      <MailAttachmentsAllButton L={L} onDownloadAll={fn()} menu={driveMenu(true)} />
    </div>
  ),
};
