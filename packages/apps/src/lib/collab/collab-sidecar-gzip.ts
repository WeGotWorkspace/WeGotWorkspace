/**
 * Gzip for the Yjs sidecar of shapes that opt in (`compressSidecar`, Sheets).
 * The server stores the sidecar as opaque bytes (its entity tag is the sha1 of
 * what it stores), so compression is a client concern only.
 */

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
const GZIP_DEFLATE = 0x08;

export function looksGzipped(bytes: Uint8Array): boolean {
  return (
    bytes.length > 18 &&
    bytes[0] === GZIP_MAGIC_0 &&
    bytes[1] === GZIP_MAGIC_1 &&
    bytes[2] === GZIP_DEFLATE
  );
}

async function pipe(bytes: Uint8Array, stream: GenericTransformStream): Promise<Uint8Array> {
  const source = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(source).arrayBuffer());
}

/** The most an inflated sidecar may be; past it the load fails (a gzip bomb stops here). */
export const SIDECAR_MAX_INFLATED = 64 * 1024 * 1024;

export class SidecarTooLargeError extends Error {
  constructor() {
    super("The collaboration snapshot is too large");
  }
}

async function inflate(bytes: Uint8Array, limit: number): Promise<Uint8Array> {
  const source = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const reader = source.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new SidecarTooLargeError();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export function canGzip(): boolean {
  return typeof CompressionStream !== "undefined" && typeof DecompressionStream !== "undefined";
}

export async function gzipSidecar(bytes: Uint8Array): Promise<Uint8Array> {
  if (!canGzip()) return bytes;
  return pipe(bytes, new CompressionStream("gzip"));
}

/**
 * The Yjs update inside a stored sidecar. A plain update that happens to start
 * with the gzip magic fails to inflate (CRC, length) and comes back as it was.
 */
export async function gunzipSidecar(
  bytes: Uint8Array,
  limit: number = SIDECAR_MAX_INFLATED,
): Promise<Uint8Array> {
  if (!looksGzipped(bytes) || !canGzip()) return bytes;
  try {
    return await inflate(bytes, limit);
  } catch (error) {
    if (error instanceof SidecarTooLargeError) throw error;
    return bytes;
  }
}
