import { describe, expect, it, vi } from "vitest";
import {
  formatCertFingerprint,
  MESH_CERTIFICATE_EXPIRY_MARGIN_MS,
  MESH_CERTIFICATE_TIMEOUT_MS,
  MeshCertificate,
} from "@/lib/rtc/session/mesh-certificate";

const HEX = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, "0")).join(":");
const FP = `sha-256 ${HEX.toUpperCase()}`;

function fakeCertificate(fingerprints?: RTCDtlsFingerprint[]): RTCCertificate {
  return {
    expires: Date.now() + 2 * 24 * 60 * 60 * 1000,
    getFingerprints: fingerprints ? () => fingerprints : undefined,
  } as unknown as RTCCertificate;
}

describe("formatCertFingerprint", () => {
  it("upper-cases a sha-256 value", () => {
    expect(formatCertFingerprint("sha-256", HEX)).toBe(FP);
    expect(formatCertFingerprint("SHA-256", HEX)).toBe(FP);
  });

  it("refuses other algorithms and lengths", () => {
    expect(formatCertFingerprint("sha-1", HEX)).toBeNull();
    expect(formatCertFingerprint("sha-256", HEX.slice(3))).toBeNull();
    expect(formatCertFingerprint("sha-256", `${HEX}:00`)).toBeNull();
  });
});

describe("MeshCertificate", () => {
  it("generates once and hands the same certificate to every connection", async () => {
    const certificate = fakeCertificate([{ algorithm: "sha-256", value: HEX }]);
    const generate = vi.fn(async () => certificate);
    const mesh = new MeshCertificate({ generate });

    expect(mesh.certificates()).toBeUndefined();
    expect(await mesh.fingerprint()).toBe(FP);
    expect(await mesh.fingerprint()).toBe(FP);
    expect(mesh.certificates()).toEqual([certificate]);
    expect(mesh.certificates()?.[0]).toBe(certificate);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("reads the fingerprint from a throwaway offer when getFingerprints is missing", async () => {
    const certificate = fakeCertificate();
    const close = vi.fn();
    const createPeerConnection = vi.fn(
      (config: RTCConfiguration) =>
        ({
          createDataChannel: vi.fn(),
          createOffer: async () => ({
            type: "offer",
            sdp: `v=0\r\na=fingerprint:sha-256 ${HEX}\r\na=setup:actpass\r\n`,
          }),
          close,
          config,
        }) as unknown as RTCPeerConnection,
    );
    const mesh = new MeshCertificate({ generate: async () => certificate, createPeerConnection });

    expect(await mesh.fingerprint()).toBe(FP);
    expect(createPeerConnection).toHaveBeenCalledWith({ certificates: [certificate] });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("joins without a fingerprint when the browser cannot generate a certificate", async () => {
    const mesh = new MeshCertificate({
      generate: () => Promise.reject(new Error("NotSupportedError")),
    });

    expect(await mesh.fingerprint()).toBeUndefined();
    expect(mesh.certificates()).toBeUndefined();
  });

  it("skips a fingerprint of another algorithm", async () => {
    const mesh = new MeshCertificate({
      generate: async () => fakeCertificate([{ algorithm: "sha-1", value: "AB:CD" }]),
      createPeerConnection: () =>
        ({
          createDataChannel: vi.fn(),
          createOffer: async () => ({ type: "offer", sdp: "v=0\r\n" }),
          close: vi.fn(),
        }) as unknown as RTCPeerConnection,
    });

    expect(await mesh.fingerprint()).toBeUndefined();
    expect(mesh.certificates()).toBeUndefined();
  });

  it("reads a later sha-256 line of the throwaway offer after another algorithm", async () => {
    const mesh = new MeshCertificate({
      generate: async () => fakeCertificate(),
      createPeerConnection: () =>
        ({
          createDataChannel: vi.fn(),
          createOffer: async () => ({
            type: "offer",
            sdp: `v=0\r\na=fingerprint:sha-1 AB:CD\r\na=fingerprint:sha-256 ${HEX}\r\n`,
          }),
          close: vi.fn(),
        }) as unknown as RTCPeerConnection,
    });

    expect(await mesh.fingerprint()).toBe(FP);
  });

  it("stops handing out a certificate an hour before it expires", async () => {
    let now = 0;
    const certificate = {
      expires: MESH_CERTIFICATE_EXPIRY_MARGIN_MS + 10_000,
      getFingerprints: () => [{ algorithm: "sha-256", value: HEX }],
    } as unknown as RTCCertificate;
    const mesh = new MeshCertificate({ generate: async () => certificate, now: () => now });

    await mesh.fingerprint();
    expect(mesh.certificates()).toEqual([certificate]);
    now = 10_000;
    expect(mesh.certificates()).toBeUndefined();
    expect(await mesh.fingerprint()).toBeUndefined();
  });

  it("never holds the join past the timeout", async () => {
    vi.useFakeTimers();
    try {
      const mesh = new MeshCertificate({ generate: () => new Promise(() => {}) });
      const pending = mesh.fingerprint();
      await vi.advanceTimersByTimeAsync(MESH_CERTIFICATE_TIMEOUT_MS);
      expect(await pending).toBeUndefined();
      expect(mesh.certificates()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
