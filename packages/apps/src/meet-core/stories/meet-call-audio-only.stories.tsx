import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { MeetCallAudioOnly } from "@/meet-core/src/meet-call-audio-only";
import { meetStoryParameters } from "@/meet-core/stories/meet-story-shared";
import { MeetStoryScope } from "@/meet-core/stories/meet-story-scope";

const meta = {
  title: "Features/Meet/Components/MeetCallAudioOnly",
  component: MeetCallAudioOnly,
  parameters: meetStoryParameters({
    componentDescription:
      "People beyond the visible-tile limit (#2465): one tile with their avatars and “+N audio only”. Opening it lists them with a pin button.",
  }),
  render: (args) => (
    <MeetStoryScope variant="in-call">
      <div className="h-80 w-full max-w-3xl p-4">
        <div className="meet-call-stage h-full">
          <ul className="meet-call-stage__grid h-full" data-columns="2">
            <li className="meet-call-stage__grid-item">
              <MeetCallAudioOnly {...args} />
            </li>
          </ul>
        </div>
      </div>
    </MeetStoryScope>
  ),
  args: {
    onPin: fn(),
    people: [
      { id: "bram", name: "Bram Peters", speaking: false, micOn: true },
      { id: "eva", name: "Eva Jansen", speaking: false, micOn: false },
    ],
  },
} satisfies Meta<typeof MeetCallAudioOnly>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Opening the tile lists everyone on audio only; pinning one asks for their video. */
export const Listening: Story = {
  tags: ["vitest-ci"],
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const chip = canvas.getByRole("button", { name: "+2 audio only" });
    await expect(chip).toHaveTextContent("+2 audio only");
    await expect(chip.classList).not.toContain("meet-audio-only--speaking");
    await userEvent.click(chip);
    const page = within(canvasElement.ownerDocument.body);
    await waitFor(() => expect(page.getByText("Muted")).toBeVisible());
    await userEvent.click(page.getByRole("button", { name: "Pin Bram Peters" }));
    await expect(args.onPin).toHaveBeenCalledWith("bram");
  },
};

/** Someone on audio only talks: the tile shows them first, with the speaking ring. */
export const SomeoneSpeaking: Story = {
  name: "Someone speaking",
  tags: ["vitest-ci"],
  args: {
    people: [
      { id: "bram", name: "Bram Peters", speaking: false, micOn: true },
      { id: "ada", name: "Ada Lovelace", speaking: true, micOn: true },
      { id: "eva", name: "Eva Jansen", speaking: false, micOn: true },
      { id: "daan", name: "Daan de Vries", speaking: false, micOn: true },
    ],
  },
  play: async ({ canvasElement }) => {
    const chip = within(canvasElement).getByRole("button", { name: "+4 audio only" });
    await expect(chip.classList).toContain("meet-audio-only--speaking");
    await expect(chip.querySelectorAll(".meet-audio-only__avatar")).toHaveLength(3);
  },
};
