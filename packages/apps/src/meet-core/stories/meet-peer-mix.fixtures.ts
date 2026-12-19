import { useEffect, useState } from "react";
import { STORY_MEET_ROOM_PEERS } from "@/meet-core/stories/meet-pane-stories.fixtures";

/**
 * Story-only participant mix: what each remote person sends.
 * - `phone`: camera on, portrait 9:16 video
 * - `desktop`: camera on, landscape 16:9 video
 * - `off`: camera off (avatar)
 * - `reconnecting` / `unreachable`: no video, status caption under the avatar
 * - `screen`: shares a 16:10 screen (it takes the big area for everyone)
 */
export type StoryPeerKind = "phone" | "desktop" | "off" | "reconnecting" | "unreachable" | "screen";

type StoryPicture = "phone" | "desktop" | "screen";

const SIZE: Record<StoryPicture, { w: number; h: number; hue: number }> = {
  phone: { w: 360, h: 640, hue: 28 },
  desktop: { w: 640, h: 360, hue: 215 },
  screen: { w: 960, h: 600, hue: 150 },
};

const PICTURE_TITLE: Record<StoryPicture, string> = {
  phone: "Phone 9:16",
  desktop: "Desktop 16:9",
  screen: "Shared screen 16:10",
};

const pictureOf = (kind: StoryPeerKind): StoryPicture | null =>
  kind === "phone" || kind === "desktop" || kind === "screen" ? kind : null;

/** Repeat a short pattern up to `count` remote people (name pool: `STORY_MEET_ROOM_PEERS`). */
export function storyPeerKinds(pattern: StoryPeerKind[], count: number): StoryPeerKind[] {
  return Array.from({ length: count }, (_, i) => pattern[i % pattern.length]!);
}

/** Moving test picture so a tile is visibly "live" and its aspect ratio is obvious. */
function drawStream(kind: StoryPicture, label: string): MediaStream | null {
  const { w, h, hue } = SIZE[kind];
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx || typeof canvas.captureStream !== "function") return null;
  let frame = 0;
  const paint = () => {
    frame += 1;
    ctx.fillStyle = `hsl(${hue + ((frame / 6) % 40)} 45% 28%)`;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = `hsl(${hue} 70% 62%)`;
    const r = Math.min(w, h) * 0.12;
    const x = r + ((Math.sin(frame / 30) + 1) / 2) * (w - 2 * r);
    const y = r + ((Math.cos(frame / 41) + 1) / 2) * (h - 2 * r);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = `${Math.round(Math.min(w, h) / 12)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(PICTURE_TITLE[kind], w / 2, h / 2);
    ctx.fillText(label, w / 2, h / 2 + Math.min(w, h) / 9);
  };
  paint();
  const timer = window.setInterval(paint, 66);
  const stream = canvas.captureStream(15);
  stream.addEventListener("inactive", () => window.clearInterval(timer));
  stream.getTracks().forEach((track) => {
    const stop = track.stop.bind(track);
    track.stop = () => {
      window.clearInterval(timer);
      stop();
    };
  });
  return stream;
}

/** One live test stream per camera-on person; stopped on unmount or when the mix changes. */
/** The story's own camera: a test picture of a phone (portrait) or laptop (landscape) camera. */
export function useStorySelfCamera(kind: "phone" | "desktop" | undefined): MediaStream | null {
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    if (!kind) {
      setStream(null);
      return;
    }
    const made = drawStream(kind, "You");
    setStream(made);
    return () => made?.getTracks().forEach((t) => t.stop());
  }, [kind]);
  return stream;
}

export function useStoryMixStreams(kinds: StoryPeerKind[] | undefined): (MediaStream | null)[] {
  const key = kinds?.join(",") ?? "";
  const [streams, setStreams] = useState<(MediaStream | null)[]>([]);
  useEffect(() => {
    if (!kinds) {
      setStreams([]);
      return;
    }
    const made = kinds.map((kind, i) => {
      const picture = pictureOf(kind);
      return picture
        ? drawStream(picture, STORY_MEET_ROOM_PEERS[i % STORY_MEET_ROOM_PEERS.length]!.name)
        : null;
    });
    setStreams(made);
    return () => made.forEach((s) => s?.getTracks().forEach((t) => t.stop()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return streams;
}

export function storyMixPeers(kinds: StoryPeerKind[], streams: (MediaStream | null)[]) {
  return kinds.map((kind, i) => {
    const base = STORY_MEET_ROOM_PEERS[i % STORY_MEET_ROOM_PEERS.length]!;
    const live = kind === "phone" || kind === "desktop";
    const screen = kind === "screen";
    const down = kind === "reconnecting" || kind === "unreachable";
    return {
      ...base,
      id: `peer-${i + 1}`,
      stream: live || screen ? (streams[i] ?? null) : null,
      connectionState: (kind === "unreachable"
        ? "failed"
        : kind === "reconnecting"
          ? "connecting"
          : "connected") as RTCPeerConnectionState,
      remoteMedia: { camera: live, mic: !down },
      disclosedMedia: { camera: live, mic: !down, screen },
    };
  });
}

export function storyMixCaptions(kinds: StoryPeerKind[]): Record<string, string> {
  const out: Record<string, string> = {};
  kinds.forEach((kind, i) => {
    const name = STORY_MEET_ROOM_PEERS[i % STORY_MEET_ROOM_PEERS.length]!.name;
    if (kind === "reconnecting") out[`peer-${i + 1}`] = `Reconnecting to ${name}…`;
    if (kind === "unreachable") out[`peer-${i + 1}`] = `Can't connect to ${name}`;
  });
  return out;
}
