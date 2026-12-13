/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import { mockDriveShareAtPath } from "@/lib/api/mock/drive-share-fixtures";
import { SHARE_PASSWORD_MASK, ShareLinkSection } from "@/share-ui/share-link-section";
import { shareLabels } from "@/share-ui/share-labels";
import { chooseRowMenuItem, rowMenuItem } from "@/share-ui/share-row-menu.testing";
import type { ShareMutations } from "@/share-ui/use-share-mutations";
import { TooltipProvider } from "@/ui/tooltip";

vi.mock("@/share-ui/generate-friendly-share-password", () => ({
  generateFriendlySharePassword: vi.fn(() => "river-maple-42"),
}));

function atPathWithPassword(hasPassword: boolean): DriveShareAtPath {
  return {
    ...mockDriveShareAtPath,
    publicShares: mockDriveShareAtPath.publicShares.map((entry) => ({
      ...entry,
      hasPassword,
    })),
    directShares: mockDriveShareAtPath.directShares.map((entry) =>
      entry.share.kind === "public" ? { ...entry, share: { ...entry.share, hasPassword } } : entry,
    ),
  };
}

function mutationsStub(overrides: Partial<ShareMutations> = {}): ShareMutations {
  return {
    busyKey: null,
    setPublicEnabled: vi.fn(async () => undefined),
    updatePublicAccess: vi.fn(async () => undefined),
    updatePublicPassword: vi.fn(async () => "river-maple-42"),
    regeneratePublicLink: vi.fn(async () => "river-maple-42"),
    regeneratePublicPassword: vi.fn(async () => "river-maple-42"),
    updateGrantAccess: vi.fn(async () => undefined),
    removeGuestInvite: vi.fn(async () => undefined),
    inviteGuest: vi.fn(async () => undefined),
    addTeamGrant: vi.fn(async () => undefined),
    searchPrincipals: vi.fn(async () => []),
    copyPublicLink: vi.fn(async () => undefined),
    copySharePassword: vi.fn(async () => undefined),
    ...overrides,
  } as ShareMutations;
}

function renderLinkSection(
  atPath: DriveShareAtPath,
  mutations: ShareMutations = mutationsStub(),
  isFolder = false,
) {
  return render(
    <TooltipProvider>
      <ShareLinkSection atPath={atPath} mutations={mutations} isFolder={isFolder} />
    </TooltipProvider>,
  );
}

function atPathWithLevel(defaultAccess: "view" | "edit" | "full"): DriveShareAtPath {
  return {
    ...mockDriveShareAtPath,
    publicShares: mockDriveShareAtPath.publicShares.map((entry) => ({ ...entry, defaultAccess })),
  };
}

function passwordInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: shareLabels.passwordLabel }) as HTMLInputElement;
}

describe("ShareLinkSection password show-once", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows an inert mask when password is set but not freshly revealed", async () => {
    renderLinkSection(atPathWithPassword(true));

    expect(passwordInput().value).toBe(SHARE_PASSWORD_MASK);
    expect(passwordInput().getAttribute("aria-description")).toBe(shareLabels.passwordHiddenLabel);
    expect(
      (await rowMenuItem(shareLabels.passwordLabel, shareLabels.copyPassword)).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });

  it("reveals plaintext after enabling protection and shows copy", async () => {
    const updatePublicPassword = vi.fn(async () => "river-maple-42");
    renderLinkSection(atPathWithPassword(false), mutationsStub({ updatePublicPassword }));

    const passwordToggle = screen.getByRole("switch", { name: shareLabels.requirePassword });
    await act(async () => {
      fireEvent.click(passwordToggle);
    });

    expect(updatePublicPassword).toHaveBeenCalled();
    expect(passwordInput().value).toBe("river-maple-42");
    expect(
      (await rowMenuItem(shareLabels.passwordLabel, shareLabels.copyPassword)).getAttribute(
        "aria-disabled",
      ),
    ).toBeNull();
  });

  it("does not restore plaintext after remount — shows mask again", async () => {
    const updatePublicPassword = vi.fn(async () => "river-maple-42");
    const { unmount } = renderLinkSection(
      atPathWithPassword(false),
      mutationsStub({ updatePublicPassword }),
    );

    const passwordToggle = screen.getByRole("switch", { name: shareLabels.requirePassword });
    await act(async () => {
      fireEvent.click(passwordToggle);
    });
    expect(passwordInput().value).toBe("river-maple-42");

    unmount();
    renderLinkSection(atPathWithPassword(true), mutationsStub({ updatePublicPassword }));

    expect(passwordInput().value).toBe(SHARE_PASSWORD_MASK);
    expect(passwordInput().value).not.toBe("river-maple-42");
    expect(
      (await rowMenuItem(shareLabels.passwordLabel, shareLabels.copyPassword)).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });

  it("reveals a new password after regenerate confirm", async () => {
    const regeneratePublicPassword = vi.fn(async () => "cloud-sage-918");
    renderLinkSection(atPathWithPassword(true), mutationsStub({ regeneratePublicPassword }));

    expect(passwordInput().value).toBe(SHARE_PASSWORD_MASK);

    await chooseRowMenuItem(shareLabels.passwordLabel, shareLabels.regeneratePassword);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: shareLabels.confirmContinue }));
    });

    expect(regeneratePublicPassword).toHaveBeenCalledTimes(1);
    expect(passwordInput().value).toBe("cloud-sage-918");
    expect(
      (await rowMenuItem(shareLabels.passwordLabel, shareLabels.copyPassword)).getAttribute(
        "aria-disabled",
      ),
    ).toBeNull();
  });
});

describe("ShareLinkSection link level (#1715)", () => {
  afterEach(() => {
    cleanup();
  });

  it("offers Can view / Can add files on a folder link", () => {
    renderLinkSection(atPathWithLevel("view"), mutationsStub(), true);

    const level = screen.getByRole("combobox", { name: shareLabels.publicLevelLabel });
    expect(level.textContent).toContain(shareLabels.publicLevelView);
    expect(screen.getByText(shareLabels.publicEnabledHint)).toBeTruthy();
  });

  it("shows an edit link as Can add files and says so in the hint", () => {
    renderLinkSection(atPathWithLevel("edit"), mutationsStub(), true);

    const level = screen.getByRole("combobox", { name: shareLabels.publicLevelLabel });
    expect(level.textContent).toContain(shareLabels.publicLevelAddFiles);
    expect(screen.getByText(shareLabels.publicEnabledAddFilesHint)).toBeTruthy();
  });

  it("treats a legacy full link as Can add files", () => {
    renderLinkSection(atPathWithLevel("full"), mutationsStub(), true);

    const level = screen.getByRole("combobox", { name: shareLabels.publicLevelLabel });
    expect(level.textContent).toContain(shareLabels.publicLevelAddFiles);
  });

  it("offers no level on a file link", () => {
    renderLinkSection(atPathWithLevel("view"), mutationsStub(), false);

    expect(screen.queryByRole("combobox", { name: shareLabels.publicLevelLabel })).toBeNull();
  });
});
