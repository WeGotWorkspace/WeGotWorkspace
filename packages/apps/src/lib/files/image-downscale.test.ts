// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downscaleImage, IMAGE_DOWNSCALE_MAX_EDGE } from "@/lib/files/image-downscale";

type Drawn = { width: number; height: number; type?: string };

/** A fake bitmap of `width`×`height`, and a canvas that "encodes" to `encodedSize` bytes. */
function stubBrowser(
  width: number,
  height: number,
  { encodedSize = 100, writes = (type: string) => type, decodeFails = false } = {},
) {
  const drawn: Drawn = { width: 0, height: 0 };
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => {
      if (decodeFails) throw new Error("not an image");
      return { width, height, close };
    }),
  );
  const realCreate = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    if (tag !== "canvas") return realCreate(tag);
    const canvas = realCreate("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue({
      drawImage: (_: unknown, _x: number, _y: number, w: number, h: number) => {
        drawn.width = w;
        drawn.height = h;
      },
    } as unknown as CanvasRenderingContext2D);
    canvas.toBlob = (callback: BlobCallback, type?: string) => {
      drawn.type = type;
      callback(new Blob([new Uint8Array(encodedSize)], { type: writes(type ?? "image/png") }));
    };
    return canvas;
  });
  return { drawn, close };
}

function image(name: string, type: string, size = 5000): File {
  return new File([new Uint8Array(size)], name, { type });
}

describe("downscaleImage", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("shrinks a camera photo to the max edge, keeps its shape and drops its metadata", async () => {
    const { drawn, close } = stubBrowser(4032, 3024);

    const out = await downscaleImage(image("IMG_0001.JPG", "image/jpeg"));

    expect(drawn).toEqual({ width: IMAGE_DOWNSCALE_MAX_EDGE, height: 1536, type: "image/jpeg" });
    expect(out.name).toBe("IMG_0001.jpg");
    expect(out.type).toBe("image/jpeg");
    expect(out.size).toBe(100);
    expect(close).toHaveBeenCalled();
  });

  it("rewrites a small JPEG too, so its location does not travel with it", async () => {
    const { drawn } = stubBrowser(800, 600, { encodedSize: 9000 });

    const out = await downscaleImage(image("small.jpeg", "image/jpeg"));

    expect(drawn.width).toBe(800);
    expect(out.size).toBe(9000);
  });

  it("turns a big screenshot into WebP and falls back to PNG where WebP cannot be written", async () => {
    stubBrowser(3000, 1000);
    const webp = await downscaleImage(image("shot.png", "image/png"));
    expect(webp.name).toBe("shot.webp");
    expect(webp.type).toBe("image/webp");

    vi.restoreAllMocks();
    stubBrowser(3000, 1000, { writes: () => "image/png" });
    const png = await downscaleImage(image("shot.png", "image/png"));
    expect(png.type).toBe("image/png");
    expect(png.name).toBe("shot.png");
  });

  it("keeps a small PNG that would only grow", async () => {
    stubBrowser(200, 200, { encodedSize: 9000 });
    const original = image("icon.png", "image/png", 4000);

    expect(await downscaleImage(original)).toBe(original);
  });

  it("leaves a GIF alone, so an animation keeps moving", async () => {
    const decode = stubBrowser(4000, 4000);
    const gif = image("dance.gif", "image/gif");

    expect(await downscaleImage(gif)).toBe(gif);
    expect(decode.drawn.width).toBe(0);
  });

  it("leaves an animated WebP alone", async () => {
    const decode = stubBrowser(400, 400);
    const bytes = new Uint8Array(40);
    bytes.set([...Buffer.from("RIFF")], 0);
    bytes.set([...Buffer.from("WEBP")], 8);
    bytes.set([...Buffer.from("VP8X")], 12);
    bytes[20] = 0x12;
    const webp = new File([bytes], "sticker.webp", { type: "image/webp" });

    expect(await downscaleImage(webp)).toBe(webp);
    expect(decode.drawn.width).toBe(0);
  });

  it("leaves an APNG alone", async () => {
    const decode = stubBrowser(400, 400);
    const chunk = (name: string, size: number) => {
      const out = new Uint8Array(12 + size);
      out[3] = size;
      out.set([...Buffer.from(name)], 4);
      return out;
    };
    const apng = new File(
      [
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", 13),
        chunk("acTL", 8),
        chunk("IDAT", 4),
      ],
      "anim.png",
      { type: "image/png" },
    );

    expect(await downscaleImage(apng)).toBe(apng);
    expect(decode.drawn.width).toBe(0);
  });

  it("answers the original when the browser cannot read or draw it", async () => {
    stubBrowser(10, 10, { decodeFails: true });
    const broken = image("broken.jpg", "image/jpeg");
    expect(await downscaleImage(broken)).toBe(broken);

    vi.unstubAllGlobals();
    vi.stubGlobal("createImageBitmap", undefined);
    expect(await downscaleImage(broken)).toBe(broken);
  });
});
