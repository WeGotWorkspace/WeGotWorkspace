import type { Meta, StoryObj } from "@storybook/react-vite";
import { MeetCallStage } from "@/meet-core/src/meet-call-stage";
import {
  MeetCallStageStoryHarness,
  type MeetCallStageStoryArgs,
} from "@/meet-core/stories/meet-call-stage.stories.harness";
import { meetStoryParameters, storyNumberControl } from "@/meet-core/stories/meet-story-shared";

/**
 * The call stage at a phone size: two columns of 4:5 tiles that scroll, at
 * most the tile budget of tiles (6: two full rows and a partial one), one
 * overflow tile with an avatar stack for everyone else (their video paused,
 * voices on), and the self view small over the grid. Layout only, for design.
 */
const meta = {
  title: "Features/Meet/Phone call grid",
  component: MeetCallStage,
  render: (args) => <MeetCallStageStoryHarness {...args} />,
  parameters: {
    layout: "fullscreen",
    ...meetStoryParameters({
      componentDescription:
        "Phone call grid: 4:5 tiles in two columns, overflow tile with an avatar stack, self view as a small picture.",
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

export const ThreePeople: Story = { name: "3 people", args: { ...base, peerCount: 2 } };
export const SixPeople: Story = { name: "6 people", args: { ...base, peerCount: 5 } };
export const TenPeople: Story = { name: "10 people", args: { ...base, peerCount: 9 } };
export const TwelvePeople: Story = { name: "12 people", args: { ...base, peerCount: 11 } };
