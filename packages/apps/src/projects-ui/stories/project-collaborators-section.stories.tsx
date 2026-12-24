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
  // The section reads the Project's people through the signed-in API client: give it a
  // stored session and a fetch that answers, and put both back afterwards.
  beforeEach: () => {
    const session = {
      "wgw.api.access_token": "story",
      "wgw.api.session_kind": "member",
      "wgw.api.access_expires_at": String(Date.now() + 3_600_000),
    };
    const stored = Object.keys(session).map((key) => [key, localStorage.getItem(key)] as const);
    for (const [key, value] of Object.entries(session)) localStorage.setItem(key, value);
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
      for (const [key, value] of stored) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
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
