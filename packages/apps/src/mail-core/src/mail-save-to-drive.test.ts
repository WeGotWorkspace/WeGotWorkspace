import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailAccount } from "@/lib/models/mail-types";
import { MailError } from "@/lib/offline/mail/mail-error";
import { defaultMailLabels as L } from "@/mail-core/src/mail-labels";
import {
  isInMailDriveRoot,
  mailDriveRoot,
  saveToDriveErrorMessage,
} from "@/mail-core/src/mail-save-to-drive";

const online = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  getConnectivitySnapshot: () => online.value,
}));

const personal: MailAccount = {
  id: "me",
  kind: "personal",
  name: "Ann",
  address: "ann@example.test",
  color: "blue",
};
const team: MailAccount = {
  id: "t",
  kind: "team",
  teamId: "studio",
  name: "Studio",
  address: "hi@studio.test",
  color: "green",
};

afterEach(() => {
  online.value = true;
});

describe("mailDriveRoot", () => {
  it("saves the personal mailbox into the user's own Drive", () => {
    expect(mailDriveRoot(personal, "ann", L)).toEqual({
      apiPath: "/users/ann",
      name: L.saveToDrivePersonal,
    });
  });

  it("saves a Team mailbox into that Team's Drive", () => {
    expect(mailDriveRoot(team, "ann", L)).toEqual({ apiPath: "/groups/studio", name: "Studio" });
  });
});

describe("isInMailDriveRoot", () => {
  const root = mailDriveRoot(team, "ann", L);
  it("takes the top folder and folders inside it", () => {
    expect(isInMailDriveRoot("/groups/studio", root)).toBe(true);
    expect(isInMailDriveRoot("/groups/studio/Invoices/", root)).toBe(true);
  });

  it("refuses another Drive, and a Team whose name only starts the same", () => {
    expect(isInMailDriveRoot("/users/ann", root)).toBe(false);
    expect(isInMailDriveRoot("/groups/studio-2", root)).toBe(false);
  });
});

describe("saveToDriveErrorMessage", () => {
  const root = mailDriveRoot(team, "ann", L);
  it.each([
    ["overQuota", "Drive is full"],
    ["offline", "You're offline; try again when connected"],
    ["tooLarge", L.saveToDriveTooLarge],
    ["forbidden", "This mailbox saves only into Studio"],
    ["serverFail", L.saveToDriveFailed],
  ])("says %s plainly", (type, message) => {
    expect(saveToDriveErrorMessage(L, new MailError(type), root)).toBe(message);
  });

  it("says offline for any failure while there is no connection", () => {
    online.value = false;
    expect(saveToDriveErrorMessage(L, new TypeError("Failed to fetch"), root)).toBe(
      L.saveToDriveOffline,
    );
  });

  it("is generic for an unknown failure", () => {
    expect(saveToDriveErrorMessage(L, new Error("boom"), root)).toBe(L.saveToDriveFailed);
  });
});
