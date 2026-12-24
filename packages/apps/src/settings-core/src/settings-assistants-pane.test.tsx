const previousTimeZone = process.env.TZ;
process.env.TZ = "Europe/Amsterdam";

import type { ReactElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { SettingsAssistantsPane } from "@/settings-core/src/settings-assistants-pane";
import { MCP_ASSISTANT_DATA_WARNING_TITLE } from "@/settings-core/src/mcp-assistant-data-warning";
import { STORY_MCP_ENDPOINT_URL } from "@/lib/mcp-endpoint";
import type { SettingsMcpGrant } from "@/lib/models/settings-types";
import type { SettingsMcpGrantsState } from "@/settings-core/src/use-settings-mcp-grants";
import { shareLabels } from "@/share-ui/share-labels";

afterAll(() => {
  if (previousTimeZone === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = previousTimeZone;
  }
});

const NOW = new Date("2026-11-18T12:00:00+01:00");

const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

function grant(overrides: Partial<SettingsMcpGrant> = {}): SettingsMcpGrant {
  return {
    clientId: "abc",
    clientName: "Claude",
    clientOrigin: "https://claude.ai",
    clientRegistration: "cimd",
    connectedAt: "2026-11-12T10:00:00Z",
    approvedAt: "2026-11-12T10:00:00Z",
    approvedUserAgent: MAC_CHROME,
    scopes: ["drive.read"],
    lastUsedAt: null,
    shareCalls: [],
    ...overrides,
  };
}

function assistantsState(overrides: Partial<SettingsMcpGrantsState> = {}): SettingsMcpGrantsState {
  return {
    grants: [],
    loading: false,
    revokingId: null,
    error: null,
    refresh: async () => {},
    revoke: async () => {},
    revokeAll: async () => {},
    ...overrides,
  };
}

function renderPane(ui: ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

function renderAssistantsPane(overrides: Partial<SettingsMcpGrantsState> = {}) {
  return renderPane(
    <SettingsAssistantsPane
      assistants={assistantsState(overrides)}
      mcpEndpointUrl={STORY_MCP_ENDPOINT_URL}
      now={NOW}
    />,
  );
}

describe("SettingsAssistantsPane", () => {
  it("shows an empty state with a connect guide link", () => {
    const { container } = renderAssistantsPane();
    expect(screen.getByText("No assistants connected")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /connect guide/i }).length).toBeGreaterThan(0);
    expect(container.querySelector(".settings-connected-assistants-pane--empty")).toBeTruthy();
    expect(container.querySelector(".settings-connected-assistants-pane--connected")).toBeNull();
  });

  it("shows the MCP URL instead of a lead paragraph or warning callout", () => {
    renderAssistantsPane();
    expect(screen.queryByText(MCP_ASSISTANT_DATA_WARNING_TITLE)).toBeNull();
    const url = screen.getByRole("textbox", { name: "Connection URL" });
    expect((url as HTMLInputElement).value).toBe(STORY_MCP_ENDPOINT_URL);
    expect((url as HTMLInputElement).readOnly).toBe(true);
    expect(screen.getByRole("button", { name: shareLabels.copyLink })).toBeTruthy();
  });

  it("shows an assistant's source, dates, access per app and sessions", () => {
    const { container } = renderAssistantsPane({
      grants: [
        grant({
          clientId: "mac",
          scopes: ["drive.read", "drive.write", "calendar.read", "settings", "offline_access"],
          lastUsedAt: "2026-11-18T11:58:00+01:00",
        }),
        grant({
          clientId: "phone",
          approvedAt: "2026-11-14T10:00:00Z",
          approvedUserAgent: IPHONE_SAFARI,
          scopes: ["drive.read"],
          lastUsedAt: "2026-11-17T09:00:00+01:00",
        }),
      ],
    });
    expect(container.querySelector(".settings-connected-assistants-pane--connected")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Claude" })).toBeTruthy();
    expect(screen.getByText(/^claude\.ai · Connected (12 Nov|Nov 12) · Last used/)).toBeTruthy();

    const access = screen.getByRole("group", { name: "Access" });
    expect(within(access).getByText("Drive")).toBeTruthy();
    expect(within(access).getByText("Read & write")).toBeTruthy();
    expect(within(access).getByText("Calendar")).toBeTruthy();
    expect(within(access).getByText("Settings")).toBeTruthy();
    expect(within(access).getAllByText("Read")).toHaveLength(2);
    expect(within(access).queryByText("Tasks")).toBeNull();
    expect(screen.queryByText("offline_access")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(container.querySelector('input[type="hidden"]')).toBeNull();

    const sessions = screen.getByRole("region", { name: "Sessions" });
    expect(within(sessions).getByText("Mac · Chrome")).toBeTruthy();
    expect(within(sessions).getByText("Active now")).toBeTruthy();
    expect(within(sessions).getByText("iPhone · Safari")).toBeTruthy();
    expect(within(sessions).getByText("Yesterday")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Revoke Claude on iPhone · Safari, Yesterday" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke all Claude sessions" })).toBeTruthy();
  });

  it("groups each product apart and leaves out the source when it is the name", () => {
    renderAssistantsPane({
      grants: [
        grant({ clientId: "c1" }),
        grant({
          clientId: "cc1",
          clientName: "Claude Code",
          clientOrigin: "http://localhost:33418",
          approvedUserAgent: null,
        }),
        grant({ clientId: "x", clientName: "", clientOrigin: "https://example.org" }),
      ],
    });
    expect(screen.getByRole("heading", { name: "Claude" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Claude Code" })).toBeTruthy();
    expect(screen.getByText(/^Local app · Connected (12 Nov|Nov 12) · Not used yet$/)).toBeTruthy();
    expect(screen.getByText("Unknown device")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "example.org" })).toBeTruthy();
    expect(screen.getByText(/^Connected (12 Nov|Nov 12) · Not used yet$/)).toBeTruthy();
  });

  it("asks before revoking one session, then revokes only that one", async () => {
    const revokeAll = vi.fn(async () => {});
    renderAssistantsPane({
      revokeAll,
      grants: [
        grant({ clientId: "mac" }),
        grant({ clientId: "phone", approvedUserAgent: IPHONE_SAFARI }),
      ],
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Revoke Claude on iPhone · Safari, Not used yet" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Revoke Claude on iPhone · Safari?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoke access" }));
    expect(revokeAll).toHaveBeenCalledWith(["phone"]);
  });

  it("asks before revoking every session of an assistant", async () => {
    const revokeAll = vi.fn(async () => {});
    renderAssistantsPane({
      revokeAll,
      grants: [
        grant({ clientId: "mac" }),
        grant({ clientId: "phone", approvedUserAgent: IPHONE_SAFARI }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Revoke all Claude sessions" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Revoke all Claude sessions?")).toBeTruthy();
    expect(within(dialog).getByText(/All 2 sessions lose access/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(revokeAll).not.toHaveBeenCalled();
  });

  it("keeps a grant with only retired mail scopes revocable", () => {
    renderAssistantsPane({
      grants: [
        grant({
          clientId: "mail-only",
          clientName: "Old mail assistant",
          clientOrigin: "https://mail-assistant.example",
          scopes: ["mail.read", "mail.send"],
        }),
      ],
    });
    expect(screen.getByRole("heading", { name: "Old mail assistant" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Revoke all Old mail assistant sessions" }),
    ).toBeTruthy();
  });

  it("lists share-creating tool calls under the assistant", () => {
    renderAssistantsPane({
      grants: [
        grant({
          scopes: ["drive.write"],
          shareCalls: [
            {
              tool: "drive_share",
              outcome: "denied",
              createdAt: "2026-10-02T12:00:00+00:00",
              target: '{"action":"set","path":"/users/bob/shared.txt"}',
            },
            {
              tool: "calendar_share",
              outcome: "ok",
              createdAt: "2026-10-04T12:19:00+00:00",
              target: "cal-19",
            },
            {
              tool: "docs_share",
              outcome: "error",
              createdAt: "2026-10-04T13:00:00+00:00",
              target: "/users/bob/notes.md",
            },
          ],
        }),
      ],
    });
    expect(screen.getByRole("heading", { name: "Share activity" })).toBeTruthy();
    expect(screen.getByText("drive_share")).toBeTruthy();
    expect(screen.getByText("/users/bob/shared.txt")).toBeTruthy();
    expect(screen.getByText("Denied — external share")).toBeTruthy();
    expect(screen.getByText("2026-10-02 14:00")).toBeTruthy();
    expect(screen.getByText("cal-19")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
  });
});
