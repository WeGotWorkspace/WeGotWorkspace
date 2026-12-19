import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { storyPeerKinds, type StoryPeerKind } from "@/meet-core/stories/meet-peer-mix.fixtures";
import {
  MeetWorkspaceStoryHarness,
  type MeetWorkspaceStoryArgs,
} from "@/meet-core/stories/meet-workspace.stories.harness";

/**
 * The call inside the whole Meet app (the same `MeetWorkspace` the `/meet`
 * route renders: sidebar with the channel list, channel header, chat panel),
 * at real window sizes. People send moving test pictures: phone cameras are
 * portrait, laptop cameras landscape. The page is in the light theme; the call
 * is dark. Stories that minimise the call mount the suite call store, so the
 * suite's own mini-player shows.
 */
const meta = {
  title: "Features/Meet/Meet app/Call in context",
  component: MeetWorkspaceStoryHarness,
  render: (args) => <MeetWorkspaceStoryHarness {...args} />,
  parameters: {
    layout: "fullscreen",
    routerPath: "/meet",
  },
  args: {
    initialChannelId: "channel-design",
    initialCallLayout: "side-by-side",
    selfCamera: "desktop",
  },
} satisfies Meta<MeetWorkspaceStoryArgs>;

export default meta;
type Story = StoryObj<MeetWorkspaceStoryArgs>;

const MIX: StoryPeerKind[] = ["desktop", "phone", "off", "phone", "desktop"];
/** Remote people for a call of `total` (you included). */
const people = (total: number) => storyPeerKinds(MIX, total - 1);

const desktop = { viewport: { value: "desktop1440", isRotated: false } };
const laptop = { viewport: { value: "laptop1280", isRotated: false } };
const phone = { viewport: { value: "phone390", isRotated: false } };

/** Pin buttons show on hover or focus; focus first, as the keyboard does. */
async function pin(canvasElement: HTMLElement, name: string) {
  const canvas = within(canvasElement);
  const [button] = await canvas.findAllByRole("button", {
    name: meetLabels.pinParticipant(name),
  });
  button!.focus();
  await userEvent.click(button!);
}

async function clickFirst(canvasElement: HTMLElement, name: string) {
  const [button] = await within(canvasElement).findAllByRole("button", { name });
  await userEvent.click(button!);
}

/**
 * A story mounts straight into the call, which leaves the chat panel open; on
 * a phone, joining keeps it closed. Close it to show the call as joined.
 */
async function joinedOnPhone(canvasElement: HTMLElement) {
  await clickFirst(canvasElement, meetLabels.toggleChatHide);
}

// Desktop, 1440 × 900

export const Desktop5: Story = {
  name: "Desktop 1440: 5 people next to the chat",
  args: { peerMix: people(5) },
  globals: desktop,
};

export const Desktop12: Story = {
  name: "Desktop 1440: 12 people next to the chat",
  args: { peerMix: people(12) },
  globals: desktop,
};

export const Desktop12ChatClosed: Story = {
  name: "Desktop 1440: 12 people, chat closed",
  args: { peerMix: people(12) },
  globals: desktop,
  play: async ({ canvasElement }) => {
    await clickFirst(canvasElement, meetLabels.toggleChatHide);
  },
};

/** Jamie Lee sends a portrait phone camera: in the landscape stage it shows whole on the dark stage. */
export const DesktopPinned: Story = {
  name: "Desktop 1440: someone pinned",
  args: { peerMix: people(5) },
  globals: desktop,
  play: async ({ canvasElement }) => {
    await pin(canvasElement, "Jamie Lee");
  },
};

export const DesktopScreenShare: Story = {
  name: "Desktop 1440: screen share",
  args: { peerMix: ["screen", "desktop", "phone", "off"] },
  globals: desktop,
};

/** The call goes on in #design while the user reads #random: the suite mini-player. */
export const DesktopMinimized: Story = {
  name: "Desktop 1440: call minimized, browsing another channel",
  args: {
    peerMix: people(5),
    initialChannelId: "channel-random",
    liveCallChannelId: "channel-design",
    routeChannelId: "channel-random",
    suiteCall: true,
  },
  globals: desktop,
};

export const Desktop12Dark: Story = {
  name: "Desktop 1440: 12 people next to the chat, dark theme",
  args: { peerMix: people(12) },
  globals: { ...desktop, theme: "dark" },
};

// Laptop, 1280 × 800

/** Next to the chat the grid fits 7 per page here, so people 8 and 9 are on page 2. */
export const Laptop9: Story = {
  name: "Laptop 1280: 9 people next to the chat",
  args: { peerMix: people(9) },
  globals: laptop,
};

// Phone, 390 × 844

export const Phone5: Story = {
  name: "Phone 390: in a call, 5 people",
  args: { peerMix: people(5), selfCamera: "phone" },
  globals: phone,
  play: async ({ canvasElement }) => {
    await joinedOnPhone(canvasElement);
  },
};

export const Phone12Scrolled: Story = {
  name: "Phone 390: in a call, 12 people, scrolled partway",
  args: { peerMix: people(12), selfCamera: "phone" },
  globals: phone,
  play: async ({ canvasElement }) => {
    await joinedOnPhone(canvasElement);
    await waitFor(() => {
      const grid = canvasElement.querySelector<HTMLElement>(".meet-call-phone__grid");
      if (!grid || grid.scrollHeight <= grid.clientHeight) throw new Error("grid not ready");
      grid.scrollTop = Math.round((grid.scrollHeight - grid.clientHeight) * 0.45);
    });
  },
};

/** Alex Morgan sends a landscape laptop camera: on the portrait phone stage it shows whole. */
export const PhonePinned: Story = {
  name: "Phone 390: someone pinned",
  args: { peerMix: people(5), selfCamera: "phone" },
  globals: phone,
  play: async ({ canvasElement }) => {
    await joinedOnPhone(canvasElement);
    await pin(canvasElement, "Alex Morgan");
  },
};

export const PhoneChatOpen: Story = {
  name: "Phone 390: chat open over the call",
  args: { peerMix: people(5), selfCamera: "phone" },
  globals: phone,
  play: async ({ canvasElement }) => {
    await joinedOnPhone(canvasElement);
    await clickFirst(canvasElement, meetLabels.toggleChatShow);
  },
};

/**
 * The call goes on in #design while the user is in the channel list (it
 * opens over #random on a phone): the suite mini-player.
 */
export const PhoneMinimized: Story = {
  name: "Phone 390: call minimized, in the channel list",
  args: {
    peerMix: people(5),
    selfCamera: "phone",
    initialChannelId: "channel-random",
    liveCallChannelId: "channel-design",
    routeChannelId: "channel-random",
    suiteCall: true,
  },
  globals: phone,
};
