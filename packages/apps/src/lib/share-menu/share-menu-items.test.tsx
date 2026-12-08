import { describe, expect, it } from "vitest";
import { inviteMenuItem, printMenuItem, shareMenuItems } from "./share-menu-items";

const noop = () => {};
describe("shareMenuItems", () => {
  it("orders invite, downloads, print with separators between groups only", () => {
    const items = shareMenuItems({
      invite: inviteMenuItem({ label: "Invite others", onClick: noop }),
      downloads: [{ id: "d", label: "D", onClick: noop }],
      print: printMenuItem({ label: "Print", onClick: noop }),
    });
    expect(items.map((i) => i.id)).toEqual(["invite", "group-1", "d", "group-2", "print"]);
  });
  it("leaves no gap for missing groups", () => {
    const items = shareMenuItems({ print: printMenuItem({ label: "Print", onClick: noop }) });
    expect(items.map((i) => i.id)).toEqual(["print"]);
  });
});
