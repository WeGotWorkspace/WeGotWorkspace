import { describe, expect, it } from "vitest";
import {
  filterMcpConsentGroupsToGranted,
  formatGrantDate,
  groupMcpScopeIds,
  MCP_CONSENT_GROUP_APP_ID,
  MCP_SCOPE_CATALOG,
  mcpConsentCatalogScopeIds,
  mcpConsentGroupsFor,
  mcpAccessLevelsFor,
  mcpDefaultAccessLevel,
  mcpScopeIdsForAccess,
  mcpClampAccessLevel,
  mcpScopeActionLabel,
} from "@/settings-core/src/mcp-scope-labels";

describe("groupMcpScopeIds", () => {
  it("groups read and write under the app name", () => {
    const groups = groupMcpScopeIds(["calendar.read", "calendar.write", "drive.read"]);
    expect(groups.map((group) => group.label)).toEqual(["Calendar", "Drive"]);
    expect(groups[0]?.scopes.map((scope) => scope.actionLabel)).toEqual(["Read", "Write"]);
    expect(groups[1]?.scopes.map((scope) => scope.actionLabel)).toEqual(["Read"]);
  });

  it("attaches legacy aliases to the same app", () => {
    const groups = groupMcpScopeIds(["calendar"]);
    expect(groups).toEqual([
      { label: "Calendar", scopes: [{ id: "calendar", actionLabel: "Read and write" }] },
    ]);
  });

  it("groups mail.read and mail.send under Mail and labels send Send", () => {
    const groups = groupMcpScopeIds(["mail.read", "mail.send", "drive.read"]);
    expect(groups.map((group) => group.label)).toEqual(["Drive", "Mail"]);
    expect(groups[1]?.scopes).toEqual([
      { id: "mail.read", actionLabel: "Read" },
      { id: "mail.send", actionLabel: "Send" },
    ]);
    expect(mcpConsentCatalogScopeIds()).toContain("mail.read");
    expect(mcpConsentCatalogScopeIds()).toContain("mail.send");
  });

  it("groups sheets.read and sheets.write under Sheets", () => {
    const groups = groupMcpScopeIds(["sheets.write", "sheets.read"]);
    expect(groups).toEqual([
      {
        label: "Sheets",
        scopes: [
          { id: "sheets.read", actionLabel: "Read" },
          { id: "sheets.write", actionLabel: "Write" },
        ],
      },
    ]);
    expect(MCP_CONSENT_GROUP_APP_ID.Sheets).toBe("sheets");
    expect(MCP_CONSENT_GROUP_APP_ID.Mail).toBe("mail");
  });

  it("groups drive.share with Drive and labels it Share", () => {
    const groups = groupMcpScopeIds(["drive.read", "drive.write", "drive.share"]);
    expect(groups).toEqual([
      {
        label: "Drive",
        scopes: [
          { id: "drive.read", actionLabel: "Read" },
          { id: "drive.write", actionLabel: "Write" },
          { id: "drive.share", actionLabel: "Share" },
        ],
      },
    ]);
    expect(MCP_SCOPE_CATALOG["drive.share"]).toBe(
      "Share Drive files, Docs, and Sheets with workspace members",
    );
    expect(mcpConsentCatalogScopeIds()).toContain("drive.share");
  });

  it("hides offline_access from grant and consent groups", () => {
    const groups = groupMcpScopeIds(["drive.read", "offline_access", "settings"]);
    expect(groups.map((group) => group.label)).toEqual(["Drive", "Settings"]);
    expect(groups.flatMap((group) => group.scopes.map((scope) => scope.id))).not.toContain(
      "offline_access",
    );
  });
});

describe("filterMcpConsentGroupsToGranted", () => {
  it("keeps only granted rows and drops apps with nothing granted", () => {
    const filtered = filterMcpConsentGroupsToGranted(
      mcpConsentGroupsFor(["calendar.read", "calendar.write", "drive.read", "drive.write"]),
      ["drive.read"],
    );
    expect(filtered.map((group) => group.label)).toEqual(["Drive"]);
    expect(filtered[0]?.scopes.map((scope) => scope.id)).toEqual(["drive.read"]);
  });

  it("returns no groups when nothing was granted", () => {
    expect(
      filterMcpConsentGroupsToGranted(mcpConsentGroupsFor(["drive.read", "settings"]), []),
    ).toEqual([]);
  });
});

