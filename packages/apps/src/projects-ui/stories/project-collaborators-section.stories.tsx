import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ProjectCollaboratorsSection } from "@/projects-ui/src/project-collaborators-section";

const people = {
  list: [
    {
      username: "gst-abc123",
      displayName: "Gina Outside",
      origin: "guest",
      addedBy: "alice",
      addedAt: "2026-12-10T09:00:00Z",
      status: "accepted",
      email: "gina@outside.example",
    },
    {
      username: "gst-def456",
      displayName: "hugo@outside.example",
      origin: "guest",
      addedBy: "alice",
      addedAt: "2026-12-12T09:00:00Z",
      status: "invited",
      email: "hugo@outside.example",
    },
  ],
};

const meta: Meta<typeof ProjectCollaboratorsSection> = {
  title: "Projects/Project Collaborators Section",
  component: ProjectCollaboratorsSection,
  args: { projectId: "01storyproject0000000000000" },
  // The section reads the Project's people through fetch; put the real one back afterwards.
  beforeEach: () => {
    const previous = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(JSON.stringify(people), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )) as typeof globalThis.fetch;
    return () => {
      globalThis.fetch = previous;
    };
  },
};

export default meta;
type Story = StoryObj<typeof ProjectCollaboratorsSection>;

/** People from outside on one Project: one signed in, one still invited. */
export const WithPeople: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Gina Outside")).toBeTruthy();
    await expect(canvas.getAllByText("hugo@outside.example").length).toBeGreaterThan(0);
  },
};
