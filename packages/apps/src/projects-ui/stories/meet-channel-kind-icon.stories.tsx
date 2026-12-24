import type { Meta, StoryObj } from "@storybook/react-vite";
import { MeetChannelKindIcon } from "@/projects-ui/src/meet-channel-kind-icon";
import type { MeetChannel } from "@/lib/models/meet-types";

const base: MeetChannel = { id: "c", name: "general", kind: "channel", scope: "personal" };

const meta = {
  title: "Projects/Meet Channel Kind Icon",
  component: MeetChannelKindIcon,
  tags: ["autodocs"],
  args: { channel: base },
} satisfies Meta<typeof MeetChannelKindIcon>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A named channel: a hash. */
export const Channel: Story = {};

/** A Team's chat: the people mark. */
export const TeamChat: Story = {
  args: { channel: { ...base, scope: "group", groupSlug: "team" } },
};

/** A meeting: the calendar mark. */
export const Meeting: Story = { args: { channel: { ...base, kind: "meeting" } } };

/** Every kind side by side, as in the Meet sidebar and the notification rows. */
export const Kinds: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 12 }}>
      <MeetChannelKindIcon channel={base} />
      <MeetChannelKindIcon channel={{ ...base, scope: "group", groupSlug: "team" }} />
      <MeetChannelKindIcon channel={{ ...base, kind: "meeting" }} />
    </div>
  ),
};
