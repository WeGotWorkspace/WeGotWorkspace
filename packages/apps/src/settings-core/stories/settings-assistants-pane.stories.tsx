import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { SettingsAssistantsPane } from "@/settings-core/src/settings-assistants-pane";
import { MCP_ASSISTANT_DATA_WARNING_TITLE } from "@/settings-core/src/mcp-assistant-data-warning";
import { STORY_MCP_ENDPOINT_URL } from "@/lib/mcp-endpoint";
import { shareLabels } from "@/share-ui/share-labels";
import { createSettingsAppBootstrap } from "@/lib/api/mock/settings-bootstrap";
import { SettingsWorkspace } from "@/settings-core/src/settings-workspace";
import { SettingsStoryScope } from "./settings-story-scope";
import type { SettingsMcpGrant } from "@/lib/models/settings-types";

const STORY_NOW = new Date("2026-11-18T12:00:00Z");

const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const claudeScopes = [
  "calendar.read",
  "calendar.write",
  "drive.read",
  "drive.write",
  "docs.read",
  "settings",
  "offline_access",
];

/** Claude on a Mac and an iPhone (two DCR clients, one product), and Claude Code on this machine. */
const sampleGrants: SettingsMcpGrant[] = [
  {
    clientId: "11111111-1111-1111-1111-111111111111",
    clientName: "Claude",
    clientOrigin: "https://claude.ai",
    clientRegistration: "dcr",
    connectedAt: "2026-11-12T10:00:00Z",
    approvedAt: "2026-11-12T10:00:00Z",
    approvedUserAgent: MAC_CHROME,
    scopes: claudeScopes,
    lastUsedAt: "2026-11-18T11:58:00Z",
    shareCalls: [],
  },
  {
    clientId: "22222222-2222-2222-2222-222222222222",
    clientName: "Claude",
    clientOrigin: "https://claude.ai",
    clientRegistration: "dcr",
    connectedAt: "2026-11-14T08:00:00Z",
    approvedAt: "2026-11-14T08:00:00Z",
    approvedUserAgent: IPHONE_SAFARI,
    scopes: claudeScopes,
    lastUsedAt: "2026-11-17T09:00:00Z",
    shareCalls: [],
  },
  {
    clientId: "33333333-3333-3333-3333-333333333333",
    clientName: "Claude Code",
    clientOrigin: "http://localhost:33418",
    clientRegistration: "dcr",
    connectedAt: "2026-11-16T15:00:00Z",
    approvedAt: "2026-11-16T15:00:00Z",
    approvedUserAgent: null,
    scopes: ["notes.read", "tasks.read", "tasks.write"],
    lastUsedAt: null,
    shareCalls: [],
  },
];

function AssistantsHarness({
  grants,
  loading = false,
  error = null,
}: {
  grants: SettingsMcpGrant[];
  loading?: boolean;
  error?: string | null;
}) {
  return (
    <SettingsStoryScope>
      <SettingsAssistantsPane
        assistants={{
          grants,
          loading,
          revokingId: null,
          error,
          refresh: async () => {},
          revoke: async () => {},
          revokeAll: async () => {},
        }}
        mcpEndpointUrl={STORY_MCP_ENDPOINT_URL}
        now={STORY_NOW}
      />
    </SettingsStoryScope>
  );
}

const meta = {
  title: "Features/Settings/Connected assistants pane",
  component: SettingsAssistantsPane,
  parameters: { layout: "padded" },
} satisfies Meta<typeof SettingsAssistantsPane>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  render: () => <AssistantsHarness grants={[]} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("No assistants connected")).toBeTruthy();
    await expect(canvas.queryByText(MCP_ASSISTANT_DATA_WARNING_TITLE)).toBeNull();
    await expect(canvas.getByRole("textbox", { name: "Connection URL" })).toHaveValue(
      STORY_MCP_ENDPOINT_URL,
    );
    await expect(canvas.getByRole("button", { name: shareLabels.copyLink })).toBeInTheDocument();
  },
};

export const Connected: Story = {
  render: () => <AssistantsHarness grants={sampleGrants} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "Claude" })).toBeInTheDocument();
    await expect(canvas.getByText(/^claude\.ai · Connected .* · Last used/)).toBeInTheDocument();
    await expect(canvas.getByRole("heading", { name: "Claude Code" })).toBeInTheDocument();
    await expect(canvas.getByText(/^Local app · Connected .* · Not used yet$/)).toBeInTheDocument();
    await expect(canvas.getAllByText("Read & write").length).toBeGreaterThan(0);
    await expect(canvas.getByText("Mac · Chrome")).toBeInTheDocument();
    await expect(canvas.getByText("Active now")).toBeInTheDocument();
    await expect(canvas.getByText("iPhone · Safari")).toBeInTheDocument();
    await expect(canvas.getByText("Unknown device")).toBeInTheDocument();
    await expect(
      canvas.getByRole("button", { name: "Revoke all Claude sessions" }),
    ).toBeInTheDocument();
    await expect(canvas.queryByRole("combobox")).toBeNull();
    await expect(canvas.queryByText(MCP_ASSISTANT_DATA_WARNING_TITLE)).toBeNull();
    await expect(canvas.getByRole("textbox", { name: "Connection URL" })).toHaveValue(
      STORY_MCP_ENDPOINT_URL,
    );
  },
};

export const Loading: Story = {
  render: () => <AssistantsHarness grants={[]} loading />,
};

export const LoadError: Story = {
  render: () => <AssistantsHarness grants={[]} error="Could not load connected assistants." />,
};

export const DisabledByAdmin: Story = {
  parameters: { layout: "fullscreen" },
  render: () => {
    const bootstrap = createSettingsAppBootstrap({
      data: { ...createSettingsAppBootstrap().data, mcpEnabled: false },
    });
    return <SettingsWorkspace {...bootstrap} initialSection="assistants" />;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole("button", { name: "Connected assistants" })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Connection URL" })).toBeNull();
    await expect(canvas.queryByText("No assistants connected")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Settings" })).toBeTruthy();
  },
};
