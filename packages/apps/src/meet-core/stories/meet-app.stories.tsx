import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { defaultCalendarLabels } from "@/calendar-core/src/calendar-labels";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { noTeamYetCopy } from "@/share-ui/share-labels";
import {
  MeetWorkspaceStoryHarness,
  STORY_UPCOMING_MEETINGS,
  type MeetWorkspaceStoryArgs,
} from "@/meet-core/stories/meet-workspace.stories.harness";

const meta = {
  title: "Features/Meet",
  component: MeetWorkspaceStoryHarness,
  render: (args) => <MeetWorkspaceStoryHarness {...args} />,
  parameters: {
    layout: "fullscreen",
    routerPath: "/meet",
    docs: {
      description: {
        component:
          "Slack-like Meet workspace (live `/meet` is MeetChatApp → MeetWorkspace; invite gates are MeetInviteGate / MeetChannelDeepLinkGate): channel sidebar, chat main, a pre-join bar with Join, and an expanded stage after join. One right rail swaps thread vs in-call chat. Call chrome is keyed to the channel that owns the session.",
      },
    },
  },
} satisfies Meta<typeof MeetWorkspaceStoryHarness>;

export default meta;

/** After join the pre-join bar stays in the parked chat surface, hidden from AT behind the stage. */
async function expectPreJoinBarParked(title: HTMLElement | null) {
  if (!title) return;
  await expect(title.closest(".meet-workspace__surface--parked")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
}
type Story = StoryObj<MeetWorkspaceStoryArgs>;

/** Chrome Default lives under Themes/Meet — join/leave call SST. */
export const Default: Story = {
  name: "Live channel call",
  args: {
    initialChannelId: "channel-general",
    initialCallLayout: "collapsed",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.meetingStarted)).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.editChannel })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.editChannel }).className).toContain(
      "meet-workspace__header-edit",
    );
    // Edit sits on the channel name, not with the call actions.
    await expect(
      canvas
        .getByRole("button", { name: meetLabels.editChannel })
        .closest(".view-header__title-suffix"),
    ).toBeTruthy();
    await expect(canvas.getByText(meetLabels.sidebarMeetings)).toBeInTheDocument();
    await expect(canvas.getByRole("img", { name: meetLabels.liveCall })).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: meetLabels.devices }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: meetLabels.disableAudio }),
    ).not.toBeInTheDocument();
    const join = canvas.getByRole("button", { name: meetLabels.join });
    await expect(join).toBeInTheDocument();
    // Join takes the Meet button's place in the header, not the bar.
    // Join takes Meet's place: the same split button, with the audio-only option.
    await expect(join.closest(".meet-workspace__header-join")).toBeTruthy();
    await expect(join.closest(".view-header")).toBeTruthy();
    await expect(
      canvas
        .getByRole("button", { name: meetLabels.startCallMenu })
        .closest(".meet-workspace__header-join"),
    ).toBeTruthy();
    await expect(join.textContent).toContain(meetLabels.join);
    await expect(canvas.queryByRole("button", { name: /^Meet$/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.joined })).not.toBeInTheDocument();
    const bar = canvasElement.querySelector(".meet-call-bar");
    expect(bar).toBeTruthy();
    await expect(
      within(bar as HTMLElement).queryByRole("img", { name: "Demo User avatar" }),
    ).not.toBeInTheDocument();
    await userEvent.click(join);
    await expectPreJoinBarParked(canvas.queryByText(meetLabels.meetingStarted));
    await expect(canvas.getByRole("button", { name: meetLabels.leave })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.joined })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: /^Meet$/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.join })).not.toBeInTheDocument();
    await expect(canvas.queryByLabelText(meetLabels.resizeCall)).not.toBeInTheDocument();
  },
};

