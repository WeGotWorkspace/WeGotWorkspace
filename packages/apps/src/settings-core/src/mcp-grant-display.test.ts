import { describe, expect, it } from "vitest";
import type { SettingsMcpGrant } from "@/lib/models/settings-types";
import {
  connectionStatus,
  formatActiveAgo,
  groupMcpGrants,
  groupMetaParts,
  groupScopes,
  mcpGrantSource,
  userAgentLabel,
} from "@/settings-core/src/mcp-grant-display";

function grant(overrides: Partial<SettingsMcpGrant> = {}): SettingsMcpGrant {
  return {
    clientId: "abc",
    clientName: "Claude",
    clientOrigin: "https://claude.ai",
    clientRegistration: "cimd",
    connectedAt: "2026-11-12T10:00:00Z",
    approvedAt: null,
    approvedUserAgent: null,
    scopes: ["drive.read"],
    lastUsedAt: null,
    shareCalls: [],
    ...overrides,
  };
}

describe("userAgentLabel", () => {
  it.each([
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      "Mac · Safari",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Windows · Chrome",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Windows · Edge",
    ],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0", "Linux · Firefox"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "iPhone · Safari",
    ],
    [
      "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "Android · Chrome",
    ],
  ])("names %s", (ua, label) => {
    expect(userAgentLabel(ua)).toBe(label);
  });

  it("returns null when there is nothing to recognise", () => {
    expect(userAgentLabel(null)).toBeNull();
    expect(userAgentLabel("")).toBeNull();
    expect(userAgentLabel("curl/8.7.1")).toBeNull();
  });
});

describe("mcpGrantSource", () => {
  it("shows loopback redirects as a local app and other origins as their host", () => {
    expect(mcpGrantSource(grant({ clientOrigin: "http://localhost:33418" }))).toBe("Local app");
    expect(mcpGrantSource(grant({ clientOrigin: "http://127.0.0.1:5000" }))).toBe("Local app");
    expect(mcpGrantSource(grant({ clientOrigin: "https://claude.ai" }))).toBe("claude.ai");
    expect(mcpGrantSource(grant({ clientOrigin: "" }))).toBe("");
  });
});

describe("groupMcpGrants", () => {
  it("groups by name and source, most recently active first", () => {
    const groups = groupMcpGrants([
      grant({ clientId: "c1", lastUsedAt: "2026-11-10T10:00:00Z" }),
      grant({
        clientId: "cc1",
        clientName: "Claude Code",
        clientOrigin: "http://localhost:1",
        lastUsedAt: "2026-11-17T10:00:00Z",
      }),
      grant({
        clientId: "cc2",
        clientName: "claude code",
        clientOrigin: "http://localhost:2",
        lastUsedAt: "2026-11-01T10:00:00Z",
      }),
    ]);
    expect(
      groups.map((group) => [group.name, group.source, group.connections.map((c) => c.clientId)]),
    ).toEqual([
      ["Claude Code", "Local app", ["cc1", "cc2"]],
      ["Claude", "claude.ai", ["c1"]],
    ]);
  });
});

describe("formatActiveAgo", () => {
  const now = new Date("2026-11-18T12:00:00");

  it("uses minutes and hours today, days before that", () => {
    expect(formatActiveAgo(new Date("2026-11-18T11:59:40").toISOString(), now)).toBe("just now");
    expect(formatActiveAgo(new Date("2026-11-18T11:48:00").toISOString(), now)).toMatch(/12/);
    expect(formatActiveAgo(new Date("2026-11-18T09:00:00").toISOString(), now)).toMatch(/3/);
    expect(formatActiveAgo(new Date("2026-11-17T09:00:00").toISOString(), now)).toBe("yesterday");
  });
});

describe("connectionStatus", () => {
  const now = new Date("2026-11-18T12:00:00");

  it("says active now within five minutes, else how long ago", () => {
    expect(connectionStatus(grant(), now)).toBe("Not used yet");
    expect(
      connectionStatus(grant({ lastUsedAt: new Date("2026-11-18T11:57:00").toISOString() }), now),
    ).toBe("Active now");
    expect(
      connectionStatus(grant({ lastUsedAt: new Date("2026-11-17T09:00:00").toISOString() }), now),
    ).toBe("Yesterday");
  });
});

describe("groupScopes and groupMetaParts", () => {
  const now = new Date("2026-11-18T12:00:00");
  const [group] = groupMcpGrants([
    grant({
      clientId: "a",
      scopes: ["drive.read", "tasks.read"],
      approvedAt: new Date("2026-11-14T10:00:00").toISOString(),
      lastUsedAt: new Date("2026-11-17T09:00:00").toISOString(),
    }),
    grant({
      clientId: "b",
      scopes: ["drive.read", "drive.write"],
      connectedAt: new Date("2026-11-12T10:00:00").toISOString(),
      lastUsedAt: new Date("2026-11-18T11:48:00").toISOString(),
    }),
  ]);

  it("joins the scopes of every connection", () => {
    expect(groupScopes(group).sort()).toEqual(["drive.read", "drive.write", "tasks.read"]);
  });

  it("names the source, the first connect and the last use", () => {
    const [source, connected, lastUsed] = groupMetaParts(group, now);
    expect(source).toBe("claude.ai");
    expect(connected).toMatch(/^Connected (12 Nov|Nov 12)$/);
    expect(lastUsed).toMatch(/^Last used .*12/);
  });

  it("leaves out a source that equals the name", () => {
    const [unnamed] = groupMcpGrants([grant({ clientName: "", clientOrigin: "https://x.org" })]);
    expect(groupMetaParts(unnamed, now)).toEqual([
      expect.stringMatching(/^Connected /),
      "Not used yet",
    ]);
  });
});
