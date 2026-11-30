import { gzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  gunzipSidecar,
  gzipSidecar,
  SIDECAR_MAX_INFLATED_BYTES,
  SidecarTooLargeError,
} from "./collab-sidecar-gzip";

describe("gunzipSidecar", () => {
  it("inflates a sidecar it gzipped", async () => {
    const update = new Uint8Array(4096).map((_, i) => i % 251);
    expect(await gunzipSidecar(await gzipSidecar(update))).toEqual(update);
  });

  it("refuses a gzip bomb past the ceiling", async () => {
    // The same ratio at a small ceiling: inflating the real 64 MiB is slow under coverage.
    const limit = 1024 * 1024;
    const bomb = gzipSync(new Uint8Array(limit + 1), { level: 1 });
    expect(bomb.length).toBeLessThan(limit / 64);
    await expect(gunzipSidecar(bomb, limit)).rejects.toBeInstanceOf(SidecarTooLargeError);
    expect(await gunzipSidecar(bomb, limit + 1)).toHaveLength(limit + 1);
    expect(SIDECAR_MAX_INFLATED_BYTES).toBe(64 * 1024 * 1024);
  });

  it("returns a plain update that only looks gzipped as it was", async () => {
    const plain = new Uint8Array(32);
    plain.set([0x1f, 0x8b, 0x08]);
    expect(await gunzipSidecar(plain)).toEqual(plain);
  });
});
