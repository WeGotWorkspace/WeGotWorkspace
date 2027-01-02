// @vitest-environment jsdom
import { chooseRowMenuItem } from "@/share-ui/share-row-menu.testing";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMockTeamMembersOperations } from "@/lib/api/mock/team-members";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { SettingsMembershipsPane } from "@/settings-core/src/settings-memberships-pane";
import type { SettingsGroup } from "@/lib/models/settings-types";
import { TooltipProvider } from "@/ui/tooltip";

const GROUPS: SettingsGroup[] = [
  {
    id: "principals/groups/editorial",
    displayName: "Editorial Team",
    memberCount: 6,
    isTeamAdmin: true,
  },
  {
    id: "principals/groups/studio",
    displayName: "Studio Crew",
    memberCount: 4,
    isTeamAdmin: false,
  },
];

function renderPane() {
  const operations = createMockTeamMembersOperations();
  render(
    <TooltipProvider>
      <SettingsMembershipsPane
        groups={GROUPS}
        currentUsername="demo.user"
        operations={operations}
      />
    </TooltipProvider>,
  );
  return operations;
}

async function openDialog() {
  const trigger = screen.getByRole("button", { name: "More options: Editorial Team" });
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  const dialog = await screen.findByRole("dialog", { name: "Edit Editorial Team" });
  await within(dialog).findByText("Grace Hopper");
  return dialog;
}

describe("Settings Teams pane for a team admin (#2278)", () => {
  it("offers the Team menu only on the Teams the user runs", () => {
    renderPane();

    expect(screen.getByRole("button", { name: "More options: Editorial Team" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More options: Studio Crew" })).toBeNull();
  });

  it("adds someone found by the search and updates the member count", async () => {
    const operations = renderPane();
    const dialog = await openDialog();

    fireEvent.change(within(dialog).getByPlaceholderText("Add by name or email"), {
      target: { value: "soph" },
    });
    fireEvent.mouseDown(await screen.findByRole("option", { name: /Sophie Wilson/ }));

    await within(dialog).findByText("Sophie Wilson");
    expect((await operations.listMembers("editorial")).map((m) => m.username)).toContain("sophie");
    await waitFor(() => expect(screen.getByText("7 members")).toBeTruthy());
  });

  it("does not offer someone who is already a member", async () => {
    renderPane();
    const dialog = await openDialog();

    fireEvent.change(within(dialog).getByPlaceholderText("Add by name or email"), {
      target: { value: "grace" },
    });

    expect(await screen.findByText("No one found")).toBeTruthy();
  });

  it("removes a member after a confirmation", async () => {
    const operations = renderPane();
    const dialog = await openDialog();

    await chooseRowMenuItem("Katherine Johnson", "Remove Katherine Johnson");
    const confirm = await screen.findByRole("alertdialog", {
      name: "Remove Katherine Johnson from Editorial Team?",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(within(dialog).queryByText("Katherine Johnson")).toBeNull());
    expect((await operations.listMembers("editorial")).map((m) => m.username)).not.toContain(
      "katherine",
    );
  });

  it("drops the Team from the list when the user leaves it", async () => {
    renderPane();
    await openDialog();

    await chooseRowMenuItem("Demo User", "Remove Demo User");
    const confirm = await screen.findByRole("alertdialog", { name: "Leave Editorial Team?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Leave" }));

    await waitFor(() => expect(screen.queryByText("Editorial Team")).toBeNull());
    expect(screen.getByText("Studio Crew")).toBeTruthy();
  });

  it("closes the dialog and shows Member when the user dismisses themself as team admin", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const operations = renderPane();
    await operations.appointTeamAdmin("editorial", "grace");
    const dialog = await openDialog();

    fireEvent.click(within(dialog).getByRole("combobox", { name: "Role of Demo User" }));
    fireEvent.click(await screen.findByRole("option", { name: "Member" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit Editorial Team" })).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "More options: Editorial Team" })).toBeNull();
    expect(screen.queryByText("Could not")).toBeNull();
  });

  it("shows the server's message when a change is refused", async () => {
    const operations = createMockTeamMembersOperations();
    operations.removeMember = async () => {
      throw new WgwRequestError("Team not found.", 404, "notFound", "Team not found.");
    };
    render(
      <TooltipProvider>
        <SettingsMembershipsPane
          groups={GROUPS}
          currentUsername="demo.user"
          operations={operations}
        />
      </TooltipProvider>,
    );
    const dialog = await openDialog();

    await chooseRowMenuItem("Grace Hopper", "Remove Grace Hopper");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );

    expect((await within(dialog).findByRole("alert")).textContent).toContain("Team not found");
    expect(within(dialog).getByText("Grace Hopper")).toBeTruthy();
  });
});
