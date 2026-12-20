import type { Meta, StoryObj } from "@storybook/react-vite";
import { MeetCallStage } from "@/meet-core/src/meet-call-stage";
import {
  MeetCallStageStoryHarness,
  type MeetCallStageStoryArgs,
} from "@/meet-core/stories/meet-call-stage.stories.harness";
import { storyPeerKinds, type StoryPeerKind } from "@/meet-core/stories/meet-peer-mix.fixtures";
import { meetStoryParameters, storyNumberControl } from "@/meet-core/stories/meet-story-shared";

/**
 * The call stage at a phone size (Wouter's mockups): the whole call screen
 * dark in both themes, two columns of 2:3 tiles that scroll with video zoomed
 * to fill, at most the tile budget of tiles (6), one overflow tile with an
 * avatar stack for everyone else (their video paused, voices on), and the self
 * view as the call's draggable picture, shaped like the camera. People send a
 * live test picture (phone or desktop shape) or have their camera off.
 */
const meta = {
  title: "Features/Meet/Phone call grid",
  component: MeetCallStage,
  render: (args) => <MeetCallStageStoryHarness {...args} />,
  parameters: {
    layout: "fullscreen",
    ...meetStoryParameters({
      componentDescription:
        "Phone call stage: the whole call screen dark in both themes, 2:3 tiles in two columns, overflow tile with an avatar stack, self view as the draggable picture shaped like the camera.",
    }),
  },
  globals: {
    viewport: { value: "mobile1", isRotated: false },
  },
  argTypes: {
    peerCount: storyNumberControl(0, 11),
  },
} satisfies Meta<MeetCallStageStoryArgs>;

export default meta;
type Story = StoryObj<MeetCallStageStoryArgs>;

const base = { layout: "fullscreen", callActive: true, defaultChatOpen: false } as const;

/** Mostly phones, one desktop, one camera off: the mix of a real call. */
const MIX: StoryPeerKind[] = ["phone", "desktop", "off", "phone", "phone", "phone"];
const five = { ...base, peerMix: storyPeerKinds(MIX, 4), selfCamera: "phone" as const };
const twelve = { ...base, peerMix: storyPeerKinds(MIX, 11), selfCamera: "phone" as const };
const dark = { theme: "dark", viewport: { value: "mobile1", isRotated: false } };

export const FivePeople: Story = { name: "5 people", args: five };
export const FivePeopleDark: Story = { name: "5 people, dark mode", args: five, globals: dark };
export const TwelvePeople: Story = { name: "12 people", args: twelve };
export const TwelvePeopleDark: Story = {
  name: "12 people, dark mode",
  args: twelve,
  globals: dark,
};
/** The self view follows the camera: a laptop camera gives a landscape picture. */
export const FivePeopleLaptopCamera: Story = {
  name: "5 people, landscape self camera",
  args: { ...five, selfCamera: "desktop" },
};
export const ThreePeopleCamerasOff: Story = {
  name: "3 people, cameras off",
  args: { ...base, peerCount: 2 },
};
