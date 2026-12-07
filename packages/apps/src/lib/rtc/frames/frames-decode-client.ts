import type {
  FramesDecodeFromWorker,
  FramesDecodeOutput,
  FramesDecodeToWorker,
} from "@/lib/rtc/frames/frames-decode-worker-core";
import type { FramesDecoderFailure } from "@/lib/rtc/frames/frames-decoder";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";

/**
 * The page side of the codec worker's decode half (#2633). One client per
 * call; each incoming stream opens a numbered slot in it.
 *
 * Frame bytes are copied into a buffer of their own before they are
 * transferred: the reassembled frame may be a view into a piece that a relay
 * still has to pass on.
 */

/** The part of a `Worker` the client uses; a test passes a fake. */
export type FramesWorkerPort = {
  postMessage(message: FramesDecodeToWorker, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<FramesDecodeFromWorker>) => void) | null;
  terminate(): void;
};

export type FramesDecodeSlotHandlers = {
  /** A decoded frame for a page renderer; the handler owns it. */
  onFrame?: (frame: VideoFrame) => void;
  /** The `VideoTrackGenerator` track of a `generator` slot. */
  onTrack?: (track: MediaStreamTrack) => void;
  onError: (why: FramesDecoderFailure | "render") => void;
};

export function createFramesDecodeWorker(): FramesWorkerPort {
  return new Worker(new URL("./frames-decode-worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as FramesWorkerPort;
}

export class FramesDecodeClient {
  private readonly worker: FramesWorkerPort;
  private readonly slots = new Map<number, FramesDecodeSlotHandlers>();
  private nextId = 1;
  private probing: Promise<boolean> | null = null;
  private resolveProbe: ((workerGenerator: boolean) => void) | null = null;

  constructor(worker: FramesWorkerPort = createFramesDecodeWorker()) {
    this.worker = worker;
    this.worker.onmessage = (event) => this.receive(event.data);
  }

  /** Whether the worker has `VideoTrackGenerator`. Asked once. */
  probe(): Promise<boolean> {
    this.probing ??= new Promise<boolean>((resolve) => {
      this.resolveProbe = resolve;
      this.worker.postMessage({ t: "probe" }, []);
    });
    return this.probing;
  }

  open(output: FramesDecodeOutput, handlers: FramesDecodeSlotHandlers): number {
    const id = this.nextId++;
    this.slots.set(id, handlers);
    this.worker.postMessage({ t: "open", id, output }, []);
    return id;
  }

  decode(id: number, frame: FramesDecodeInput): void {
    if (!this.slots.has(id)) return;
    const data = frame.data.slice();
    this.worker.postMessage({ t: "decode", id, frame: { ...frame, data } }, [data.buffer]);
  }

  close(id: number): void {
    if (!this.slots.delete(id)) return;
    this.worker.postMessage({ t: "close", id }, []);
  }

  terminate(): void {
    this.slots.clear();
    this.worker.onmessage = null;
    this.worker.terminate();
  }

  private receive(message: FramesDecodeFromWorker): void {
    if (message.t === "caps") {
      this.resolveProbe?.(message.workerGenerator);
      this.resolveProbe = null;
      return;
    }
    const slot = this.slots.get(message.id);
    switch (message.t) {
      case "frame":
        if (slot?.onFrame) slot.onFrame(message.frame);
        else message.frame.close();
        return;
      case "track":
        if (slot?.onTrack) slot.onTrack(message.track);
        else message.track.stop();
        return;
      case "error":
        slot?.onError(message.why);
        return;
    }
  }
}
