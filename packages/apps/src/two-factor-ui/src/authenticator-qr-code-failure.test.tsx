import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthenticatorQrCode } from "@/two-factor-ui/src/authenticator-qr-code";
import { twoFactorLabels } from "@/two-factor-ui/src/two-factor-labels";

vi.mock("uqr", () => ({
  encode: () => {
    throw new Error("encode failed");
  },
}));

afterEach(cleanup);

describe("AuthenticatorQrCode when drawing fails", () => {
  it("leaves the white square and stops being busy", async () => {
    render(
      <AuthenticatorQrCode uri="otpauth://totp/WeGotWorkspace:alice?secret=JBSWY3DPEHPK3PXP" />,
    );
    const qr = screen.getByRole("img", { name: twoFactorLabels.qrLabel });

    await waitFor(() => expect(qr.getAttribute("aria-busy")).toBe("false"));
    expect(qr.querySelector("rect")?.getAttribute("fill")).toBe("#fff");
    expect(qr.querySelector("path")).toBeNull();
  });
});
