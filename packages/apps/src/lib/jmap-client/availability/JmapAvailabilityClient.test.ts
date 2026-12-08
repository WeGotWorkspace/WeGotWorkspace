import { describe, expect, it } from "vitest";
import type { JmapClient } from "../core/JmapClient.js";
import { AVAILABILITY_CAPABILITY } from "../core/types.js";
import { JmapAvailabilityClient } from "./JmapAvailabilityClient.js";

function clientWith(capability: unknown, connected = true): JmapClient {
  return {
    isConnected: connected,
    primaryAccountId: () => "acc",
    session: {
      capabilities: { [AVAILABILITY_CAPABILITY]: {} },
      accounts: { acc: { accountCapabilities: { [AVAILABILITY_CAPABILITY]: capability } } },
    },
  } as unknown as JmapClient;
}

describe("JmapAvailabilityClient.servesPushType", () => {
  it("is true when the server names the TeamAvailability push type", () => {
    const limits = { maxIdsPerCall: 50, pushType: "TeamAvailability" };
    expect(new JmapAvailabilityClient(clientWith(limits)).servesPushType()).toBe(true);
  });

  it("is false on an older server that lacks the flag", () => {
    const limits = { maxIdsPerCall: 50 };
    expect(new JmapAvailabilityClient(clientWith(limits)).servesPushType()).toBe(false);
  });

  it("is false before the session is known", () => {
    expect(new JmapAvailabilityClient(clientWith({}, false)).servesPushType()).toBe(false);
  });
});
