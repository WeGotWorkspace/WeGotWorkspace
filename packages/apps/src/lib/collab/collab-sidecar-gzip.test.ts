import { describe, expect, it } from "vitest";
import { canGzip, gunzipSidecar, gzipSidecar, SidecarTooLargeError } from "./collab-sidecar-gzip";

describe("collab sidecar gzip", () => {
  it("round-trips a sidecar", async () => {
    if (!canGzip()) return;
    const bytes = new Uint8Array(1000).map((_, i) => i % 7);
    expect(await gunzipSidecar(await gzipSidecar(bytes))).toEqual(bytes);
  });

  it("refuses a small bomb that inflates past the ceiling", async () => {
    if (!canGzip()) return;
    const zipped = await gzipSidecar(new Uint8Array(2 * 1024 * 1024));
    expect(zipped.length).toBeLessThan(10_000);
    await expect(gunzipSidecar(zipped, 1024 * 1024)).rejects.toBeInstanceOf(SidecarTooLargeError);
  });
});
