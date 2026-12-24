import { describe, expect, it } from "vitest";
import { mailDeviceLabels as labels } from "@/settings-core/src/settings-mail-device-labels";

describe("mailDeviceLabels.shrinkDescription", () => {
  it("names only what is removed", () => {
    expect(labels.shrinkDescription(0, 99)).toBe(
      "The text of 99 messages will be removed from this device. Everything stays in the mailbox itself.",
    );
    expect(labels.shrinkDescription(1, 0)).toBe(
      "1 message will be removed from this device. Everything stays in the mailbox itself.",
    );
    expect(labels.shrinkDescription(120, 40)).toBe(
      "120 messages and the text of 40 messages will be removed from this device. Everything stays in the mailbox itself.",
    );
  });
});
