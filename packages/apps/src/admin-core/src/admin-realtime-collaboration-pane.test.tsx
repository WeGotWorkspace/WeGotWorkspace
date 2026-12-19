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

  it("explains what the call cap costs and offers 8, with 12 greyed out while video is not passed on", () => {
    render(
      <RealtimePaneHarness
        form={{
          maxPeers: "",
          maxPeersWithoutRelayTree: 8,
          maxPeersWithRelayTree: 12,
          relayTree: false,
        }}
      />,
    );
    expect(screen.getByText("People per call")).toBeTruthy();
    expect(screen.getByText(/each guest about/)).toBeTruthy();
    expect(screen.getByText(/12 needs Pass video on\./)).toBeTruthy();
    expect(screen.getByText(/more than 60 requests a minute/)).toBeTruthy();
    const select = screen.getByRole("combobox", { name: /People per call/ });
    expect(select.textContent).toContain("8");
    expect(select.textContent).not.toContain("Default");
    fireEvent.keyDown(select, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["8", "12"]);
    expect(options[1]!.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows the cap as a plain line, with no choice, while both caps are the same", () => {
    const limits = { maxPeersWithoutRelayTree: 12, maxPeersWithRelayTree: 12 };
    for (const relayTree of [false, true]) {
      const { unmount } = render(
        <RealtimePaneHarness form={{ ...limits, maxPeers: "8", relayTree }} />,
      );
      expect(screen.getByText("People per call")).toBeTruthy();
      expect(screen.getByText("Up to 12 people per call")).toBeTruthy();
      expect(screen.getByText(/each guest about 5\.$/)).toBeTruthy();
      expect(screen.queryByText(/needs Pass video on/)).toBeNull();
      expect(screen.queryByRole("combobox", { name: /People per call/ })).toBeNull();
      unmount();
    }
  });

  it("shows a stored 12 as 8 while video is not passed on, and as 12 while it is", () => {
    const limits = { maxPeers: "12", maxPeersWithoutRelayTree: 8, maxPeersWithRelayTree: 12 };
    const { unmount } = render(<RealtimePaneHarness form={{ ...limits, relayTree: false }} />);
    expect(screen.getByRole("combobox", { name: /People per call/ }).textContent).toBe("8");
    unmount();

    render(<RealtimePaneHarness form={{ ...limits, relayTree: true }} />);
    const select = screen.getByRole("combobox", { name: /People per call/ });
    expect(select.textContent).toBe("12");
    fireEvent.keyDown(select, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]!.getAttribute("aria-disabled")).toBeNull();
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
