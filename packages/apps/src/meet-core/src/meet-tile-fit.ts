import { useEffect, useState, type RefObject } from "react";

export type MeetTileFit = "cover" | "contain";

/**
 * How a tile's video fills it (Wouter): a camera fills its tile (cover), so
 * tiles read as one grid. Two exceptions:
 * - a screen share is never cropped (contain);
 * - the big pinned tile shows the whole camera on the dark stage when the
 *   camera's orientation differs from the tile's (a portrait phone in a
 *   landscape stage, or the other way round), so no heads are cut off.
 */
export function meetTileFit(input: {
  screen: boolean;
  featured: boolean;
  video: { width: number; height: number } | null;
  tile: { width: number; height: number } | null;
}): MeetTileFit {
  if (input.screen) return "contain";
  if (!input.featured || !input.video || !input.tile) return "cover";
  const { video, tile } = input;
  if (video.width <= 0 || video.height <= 0 || tile.width <= 0 || tile.height <= 0) return "cover";
  const videoPortrait = video.height > video.width;
  const tilePortrait = tile.height > tile.width;
  return videoPortrait === tilePortrait ? "cover" : "contain";
}

/**
 * The fit for a tile, from its video's frame size and its own size. Only the
 * featured tile watches sizes; every other camera tile is cover.
 */
export function useMeetTileFit(
  tileRef: RefObject<HTMLElement | null>,
  { screen, featured }: { screen: boolean; featured: boolean },
): MeetTileFit {
  const [video, setVideo] = useState<{ width: number; height: number } | null>(null);
  const [tile, setTile] = useState<{ width: number; height: number } | null>(null);
  const watch = featured && !screen;

  useEffect(() => {
    const node = tileRef.current;
    if (!watch || !node) return;
    const readVideo = () => {
      const element = node.querySelector("video");
      if (element && element.videoWidth > 0) {
        setVideo((was) =>
          was?.width === element.videoWidth && was.height === element.videoHeight
            ? was
            : { width: element.videoWidth, height: element.videoHeight },
        );
      }
    };
    const readTile = () => {
      const rect = node.getBoundingClientRect();
      setTile((was) =>
        was?.width === rect.width && was.height === rect.height
          ? was
          : { width: rect.width, height: rect.height },
      );
    };
    readVideo();
    readTile();
    // The video element can mount after the tile; "resize" fires on a new
    // frame size (a phone rotating) and does not bubble, so capture it.
    node.addEventListener("resize", readVideo, true);
    node.addEventListener("loadedmetadata", readVideo, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(readTile);
    observer?.observe(node);
    return () => {
      node.removeEventListener("resize", readVideo, true);
      node.removeEventListener("loadedmetadata", readVideo, true);
      observer?.disconnect();
    };
  }, [tileRef, watch]);

  return meetTileFit({ screen, featured, video, tile });
}
