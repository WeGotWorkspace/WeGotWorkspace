import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { MeetCallStage } from "@/meet-core/src/meet-call-stage";
import { meetLabels } from "@/meet-core/src/meet-labels";
import {
  MeetCallStageStoryHarness,
  type MeetCallStageStoryArgs,
} from "@/meet-core/stories/meet-call-stage.stories.harness";
import {
  meetStoryParameters,
  storyBooleanControl,
  storyNumberControl,
} from "@/meet-core/stories/meet-story-shared";

/**
 * Expanded call chrome around `MeetCallExpanded`. Stories stub Start/Join by
 * toggling `callActive` and fixture peers — no `useMeetRtc`.
 */
const meta = {
  title: "Features/Meet/Components/MeetCallStage",
  component: MeetCallStage,
  render: (args) => <MeetCallStageStoryHarness {...args} />,
  parameters: {
    layout: "fullscreen",
    ...meetStoryParameters({
      componentDescription:
        "Expanded call chrome: light stage, peer grid or filmstrip, and a chat panel. Starting a call opens the stage. There is no collapse toggle.",
      snippet: `<MeetCallStage
  layout="fullscreen"
  channelTitle="#design"
  chat={chatColumn}
  onLayoutChange={setLayout}
  controller={controller}
  displayName="Demo User"
  hasSignedInIdentity
  participantCount={4}
/>`,
    }),
  },
  argTypes: {
    layout: {
      control: "select",
      options: ["side-by-side", "fullscreen", "collapsed"],
    },
    callActive: storyBooleanControl,
    peerCount: storyNumberControl(0, 11),
    screenShare: storyBooleanControl,
  },
} satisfies Meta<MeetCallStageStoryArgs>;

export default meta;
type Story = StoryObj<MeetCallStageStoryArgs>;

export const SideBySide: Story = {
  name: "Side by side",
  tags: ["vitest-ci"],
  args: {
    layout: "side-by-side",
    callActive: true,
    peerCount: 2,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByText("Chat will appear here.").length).toBeGreaterThan(0);
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Show sidebar" })).toBeInTheDocument();
    await expect(canvas.getAllByRole("button", { name: "Hide chat" }).length).toBeGreaterThan(0);
    await expect(canvas.queryByLabelText("Resize call stage")).not.toBeInTheDocument();
    await userEvent.click(canvas.getAllByRole("button", { name: "Hide chat" })[0]!);
    await expect(canvas.getAllByRole("button", { name: "Show chat" }).length).toBeGreaterThan(0);
    await expect(canvas.getAllByText("Chat will appear here.").length).toBeGreaterThan(0);
  },
};

export const ChatPanelClosed: Story = {
  name: "Chat panel closed",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole("button", { name: "Show chat" }).length).toBeGreaterThan(0);
    await userEvent.click(canvas.getAllByRole("button", { name: "Show chat" })[0]!);
    await expect(canvas.getAllByRole("button", { name: "Hide chat" }).length).toBeGreaterThan(0);
  },
};

export const NarrowOverlay: Story = {
  name: "Narrow overlay",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: true,
  },
  decorators: [
    (Story) => (
      <div style={{ width: 390, height: 844, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const scrim = canvasElement.querySelector(".workspace-app-layout__panel-scrim");
    await expect(scrim).toBeTruthy();
    await userEvent.click(scrim as Element);
    await expect(canvas.getAllByRole("button", { name: "Show chat" }).length).toBeGreaterThan(0);
    expect(canvasElement.querySelector(".workspace-app-layout__panel-scrim")).toBeNull();
  },
};

export const MediumOverlay: Story = {
  name: "Medium overlay",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: true,
  },
  decorators: [
    (Story) => (
      <div style={{ width: 900, height: 700, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};

export const WideFlex: Story = {
  name: "Wide flex",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: true,
  },
  decorators: [
    (Story) => (
      <div style={{ width: 1280, height: 800, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole("button", { name: "Hide chat" }).length).toBeGreaterThan(0);
  },
};

export const ScreenShare: Story = {
  name: "Screen share",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: false,
    screenShare: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const filmstrip = canvasElement.querySelector(".meet-call-stage__share-peers");
    await expect(filmstrip).toBeTruthy();
    await expect(canvasElement.querySelector(".meet-call-stage__share-main")).toBeTruthy();
    const peers = within(filmstrip as HTMLElement);
    await expect(peers.getByText("Demo User")).toBeInTheDocument();
    await expect(peers.getByText("Alex Morgan")).toBeInTheDocument();
    await expect(peers.getByText("Jamie Lee")).toBeInTheDocument();
    await expect(canvas.getByText(meetLabels.sharingScreen)).toBeInTheDocument();
  },
};

/** Our camera stopped mid-call and opening it again gave up (#2959). */
export const CameraStopped: Story = {
  name: "Camera stopped",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: false,
    cameraStopped: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.cameraStopped)).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: meetLabels.restartCamera }));
    await expect(canvas.queryByText(meetLabels.cameraStopped)).not.toBeInTheDocument();
  },
};

