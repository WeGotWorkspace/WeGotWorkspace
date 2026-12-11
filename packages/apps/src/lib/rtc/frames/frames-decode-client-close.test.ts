import { describe, expect, it } from "vitest";
import { FramesDecodeClient, type FramesWorkerPort } from "@/lib/rtc/frames/frames-decode-client";
import type { FramesDecodeFromWorker } from "@/lib/rtc/frames/frames-decode-worker-core";

function fakePort() {
  const port: FramesWorkerPort = {
    postMessage: () => {},
    onmessage: null,
    onerror: null,
    terminate: () => {},
  };
  const answer = (message: FramesDecodeFromWorker) =>
    port.onmessage?.({ data: message } as MessageEvent<FramesDecodeFromWorker>);
  return { port, answer };
}

describe("FramesDecodeClient close answer (#2822)", () => {
  it("calls onClosed when the worker answers closed", () => {
    const { port, answer } = fakePort();
    const client = new FramesDecodeClient(port);
    const id = client.open("writable", { onError: () => {} });
    let calls = 0;
    client.close(id, () => calls++);
    expect(calls).toBe(0);
    answer({ t: "closed", id });
    expect(calls).toBe(1);
  });

  it("drops onClosed when the caller stopped waiting, so a late answer calls nothing", () => {
    const { port, answer } = fakePort();
    const client = new FramesDecodeClient(port);
    const id = client.open("writable", { onError: () => {} });
    let calls = 0;
    const forget = client.close(id, () => calls++);
    forget();
    answer({ t: "closed", id });
    expect(calls).toBe(0);
  });
});
