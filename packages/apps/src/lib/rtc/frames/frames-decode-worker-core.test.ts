import { describe, expect, it } from "vitest";
import {
  FramesDecodeWorkerCore,
  type FramesDecodeFromWorker,
} from "@/lib/rtc/frames/frames-decode-worker-core";
import { FakeFrameLedger, fakeDecoderDeps } from "@/lib/rtc/frames/test-utils/frames-fakes";

function setup() {
  const posted: FramesDecodeFromWorker[] = [];
  const core = new FramesDecodeWorkerCore({
    decoder: fakeDecoderDeps(new FakeFrameLedger()).deps,
    createGenerator: null,
    preferSoftware: false,
    post: (message) => {
      posted.push(message);
    },
  });
  const closed = () => posted.filter((m) => m.t === "closed");
  return { core, posted, closed };
}

/** A writable whose close resolves only when the test says so. */
function slowWritable() {
  let finish: () => void = () => {};
  const writable = new WritableStream<VideoFrame>({
    close: () => new Promise<void>((resolve) => (finish = resolve)),
  });
  return { writable, finish: () => finish() };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("FramesDecodeWorkerCore closed", () => {
  it("posts no closed for an open alone", async () => {
    const { core, closed } = setup();
    core.handle({ t: "open", id: 1, output: "writable", writable: slowWritable().writable });
    await flush();
    expect(closed()).toEqual([]);
  });

  it("posts one closed after the writer's close resolved", async () => {
    const { core, closed } = setup();
    const slow = slowWritable();
    core.handle({ t: "open", id: 1, output: "writable", writable: slow.writable });
    core.handle({ t: "close", id: 1 });
    await flush();
    expect(closed()).toEqual([]);
    slow.finish();
    await flush();
    expect(closed()).toEqual([{ t: "closed", id: 1 }]);
  });

  it("posts closed for an unknown id", async () => {
    const { core, closed } = setup();
    core.handle({ t: "close", id: 9 });
    await flush();
    expect(closed()).toEqual([{ t: "closed", id: 9 }]);
  });
});
