import { describe, expect, it } from "vitest";
import { meetTileFit } from "@/meet-core/src/meet-tile-fit";

const portrait = { width: 720, height: 1280 };
const landscape = { width: 1280, height: 720 };
const wideTile = { width: 900, height: 500 };
const tallTile = { width: 360, height: 600 };

describe("meetTileFit", () => {
  it("fills every camera tile that is not featured", () => {
    expect(meetTileFit({ screen: false, featured: false, video: portrait, tile: wideTile })).toBe(
      "cover",
    );
  });

  it("never crops a screen share", () => {
    expect(meetTileFit({ screen: true, featured: false, video: landscape, tile: wideTile })).toBe(
      "contain",
    );
    expect(meetTileFit({ screen: true, featured: true, video: landscape, tile: wideTile })).toBe(
      "contain",
    );
  });

  it("fills the pinned tile when camera and tile face the same way", () => {
    expect(meetTileFit({ screen: false, featured: true, video: landscape, tile: wideTile })).toBe(
      "cover",
    );
    expect(meetTileFit({ screen: false, featured: true, video: portrait, tile: tallTile })).toBe(
      "cover",
    );
  });

  it("shows the whole camera in the pinned tile when they face different ways", () => {
    expect(meetTileFit({ screen: false, featured: true, video: portrait, tile: wideTile })).toBe(
      "contain",
    );
    expect(meetTileFit({ screen: false, featured: true, video: landscape, tile: tallTile })).toBe(
      "contain",
    );
  });

  it("fills until the sizes are known", () => {
    expect(meetTileFit({ screen: false, featured: true, video: null, tile: wideTile })).toBe(
      "cover",
    );
  });
});