/** A remote person's share is paused: they switched to another app on their phone (#2938). */
export const PeerSharePaused: Story = {
  name: "Peer share paused",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: false,
    peerSharePaused: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getAllByText(meetLabels.sharePausedForViewers("Alex Morgan")).length,
    ).toBeGreaterThan(0);
  },
};

/**
 * Idle pin/mute controls are revealed on hover or focus-within; synthetic
 * pointer events do not hover, so focus the control first (the keyboard path).
 */
async function clickPeerControl(button: HTMLElement) {
  button.focus();
  await userEvent.click(button);
}

export const PinnedPeer: Story = {
  name: "Pinned peer",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
    defaultChatOpen: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await clickPeerControl(
      canvas.getByRole("button", { name: meetLabels.pinParticipant("Alex Morgan") }),
    );
    await expect(canvasElement.querySelector("[data-featured='pin']")).toBeTruthy();
    const main = canvasElement.querySelector(".meet-call-stage__share-main");
    await expect(main?.querySelector(".meet-peer-tile__display-name")).toBeNull();
    await expect(main?.querySelector(".meet-peer-tile__name")?.textContent).toBe("Alex Morgan");
    const filmstrip = canvasElement.querySelector(".meet-call-stage__share-peers");
    await expect(filmstrip?.textContent).toContain("Alex Morgan");
    await expect(filmstrip?.textContent).toContain("Demo User");
    await expect(filmstrip?.querySelector(".meet-peer-tile__display-name")).toBeNull();
    await expect(filmstrip?.textContent).toContain("Demo User");
    await expect(
      canvas.queryByRole("button", { name: meetLabels.unpinParticipant("Jamie Lee") }),
    ).not.toBeInTheDocument();

    await clickPeerControl(
      canvas.getAllByRole("button", { name: meetLabels.pinParticipant("Jamie Lee") })[0]!,
    );
    await expect(
      canvas.queryByRole("button", { name: meetLabels.unpinParticipant("Alex Morgan") }),
    ).not.toBeInTheDocument();
    await expect(
      canvasElement.querySelector(".meet-call-stage__share-main")?.textContent,
    ).toContain("Jamie Lee");

    await clickPeerControl(
      canvas.getAllByRole("button", { name: meetLabels.unpinParticipant("Jamie Lee") })[0]!,
    );
    await expect(canvasElement.querySelector(".meet-call-stage__share")).toBeNull();
    await expect(canvasElement.querySelector(".meet-call-stage__grid")).toBeTruthy();
  },
};

export const Fullscreen: Story = {
  name: "Fullscreen",
  args: {
    layout: "fullscreen",
    callActive: true,
    peerCount: 2,
  },
};

export const Collapsed: Story = {
  name: "Collapsed",
  args: {
    layout: "collapsed",
    callActive: false,
    peerCount: 2,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Start call" })).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Start call" }));
    await expect(canvas.getByRole("button", { name: "Stop preview call" })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
  },
};

const twelvePeopleDesktop = (Story: () => React.JSX.Element) => (
  <div style={{ width: 1440, height: 900, maxWidth: "100%" }}>
    <Story />
  </div>
);

const twelvePeoplePhone = (Story: () => React.JSX.Element) => (
  <div style={{ width: 390, height: 844, maxWidth: "100%" }}>
    <Story />
  </div>
);

/** A 12-person call (default room cap, #2545) on a desktop: everyone on video, in pages (#2815). */
export const TwelvePeopleDesktop: Story = {
  name: "Twelve people, desktop",
  args: { layout: "fullscreen", callActive: true, peerCount: 11, defaultChatOpen: false },
  decorators: [twelvePeopleDesktop],
};

/** Same call in the dark theme. */
export const TwelvePeopleDesktopDark: Story = {
  name: "Twelve people, desktop, dark",
  args: TwelvePeopleDesktop.args,
  decorators: [twelvePeopleDesktop],
  globals: { theme: "dark" },
};

/** A 12-person call on a phone: everyone on video, a few per page, swipe for the rest. */
export const TwelvePeoplePhone: Story = {
  name: "Twelve people, phone",
  args: { layout: "fullscreen", callActive: true, peerCount: 11, defaultChatOpen: false },
  decorators: [twelvePeoplePhone],
};

/** Same call on a phone in the dark theme. */
export const TwelvePeoplePhoneDark: Story = {
  name: "Twelve people, phone, dark",
  args: TwelvePeoplePhone.args,
  decorators: [twelvePeoplePhone],
  globals: { theme: "dark" },
};

/**
 * In a call everything is dark, also with the page in the light theme: the
 * call screen and the menus that open from its controls. The chat beside it
 * keeps the page theme.
 */
export const DesktopCallLightPage: Story = {
  name: "Desktop call, light page",
  args: {
    layout: "side-by-side",
    callActive: true,
    peerCount: 0,
    defaultChatOpen: true,
    peerMix: ["desktop", "phone", "off", "desktop", "phone"],
    selfCamera: "desktop",
  },
  decorators: [twelvePeopleDesktop],
};
