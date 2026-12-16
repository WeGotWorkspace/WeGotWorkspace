import { describe, expect, it } from "vitest";
import { isOutsideUsername } from "@/lib/people/outside-username";

describe("isOutsideUsername", () => {
  it("knows guests and people from another workspace", () => {
    expect(isOutsideUsername("gst-mv3ak4mp3pe4lery")).toBe(true);
    expect(isOutsideUsername("fed-ab12")).toBe(true);
    expect(isOutsideUsername(" GST-x ")).toBe(true);
  });

  it("leaves colleagues and empty names alone", () => {
    expect(isOutsideUsername("gina")).toBe(false);
    expect(isOutsideUsername("guest")).toBe(false);
    expect(isOutsideUsername("fedora")).toBe(false);
    expect(isOutsideUsername("")).toBe(false);
    expect(isOutsideUsername(null)).toBe(false);
  });
});
