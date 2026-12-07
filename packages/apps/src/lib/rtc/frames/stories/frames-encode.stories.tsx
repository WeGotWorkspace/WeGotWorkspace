import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import type { FramesCapturePath } from "@/lib/rtc/frames/frames-capture";
import { FramesEncodeClient, type FramesEncodePort } from "@/lib/rtc/frames/frames-encode-client";
import { createFramesEncodeHost } from "@/lib/rtc/frames/frames-encode-host";
import { FramesLinkOut, type FramesSendChannel } from "@/lib/rtc/frames/frames-link-out";
import { FramesReassembler } from "@/lib/rtc/frames/frames-reassembler";

/**
 * Browser test for #2632: a real `VideoEncoder` encodes a moving canvas
 * through each capture path the browser has, the frames go out through a
 * per-link sender (#2631), and a real `VideoDecoder` decodes them back.
 *
 * The encode host runs behind a `MessageChannel` here, so frames and pieces
 * are really transferred. The codec worker that hosts it comes with #2633.
 */

const FRAMES = 30;

type RoundTrip = {
  path: FramesCapturePath;
  encoded: number;
  keys: number;
  decoded: number;
  layers: number[];
  width: number;
  height: number;
  scalabilityMode: string | null;
  encodeMsP90: number | null;
};

function movingCanvas(): { track: MediaStreamTrack; stop(): void } {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d");
  let tick = 0;
  const draw = (): void => {
    if (!context) return;
    context.fillStyle = "#123";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#fc0";
    context.fillRect((tick * 17) % 1180, (tick * 7) % 620, 100, 100);
    tick += 1;
  };
  let frame = 0;
  const loop = (): void => {
    draw();
    frame = window.requestAnimationFrame(loop);
  };
  loop();
  const [track] = canvas.captureStream(30).getVideoTracks();
  return {
    track,
    stop() {
      window.cancelAnimationFrame(frame);
      track.stop();
    },
  };
}

function openChannel(): FramesSendChannel & { sent: ArrayBuffer[] } {
  const sent: ArrayBuffer[] = [];
  return { readyState: "open", bufferedAmount: 0, sent, send: (data) => sent.push(data) };
}

async function roundTrip(path: FramesCapturePath): Promise<RoundTrip> {
  const channel = new MessageChannel();
  const host = createFramesEncodeHost((message, transfer) =>
    channel.port2.postMessage(message, transfer ?? []),
  );
  channel.port2.onmessage = (event) => host.handle(event.data);
  channel.port1.start();
  const client = new FramesEncodeClient(channel.port1 as unknown as FramesEncodePort);

  const keyChannel = openChannel();
  const deltaChannel = openChannel();
  const link = new FramesLinkOut({
    keyChannel,
    deltaChannel,
    stream: 3,
    askKey: () => undefined,
  });
  link.start(performance.now());
  const reassembler = new FramesReassembler();
  reassembler.announce(3);

  const result: RoundTrip = {
    path,
    encoded: 0,
    keys: 0,
    decoded: 0,
    layers: [0, 0, 0],
    width: 0,
    height: 0,
    scalabilityMode: null,
    encodeMsP90: null,
  };
  const decoder = new VideoDecoder({
    output(frame) {
      result.decoded += 1;
      result.width = frame.codedWidth;
      result.height = frame.codedHeight;
      frame.close();
    },
    error(error) {
      throw error;
    },
  });
  decoder.configure({ codec: "vp8", optimizeForLatency: true });

  const camera = movingCanvas();
  const stream = client.open({
    onFrame(frame) {
      result.encoded += 1;
      if (frame.key) result.keys += 1;
      result.layers[frame.layer] += 1;
      link.send(frame, performance.now());
      for (const piece of [...keyChannel.sent.splice(0), ...deltaChannel.sent.splice(0)]) {
        const whole = reassembler.push(piece, performance.now());
        if (!whole) continue;
        decoder.decode(
          new EncodedVideoChunk({
            type: whole.key ? "key" : "delta",
            timestamp: whole.seq,
            data: whole.data,
          }),
        );
      }
    },
  });
  const ready = await stream.ready;
  result.scalabilityMode = ready?.scalabilityMode ?? null;
  stream.attach(camera.track, path);
  await waitFor(() => expect(result.encoded).toBeGreaterThanOrEqual(FRAMES), { timeout: 10_000 });
  result.encodeMsP90 = (await stream.stats())?.encodeMsP90 ?? null;
  stream.stop();
  camera.stop();
  await decoder.flush();
  decoder.close();
  client.close();
  host.close();
  channel.port1.close();
  channel.port2.close();
  return result;
}

function FramesEncodeRoundTrip() {
  return (
    <section aria-label="Frames encode round trip">
      <p data-testid="frames-encode-status">Encoding a test pattern…</p>
    </section>
  );
}

const meta = {
  title: "Lib/RTC/Frames encode round trip",
  component: FramesEncodeRoundTrip,
  tags: ["vitest-ci"],
  parameters: { layout: "padded" },
} satisfies Meta<typeof FramesEncodeRoundTrip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EncodeAndDecodeBack: Story = {
  play: async ({ canvasElement }) => {
    const status = canvasElement.querySelector('[data-testid="frames-encode-status"]');
    const paths: FramesCapturePath[] = [];
    if (
      typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor ===
      "function"
    ) {
      paths.push("processor-main");
    }
    if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) paths.push("hidden-video");
    await expect(paths.length).toBeGreaterThan(0);

    for (const path of paths) {
      const result = await roundTrip(path);
      if (status) status.textContent = JSON.stringify(result);
      await expect(result.keys).toBeGreaterThanOrEqual(1);
      // Every frame that went out decodes: nothing was paced away on an idle link.
      await expect(result.decoded).toBe(result.encoded);
      await expect([result.width, result.height]).toEqual([960, 540]);
      await expect(result.encodeMsP90).not.toBeNull();
      if (result.scalabilityMode === "L1T3") {
        await expect(result.layers[1] + result.layers[2]).toBeGreaterThan(0);
      }
    }
  },
};
