import type {
  FramesDecodeFromWorker,
  FramesDecodeOutput,
  FramesDecodeToWorker,
} from "@/lib/rtc/frames/frames-decode-worker-core";
import type { FramesDecoderFailure } from "@/lib/rtc/frames/frames-decoder";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";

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
  /** The worker script failed to load or threw at the top level. */
  onerror?: ((event: Event) => void) | null;
  terminate(): void;
};

export type FramesDecodeSlotHandlers = {
  /** A decoded frame for a page renderer; the handler owns it. */
  onFrame?: (frame: VideoFrame) => void;
  /** The `VideoTrackGenerator` track of a `generator` slot. */
  onTrack?: (track: MediaStreamTrack) => void;
  /** `worker`: the worker failed; nothing in this client decodes any more. */
  onError: (why: FramesDecoderFailure | "render" | "worker") => void;
  /** Lip sync state of the slot, at most every 500 ms while frames arrive (#2636). */
  onSyncReport?: (report: FramesSyncReport) => void;
};

export function createFramesDecodeWorker(): FramesWorkerPort {
  return new Worker(new URL("./frames-decode-worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as FramesWorkerPort;
}

/**
 * The one codec worker per call (#2634): encode and decode halves on one
 * port. `FramesEncodeClient` and `FramesDecodeClient` share it.
 */
export function createFramesCodecWorker(): Worker {
  return new Worker(new URL("./frames-codec-worker.ts", import.meta.url), { type: "module" });
}

export class FramesDecodeClient {
  private readonly worker: FramesWorkerPort;
  private readonly slots = new Map<number, FramesDecodeSlotHandlers>();
  /** Slots closed on the page whose worker side has not said `closed` yet. */
  private readonly closing = new Map<number, () => void>();
  private nextId = 1;
  private probing: Promise<boolean> | null = null;
  private dead = false;
  private resolveProbe: ((workerGenerator: boolean) => void) | null = null;

  constructor(worker: FramesWorkerPort = createFramesDecodeWorker()) {
    this.worker = worker;
    this.worker.onmessage = (event) => this.receive(event.data);
    this.worker.onerror = () => this.workerFailed();
  }

  /** Whether the worker has `VideoTrackGenerator`. Asked once. */
  probe(): Promise<boolean> {
    this.probing ??= new Promise<boolean>((resolve) => {
      if (this.dead) {
        resolve(false);
        return;
      }
      this.resolveProbe = resolve;
      this.worker.postMessage({ t: "probe" }, []);
    });
    return this.probing;
  }

  open(output: FramesDecodeOutput, handlers: FramesDecodeSlotHandlers): number {
    const id = this.nextId++;
    if (this.dead) {
      handlers.onError("worker");
      return id;
    }
    this.slots.set(id, handlers);
    this.worker.postMessage({ t: "open", id, output }, []);
    return id;
  }

  /**
   * Opens a slot that writes straight into a page generator's `writable`
   * from the worker (Chrome). Null when the browser cannot transfer the
   * stream; the writable is then still the page's to use.
   */
  openWritable(
    writable: WritableStream<VideoFrame>,
    handlers: FramesDecodeSlotHandlers,
  ): number | null {
    if (this.dead) return null;
    const id = this.nextId++;
    try {
      this.worker.postMessage({ t: "open", id, output: "writable", writable }, [
        writable as unknown as Transferable,
      ]);
    } catch {
      // DataCloneError: no transferable streams here. Nothing was sent.
      return null;
    }
    this.slots.set(id, handlers);
    return id;
  }

  decode(id: number, frame: FramesDecodeInput): void {
    if (!this.slots.has(id)) return;
    const data = frame.data.slice();
    this.worker.postMessage({ t: "decode", id, frame: { ...frame, data } }, [data.buffer]);
  }

  /** Lip sync inputs of a slot: sender clock minus page clock, and audio delay, ms. */
  sync(id: number, offset: number | null, audio: number | null): void {
    if (!this.slots.has(id)) return;
    this.worker.postMessage({ t: "sync", id, offset, audio }, []);
  }

  /**
   * Close slot `id`. `onClosed` runs once the worker closed the slot's
   * writable (or the worker is gone): only then may the page stop a generator
   * the worker writes into. Stopped earlier, frames still on their way are
   * never closed, and on a phone they hold camera buffers (#2822).
   *
   * Returns a function that drops `onClosed` again, for a caller that gave up
   * waiting: the worker's answer then finds nothing to call.
   */
  close(id: number, onClosed?: () => void): () => void {
    if (!this.slots.delete(id)) {
      onClosed?.();
      return () => {};
    }
    if (onClosed) this.closing.set(id, onClosed);
    this.worker.postMessage({ t: "close", id }, []);
    return () => {
      if (this.closing.get(id) === onClosed) this.closing.delete(id);
    };
  }

  terminate(): void {
    this.slots.clear();
    this.settleClosing();
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
  }

  /** No answer will come: settle the probe and tell every slot. */
  private workerFailed(): void {
    this.dead = true;
    this.resolveProbe?.(false);
    this.resolveProbe = null;
    const slots = [...this.slots.values()];
    this.slots.clear();
    this.settleClosing();
    for (const slot of slots) slot.onError("worker");
  }

  /** The worker is gone: nothing more will be written; every waiting close may go on. */
  private settleClosing(): void {
    const waiting = [...this.closing.values()];
    this.closing.clear();
    for (const onClosed of waiting) onClosed();
  }

  private receive(message: FramesDecodeFromWorker): void {
    if (message.t === "caps") {
      this.resolveProbe?.(message.workerGenerator);
      this.resolveProbe = null;
      return;
    }
    if (message.t === "closed") {
      const onClosed = this.closing.get(message.id);
      this.closing.delete(message.id);
      onClosed?.();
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
      case "sync-report":
        slot?.onSyncReport?.(message.report);
        return;
    }
  }
}
