import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { MailFolder, MailFolderRoleOperations } from "@/lib/api/wgw/mail-folder-roles";
import { SettingsMailFoldersDialog } from "@/settings-core/src/settings-mail-folders-dialog";
import { mailFolderLabels } from "@/settings-core/src/settings-mail-folders-labels";
import { SettingsStoryScope } from "./settings-story-scope";

/** A mailbox whose server flags no Drafts and names Sent in Dutch. */
function folders(): MailFolderRoleOperations {
  let list: MailFolder[] = [
    { id: "i", path: "INBOX", role: "inbox" },
    { id: "a", path: "Archief", role: "archive" },
    { id: "p", path: "Projects", role: null },
    { id: "q", path: "Projects / Q1", role: null },
    { id: "s", path: "Sent", role: "sent" },
    { id: "v", path: "INBOX / Verzonden", role: null },
    { id: "t", path: "Trash", role: "trash" },
    { id: "j", path: "Junk", role: "junk" },
  ];
  const give = (id: string, role: string) => {
    list = list.map((folder) =>
      folder.id === id
        ? { ...folder, role }
        : folder.role === role
          ? { ...folder, role: null }
          : folder,
    );
  };
  return {
    list: async () => list.map((folder) => ({ ...folder })),
    choose: async (id, role) => give(id, role),
    create: async (name, role) => {
      list = [...list, { id: `new-${role}`, path: name, role: null }];
      give(`new-${role}`, role);
    },
  };
}

const meta = {
  title: "Features/Mail/Settings folders dialog",
  component: SettingsMailFoldersDialog,
  parameters: { layout: "padded" },
  args: {
    open: true,
    onOpenChange: () => {},
    title: "Your mailbox",
    accountId: "mail-story00001",
  },
  decorators: [
    (Story) => (
      <SettingsStoryScope>
        <Story />
      </SettingsStoryScope>
    ),
  ],
} satisfies Meta<typeof SettingsMailFoldersDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Sent, Trash, Spam and Archive found by the server; Drafts not, so it offers a new folder. */
export const Default: Story = {
  tags: ["vitest-ci"],
  render: (args) => <SettingsMailFoldersDialog {...args} operations={folders()} />,
  play: async () => {
    const body = within(document.body);
    await expect(
      await body.findByRole("combobox", { name: mailFolderLabels.roles.sent }),
    ).toHaveTextContent("Sent");
    await expect(
      body.getByRole("combobox", { name: mailFolderLabels.roles.drafts }),
    ).toHaveTextContent(mailFolderLabels.none);
  },
};
