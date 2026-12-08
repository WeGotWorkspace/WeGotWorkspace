import {
  FramesDecodeWorkerCore,
  type FramesDecodeToWorker,
} from "@/lib/rtc/frames/frames-decode-worker-core";

/** A worker that runs only the decode half of the codec worker (#2633). */
const scope = self as unknown as {
  postMessage: (message: unknown, transfer: Transferable[]) => void;
  onmessage: ((event: MessageEvent<FramesDecodeToWorker>) => void) | null;
};

const core = new FramesDecodeWorkerCore({
  post: (message, transfer) => scope.postMessage(message, transfer),
});

scope.onmessage = (event) => core.handle(event.data);
