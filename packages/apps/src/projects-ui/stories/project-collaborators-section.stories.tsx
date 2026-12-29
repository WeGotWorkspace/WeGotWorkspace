import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ProjectCollaboratorsSection } from "@/projects-ui/src/project-collaborators-section";

const projectId = "01storyproject0000000000000";

const collaborators = [
  {
    id: "c1",
    projectId,
    username: "gst-abc123",
    displayName: "Gina Outside",
    origin: "guest",
    addedBy: "alice",
    addedAt: "2026-12-10T09:00:00Z",
    status: "accepted",
    email: "gina@outside.example",
  },
  {
    id: "c2",
    projectId,
    username: "gst-def456",
    displayName: "hugo@outside.example",
    origin: "guest",
    addedBy: "alice",
    addedAt: "2026-12-12T09:00:00Z",
    status: "invited",
    email: "hugo@outside.example",
  },
];

/** An unsigned access token whose subject is the JMAP account (`alice`). */
const storyToken = `e30.${btoa(JSON.stringify({ sub: "alice" })).replace(/=+$/, "")}.story`;

/** Answers the section's ProjectCollaborator/query + /get (urn:wgw:jmap:projects). */
function jmapAnswer(body: string): unknown {
  const { methodCalls } = JSON.parse(body) as { methodCalls: [string, unknown, string][] };
  return {
    methodResponses: methodCalls.map(([name, , callId]) =>
      name.endsWith("/query")
        ? [name, { accountId: "alice", ids: collaborators.map((c) => c.id), total: 2 }, callId]
        : [name, { accountId: "alice", state: "1", list: collaborators, notFound: [] }, callId],
    ),
    sessionState: "story",
  };
}

const meta: Meta<typeof ProjectCollaboratorsSection> = {
  title: "Projects/Project Collaborators Section",
  component: ProjectCollaboratorsSection,
  args: { projectId },
  // The section reads the Project's people through the signed-in API client: give it a
  // stored session and a fetch that answers, and put both back afterwards.
  beforeEach: () => {
    const session = {
      "wgw.api.access_token": storyToken,
      "wgw.api.session_kind": "member",
      "wgw.api.access_expires_at": String(Date.now() + 3_600_000),
    };
    const stored = Object.keys(session).map((key) => [key, localStorage.getItem(key)] as const);
    for (const [key, value] of Object.entries(session)) localStorage.setItem(key, value);
    const previous = globalThis.fetch;
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(
        new Response(JSON.stringify(jmapAnswer(String(init?.body ?? "{}"))), {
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
