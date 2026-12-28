import { useEffect, useState } from "react";
import { twoFactorLabels } from "@/two-factor-ui/src/two-factor-labels";
import "./two-factor-ui.css";

type QrDrawing = { size: number; path: string };

/** The QR's dark modules as one SVG path, a unit square each. */
async function drawQr(uri: string): Promise<QrDrawing> {
  // The encoder loads with the first QR, not with the sign-in screen: it stays out of the entry bundle.
  const { encode } = await import("uqr");
  const qr = encode(uri, { ecc: "M", border: 2 });
  let path = "";
  qr.data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return { size: qr.size, path };
}

/**
 * The `otpauth://` URI as a QR code, drawn here as an SVG: the secret never goes to another
 * service. Dark modules on white in both themes, with a quiet zone, so phone cameras read it.
 * Until the encoder has loaded, the same white square holds the place.
 */
export function AuthenticatorQrCode({ uri }: { uri: string }) {
  // `qr` stays null when drawing failed (chunk won't load, encode throws): the setup key is the fallback.
  const [drawn, setDrawn] = useState<{ uri: string; qr: QrDrawing | null } | null>(null);
  useEffect(() => {
    let current = true;
    drawQr(uri).then(
      (qr) => {
        if (current) setDrawn({ uri, qr });
      },
      () => {
        if (current) setDrawn({ uri, qr: null });
      },
    );
    return () => {
      current = false;
    };
  }, [uri]);
  const settled = drawn?.uri === uri;
  const qr = settled ? drawn.qr : null;
  const size = qr?.size ?? 1;
  return (
    <svg
      className="two-factor-qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={twoFactorLabels.qrLabel}
      aria-busy={!settled}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      {qr ? <path d={qr.path} fill="#000" /> : null}
    </svg>
  );
}
