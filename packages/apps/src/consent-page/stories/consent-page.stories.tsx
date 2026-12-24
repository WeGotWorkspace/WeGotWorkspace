import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { AssistantsDisabledPage } from "@/consent-page/src/assistants-disabled-page";
import {
  NativeAuthorizeConsent,
  NativeAuthorizeProblem,
} from "@/consent-page/src/native-authorize-consent";

/**
 * The standalone pages the server renders for OAuth. Live pages are Blade
 * (`resources/views/native/*`, `resources/views/mcp/*`); these are their catalog twins on the
 * shared consent layout. The assistant consent page is `Features/Settings/Connect assistant consent`.
 */
const meta = {
  title: "Layout/Consent Page",
  component: NativeAuthorizeConsent,
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof NativeAuthorizeConsent>;

export default meta;
type Story = StoryObj<typeof meta>;

const consentArgs = {
  app: "WeGotDrive",
  deviceLabel: "Bob’s MacBook",
  workspace: "Studio",
  username: "bob",
  otherAccountHref: "#other-account",
  onDecide: fn(),
};

const DARK = { theme: "dark" } as const;
const NARROW = { viewport: { value: "mobile1", isRotated: false } } as const;

export const NativeConsent: Story = {
  name: "Native consent",
  args: consentArgs,
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("heading", { level: 1, name: "Authorize WeGotDrive?" }),
    ).toBeTruthy();
    await expect(canvas.getByText("Bob’s MacBook")).toBeTruthy();
    await expect(canvas.getByText(/until you sign it out/)).toBeTruthy();
    await expect(canvas.queryByText("Did you start this yourself?")).toBeNull();
    await expect(canvas.getByRole("link", { name: "Use another account" })).toBeTruthy();
    await userEvent.click(canvas.getByRole("button", { name: "Authorize" }));
    await expect(args.onDecide).toHaveBeenCalledWith("allow");
  },
};

export const NativeConsentDark: Story = {
  name: "Native consent (dark)",
  args: consentArgs,
  globals: DARK,
};

export const NativeConsentNarrow: Story = {
  name: "Native consent (narrow)",
  args: consentArgs,
  globals: NARROW,
};

export const NativeConsentLongLabel: Story = {
  name: "Native consent (long device name, narrow)",
  args: {
    ...consentArgs,
    deviceLabel: "Bob’s MacBook Pro with a really rather long device name indeed",
  },
  globals: NARROW,
};

const problemArgs = {
  message: "The sign-in request is missing its state. Start again in the app.",
};

export const NativeProblem: Story = {
  name: "Native error",
  args: consentArgs,
  render: () => <NativeAuthorizeProblem {...problemArgs} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("alert")).toHaveTextContent(/missing its state/);
  },
};

export const NativeProblemDark: Story = {
  name: "Native error (dark)",
  args: consentArgs,
  render: () => <NativeAuthorizeProblem {...problemArgs} />,
  globals: DARK,
};

export const NativeProblemNarrow: Story = {
  name: "Native error (narrow)",
  args: consentArgs,
  render: () => <NativeAuthorizeProblem {...problemArgs} />,
  globals: NARROW,
};

export const AssistantsDisabled: Story = {
  name: "Assistant error (assistants turned off)",
  args: consentArgs,
  render: () => <AssistantsDisabledPage />,
};

export const AssistantsDisabledDark: Story = {
  name: "Assistant error (dark)",
  args: consentArgs,
  render: () => <AssistantsDisabledPage />,
  globals: DARK,
};

export const AssistantsDisabledNarrow: Story = {
  name: "Assistant error (narrow)",
  args: consentArgs,
  render: () => <AssistantsDisabledPage />,
  globals: NARROW,
};
