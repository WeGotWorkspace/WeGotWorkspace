/**
 * Receiver check 5 of #2546: a forwarded offer or answer applies only when every
 * `a=fingerprint` in its SDP is the SHA-256 the server stored for the claimed
 * sender (`fp` on the roster). DTLS then proves end to end that the far side
 * holds the private key behind it, so the peer in the middle cannot read or
 * inject media.
 */

const FP_VALUE = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

export type SdpFingerprint = { algorithm: string; value: string };

/** The roster `fp` as algorithm and upper-case value, or null when it is not `sha-256 …`. */
function rosterFingerprint(fp: string | undefined): string | null {
  if (!fp) return null;
  const [algorithm, value, extra] = fp.trim().split(" ");
  if (extra !== undefined || algorithm?.toLowerCase() !== "sha-256" || !value) return null;
  const upper = value.toUpperCase();
  return FP_VALUE.test(upper) ? upper : null;
}

/**
 * Every `a=fingerprint` line of an SDP, session and media level. A line that
 * starts like one but does not parse is returned with an empty algorithm, so it
 * fails the match instead of being skipped.
 */
export function sdpFingerprints(sdp: string): SdpFingerprint[] {
  const found: SdpFingerprint[] = [];
  for (const line of sdp.split(/\r?\n/)) {
    if (!line.toLowerCase().startsWith("a=fingerprint")) continue;
    const match = /^a=fingerprint:(\S+) (\S+)\s*$/i.exec(line);
    found.push(match ? { algorithm: match[1]!, value: match[2]! } : { algorithm: "", value: "" });
  }
  return found;
}

function sdpOf(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const sdp = (payload as { sdp?: unknown }).sdp;
  return typeof sdp === "string" ? sdp : null;
}

/** True only when the description has a fingerprint and all of them equal the roster `fp`. */
export function descriptionMatchesFingerprint(payload: unknown, fp: string | undefined): boolean {
  const expected = rosterFingerprint(fp);
  const sdp = sdpOf(payload);
  if (!expected || sdp === null) return false;
  const lines = sdpFingerprints(sdp);
  if (lines.length === 0) return false;
  return lines.every(
    (line) => line.algorithm.toLowerCase() === "sha-256" && line.value.toUpperCase() === expected,
  );
}
