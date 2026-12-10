import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IconButton } from "@/button/src/icon-button";

describe("IconButton", () => {
  it("carries the shared icon-button class that sets the pointer cursor", () => {
    render(<IconButton label="Mark as read" icon={<svg />} showTooltip={false} />);
    expect(
      screen.getByRole("button", { name: "Mark as read" }).classList.contains("icon-button"),
    ).toBe(true);
  });
});
