import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AdminMailDeliveryConfig } from "@/lib/models/admin-types";
import { afterEach, describe, expect, it } from "vitest";
import { AdminEmailDeliveryPane } from "@/admin-core/src/admin-email-delivery-pane";
import { useAdminPaneStoryController } from "@/admin-core/stories/admin-pane-stories.harness";
import { TooltipProvider } from "@/ui/tooltip";
import { AdminPaneScope } from "@/admin-core/stories/admin-story-scope";
import { AutosaveStatusTag } from "@/ui/autosave-status";
import { workspaceLabels } from "@/lib/workspace/workspace-labels";

afterEach(() => {
  cleanup();
});

function EmailDeliveryHarness({
  override,
}: {
  override?: Parameters<typeof useAdminPaneStoryController>[0];
} = {}) {
  const controller = useAdminPaneStoryController(override);
  return (
    <TooltipProvider delayDuration={0}>
      <AdminPaneScope controller={controller}>
        <AdminEmailDeliveryPane controller={controller} />
        <output data-testid="form-host">form:{controller.settingsForm.mailDeliverySmtpHost}</output>
        <output data-testid="save-state">
          <AutosaveStatusTag />
        </output>
      </AdminPaneScope>
    </TooltipProvider>
  );
}

function openMenu(): void {
  fireEvent.pointerDown(screen.getByRole("button", { name: "More options: SMTP account" }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

const SMTP_ACCOUNT: Partial<AdminMailDeliveryConfig> = {
  from: "noreply@example.test",
  transport: "auto",
  smtpHost: "smtp.example.test",
  smtpPort: 587,
  smtpSecurity: "starttls",
  smtpUsername: "mailer",
  smtpPasswordSet: true,
};

describe("AdminEmailDeliveryPane", () => {
  it("shows one row with the account and a Can send tag", () => {
    render(
      <EmailDeliveryHarness
        override={{
          mailDelivery: {
            config: SMTP_ACCOUNT,
            capability: {
              canSubmit: true,
              selectedTransport: "smtp",
              probes: { fromConfigured: true, smtpEligible: true },
            },
            lastTestSend: null,
          },
        }}
      />,
    );

    expect(screen.getByText("smtp.example.test")).toBeTruthy();
    expect(screen.getByText("Can send")).toBeTruthy();
    expect(screen.getByText(/Port 587/)).toBeTruthy();
    expect(screen.getByText(/Signed in as mailer/)).toBeTruthy();
    expect(screen.getByText(/From noreply@example\.test/)).toBeTruthy();
    expect(screen.queryByLabelText("From address")).toBeNull();
  });

  it("warns that mail may land in spam without an SMTP account", () => {
    render(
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
      />,
    );

    expect(screen.getByText("May land in spam")).toBeTruthy();
    expect(screen.getByText(/often lands in spam/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set up SMTP" })).toBeTruthy();
    expect(screen.queryByText("Cannot send")).toBeNull();
  });

  it("explains that login hides Forgot password until mail can submit", () => {
    render(
      <EmailDeliveryHarness
        override={{
          mailDelivery: {
            config: { from: "", smtpHost: "" },
            capability: { canSubmit: false, selectedTransport: null },
            lastTestSend: null,
          },
        }}
      />,
    );

    expect(screen.getByText("Cannot send")).toBeTruthy();
    expect(screen.getByText(/forgot password.*stays hidden/i)).toBeTruthy();
  });

  it("edits the whole account in one dialog and keeps the stored password", async () => {
    render(
      <EmailDeliveryHarness
        override={{
          mailDelivery: {
            config: SMTP_ACCOUNT,
            capability: {
              canSubmit: true,
              selectedTransport: "smtp",
              probes: { fromConfigured: true, smtpEligible: true },
            },
            lastTestSend: null,
          },
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Saved")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("From address"), {
      target: { value: "hello@example.test" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText(/From noreply@example\.test/)).toBeTruthy();
  });

  it("collects a recipient before sending a test email", async () => {
    render(<EmailDeliveryHarness />);

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Send test email" }));

    const sendButton = await screen.findByRole("button", { name: /^Send$/ });
    expect(sendButton).toHaveProperty("disabled", true);

    fireEvent.change(screen.getByLabelText("Recipient"), {
      target: { value: "alice@example.test" },
    });
    expect(sendButton).toHaveProperty("disabled", false);

    fireEvent.click(sendButton);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByText(/test accepted/i)).toBeTruthy();
  });

  it("keeps the saved account in the settings form so a later autosave cannot revert it", async () => {
    render(<EmailDeliveryHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText("smtp.example.com"), {
      target: { value: "smtp.new.test" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("form-host").textContent).toBe("form:smtp.new.test");
  });

  it("clears the host in the settings form when the account is removed", async () => {
    render(
      <EmailDeliveryHarness
        override={
          {
            mailDelivery: {
              config: SMTP_ACCOUNT,
              capability: {
                canSubmit: true,
                selectedTransport: "smtp",
                probes: { fromConfigured: true, smtpEligible: true },
              },
              lastTestSend: null,
            },
            settings: { mailDeliverySmtpHost: "smtp.example.test" },
          } as Parameters<typeof useAdminPaneStoryController>[0]
        }
      />,
    );

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getByTestId("form-host").textContent).toBe("form:"));
    // Let the save finish before the test ends: its result lands in React state, and
    // after teardown that throws an unhandled "window is not defined" in CI.
    await waitFor(() =>
      expect(screen.getByTestId("save-state").textContent).toBe(workspaceLabels.dialog.saved),
    );
  });
});
