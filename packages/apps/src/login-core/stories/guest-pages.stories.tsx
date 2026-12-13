import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { GuestAuthError, type GuestAuthOperations } from "@/lib/api/wgw/guest-auth";
import { GuestInvitationScreen } from "@/login-core/src/guest-invitation-screen";
import { guestLabels } from "@/login-core/src/guest-labels";
import { GuestSignInScreen } from "@/login-core/src/guest-sign-in-screen";

const TOKEN = "#token=" + "a".repeat(64);
const pause = (ms = 600) => new Promise((resolve) => setTimeout(resolve, ms));
const stay = () => undefined;

function operations(overrides: Partial<GuestAuthOperations> = {}): GuestAuthOperations {
  return {
    acceptInvitation: async () => {
      await pause();
      return { sharePath: "/Users/alice/Proposal.md" };
    },
    requestSignInLink: async () => pause(),
    signInWithLink: async () => pause(),
    ...overrides,
  };
}

function failing(reason: ConstructorParameters<typeof GuestAuthError>[0]) {
  return async () => {
    await pause(300);
    throw new GuestAuthError(reason, reason);
  };
}

/** First visit: no guest exists yet, so the page asks for the name others will see. */
function firstVisitOperations(): GuestAuthOperations {
  return operations({
    acceptInvitation: async (_token, displayName) => {
      await pause(300);
      if (!displayName) throw new GuestAuthError("name_required", "name");
      return { sharePath: "/Users/alice/Proposal.md" };
    },
  });
}

const meta = {
  title: "Features/Guests/Guest pages",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const InvitationFirstVisit: Story = {
  tags: ["vitest-ci"],
  render: () => (
    <GuestInvitationScreen hash={TOKEN} operations={firstVisitOperations()} onSignedIn={stay} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const name = await canvas.findByLabelText(guestLabels.nameLabel);
    await userEvent.type(name, "Noor de Vries");
    await expect(canvas.getByRole("button", { name: guestLabels.acceptAction })).toBeEnabled();
  },
};

export const InvitationOpening: Story = {
  render: () => (
    <GuestInvitationScreen
      hash={TOKEN}
      operations={operations({ acceptInvitation: () => new Promise(() => undefined) })}
      onSignedIn={stay}
    />
  ),
};

export const InvitationExpired: Story = {
  render: () => (
    <GuestInvitationScreen
      hash={TOKEN}
      operations={operations({ acceptInvitation: failing("expired") })}
      onSignedIn={stay}
    />
  ),
};

export const InvitationDormant: Story = {
  render: () => (
    <GuestInvitationScreen
      hash={TOKEN}
      operations={operations({ acceptInvitation: failing("dormant") })}
      onSignedIn={stay}
    />
  ),
};

export const InvitationUsed: Story = {
  render: () => (
    <GuestInvitationScreen
      hash={TOKEN}
      operations={operations({ acceptInvitation: failing("invalid") })}
      onSignedIn={stay}
    />
  ),
};

export const InvitationIncomplete: Story = {
  render: () => <GuestInvitationScreen hash="" operations={operations()} onSignedIn={stay} />,
};

export const SignIn: Story = {
  tags: ["vitest-ci"],
  render: () => <GuestSignInScreen hash="" operations={operations()} onSignedIn={stay} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(guestLabels.emailLabel), "noor@bureau-west.nl");
    await userEvent.click(canvas.getByRole("button", { name: guestLabels.sendLink }));
    await canvas.findByText(guestLabels.linkSent("noor@bureau-west.nl"));
  },
};

export const SignInLinkExpired: Story = {
  render: () => (
    <GuestSignInScreen
      hash={TOKEN}
      operations={operations({ signInWithLink: failing("invalid") })}
      onSignedIn={stay}
    />
  ),
};
