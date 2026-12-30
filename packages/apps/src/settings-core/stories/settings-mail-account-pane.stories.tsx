import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type {
  MailAccountOperations,
  MailAccountOwner,
  MailAccountState,
} from "@/lib/api/wgw/mail-account";
import { SettingsMailAccountPane } from "@/settings-core/src/settings-mail-account-pane";
import { createMockGroups } from "./settings-panes.stories.fixtures";
import { SettingsStoryScope } from "./settings-story-scope";

type MailAccountRecord = NonNullable<MailAccountState["account"]>;

const USER = { displayName: "Demo User", email: "demo.user@example.test" };

function connectedAccount(owner: MailAccountOwner): MailAccountRecord {
  return {
    accountId: "mail-story00001",
    kind: owner.kind,
    teamSlug: owner.kind === "team" ? owner.teamSlug : null,
    name: USER.displayName,
    email: USER.email,
    imap: { host: "imap.example.test", port: 993, security: "ssl", username: USER.email },
    smtp: { host: "smtp.example.test", port: 465, security: "ssl", username: USER.email },
    passwordSet: true,
    smtpPasswordSet: false,
    status: "ok",
    lastError: null,
    lastFetchedAt: null,
  } as MailAccountRecord;
}

/** In memory, one per owner; `connected` lists the owners that start connected. */
function storyOperations(connected: (owner: MailAccountOwner) => boolean) {
  return (owner: MailAccountOwner): MailAccountOperations => {
    let account: MailAccountRecord | null = connected(owner) ? connectedAccount(owner) : null;
    return {
      load: async () => ({ account }),
      save: async (update) => {
        account = { ...connectedAccount(owner), name: update.name, email: update.email };
        return { account };
      },
      // Finds nothing from the address alone; connects with any two typed host names.
      discover: async (request) => {
        if (!request.imapHost) {
          return {
            outcome: "not_found",
            account: null,
            provider: null,
            suggestion: { imap: null, smtp: null },
          };
        }
        account = { ...connectedAccount(owner), name: request.name, email: request.email };
        return {
          outcome: "connected",
          account,
          provider: null,
          suggestion: { imap: null, smtp: null },
        };
      },
      test: async () => ({ account }),
      disconnect: async () => {
        account = null;
      },
    };
  };
}

const meta = {
  title: "Features/Settings/Panes/Mailboxes",
  component: SettingsMailAccountPane,
  render: (args) => (
    <SettingsStoryScope>
      <SettingsMailAccountPane {...args} />
    </SettingsStoryScope>
  ),
  parameters: {
    layout: "fullscreen",
  },
  argTypes: {
    groups: { control: false },
    operationsFor: { control: false },
  },
} satisfies Meta<typeof SettingsMailAccountPane>;

export default meta;
type Story = StoryObj<typeof SettingsMailAccountPane>;

/** Nothing connected: your own mailbox, plus the Team you are a Team admin of. */
export const NotConnected: Story = {
  args: {
    groups: createMockGroups(),
    user: USER,
    operationsFor: storyOperations(() => false),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Your mailbox")).toBeTruthy();
  },
};

/** Your own mailbox connected; the Team's mailbox still waits for its Team admin. */
export const PersonalConnected: Story = {
  args: {
    groups: createMockGroups(),
    user: USER,
    operationsFor: storyOperations((owner) => owner.kind === "personal"),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Connected")).toBeTruthy();
  },
};
