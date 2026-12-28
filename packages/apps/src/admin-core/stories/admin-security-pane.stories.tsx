import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AdminSecurityPane } from "@/admin-core/src/admin-security-pane";
import { AdminStoryScope } from "@/admin-core/stories/admin-story-scope";
import {
  createMockAdminSecurityPolicyOperations,
  mockSecurityPolicy,
  mockSecurityPolicyImpact,
} from "@/lib/api/mock/admin-security-policy";

const meta = {
  title: "Features/Admin/Panes/Security",
  component: AdminSecurityPane,
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta<typeof AdminSecurityPane>;

export default meta;
type Story = StoryObj<typeof AdminSecurityPane>;

/** The defaults: nobody is required to use two-factor, apps may use the account password. */
export const Default: Story = {
  render: () => (
    <AdminStoryScope>
      <AdminSecurityPane operations={createMockAdminSecurityPolicyOperations()} />
    </AdminStoryScope>
  ),
};

/** Everyone required, within the grace period: the people still to set it up, with skips. */
export const RequiredForEveryone: Story = {
  render: () => (
    <AdminStoryScope>
      <AdminSecurityPane
        operations={createMockAdminSecurityPolicyOperations(
          mockSecurityPolicy({
            twoFactor: "everyone",
            protocolSignIn: "app_passwords_only",
            twoFactorDeadline: "2026-12-30T10:00:00+00:00",
            protocolDeadline: "2026-12-30T10:00:00+00:00",
            affected: mockSecurityPolicyImpact("everyone", "app_passwords_only"),
            changes: [
              {
                actor: "alice",
                setting: "two_factor_policy",
                oldValue: "off",
                newValue: "everyone",
                at: "2026-12-23T10:00:00+00:00",
              },
            ],
          }),
        )}
      />
    </AdminStoryScope>
  ),
};

/** A stricter value asks first and names the people it affects. */
export const ConfirmStricter: Story = {
  render: () => (
    <AdminStoryScope>
      <AdminSecurityPane operations={createMockAdminSecurityPolicyOperations()} />
    </AdminStoryScope>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await canvas.findByRole("combobox", { name: "Require two-factor sign-in" }),
    );
    await userEvent.click(await body.findByRole("option", { name: "Everyone" }));
    const dialog = await body.findByRole("alertdialog");
    await expect(within(dialog).getByText("Bob Builder")).toBeVisible();
  },
};
