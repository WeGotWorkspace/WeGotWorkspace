import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { MeetPeerTile } from "@/meet-core/src/meet-peer-tile";
import {
  meetStoryParameters,
  STORY_NOOP,
  storyBooleanControl,
  storyTextControl,
} from "@/meet-core/stories/meet-story-shared";
import { MeetStoryScope } from "@/meet-core/stories/meet-story-scope";

const meta = {
  title: "Features/Meet/Components/MeetPeerTile",
  component: MeetPeerTile,
  parameters: meetStoryParameters(),
  render: (args) => (
    <MeetStoryScope variant="in-call">
      <div className="h-80 w-full max-w-3xl p-4">
        <div className="meet-call-stage h-full">
          <ul className="meet-call-stage__grid h-full" data-columns="1">
            <li className="meet-call-stage__grid-item">
              <MeetPeerTile {...args} />
            </li>
          </ul>
        </div>
      </div>
    </MeetStoryScope>
  ),
  argTypes: {
    name: storyTextControl,
    compact: storyBooleanControl,
  },
} satisfies Meta<typeof MeetPeerTile>;

export default meta;
type Story = StoryObj<typeof MeetPeerTile>;

export const NoVideo: Story = {
  name: "No video",
  args: {
    name: "Alex Morgan",
    stream: null,
    compact: false,
    spotlight: true,
    disclosedMedia: { camera: true, mic: true },
    onMuteParticipant: STORY_NOOP,
  },
};

/**
 * A peer that cannot connect: the avatar with the status under it, on dark media
 * paper with no edge. Name tag and pin/mute are the larger sizes.
 */
export const Unreachable: Story = {
  name: "Unreachable",
  tags: ["vitest-ci"],
  args: {
    name: "Alex Morgan",
    stream: null,
    caption: "Can't connect to Alex Morgan",
    disclosedMedia: { camera: false, mic: false },
    onMuteParticipant: STORY_NOOP,
  },
  play: async ({ canvasElement }) => {
    const tile = canvasElement.querySelector<HTMLElement>(".meet-peer-tile")!;
    const avatar = tile
      .querySelector(".meet-peer-tile__fill .user-avatar")!
      .getBoundingClientRect();
    const caption = tile.querySelector(".meet-peer-tile__caption")!.getBoundingClientRect();
    await expect(caption.top).toBeGreaterThanOrEqual(avatar.bottom);
    await expect(getComputedStyle(tile).borderTopWidth).toBe("0px");
    await expect(getComputedStyle(tile).backgroundColor).toBe(
      getComputedStyle(tile.querySelector(".meet-peer-tile__fill")!).backgroundColor,
    );
    await expect(tile.querySelector(".meet-peer-tile__name")?.classList).toContain("tag--size-lg");
    for (const control of tile.querySelectorAll<HTMLElement>(".meet-peer-tile__control")) {
      await expect(control.getBoundingClientRect().height).toBe(32);
    }
  },
};

export const CompactStrip: Story = {
  name: "Compact strip",
  args: {
    name: "Jamie Lee",
    stream: null,
    compact: true,
    disclosedMedia: { camera: true, mic: true },
    onMuteParticipant: STORY_NOOP,
  },
};

export const Speaking: Story = {
  name: "Speaking",
  args: {
    name: "Alex Morgan",
    stream: null,
    speaking: true,
    disclosedMedia: { camera: true, mic: true },
    onMuteParticipant: STORY_NOOP,
  },
};

export const SelfLive: Story = {
  name: "Self mic on",
  args: {
    name: "You",
    stream: null,
    self: true,
    compact: true,
    micOn: true,
    onToggleMic: STORY_NOOP,
  },
};

export const SelfMuted: Story = {
  name: "Self mic off",
  args: {
    name: "You",
    stream: null,
    self: true,
    compact: true,
    micOn: false,
    onToggleMic: STORY_NOOP,
  },
};

export const PeerMuted: Story = {
  name: "Peer muted",
  args: {
    name: "Jamie Lee",
    stream: null,
    compact: true,
    disclosedMedia: { camera: true, mic: false },
    onMuteParticipant: STORY_NOOP,
  },
};

/**
 * A camera that draws for `liveMs`, then stops drawing while its track stays
 * live: what a locked phone sends (#3027).
 */
function useFreezingCamera(liveMs: number): MediaStream | null {
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const context = canvas.getContext("2d");
    if (!context || typeof canvas.captureStream !== "function") return;
    const next = canvas.captureStream(30);
    const started = performance.now();
    let frameId = 0;
    const draw = (at: number) => {
      const x = ((at - started) / 4) % canvas.width;
      context.fillStyle = "#20223a";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#4f7cff";
      context.fillRect(x, 140, 80, 80);
      if (at - started < liveMs) frameId = requestAnimationFrame(draw);
    };
    frameId = requestAnimationFrame(draw);
    setStream(next);
    return () => {
      cancelAnimationFrame(frameId);
      next.getTracks().forEach((track) => track.stop());
    };
  }, [liveMs]);
  return stream;
}

function FrozenVideoTile() {
  const stream = useFreezingCamera(1000);
  return (
    <MeetStoryScope variant="in-call">
      <div className="h-80 w-full max-w-3xl p-4">
        <div className="meet-call-stage h-full">
          <ul className="meet-call-stage__grid h-full" data-columns="1">
            <li className="meet-call-stage__grid-item">
              <MeetPeerTile
                name="Alex Morgan"
                userId="alex"
                remoteId="alex"
                stream={stream}
                spotlight
                disclosedMedia={{ camera: true, mic: true }}
                onMuteParticipant={STORY_NOOP}
              />
            </li>
          </ul>
        </div>
      </div>
    </MeetStoryScope>
  );
}

/**
 * Video on, but the frames stopped (a locked phone, #3027): after about three
 * seconds the tile shows the same avatar as camera off, not the frozen frame.
 */
export const FrozenVideo: Story = {
  name: "Frozen video",
  tags: ["vitest-ci"],
  args: { name: "Alex Morgan", stream: null },
  render: () => <FrozenVideoTile />,
  play: async ({ canvasElement }) => {
    const tile = canvasElement.querySelector<HTMLElement>(".meet-peer-tile")!;
    // Live first: the first frame replaces the avatar with the picture.
    await waitFor(() => expect(tile.querySelector(".meet-peer-tile__fill")).toBeNull(), {
      timeout: 4000,
    });
    // Then the frames stop, and the avatar comes back.
    await waitFor(
      () => expect(tile.querySelector(".meet-peer-tile__fill .user-avatar")).not.toBeNull(),
      { timeout: 8000 },
    );
    await expect(tile.querySelector(".meet-peer-tile__fill .meet-peer-tile__caption")).toBeNull();
  },
};
