import { describe, expect, it } from "vitest";
import { meetPublishedSpeechLevel } from "@/meet-core/src/use-meet-speech-levels";

describe("meetPublishedSpeechLevel", () => {
  it("rounds to 0.01 without a threshold", () => {
    expect(meetPublishedSpeechLevel(0.234)).toBe(0.23);
  });

  it("publishes only speaking or not with a threshold", () => {
    expect(meetPublishedSpeechLevel(0.19, 0.2)).toBe(0);
    expect(meetPublishedSpeechLevel(0.2, 0.2)).toBe(1);
    expect(meetPublishedSpeechLevel(0.87, 0.2)).toBe(1);
  });
});
