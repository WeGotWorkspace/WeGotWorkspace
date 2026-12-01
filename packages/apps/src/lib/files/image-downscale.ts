/** Longest side, in pixels, of an image we send on: sharp on a big screen, far from a camera original. */
export const IMAGE_DOWNSCALE_MAX_EDGE = 2048;

const QUALITY = 0.85;

export type ImageDownscaleOptions = {
  maxEdge?: number;
};

function renamed(name: string, type: string): string {
  const ext = type === "image/jpeg" ? "jpg" : type.slice("image/".length);
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name || "image"}.${ext}`;
}

function readHead(file: File, length: number): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => resolve(new Uint8Array(0));
    reader.readAsArrayBuffer(file.slice(0, length));
  });
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

/** An animated WebP (VP8X with the animation flag) or APNG (an acTL chunk before the first IDAT). */
function isAnimated(head: Uint8Array, type: string): boolean {
  if (type === "image/webp") {
    return (
      ascii(head, 0, 4) === "RIFF" &&
      ascii(head, 8, 4) === "WEBP" &&
      ascii(head, 12, 4) === "VP8X" &&
      head.length > 20 &&
      (head[20] & 0x02) !== 0
    );
  }
  if (type === "image/png") {
    let at = 8;
    while (at + 8 <= head.length) {
      const name = ascii(head, at + 4, 4);
      if (name === "acTL") return true;
      if (name === "IDAT") return false;
      const size =
        ((head[at] << 24) | (head[at + 1] << 16) | (head[at + 2] << 8) | head[at + 3]) >>> 0;
      at += 12 + size;
    }
  }
  return false;
}

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

/**
 * The image made fit to send: at most `maxEdge` on its longest side, upright
 * (camera rotation applied) and, for a JPEG, without its metadata, so a photo's
 * location does not travel with it.
 *
 * - JPEG is always written again, which is what drops the metadata.
 * - PNG and WebP become WebP (transparency kept), or PNG where the browser cannot
 *   write WebP; a small one that would only grow stays as it was.
 * - GIF, animated WebP and APNG stay as they were, so an animation keeps moving.
 *
 * Only JPEG is guaranteed to lose its metadata; a PNG or WebP kept as it was keeps its own.
 *
 * Any failure (no canvas, an image the browser cannot read) answers the original file.
 */
export async function downscaleImage(
  file: File,
  options: ImageDownscaleOptions = {},
): Promise<File> {
  const type = file.type.toLowerCase();
  if (type === "image/gif" || !type.startsWith("image/")) return file;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
  if (type === "image/png" || type === "image/webp") {
    if (isAnimated(await readHead(file, 65536), type)) return file;
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }
  try {
    const maxEdge = options.maxEdge ?? IMAGE_DOWNSCALE_MAX_EDGE;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height, 1));
    const jpeg = type === "image/jpeg";

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    // A browser that cannot write WebP hands back PNG.
    const blob = await encode(canvas, jpeg ? "image/jpeg" : "image/webp");
    if (!blob || !blob.type.startsWith("image/")) return file;
    // Nothing to shrink and no metadata worry: keep the smaller original.
    if (scale === 1 && !jpeg && blob.size >= file.size) return file;

    return new File([blob], renamed(file.name, blob.type), {
      type: blob.type,
      lastModified: file.lastModified,
    });
  } finally {
    bitmap.close();
  }
}