export const TypingIndicator: Story = {
  name: "Typing indicator",
  args: {
    initialChannelId: "channel-random",
    initialCallLayout: "collapsed",
    typingByChannel: {
      "channel-random": ["ada.lovelace", "grace.hopper"],
      "channel-general": ["alan.turing"],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Selected channel resolves directory display names (main column; the parked
    // rail copy may add a second match); other channels stay silent.
    const rows = canvas.getAllByText(meetLabels.typingTwo("Ada Lovelace", "Grace Hopper"));
    await expect(rows.length).toBeGreaterThan(0);
    await expect(canvas.queryByText(meetLabels.typingOne("Alan Turing"))).not.toBeInTheDocument();
  },
};

export const IdleChannel: Story = {
  name: "Idle channel",
  args: {
    initialChannelId: "channel-random",
    initialCallLayout: "collapsed",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(meetLabels.meetingStarted)).not.toBeInTheDocument();
    const start = canvas.getByRole("button", { name: /^Meet$/ });
    await expect(start).toBeInTheDocument();
    await expect(start.closest(".meet-workspace__header-start")).toBeTruthy();
    await expect(
      start.closest(".meet-workspace__header-actions")?.querySelector(".meet-workspace__members"),
    ).toBeNull();
    await expect(canvas.queryByRole("button", { name: meetLabels.join })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.joined })).not.toBeInTheDocument();
    await userEvent.click(start);
    await expect(canvas.getByText(meetLabels.meetingStarted)).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.leave })).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.joined })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: /^Meet$/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.join })).not.toBeInTheDocument();
    await expect(canvas.queryByLabelText(meetLabels.resizeCall)).not.toBeInTheDocument();
  },
};

export const SharedWithMe: Story = {
  name: "Shared with me",
  args: {
    initialChannelId: "channel-design",
    initialCallLayout: "collapsed",
  },
};

export const UpcomingByStart: Story = {
  name: "Today's meetings by start",
  args: {
    initialChannelId: "channel-random",
    initialCallLayout: "collapsed",
    upcomingMeetings: STORY_UPCOMING_MEETINGS,
    onJoinUpcomingMeeting: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.sidebarMeetings)).toBeInTheDocument();
    const planning = canvas.getByText("Sprint planning");
    const demo = canvas.getByText("Demo");
    expect(planning.compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await expect(canvas.getByText("2:00 PM")).toBeInTheDocument();
    await expect(canvas.queryByText(/starts today at/i)).not.toBeInTheDocument();
    await userEvent.click(planning);
    await expect(args.onJoinUpcomingMeeting).toHaveBeenCalledWith("/meet?room=aaaa-bbbb-cccc");
  },
};

export const MeetingRelativeStart: Story = {
  name: "Meeting relative start",
  args: {
    initialChannelId: "meeting-standup",
    initialCallLayout: "collapsed",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "Standup" })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: /^Meet$/ })).toBeInTheDocument();
  },
};

export const NewMeetingInstant: Story = {
  name: "New meeting instant",
  args: {
    initialChannelId: "channel-random",
    initialCallLayout: "collapsed",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: meetLabels.newMeeting }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByRole("heading", { name: meetLabels.newMeeting })).toBeInTheDocument();
    await expect(body.getByLabelText(defaultCalendarLabels.eventTitleLabel)).toHaveValue("");
    await expect(body.getByRole("switch", { name: meetLabels.scheduleMeeting })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      body.queryAllByText(defaultCalendarLabels.eventStartLabel, { exact: true }),
    ).toHaveLength(0);
    await expect(body.getByText(defaultCalendarLabels.eventAttendeesLabel)).toBeInTheDocument();
    await userEvent.click(body.getByRole("switch", { name: meetLabels.scheduleMeeting }));
    await expect(
      body.getAllByText(defaultCalendarLabels.eventStartLabel, { exact: true }).length,
    ).toBeGreaterThan(0);
    await expect(body.getByText(defaultCalendarLabels.eventAttendeesLabel)).toBeInTheDocument();
  },
};

export const DirectMessage: Story = {
  name: "Direct message",
  args: {
    initialChannelId: "dm:ada.lovelace",
    initialCallLayout: "collapsed",
  },
};

/** The viewer is in no Team: the DM section says so (#1924). */
export const NoTeam: Story = {
  name: "No Team yet",
  args: {
    noTeam: true,
    initialCallLayout: "collapsed",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.findByText(noTeamYetCopy)).resolves.toBeTruthy();
  },
};

