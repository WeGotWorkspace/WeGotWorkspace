import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { DriveStoryScope } from "@/drive-core/stories/drive-story-scope";
import { ShareDialog } from "@/share-ui/share-dialog";
import { shareLabels } from "@/share-ui/share-labels";
import {
  createShareStoryOperations,
  SHARE_STORY_PATH,
  SHARE_STORY_TITLE,
  shareStoryAtPathInherited,
  shareStoryAtPathNoGuests,
  shareStoryAtPathPublicOff,
  shareStoryAtPathPublicOn,
  shareStoryAtPathPublicPasswordOn,
  shareStoryAtPathReadOnlyMember,
  shareStoryAtPathWithGuests,
} from "@/share-ui/stories/share-dialog.fixtures";

function ShareDialogHarness({
  fixture = shareStoryAtPathPublicOn,
  title = SHARE_STORY_TITLE,
  isFolder = false,
  mailDisabled = false,
}: {
  fixture?: typeof shareStoryAtPathPublicOn;
  title?: string;
  isFolder?: boolean;
  mailDisabled?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [shareOperations] = useState(() => createShareStoryOperations(fixture, { mailDisabled }));

  return (
    <DriveStoryScope className="max-w-xl p-6">
      <ShareDialog
        open={open}
        path={SHARE_STORY_PATH}
        title={title}
        isFolder={isFolder}
        shareOperations={shareOperations}
        onOpenChange={setOpen}
      />
    </DriveStoryScope>
  );
}

const meta = {
  title: "Features/Share/ShareDialog",
  component: ShareDialog,
  tags: ["autodocs"],
} satisfies Meta<typeof ShareDialog>;

export default meta;
type Story = StoryObj<typeof ShareDialog>;

export const PublicOn: Story = {
  render: () => <ShareDialogHarness fixture={shareStoryAtPathPublicOn} />,
};

export const PublicPasswordOn: Story = {
  render: () => <ShareDialogHarness fixture={shareStoryAtPathPublicPasswordOn} />,
};

export const PublicOff: Story = {
  tags: ["vitest-ci"],
  render: () => <ShareDialogHarness fixture={shareStoryAtPathPublicOff} />,
  play: async () => {
    const body = within(document.body);
    const toggle = await body.findByRole("switch", { name: shareLabels.publicSectionTitle });
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(body.getByRole("switch", { name: shareLabels.publicSectionTitle })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    await userEvent.click(
      await body.findByRole("button", { name: shareLabels.moreOptions(shareLabels.linkLabel) }),
    );
    await body.findByRole("menuitem", { name: shareLabels.copyLink });
  },
};

/** A folder link may let visitors add files (#1715); a file link offers no level. */
export const FolderLinkCanAddFiles: Story = {
  tags: ["vitest-ci"],
  render: () => <ShareDialogHarness fixture={shareStoryAtPathPublicOn} isFolder />,
  play: async () => {
    const body = within(document.body);
    const level = await body.findByRole("combobox", { name: shareLabels.publicLevelLabel });
    expect(level).toHaveTextContent(shareLabels.publicLevelView);
    await userEvent.click(level);
    await userEvent.click(
      await body.findByRole("option", { name: shareLabels.publicLevelAddFiles }),
    );
    await waitFor(() =>
      expect(body.getByRole("combobox", { name: shareLabels.publicLevelLabel })).toHaveTextContent(
        shareLabels.publicLevelAddFiles,
      ),
    );
    expect(body.getByText(shareLabels.publicEnabledAddFilesHint)).toBeInTheDocument();
  },
};

export const InheritedRows: Story = {
  render: () => <ShareDialogHarness fixture={shareStoryAtPathInherited} />,
};

export const ReadOnlyMember: Story = {
  render: () => <ShareDialogHarness fixture={shareStoryAtPathReadOnlyMember} />,
};

function NotesShareDialogHarness() {
  const [open, setOpen] = useState(true);

  return (
    <DriveStoryScope className="max-w-xl p-6">
      <ShareDialog
        open={open}
        path="/users/alice/.notes/Drafts/n1.md"
        title="Meeting notes"
        mode="notes"
        shareOperations={createShareStoryOperations(shareStoryAtPathPublicOff)}
        onOpenChange={setOpen}
      />
    </DriveStoryScope>
  );
}

/** Notes mode: team ACL only, view/edit — no public link section. */
export const NotesMode: Story = {
  render: () => <NotesShareDialogHarness />,
};

/** People from outside (#2840): one guest who joined, one invitation still open. */
export const PeopleFromOutside: Story = {
  render: () => <ShareDialogHarness fixture={shareStoryAtPathWithGuests} />,
};

/** No one from outside yet: only the invite field. Inviting adds an "Invited" row. */
export const InviteSomeoneFromOutside: Story = {
  tags: ["vitest-ci"],
  render: () => <ShareDialogHarness fixture={shareStoryAtPathNoGuests} />,
  play: async () => {
    const body = within(document.body);
    const field = await body.findByPlaceholderText(shareLabels.invitePlaceholder);
    await userEvent.type(field, "sam@studio-noord.nl");
    await userEvent.click(body.getByRole("button", { name: shareLabels.inviteAction }));
    await body.findByText("sam@studio-noord.nl");
    await body.findByText(shareLabels.invitedTag);
  },
};

/** This workspace cannot send mail: the dialog shows the invitation link to pass on. */
export const InviteWithoutMail: Story = {
  render: () => <ShareDialogHarness fixture={shareStoryAtPathNoGuests} mailDisabled />,
};
