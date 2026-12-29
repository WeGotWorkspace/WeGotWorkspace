import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SettingsOfflinePane } from "@/settings-core/src/settings-offline-pane";
import { setDeviceProfile, STORAGE_POLICY_KEY } from "@/lib/offline/core/storage-policy";
import {
  resetUnsavedInMemoryForTests,
  setUnsavedInMemory,
} from "@/lib/offline/core/unsaved-in-memory";
import { AutosaveStatusProvider, AutosaveStatusTag } from "@/ui/autosave-status";
import { SettingsStoryScope } from "./settings-story-scope";
import { rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import { writeMailAccount } from "@/lib/offline/mail/mail-offline-store";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";

/** Sets the device policy before the pane renders. Mock tier: nothing here touches the API. */
function withPolicy(setup: () => void): Decorator {
  return (Story) => {
    window.localStorage.removeItem(STORAGE_POLICY_KEY);
    resetUnsavedInMemoryForTests();
    setup();
    return <Story />;
  };
}

const page = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

const meta = {
  title: "Features/Settings/Offline pane",
  component: SettingsOfflinePane,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <SettingsStoryScope>
        <Story />
      </SettingsStoryScope>
    ),
  ],
} satisfies Meta<typeof SettingsOfflinePane>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A device that has not answered "Whose device is this?" yet. */
export const Default: Story = {
  decorators: [withPolicy(() => undefined)],
};

/** An own device keeps everything; the only choice besides the device is the Drive file size. */
export const OwnDevice: Story = {
  decorators: [withPolicy(() => setDeviceProfile("own"))],
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await expect(await body.findByRole("combobox", { name: "Maximum file size" })).toBeTruthy();
  },
};

/** A shared device keeps nothing: one line, no other choice. */
export const SharedDevice: Story = {
  decorators: [withPolicy(() => setDeviceProfile("shared"))],
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await expect(await body.findByText(/Nothing is saved on this device/)).toBeTruthy();
    await expect(body.queryByRole("combobox", { name: "Maximum file size" })).toBeNull();
  },
};

/** Switching to a shared device always asks first and names what is deleted. */
export const SwitchToSharedAsksFirst: Story = {
  decorators: [
    withPolicy(() => {
      setDeviceProfile("own");
      setUnsavedInMemory("notes", "collab", 2);
    }),
  ],
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await userEvent.click(await body.findByRole("combobox", { name: "Device" }));
    await userEvent.click(await body.findByRole("option", { name: "Shared device" }));
    const dialog = await body.findByRole("alertdialog");
    await waitFor(() => expect(dialog.textContent).toMatch(/will be deleted/));
    await waitFor(() => expect(dialog.textContent).toMatch(/unsent change/));
  },
};

/** After the yes, the tag runs Saving then Saved, like every other control. */
export const SwitchToSharedShowsSavedTag: Story = {
  decorators: [
    withPolicy(() => setDeviceProfile("own")),
    (Story) => (
      <AutosaveStatusProvider>
        <AutosaveStatusTag />
        <Story />
      </AutosaveStatusProvider>
    ),
  ],
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await userEvent.click(await body.findByRole("combobox", { name: "Device" }));
    await userEvent.click(await body.findByRole("option", { name: "Shared device" }));
    await userEvent.click(await body.findByRole("button", { name: "Make it shared" }));
    await expect(await body.findByText("Saved", {}, { timeout: 4000 })).toBeTruthy();
  },
};

/** Switching back to an own device asks first and says the apps will be saved here. */
export const SwitchToOwnAsksFirst: Story = {
  decorators: [withPolicy(() => setDeviceProfile("shared"))],
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await userEvent.click(await body.findByRole("combobox", { name: "Device" }));
    await userEvent.click(await body.findByRole("option", { name: "My own device" }));
    const dialog = await body.findByRole("alertdialog");
    await expect(dialog.textContent).toMatch(/downloaded and stored here/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull());
  },
};

const STORY_USER = "story-offline-mail";

/** Two mailboxes stored on this device, as Mail leaves them after its first open. */
async function storeTwoMailboxes() {
  // Only an own device keeps mail: set that before writing (the decorator runs after loaders).
  window.localStorage.removeItem(STORAGE_POLICY_KEY);
  setDeviceProfile("own");
  rememberOfflineUsername(MAIL_DOMAIN, STORY_USER);
  const accounts = [
    { id: "a-team", kind: "team", teamSlug: "studio", teamName: "Studio", displayName: "Team" },
    { id: "a-me", kind: "personal", teamSlug: null, teamName: null, displayName: "Alex Morgan" },
  ] as const;
  for (const account of accounts) {
    await writeMailAccount(STORY_USER, {
      account: { ...account, email: `${account.id}@example.org` },
      emailState: null,
      complete: true,
      fill: null,
    });
  }
}

/** Mail on an own device: each mailbox once, its name over its two rows, short stats under them. */
export const OwnDeviceWithMail: Story = {
  decorators: [withPolicy(() => setDeviceProfile("own"))],
  loaders: [storeTwoMailboxes],
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await expect(
      await body.findByRole("region", { name: "Alex Morgan" }, { timeout: 5000 }),
    ).toBeTruthy();
    await expect(body.getByRole("region", { name: "Team" })).toBeTruthy();
    await expect(body.getAllByText("List and search")).toHaveLength(2);
  },
};
