/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuestAuthError, type GuestAuthOperations } from "@/lib/api/wgw/guest-auth";
import { GuestInvitationScreen } from "@/login-core/src/guest-invitation-screen";
import { guestLabels } from "@/login-core/src/guest-labels";
import { GuestSignInScreen } from "@/login-core/src/guest-sign-in-screen";

const TOKEN = `#token=${"a".repeat(64)}`;

function ops(overrides: Partial<GuestAuthOperations> = {}): GuestAuthOperations {
  return {
    acceptInvitation: vi.fn(async () => ({ sharePath: "/Users/alice/Plan.md" })),
    requestSignInLink: vi.fn(async () => undefined),
    signInWithLink: vi.fn(async () => undefined),
    ...overrides,
  };
}

const noSession = { hasSession: () => false, username: () => null, signOut: async () => {} };

function withSession() {
  let open = true;
  const signOut = vi.fn(async () => {
    open = false;
  });
  return { hasSession: () => open, username: () => "alice", signOut };
}

afterEach(() => cleanup());

describe("GuestInvitationScreen", () => {
  it("spends nothing on load; Open accepts and opens the shared Doc", async () => {
    const operations = ops();
    const onSignedIn = vi.fn();
    render(
      <GuestInvitationScreen
        hash={TOKEN}
        operations={operations}
        onSignedIn={onSignedIn}
        session={noSession}
      />,
    );
    expect(operations.acceptInvitation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: guestLabels.openAction }));
    await waitFor(() =>
      expect(onSignedIn).toHaveBeenCalledWith("/docs?file=Users%2Falice%2FPlan.md"),
    );
    expect(operations.acceptInvitation).toHaveBeenCalledTimes(1);
  });

  it("asks a first-time guest for a name, then accepts with it", async () => {
    const acceptInvitation = vi.fn(async (_token: string, name?: string) => {
      if (!name) throw new GuestAuthError("name_required", "name");
      return { sharePath: "/Users/alice/Budget.ycsv" };
    });
    const onSignedIn = vi.fn();
    render(
      <GuestInvitationScreen
        hash={TOKEN}
        operations={ops({ acceptInvitation })}
        onSignedIn={onSignedIn}
        session={noSession}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: guestLabels.openAction }));
    fireEvent.change(await screen.findByLabelText(guestLabels.nameLabel), {
      target: { value: "Noor de Vries" },
    });
    fireEvent.click(screen.getByRole("button", { name: guestLabels.acceptAction }));
    await waitFor(() =>
      expect(onSignedIn).toHaveBeenCalledWith("/sheets?file=Users%2Falice%2FBudget.ycsv"),
    );
    expect(acceptInvitation).toHaveBeenLastCalledWith(TOKEN.slice(7), "Noor de Vries");
  });

  it.each([
    ["expired", guestLabels.expiredTitle],
    ["dormant", guestLabels.dormantTitle],
    ["existing_account", guestLabels.existingAccountTitle],
    ["invalid", guestLabels.invalidTitle],
  ] as const)("says why a %s invitation does not open", async (reason, title) => {
    const acceptInvitation = vi.fn(async () => {
      throw new GuestAuthError(reason, reason);
    });
    render(
      <GuestInvitationScreen
        hash={TOKEN}
        operations={ops({ acceptInvitation })}
        onSignedIn={vi.fn()}
        session={noSession}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: guestLabels.openAction }));
    expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
  });

  it("leaves the invitation unspent until the signed-in member signed out", async () => {
    const operations = ops();
    const session = withSession();
    render(
      <GuestInvitationScreen
        hash={TOKEN}
        operations={operations}
        onSignedIn={vi.fn()}
        session={session}
      />,
    );
    expect(screen.getByText(guestLabels.signedInAs("alice"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: guestLabels.signOutAction }));
    fireEvent.click(await screen.findByRole("button", { name: guestLabels.openAction }));
    await waitFor(() => expect(operations.acceptInvitation).toHaveBeenCalledTimes(1));
    expect(session.signOut).toHaveBeenCalledTimes(1);
  });

  it("names a signed-in guest by the name they go by, never their internal id", async () => {
    const session = {
      ...withSession(),
      username: () => "gst-q7yojetio5qgkxhw",
      displayName: async () => "Noor de Vries",
    };
    render(
      <GuestInvitationScreen
        hash={TOKEN}
        operations={ops()}
        onSignedIn={vi.fn()}
        session={session}
      />,
    );
    expect(screen.getByText(guestLabels.signedInHere)).toBeTruthy();
    expect(await screen.findByText(guestLabels.signedInAs("Noor de Vries"))).toBeTruthy();
    expect(screen.queryByText(/gst-/)).toBeNull();
  });

  it("explains a link without a token", () => {
    render(
      <GuestInvitationScreen hash="" operations={ops()} onSignedIn={vi.fn()} session={noSession} />,
    );
    expect(screen.getByRole("heading", { name: guestLabels.incompleteTitle })).toBeTruthy();
  });
});

describe("GuestSignInScreen", () => {
  it("spends a sign-in link only on Sign in", async () => {
    const operations = ops();
    const onSignedIn = vi.fn();
    render(
      <GuestSignInScreen
        hash={TOKEN}
        operations={operations}
        onSignedIn={onSignedIn}
        session={noSession}
      />,
    );
    expect(operations.signInWithLink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: guestLabels.signInAction }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith("/drive"));
  });

  it("leaves the sign-in link unspent until the signed-in member signed out", async () => {
    const operations = ops();
    const session = withSession();
    render(
      <GuestSignInScreen
        hash={TOKEN}
        operations={operations}
        onSignedIn={vi.fn()}
        session={session}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: guestLabels.signOutAction }));
    fireEvent.click(await screen.findByRole("button", { name: guestLabels.signInAction }));
    await waitFor(() => expect(operations.signInWithLink).toHaveBeenCalledTimes(1));
    expect(session.signOut).toHaveBeenCalledTimes(1);
  });

  it("answers the same for any address", async () => {
    render(
      <GuestSignInScreen hash="" operations={ops()} onSignedIn={vi.fn()} session={noSession} />,
    );
    fireEvent.change(screen.getByLabelText(guestLabels.emailLabel), {
      target: { value: "noor@bureau-west.nl" },
    });
    fireEvent.click(screen.getByRole("button", { name: guestLabels.sendLink }));
    expect(await screen.findByText(guestLabels.linkSent("noor@bureau-west.nl"))).toBeTruthy();
  });
});
