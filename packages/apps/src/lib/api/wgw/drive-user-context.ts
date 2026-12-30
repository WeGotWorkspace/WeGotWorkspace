import { DRIVE_CONTEXT_CAPABILITY, type JmapClient } from "@/lib/jmap-client";
import type { WgwDriveUserData } from "@/lib/api/wgw/types";

const DRIVE_ROOTS = ["/users", "/groups"];

/**
 * The Drive context the Session carries as the drive-context account capability
 * (#3222), in place of the old `GET /files/context`. A server without it (an older
 * build, a bare mock) still names the user: the account id is the username.
 */
export function driveUserFromSession(client: JmapClient, accountId: string): WgwDriveUserData {
  const capability = client.session.accounts[accountId]?.accountCapabilities?.[
    DRIVE_CONTEXT_CAPABILITY
  ] as Partial<Omit<WgwDriveUserData, "username">> | undefined;
  const username = client.session.username || accountId;
  return {
    username,
    name: typeof capability?.name === "string" && capability.name ? capability.name : username,
    role: capability?.role === "admin" ? "admin" : "user",
    roots: Array.isArray(capability?.roots) ? capability.roots : DRIVE_ROOTS,
  };
}
