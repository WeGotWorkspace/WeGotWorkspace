import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { MCP_CONSENT_LEAD, McpConsentPageMock } from "./mcp-consent-page-mock";
import {
  MCP_CONSENT_DEFAULT_GROUPS,
  mcpConsentGroupsFor,
} from "./mcp-consent-page.stories.fixtures";

const meta = {
  title: "Features/Settings/Connect assistant consent",
  component: McpConsentPageMock,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Mock of the Passport OAuth consent page (grouped Read/Write toggles). Live UI is Blade at `/oauth/authorize` — this story is catalog-only and is not the PWA shell.",
      },
    },
  },
} satisfies Meta<typeof McpConsentPageMock>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    clientOrigin: "https://claude.ai",
    username: "bob",
    groups: MCP_CONSENT_DEFAULT_GROUPS,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/stay connected/i)).toBeNull();
    await expect(canvas.queryByText("offline_access")).toBeNull();
    await expect(canvas.getByRole("heading", { level: 1, name: "Connect claude.ai" })).toBeTruthy();
    await expect(canvas.getByText(MCP_CONSENT_LEAD)).toBeTruthy();
    await expect(canvas.getByRole("img", { name: "Signed in as bob" })).toBeTruthy();
    await expect(canvas.getByText("Access")).toBeTruthy();
    await expect(canvas.getByRole("combobox", { name: "Drive access" })).toHaveTextContent(
      "Read & write",
    );
    await expect(canvas.getByRole("combobox", { name: "Settings access" })).toHaveTextContent(
      "Read",
    );
    await expect(canvas.queryByRole("note")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Allow" }));
    await expect(canvas.getByRole("status")).toHaveTextContent(/drive\.write/);
    await expect(canvas.getByRole("status")).not.toHaveTextContent("drive.share");
  },
};

export const ChooseReadOnly: Story = {
  name: "Choose Read for Calendar, then Allow",
  args: {
    clientOrigin: "https://claude.ai",
    username: "bob",
    groups: MCP_CONSENT_DEFAULT_GROUPS,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("combobox", { name: "Calendar access" }));
    await userEvent.click(await within(document.body).findByRole("option", { name: "Read" }));
    await expect(canvas.getByRole("combobox", { name: "Calendar access" })).toHaveTextContent(
      "Read",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Allow" }));
    await expect(canvas.getByRole("status")).toHaveTextContent(/calendar\.read/);
    await expect(canvas.getByRole("status")).not.toHaveTextContent("calendar.write");
  },
};

export const ShareDrive: Story = {
  name: "Drive offers sharing",
  args: {
    clientOrigin: "https://claude.ai",
    username: "bob",
    groups: MCP_CONSENT_DEFAULT_GROUPS,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("combobox", { name: "Drive access" }));
    await userEvent.click(
      await within(document.body).findByRole("option", { name: /Read & write \+ share/ }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Allow" }));
    await expect(canvas.getByRole("status")).toHaveTextContent(/drive\.share/);
  },
};

export const SetAllToNone: Story = {
  name: "Set all to None",
  args: {
    clientOrigin: "https://claude.ai",
    username: "bob",
    groups: MCP_CONSENT_DEFAULT_GROUPS,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("combobox", { name: "Set all" }));
    await userEvent.click(await within(document.body).findByRole("option", { name: "None" }));
    await userEvent.click(canvas.getByRole("button", { name: "Allow" }));
    await expect(canvas.getByRole("status")).toHaveTextContent(/no scopes selected/i);
  },
};

export const PartialScopes: Story = {
  name: "Partial scopes",
  args: {
    clientOrigin: "https://chatgpt.com",
    username: "bob",
    groups: mcpConsentGroupsFor(["notes.read", "tasks.read", "tasks.write", "meet.read"]),
  },
};

export const LegacyAlias: Story = {
  name: "Legacy alias",
  args: {
    clientOrigin: "https://claude.ai",
    username: "bob",
    groups: mcpConsentGroupsFor(["calendar.read", "calendar.write", "calendar", "settings"]),
  },
};

export const DefaultDark: Story = {
  name: "Default (dark)",
  args: Default.args,
  globals: { theme: "dark" },
};

export const DefaultNarrow: Story = {
  name: "Default (narrow)",
  args: Default.args,
  globals: { viewport: { value: "mobile1", isRotated: false } },
};
