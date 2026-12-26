import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { McpConsentAccessList } from "@/settings-core/src/mcp-consent-access-list";
import {
  mcpConsentCatalogScopeIds,
  mcpConsentGroupsFor,
  mcpDefaultAccessLevel,
} from "@/settings-core/src/mcp-scope-labels";

const groups = mcpConsentGroupsFor(mcpConsentCatalogScopeIds());
const levels = Object.fromEntries(groups.map((g) => [g.label, mcpDefaultAccessLevel(g)]));

describe("McpConsentAccessList", () => {
  afterEach(cleanup);

  it("lists each app with its icon and a dropdown showing the level", () => {
    const { container } = render(<McpConsentAccessList groups={groups} levels={levels} />);
    const rows = container.querySelectorAll(".field-label-row--inline");
    expect(rows).toHaveLength(groups.length);
    const drive = screen.getByRole("combobox", { name: "Drive access" });
    expect(drive.textContent).toContain("Read & write");
    expect(screen.getByRole("combobox", { name: "Settings access" }).textContent).toContain("Read");
    expect(container.querySelector(".mcp-consent-access__app-icon svg")).toBeTruthy();
  });

  it("has a Set all dropdown above the apps", () => {
    render(<McpConsentAccessList groups={groups} levels={levels} />);
    expect(screen.getByText("Access")).toBeTruthy();
    expect(within(document.body).getByRole("combobox", { name: "Set all" })).toBeTruthy();
  });

  it("submits the chosen scopes as hidden scope[] fields", () => {
    const { container } = render(
      <McpConsentAccessList groups={groups} levels={{ ...levels, Calendar: "read" }} />,
    );
    const values = [...container.querySelectorAll<HTMLInputElement>('input[name="scope[]"]')].map(
      (input) => input.value,
    );
    expect(values).toContain("calendar.read");
    expect(values).not.toContain("calendar.write");
    expect(values).not.toContain("drive.share");
  });
});
