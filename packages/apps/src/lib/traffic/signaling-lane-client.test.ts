import { afterEach, describe, expect, it, vi } from "vitest";
import { signalLane } from "./signaling-lane-client";
import { WGW_SIGNALING_LANE_MESSAGE } from "./request-governor";

function controller() {
  const postMessage = vi.fn();
  vi.stubGlobal("navigator", { serviceWorker: { controller: { postMessage } } });
  return postMessage;
}

afterEach(() => {
  signalLane("left", 0);
  vi.unstubAllGlobals();
});

describe("signalLane", () => {
  it("posts the signal to the controlling worker and throttles repeats", () => {
    const post = controller();
    signalLane("negotiating", 10_000);
    signalLane("negotiating", 10_500);
    signalLane("negotiating", 12_001);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith({ type: WGW_SIGNALING_LANE_MESSAGE, signal: "negotiating" });
  });

  it("always sends join and left", () => {
    const post = controller();
    signalLane("join", 1);
    signalLane("join", 2);
    signalLane("left", 3);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("is a no-op without a controlling worker", () => {
    vi.stubGlobal("navigator", { serviceWorker: { controller: null } });
    expect(() => signalLane("join")).not.toThrow();
  });
});
