import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import { AdminEmailDeliveryPane } from "@/admin-core/src/admin-email-delivery-pane";
import { useAdminPaneStoryController } from "@/admin-core/stories/admin-pane-stories.harness";
import { AdminPaneScope } from "@/admin-core/stories/admin-story-scope";

function EmailDeliveryHarness({
  override,
}: {
  override?: Parameters<typeof useAdminPaneStoryController>[0];
}) {
  const controller = useAdminPaneStoryController(override);
  return (
    <AdminPaneScope controller={controller}>
      <AdminEmailDeliveryPane controller={controller} />
    </AdminPaneScope>
  );
}

const meta = {
  title: "Features/Admin/Panes/System email",
  component: AdminEmailDeliveryPane,
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta<typeof AdminEmailDeliveryPane>;

export default meta;
type Story = StoryObj<typeof AdminEmailDeliveryPane>;

export const CapabilityOkTestNull: Story = {
  name: "capability-ok / test-null",
  tags: ["vitest-ci"],
  render: () => (
    <EmailDeliveryHarness
      override={{
        mailDelivery: {
          capability: {
            canSubmit: true,
            selectedTransport: "smtp",
            probes: { fromConfigured: true, smtpEligible: true },
          },
          lastTestSend: null,
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Can send")).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    const fromInput = within(dialog).getByLabelText("From address");
    await userEvent.clear(fromInput);
    await userEvent.type(fromInput, "noreply@example.test");
    await expect(fromInput).toHaveValue("noreply@example.test");
  },
};

export const TestSendDialog: Story = {
  name: "test-send-dialog",
  tags: ["vitest-ci"],
  render: () => (
    <EmailDeliveryHarness
      override={{
        mailDelivery: {
          capability: {
            canSubmit: true,
            selectedTransport: "smtp",
            probes: { fromConfigured: true, smtpEligible: true },
          },
          lastTestSend: null,
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "More options: SMTP account" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Send test email" }));
    const recipient = await screen.findByLabelText("Recipient");
    await userEvent.type(recipient, "alice@example.test");
    await userEvent.click(screen.getByRole("button", { name: /^Send$/ }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await expect(canvas.getByText(/test accepted/i)).toBeInTheDocument();
  },
};

export const TestAccepted: Story = {
  name: "test-accepted",
  render: () => (
    <EmailDeliveryHarness
      override={{
        mailDelivery: {
          capability: {
            canSubmit: true,
            selectedTransport: "php",
            probes: { fromConfigured: true },
          },
          lastTestSend: {
            accepted: true,
            status: "accepted_by_transport",
            transport: "php",
            at: "2026-08-18T12:00:00+00:00",
            message: null,
          },
        },
      }}
    />
  ),
};

export const TestFailed: Story = {
  name: "test-failed",
  render: () => (
    <EmailDeliveryHarness
      override={{
        mailDelivery: {
          capability: {
            canSubmit: true,
            selectedTransport: "smtp",
            probes: { fromConfigured: true, smtpEligible: true },
          },
          lastTestSend: {
            accepted: false,
            status: "timeout",
            transport: "smtp",
            at: "2026-08-18T12:05:00+00:00",
            message: "Connection timed out after 10 seconds.",
          },
        },
      }}
    />
  ),
};

export const CannotSubmit: Story = {
  name: "cannot-submit",
  tags: ["vitest-ci"],
  render: () => (
    <EmailDeliveryHarness
      override={{
        mailDelivery: {
          config: {
            from: "",
            transport: "auto",
            smtpHost: "smtp.example.test",
            smtpPort: 587,
            smtpSecurity: "starttls",
            smtpUsername: "",
            smtpPasswordSet: false,
          },
          capability: {
            canSubmit: false,
            selectedTransport: null,
            probes: { fromConfigured: false, smtpEligible: false },
          },
          lastTestSend: null,
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Cannot send")).toBeInTheDocument();
    await expect(canvas.getByText(/forgot password.*stays hidden/i)).toBeInTheDocument();
  },
};

export const PlaceholderFrom: Story = {
  name: "placeholder-from",
  tags: ["vitest-ci"],
  render: () => (
    <EmailDeliveryHarness
      override={{
        mailDelivery: {
          config: { from: "", smtpHost: "" },
          capability: {
            canSubmit: true,
            selectedTransport: "php",
            probes: { fromConfigured: false },
          },
          lastTestSend: null,
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("May land in spam")).toBeInTheDocument();
    await expect(canvas.getByText(/often lands in spam/i)).toBeInTheDocument();
  },
};