export const CallBar: Story = {
  name: "Joined call",
  args: {
    initialChannelId: "channel-design",
    initialCallLayout: "side-by-side",
    initialVideoOn: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.meetInChannel("#design"))).toBeInTheDocument();
    await expectPreJoinBarParked(canvas.queryByText(meetLabels.meetingStarted));
    await expect(canvas.queryByRole("button", { name: meetLabels.join })).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.enableVideo })).toBeInTheDocument();
    const devices = canvas.getByRole("button", { name: meetLabels.devices });
    const leave = canvas.getByRole("button", { name: meetLabels.leave });
    await expect(devices).toBeInTheDocument();
    expect(devices.compareDocumentPosition(leave) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(devices);
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByText(meetLabels.microphoneLabel)).toBeInTheDocument();
    await expect(body.getByText(meetLabels.cameraLabel)).toBeInTheDocument();
    await expect(body.getByText(meetLabels.speakerLabel)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
      expect(body.queryByText(meetLabels.microphoneLabel)).not.toBeInTheDocument();
    });
  },
};

export const CallChromeStaysOnChannel: Story = {
  name: "Call chrome stays on its channel",
  args: {
    initialChannelId: "channel-design",
    initialCallLayout: "side-by-side",
    liveCallChannelId: "channel-design",
    routeChannelId: "channel-design",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: meetLabels.leave })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();

    await userEvent.click(canvas.getByRole("button", { name: /^random/i }));
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: meetLabels.devices }),
    ).not.toBeInTheDocument();
    await expect(canvas.queryByText(meetLabels.meetingStarted)).not.toBeInTheDocument();

    await userEvent.click(canvas.getByRole("button", { name: /^Ada Lovelace/i }));
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
    await expect(canvas.queryByText(meetLabels.meetingStarted)).not.toBeInTheDocument();

    await userEvent.click(canvas.getByRole("button", { name: /^design/i }));
    await expect(canvas.getByRole("button", { name: meetLabels.leave })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
  },
};

export const ParkedCallChrome: Story = {
  name: "Parked call hides in-channel chrome",
  args: {
    initialChannelId: "channel-random",
    initialCallLayout: "side-by-side",
    liveCallChannelId: "channel-design",
    routeChannelId: "channel-random",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "random" })).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: meetLabels.devices }),
    ).not.toBeInTheDocument();
    await expect(canvas.queryByText(meetLabels.meetingStarted)).not.toBeInTheDocument();

    await userEvent.click(canvas.getByRole("button", { name: /^design/i }));
    await expect(canvas.getByRole("button", { name: meetLabels.leave })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
  },
};

export const CallBarVideo: Story = {
  name: "Joined call with video",
  args: {
    initialChannelId: "channel-design",
    initialCallLayout: "side-by-side",
    initialVideoOn: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.meetInChannel("#design"))).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.shareScreen })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
  },
};

export const CallSideBySide: Story = {
  name: "Call side by side",
  args: {
    initialChannelId: "channel-general",
    initialCallLayout: "side-by-side",
  },
};

export const CallFullscreen: Story = {
  name: "Call fullscreen",
  args: {
    initialChannelId: "channel-design",
    initialCallLayout: "fullscreen",
    initialVideoOn: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.meetInChannel("#design"))).toBeInTheDocument();
    await expect(canvas.getByText(meetLabels.chatInChannel("#design"))).toBeInTheDocument();
    await expect(canvas.getByText(meetLabels.meetingStarted)).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: /^Meet$/ })).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.devices })).toBeInTheDocument();
    await expect(canvas.getAllByRole("button", { name: "Show sidebar" }).length).toBeGreaterThan(0);
    await expect(canvas.getByRole("button", { name: /Show chat|Hide chat/ })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.chatClose })).toBeInTheDocument();
  },
};

export const KnockWaiting: Story = {
  name: "Knock waiting",
  args: {
    initialChannelId: "channel-random",
    initialCallLayout: "side-by-side",
    initialWaitingForAdmission: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Knocker side: the expanded stage shows a wait banner — channel name,
    // waiting copy, and cancel. Text queries use getAllByText because the
    // parked stage surface renders an aria-hidden copy.
    await expect(canvas.getAllByText(meetLabels.knockWaitTitle("#random")).length).toBeGreaterThan(
      0,
    );
    await expect(canvas.getAllByText(meetLabels.knockWaitHint).length).toBeGreaterThan(0);
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: meetLabels.devices }),
    ).not.toBeInTheDocument();
    const cancel = canvas.getByRole("button", { name: meetLabels.cancelRequest });
    await userEvent.click(cancel);
    // Cancel collapses the call chrome entirely (re-knock = Meet again).
    await expect(canvas.queryByText(meetLabels.knockWaitHint)).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: /^Meet$/ })).toBeInTheDocument();
  },
};

