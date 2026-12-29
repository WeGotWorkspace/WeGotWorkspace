import { afterEach, expect, it, vi } from "vitest";
import { dataUrlToBlob } from "./meet-chat-data-url";

afterEach(() => vi.unstubAllGlobals());

it("decodes a base64 data URL without fetch (CSP connect-src 'self')", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new TypeError("Refused to connect: CSP connect-src 'self'");
    }),
  );
  const original = new Uint8Array([0, 1, 2, 250, 255, 65]);
  const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...original))}`;
  const blob = dataUrlToBlob(dataUrl, "application/octet-stream");
  expect(blob.type).toBe("image/png");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(original);
});

it("falls back to the given type when the data URL has none", () => {
  const blob = dataUrlToBlob("data:;base64,QQ==", "image/jpeg");
  expect(blob.type).toBe("image/jpeg");
  expect(blob.size).toBe(1);
});
