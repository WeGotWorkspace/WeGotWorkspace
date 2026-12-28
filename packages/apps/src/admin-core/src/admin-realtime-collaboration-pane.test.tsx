import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AdminRealtimeCollaborationPane } from "@/admin-core/src/admin-realtime-collaboration-pane";
import { useAdminPaneStoryController } from "@/admin-core/stories/admin-pane-stories.harness";
import { AdminPaneScope } from "@/admin-core/stories/admin-story-scope";
import type { AdminSettingsFormState } from "@/admin-core/src/admin-settings-form-utils";
import { TooltipProvider } from "@/ui/tooltip";

afterEach(() => {
  cleanup();
});

function RealtimePaneHarness({ form }: { form?: Partial<AdminSettingsFormState> }) {
  const controller = useAdminPaneStoryController();
  const patched = form
    ? { ...controller, settingsForm: { ...controller.settingsForm, ...form } }
    : controller;
  return (
    <TooltipProvider delayDuration={0}>
      <AdminPaneScope controller={controller}>
        <AdminRealtimeCollaborationPane controller={patched} />
      </AdminPaneScope>
    </TooltipProvider>
  );
}

describe("AdminRealtimeCollaborationPane", () => {
  it("lists the STUN servers and the relay as rows, with no inline fields", () => {
    render(<RealtimePaneHarness form={{ turnUrls: "turn:relay.example.test:3478" }} />);

    expect(screen.getByText("STUN servers")).toBeTruthy();
    expect(screen.getByText("TURN relay")).toBeTruthy();
    expect(screen.getByText(/relay\.example\.test/)).toBeTruthy();
    expect(screen.queryByLabelText("TURN shared secret")).toBeNull();
    expect(screen.queryByLabelText("STUN URL 1")).toBeNull();
  });

  it("has no people-per-call setting: the cap is fixed, only the switch remains", () => {
    for (const relayTree of [false, true]) {
      const { unmount } = render(<RealtimePaneHarness form={{ relayTree }} />);
      expect(screen.getByText("Calls")).toBeTruthy();
      expect(screen.getByText("Pass video on in large calls")).toBeTruthy();
      expect(screen.queryByText("People per call")).toBeNull();
      expect(screen.queryByText(/needs Pass video on/)).toBeNull();
      unmount();
    }
  });

  it("shows the relay quality row only while a TURN relay is set up", () => {
    const { unmount } = render(
      <RealtimePaneHarness form={{ turnSecretSet: false, turnUrls: "" }} />,
    );
    expect(screen.queryByText("Highest quality over the relay")).toBeNull();
    unmount();

    render(
      <RealtimePaneHarness
        form={{ turnSecretSet: true, turnUrls: "turn:relay.example.test:3478" }}
      />,
    );
    expect(screen.getByText("Highest quality over the relay")).toBeTruthy();
  });

  it("reports whether a secret is stored without ever showing it", async () => {
    const { unmount } = render(
      <RealtimePaneHarness form={{ turnSecretSet: false, turnUrls: "turn:relay.example.test" }} />,
    );
    expect(screen.getByText(/No shared secret yet/)).toBeTruthy();
    unmount();

    render(
      <RealtimePaneHarness form={{ turnSecretSet: true, turnUrls: "turn:relay.example.test" }} />,
    );
    expect(screen.getByText(/Shared secret saved/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Saved")).toBeTruthy();
    expect(within(dialog).queryByDisplayValue(/./)?.getAttribute("type")).not.toBe("password");
  });

  it("warns while static credentials from an older release are still stored", () => {
    const { unmount } = render(
      <RealtimePaneHarness form={{ turnStaticCredentialsPresent: false }} />,
    );
    expect(screen.queryByText(/TURN username and password from an older release/)).toBeNull();
    unmount();

    render(<RealtimePaneHarness form={{ turnStaticCredentialsPresent: true }} />);
    expect(screen.getByText(/TURN username and password from an older release/)).toBeTruthy();
  });

  it("shows forced relay off and disabled without TURN", () => {
    render(
      <RealtimePaneHarness
        form={{
          turnSecretSet: false,
          turnUrls: "",
          rtcDebugLogging: false,
          rtcForceRelay: true,
        }}
      />,
    );
    expect(screen.getByText("Troubleshooting")).toBeTruthy();
    expect(screen.getByLabelText("Detailed connection logs")).toBeTruthy();
    const relay = screen.getByLabelText("Always use the relay");
    expect((relay as HTMLButtonElement).disabled).toBe(true);
    expect((relay as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Needs TURN")).toBeTruthy();
  });

  it("shows the pass-video-on switch under calls, off by default, and turns it on", () => {
    render(<RealtimePaneHarness />);
    const tree = screen.getByLabelText("Pass video on in large calls") as HTMLButtonElement;
    expect(tree.getAttribute("aria-checked")).toBe("false");
    expect(tree.disabled).toBe(false);
    expect(
      screen.getByText(/fast computers pass video on, so the person everyone watches uploads less/),
    ).toBeTruthy();
    fireEvent.click(tree);
    expect(screen.getByLabelText("Pass video on in large calls").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("enables the forced relay switch when TURN URL and secret are saved", () => {
    render(
      <RealtimePaneHarness
        form={{
          turnSecretSet: true,
          turnUrls: "turn:relay.example.test:3478",
          rtcForceRelay: false,
        }}
      />,
    );
    const relay = screen.getByLabelText("Always use the relay");
    expect((relay as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("Needs TURN")).toBeNull();
  });
});
