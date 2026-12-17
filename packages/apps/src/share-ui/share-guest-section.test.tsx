/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveShareAtPath, DriveShareInvite } from "@wgw/openapi-types/drive-types";
import { ShareGuestSection } from "@/share-ui/share-guest-section";
import { shareLabels } from "@/share-ui/share-labels";
import { isValidGuestEmail } from "@/share-ui/share-path-utils";
import {
  chooseRowMenuItem,
  openRowMenu,
  rowMenuItem,
  rowMenuTrigger,
} from "@/share-ui/share-row-menu.testing";
import { ShareTeamSection } from "@/share-ui/share-team-section";
import {
  shareStoryAtPathNoGuests,
  shareStoryAtPathWithGuests,
} from "@/share-ui/stories/share-dialog.fixtures";
import type { ShareMutations } from "@/share-ui/use-share-mutations";
import { TooltipProvider } from "@/ui/tooltip";

function invite(overrides: Partial<DriveShareInvite> = {}): DriveShareInvite {
  return {
    id: "inv-1",
    email: "noor@bureau-west.nl",
    access: "edit",
    expiresAt: null,
    mailed: true,
    inviteLink: null,
    existingAccount: false,
    ...overrides,
  };
}

function mutationsStub(overrides: Partial<ShareMutations> = {}): ShareMutations {
  return {
    busyKey: null,
    updateGrantAccess: vi.fn(async () => true),
    removeGuestInvite: vi.fn(async () => true),
    inviteGuest: vi.fn(async () => invite()),
    resendGuestInvite: vi.fn(async () => invite()),
    addTeamGrant: vi.fn(async () => undefined),
    searchPrincipals: vi.fn(async () => []),
    ...overrides,
  } as unknown as ShareMutations;
}

function renderGuests(atPath: DriveShareAtPath, mutations = mutationsStub(), disabled = false) {
  return render(
    <TooltipProvider>
      <ShareGuestSection atPath={atPath} mutations={mutations} disabled={disabled} />
    </TooltipProvider>,
  );
}

afterEach(() => cleanup());

describe("ShareGuestSection", () => {
  it("lists a pending invitation and a guest who joined, each marked", async () => {
    renderGuests(shareStoryAtPathWithGuests);
    const pending = screen.getByText("guest@example.com").closest(".card__row") as HTMLElement;
    expect(within(pending).getByText(shareLabels.invitedTag)).toBeTruthy();
    expect(await rowMenuItem("guest@example.com", shareLabels.resendInvite)).toBeTruthy();

    const joined = screen.getByText("Sam Rivera").closest(".card__row") as HTMLElement;
    expect(within(joined).getByText(shareLabels.acceptedTag)).toBeTruthy();
    expect(within(joined).getByText("sam@studio-noord.nl")).toBeTruthy();
    await openRowMenu("Sam Rivera");
    expect(screen.queryByRole("menuitem", { name: shareLabels.resendInvite })).toBeNull();
  });

  it("invites with the chosen access and never offers Full access", async () => {
    const mutations = mutationsStub();
    renderGuests(shareStoryAtPathNoGuests, mutations);
    const field = screen.getByPlaceholderText(shareLabels.invitePlaceholder);
    const inviteButton = screen.getByRole("button", { name: shareLabels.inviteAction });

    fireEvent.change(field, { target: { value: "not-an-email" } });
    expect((inviteButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(field, { target: { value: "noor@bureau-west.nl" } });
    fireEvent.click(inviteButton);
    await waitFor(() =>
      expect(mutations.inviteGuest).toHaveBeenCalledWith("noor@bureau-west.nl", "edit"),
    );
    expect(screen.queryByText("Full access")).toBeNull();
  });

  it("shows the invitation link when this workspace could not mail it", async () => {
    const link = "https://example.test/invite/abc";
    renderGuests(
      shareStoryAtPathNoGuests,
      mutationsStub({
        inviteGuest: vi.fn(async () => invite({ mailed: false, inviteLink: link })),
      }),
    );
    fireEvent.change(screen.getByPlaceholderText(shareLabels.invitePlaceholder), {
      target: { value: "noor@bureau-west.nl" },
    });
    fireEvent.click(screen.getByRole("button", { name: shareLabels.inviteAction }));
    const field = await screen.findByRole("textbox", { name: shareLabels.inviteLinkTitle });
    expect((field as HTMLInputElement).value).toBe(link);
  });

  it("tells the inviter an existing account has the item, with no link", async () => {
    renderGuests(
      shareStoryAtPathNoGuests,
      mutationsStub({
        inviteGuest: vi.fn(async () => invite({ mailed: false, existingAccount: true })),
      }),
    );
    fireEvent.change(screen.getByPlaceholderText(shareLabels.invitePlaceholder), {
      target: { value: "noor@bureau-west.nl" },
    });
    fireEvent.click(screen.getByRole("button", { name: shareLabels.inviteAction }));
    expect(
      await screen.findByText(shareLabels.inviteExistingAccount("noor@bureau-west.nl")),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: shareLabels.inviteLinkTitle })).toBeNull();
  });

  it.each([
    [true, false],
    [false, true],
  ])("clears the existing-account notice after a remove that stored: %s", async (stored, shown) => {
    const updateGrantAccess = vi.fn(async () => stored);
    renderGuests(
      shareStoryAtPathWithGuests,
      mutationsStub({
        inviteGuest: vi.fn(async () =>
          invite({ email: "Sam@studio-noord.nl", existingAccount: true }),
        ),
        updateGrantAccess,
      }),
    );
    fireEvent.change(screen.getByPlaceholderText(shareLabels.invitePlaceholder), {
      target: { value: "sam@studio-noord.nl" },
    });
    fireEvent.click(screen.getByRole("button", { name: shareLabels.inviteAction }));
    const notice = shareLabels.inviteExistingAccount("Sam@studio-noord.nl");
    expect(await screen.findByText(notice)).toBeTruthy();

    await chooseRowMenuItem("Sam Rivera", shareLabels.removeGuest);
    await waitFor(() => expect(updateGrantAccess).toHaveBeenCalled());
    await waitFor(() => expect(Boolean(screen.queryByText(notice))).toBe(shown));
  });

  it("is read-only without the right to share", () => {
    renderGuests(shareStoryAtPathWithGuests, mutationsStub(), true);
    expect(screen.queryByPlaceholderText(shareLabels.invitePlaceholder)).toBeNull();
    expect(rowMenuTrigger("guest@example.com").disabled).toBe(true);
    expect(rowMenuTrigger("Sam Rivera").disabled).toBe(true);
  });
});

describe("ShareTeamSection with people from outside", () => {
  it("leaves guests out of the Team list", () => {
    render(
      <TooltipProvider>
        <ShareTeamSection atPath={shareStoryAtPathWithGuests} mutations={mutationsStub()} />
      </TooltipProvider>,
    );
    expect(screen.queryByText("Sam Rivera")).toBeNull();
    expect(screen.getByText("Demo User")).toBeTruthy();
  });
});

describe("isValidGuestEmail", () => {
  it.each([
    ["noor@bureau-west.nl", true],
    ["  noor@bureau-west.nl ", true],
    ["noor@bureau", false],
    ["noor@bureau.", false],
    ["@bureau-west.nl", false],
    ["noor @bureau-west.nl", false],
  ])("%s → %s", (value, valid) => {
    expect(isValidGuestEmail(value)).toBe(valid);
  });
});
