/**
 * Reading a framed body (`framed-payload`). Its own module so the routes, which only
 * encode, do not carry it: only the lazy collab log wire (#2446) reads frames.
 */

const textDecoder = new TextDecoder();

/** The tail is returned whole. A bad frame is null. */
export function decodeFramedPayload(
  bytes: Uint8Array,
): { header: unknown; tail: Uint8Array } | null {
  if (bytes.byteLength < 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint16(0);
  if (headerLen > bytes.byteLength - 2) return null;
  let header: unknown;
  try {
    header = JSON.parse(textDecoder.decode(bytes.subarray(2, 2 + headerLen)));
  } catch {
    return null;
  }
  if (!header || typeof header !== "object" || Array.isArray(header)) return null;
  return { header, tail: bytes.subarray(2 + headerLen) };
}
