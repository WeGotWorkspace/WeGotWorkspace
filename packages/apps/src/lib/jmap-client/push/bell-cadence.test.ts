import { describe, expect, it } from "vitest";
import { parseBellCadence } from "./bell-cadence";

describe("parseBellCadence (#2984)", () => {
  it("reads the slow class", () => {
    expect(parseBellCadence("v=1; mesh=15000")).toEqual({ meshMs: 15_000 });
    expect(parseBellCadence(" V=1 ;MESH= 8000 ; load=1")).toEqual({ meshMs: 8_000 });
  });

  it("clamps to 1 s – 45 s", () => {
    expect(parseBellCadence("v=1; mesh=10")).toEqual({ meshMs: 1_000 });
    expect(parseBellCadence("v=1; mesh=600000")).toEqual({ meshMs: 45_000 });
  });

  it("ignores a missing header, another version, a missing key and junk", () => {
    for (const value of [
      null,
      undefined,
      "",
      "v=2; mesh=15000",
      "v=1",
      "v=1; mesh=-5",
      "v=1; mesh=1e9",
      "mesh=15000",
    ]) {
      expect(parseBellCadence(value)).toBeNull();
    }
  });
});