export const KnockQueue: Story = {
  name: "Knock queue",
  args: {
    initialChannelId: "channel-general",
    initialCallLayout: "side-by-side",
    initialKnockers: [
      { id: "guest-1", name: "Alex Morgan" },
      { id: "guest-2", name: "Jamie Lee" },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(meetLabels.lobbyWaiting(2))).toBeInTheDocument();
    await expect(
      canvas.getByRole("button", { name: meetLabels.admitName("Alex Morgan") }),
    ).toBeInTheDocument();
    await userEvent.click(
      canvas.getByRole("button", { name: meetLabels.admitName("Alex Morgan") }),
    );
    await expect(canvas.getByText(meetLabels.lobbyWaiting(1))).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: meetLabels.denyName("Jamie Lee") }));
    await expect(canvas.queryByText(meetLabels.lobbyWaiting(1))).not.toBeInTheDocument();
  },
};

export const AdHocKnockWaiting: Story = {
  name: "Ad-hoc knock waiting",
  args: {
    unmatchedAdHocRoom: "aaaa-bbbb-cccc",
    initialWaitingForAdmission: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // No selected channel: the visit still shows the stage knock-wait card.
    await expect(canvas.getAllByText(meetLabels.knockWaitHint).length).toBeGreaterThan(0);
    await expect(
      canvas.getByRole("button", { name: meetLabels.cancelRequest }),
    ).toBeInTheDocument();
    await expect(canvas.queryByText(meetLabels.emptyChannelMain)).not.toBeInTheDocument();
    await expect(canvasElement.querySelector(".meet-call-stage__dock")).toBeNull();
    await expect(
      canvas.queryByRole("button", { name: meetLabels.devices }),
    ).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: meetLabels.leave })).not.toBeInTheDocument();
  },
};

export const ThreadOpen: Story = {
  name: "Thread",
  args: {
    initialChannelId: "channel-general",
    initialCallLayout: "collapsed",
    initialThreadId: "msg-1",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const reply = canvas.getByText("I'll add the agenda before noon.");
    const panel = reply.closest(".chat-thread-panel");
    await expect(panel).toBeTruthy();
    await expect(
      within(panel as HTMLElement).queryByRole("button", { name: chatUiLabels.reply }),
    ).not.toBeInTheDocument();
    await expect(
      within(panel as HTMLElement).queryByRole("button", { name: chatUiLabels.edit }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.getAllByRole("button", { name: chatUiLabels.reply, hidden: true }).length,
    ).toBeGreaterThan(0);
    await expect(canvas.queryByLabelText(meetLabels.threadPeopleCount(3))).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: meetLabels.editChannel })).toBeInTheDocument();
    const channelHeader = canvas
      .getByRole("button", { name: meetLabels.editChannel })
      .closest(".view-header");
    expect(channelHeader).toBeTruthy();
    await expect(
      within(channelHeader as HTMLElement).queryByLabelText(/members/),
    ).not.toBeInTheDocument();
  },
};

export const ThreadOpenDuringCall: Story = {
  name: "Thread during call",
  args: {
    initialChannelId: "channel-general",
    initialCallLayout: "side-by-side",
    initialThreadId: "msg-1",
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByRole("button", { name: meetLabels.threadBack })).toBeInTheDocument();
    await expect(body.getAllByText(meetLabels.threadTitle).length).toBeGreaterThan(0);
    await userEvent.click(body.getByRole("button", { name: meetLabels.threadBack }));
    await expect(
      body.queryByRole("button", { name: meetLabels.threadBack }),
    ).not.toBeInTheDocument();
    await expect(body.getByText(meetLabels.chatInChannel("#general"))).toBeInTheDocument();
    await expect(body.getByRole("button", { name: meetLabels.chatClose })).toBeInTheDocument();
  },
};
