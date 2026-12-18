import { describe, expect, it } from "vitest";

import {
  descriptionMatchesFingerprint,
  sdpFingerprints,
} from "@/lib/rtc/session/forward-fingerprint";

const HEX = Array.from({ length: 32 }, (_, i) =>
  i.toString(16).padStart(2, "0").toUpperCase(),
).join(":");
const OTHER = Array.from({ length: 32 }, () => "AB").join(":");
const FP = `sha-256 ${HEX}`;

function sdp(...lines: string[]): { type: string; sdp: string } {
  return {
    type: "offer",
    sdp: ["v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", ...lines, ""].join("\r\n"),
  };
}

describe("forward-fingerprint (#2546 check 5)", () => {
  it("accepts an offer whose every fingerprint equals the roster fp", () => {
    const payload = sdp(
      `a=fingerprint:sha-256 ${HEX}`,
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      `a=fingerprint:SHA-256 ${HEX.toLowerCase()}`,
    );
    expect(descriptionMatchesFingerprint(payload, FP)).toBe(true);
    expect(descriptionMatchesFingerprint(payload, `SHA-256 ${HEX.toLowerCase()}`)).toBe(true);
  });

  it("drops an offer whose fingerprint differs from the roster fp", () => {
    expect(descriptionMatchesFingerprint(sdp(`a=fingerprint:sha-256 ${OTHER}`), FP)).toBe(false);
  });

  it("drops an offer where only one media section carries another fingerprint", () => {
    const payload = sdp(
      `a=fingerprint:sha-256 ${HEX}`,
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      `a=fingerprint:sha-256 ${OTHER}`,
    );
    expect(descriptionMatchesFingerprint(payload, FP)).toBe(false);
  });

  it("drops an offer with no fingerprint, another algorithm or a malformed line", () => {
    expect(descriptionMatchesFingerprint(sdp(), FP)).toBe(false);
    expect(descriptionMatchesFingerprint(sdp(`a=fingerprint:sha-1 ${HEX}`), FP)).toBe(false);
    expect(
      descriptionMatchesFingerprint(
        sdp(`a=fingerprint:sha-256 ${HEX}`, "a=fingerprint:garbage"),
        FP,
      ),
    ).toBe(false);
    expect(descriptionMatchesFingerprint(sdp(`a=fingerprint:sha-256 ${HEX} extra`), FP)).toBe(
      false,
    );
  });

  it("drops anything when the roster fp is missing or not sha-256", () => {
    const payload = sdp(`a=fingerprint:sha-256 ${HEX}`);
    expect(descriptionMatchesFingerprint(payload, undefined)).toBe(false);
    expect(descriptionMatchesFingerprint(payload, "")).toBe(false);
    expect(descriptionMatchesFingerprint(payload, `sha-1 ${HEX}`)).toBe(false);
    expect(descriptionMatchesFingerprint(payload, `sha-256 ${HEX} x`)).toBe(false);
    expect(descriptionMatchesFingerprint({ type: "offer" }, FP)).toBe(false);
    expect(descriptionMatchesFingerprint(null, FP)).toBe(false);
  });

  it("lists session and media fingerprints, LF or CRLF", () => {
    const lines = sdpFingerprints(
      `v=0\na=fingerprint:sha-256 ${HEX}\nm=audio\na=FINGERPRINT:sha-256 ${OTHER}`,
    );
    expect(lines).toEqual([
      { algorithm: "sha-256", value: HEX },
      { algorithm: "sha-256", value: OTHER },
    ]);
  });
});
