import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { encode } from "uqr";
import { afterEach, describe, expect, it } from "vitest";
import { AuthenticatorQrCode } from "@/two-factor-ui/src/authenticator-qr-code";
import { twoFactorLabels } from "@/two-factor-ui/src/two-factor-labels";

const URI = "otpauth://totp/WeGotWorkspace:alice?secret=JBSWY3DPEHPK3PXP&issuer=WeGotWorkspace";

afterEach(cleanup);

describe("AuthenticatorQrCode", () => {
  it("draws the URI's QR modules on a white square with a quiet zone", async () => {
    render(<AuthenticatorQrCode uri={URI} />);
    const qr = screen.getByRole("img", { name: twoFactorLabels.qrLabel });
    const expected = encode(URI, { ecc: "M", border: 2 });

    await waitFor(() => expect(qr.querySelector("path")).not.toBeNull());
    expect(qr.getAttribute("viewBox")).toBe(`0 0 ${expected.size} ${expected.size}`);
    expect(qr.getAttribute("aria-busy")).toBe("false");
    const darkModules = expected.data.flat().filter(Boolean).length;
    expect(qr.querySelector("path")?.getAttribute("d")?.match(/M/g)).toHaveLength(darkModules);
    expect(qr.querySelector("rect")?.getAttribute("fill")).toBe("#fff");
  });

  it("holds the place with the white square while the encoder loads", () => {
    render(<AuthenticatorQrCode uri={URI} />);
    const qr = screen.getByRole("img", { name: twoFactorLabels.qrLabel });

    expect(qr.getAttribute("aria-busy")).toBe("true");
    expect(qr.querySelector("rect")?.getAttribute("fill")).toBe("#fff");
    expect(qr.querySelector("path")).toBeNull();
  });

  it("redraws when the URI changes", async () => {
    const { rerender } = render(<AuthenticatorQrCode uri={URI} />);
    const qr = screen.getByRole("img", { name: twoFactorLabels.qrLabel });
    await waitFor(() => expect(qr.querySelector("path")).not.toBeNull());
    const first = qr.querySelector("path")?.getAttribute("d");

    rerender(<AuthenticatorQrCode uri={`${URI}&period=60`} />);

    await waitFor(() => {
      const next = qr.querySelector("path")?.getAttribute("d");
      expect(next).toBeTruthy();
      expect(next).not.toBe(first);
    });
  });
});
