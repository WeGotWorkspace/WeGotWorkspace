import { createFramesEncodeHost } from "@/lib/rtc/frames/frames-encode-host";
import {
  FramesDecodeWorkerCore,
  type FramesDecodeToWorker,
} from "@/lib/rtc/frames/frames-decode-worker-core";
import { FramesWorkerLinks } from "@/lib/rtc/frames/frames-worker-links";

/**
 * The one codec worker per call (#2634, spec "Encode" and "Decode"): the
 * encode half (#2632), the decode half (#2633) and, where the browser can
 * transfer them, the call's frame channels (#2807) on one message port. An
 * encode message (`enc-*`) goes to the encode host, a link message (`wl-*`)
 * to `FramesWorkerLinks`; everything else to the decode core. The page talks to it through `FramesEncodeClient` and
 * `FramesDecodeClient`, which share the one `Worker`.
 */
const scope = self as unknown as {
  postMessage: (message: unknown, transfer: Transferable[]) => void;
  onmessage: ((event: MessageEvent) => void) | null;
};

const post = (message: unknown, transfer: Transferable[] = []): void =>
  scope.postMessage(message, transfer);

const encode = createFramesEncodeHost(post);
const decode: FramesDecodeWorkerCore = new FramesDecodeWorkerCore({
  post,
  onDecoderError: (id) => links.decoderError(id),
});
const links = new FramesWorkerLinks({
  post: (message) => post(message),
  decode: (slot, frame) => decode.decode(slot, frame),
});

scope.onmessage = (event) => {
  if (encode.handle(event.data)) return;
  if (links.handle(event.data)) return;
  decode.handle(event.data as FramesDecodeToWorker);
};