describe("mcpScopeActionLabel", () => {
  it("uses Share for drive.share", () => {
    expect(mcpScopeActionLabel("drive.share")).toBe("Share");
  });

  it("keeps a fallback label for offline_access", () => {
    expect(mcpScopeActionLabel("offline_access")).toBe("Stay connected");
  });
});

describe("MCP_CONSENT_GROUP_APP_ID", () => {
  it("maps consent groups to workspace app icons", () => {
    expect(MCP_CONSENT_GROUP_APP_ID.Calendar).toBe("calendar");
    expect(MCP_CONSENT_GROUP_APP_ID.Settings).toBe("settings");
    expect(MCP_CONSENT_GROUP_APP_ID.Connection).toBeUndefined();
  });
});

describe("formatGrantDate", () => {
  it("formats a date with medium date style and no time", () => {
    expect(formatGrantDate("2026-09-07T09:00:00Z")).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
        new Date("2026-09-07T09:00:00Z"),
      ),
    );
  });

  it("uses Never used when the instant is missing", () => {
    expect(formatGrantDate(null)).toBe("Never used");
  });
});

describe("consent app order", () => {
  it("follows the app rail: product apps A–Z, then Settings", () => {
    const labels = mcpConsentGroupsFor(mcpConsentCatalogScopeIds()).map((g) => g.label);
    expect(labels).toEqual([
      "Calendar",
      "Contacts",
      "Docs",
      "Drive",
      "Mail",
      "Meet",
      "Notes",
      "Sheets",
      "Tasks",
      "Settings",
    ]);
  });
});

describe("consent access levels", () => {
  const groups = mcpConsentGroupsFor(mcpConsentCatalogScopeIds());
  const drive = groups.find((g) => g.label === "Drive")!;
  const calendar = groups.find((g) => g.label === "Calendar")!;
  const profile = groups.find((g) => g.label === "Settings")!;

  it("offers None, Read, Read & write, and Share only where a share scope exists", () => {
    expect(mcpAccessLevelsFor(calendar)).toEqual(["none", "read", "write"]);
    expect(mcpAccessLevelsFor(drive)).toEqual(["none", "read", "write", "share"]);
    expect(mcpAccessLevelsFor(profile)).toEqual(["none", "read"]);
  });

  it("defaults to Read & write, never to sharing", () => {
    expect(mcpDefaultAccessLevel(calendar)).toBe("write");
    expect(mcpDefaultAccessLevel(drive)).toBe("write");
    expect(mcpDefaultAccessLevel(profile)).toBe("read");
  });

  it("defaults Mail to Read: sending is opt-in", () => {
    const mail = groups.find((g) => g.label === "Mail")!;
    expect(mcpAccessLevelsFor(mail)).toEqual(["none", "read", "write"]);
    expect(mcpDefaultAccessLevel(mail)).toBe("read");
    expect(mcpScopeIdsForAccess(mail, "write")).toEqual(["mail.read", "mail.send"]);
  });

  it("defaults to None for a group that only offers sharing", () => {
    const shareOnly = { label: "Drive", scopes: [{ id: "drive.share", description: "Share" }] };
    expect(mcpAccessLevelsFor(shareOnly as never)).toEqual(["none", "share"]);
    expect(mcpDefaultAccessLevel(shareOnly as never)).toBe("none");
  });

  it("turns a level into the scope ids the server gets", () => {
    expect(mcpScopeIdsForAccess(calendar, "none")).toEqual([]);
    expect(mcpScopeIdsForAccess(calendar, "read")).toEqual(["calendar.read"]);
    expect(mcpScopeIdsForAccess(calendar, "write")).toEqual(["calendar.read", "calendar.write"]);
    expect(mcpScopeIdsForAccess(drive, "share")).toEqual([
      "drive.read",
      "drive.write",
      "drive.share",
    ]);
    expect(mcpScopeIdsForAccess(profile, "read")).toEqual(["settings"]);
  });

  it("clamps a Set all choice to what an app offers", () => {
    expect(mcpClampAccessLevel(profile, "write")).toBe("read");
    expect(mcpClampAccessLevel(drive, "write")).toBe("write");
    expect(mcpClampAccessLevel(drive, "none")).toBe("none");
  });

  it("treats a legacy alias as Read & write", () => {
    const legacy = mcpConsentGroupsFor(["calendar"]).find((g) => g.label === "Calendar")!;
    expect(mcpAccessLevelsFor(legacy)).toEqual(["none", "write"]);
    expect(mcpScopeIdsForAccess(legacy, "write")).toEqual(["calendar"]);
  });
});
