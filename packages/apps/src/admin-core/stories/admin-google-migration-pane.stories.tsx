import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AdminGoogleMigrationPane } from "@/admin-core/src/admin-google-migration-pane";
import { AdminStoryScope } from "@/admin-core/stories/admin-story-scope";
import type {
  GoogleMigrationApi,
  GoogleMigrationInventory,
  GoogleMigrationProgress,
} from "@/lib/api/wgw/google-migration";

const MB = 1024 * 1024;

const inventory: GoogleMigrationInventory = {
  people: [
    {
      email: "lotte@example.org",
      name: "Lotte de Vries",
      aliases: [],
      username: "lotte",
      account: "new",
      collision: "",
      suspended: false,
      isAdmin: false,
      driveBytes: 40 * MB,
      selected: true,
      makeAdmin: false,
    },
    {
      email: "sam@example.org",
      name: "Sam Jansen",
      aliases: [],
      username: "sam",
      account: "existing",
      collision: "",
      suspended: false,
      isAdmin: true,
      driveBytes: 120 * MB,
      selected: true,
      makeAdmin: true,
    },
  ],
  sharedDrives: [
    {
      id: "d1",
      name: "Clients",
      team: "clients",
      members: [{ email: "lotte@example.org", role: "writer" }],
      projects: false,
      selected: true,
    },
  ],
  groupSuggestions: [{ email: "design@example.org", name: "Design", members: 2 }],
  driveBytes: 160 * MB,
  tabDriveLimitBytes: 5 * 1024 * MB,
};

const done: GoogleMigrationProgress = {
  id: 1,
  status: "done",
  pass: 1,
  driver: "tab",
  jobsDone: 3,
  jobsTotal: 3,
  losses: 1,
  startedAt: null,
  finishedAt: null,
  people: [
    {
      kind: "person",
      google: "lotte@example.org",
      username: "lotte",
      jobs: [
        {
          type: "calendar",
          status: "done",
          counts: { events_created: 12 },
          losses: 0,
          error: null,
          position: "",
        },
        {
          type: "drive",
          status: "done",
          counts: { files: 8, exports: 2 },
          losses: 1,
          error: null,
          position: "",
        },
      ],
    },
  ],
} as unknown as GoogleMigrationProgress;

const api: GoogleMigrationApi = {
  state: async () =>
    ({
      connection: {
        connected: true,
        hosted: false,
        clientId: "102524986582119548947",
        serviceAccount: "move@project.iam.gserviceaccount.com",
        adminEmail: "sam@example.org",
      },
      run: done,
      tabDriveLimitBytes: 5 * 1024 * MB,
    }) as never,
  connect: async () => ({
    connected: true,
    hosted: false,
    clientId: "1",
    serviceAccount: "",
    adminEmail: "",
  }),
  disconnect: async () => undefined,
  test: async () => ({ ok: true, types: [], delegationScopes: [] }) as never,
  inventory: async () => inventory,
  start: async () => done,
  step: async () => done,
  progress: async () => done,
  cancel: async () => done,
  report: async () =>
    ({
      id: 1,
      pass: 1,
      status: "done",
      totals: {},
      losses: [
        {
          who: "lotte@example.org",
          type: "drive",
          item: "Google Drive/Survey",
          reason: "Google form files cannot be exported.",
        },
      ],
    }) as never,
};

const meta = {
  title: "Features/Admin/Panes/Move from Google",
  component: AdminGoogleMigrationPane,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AdminGoogleMigrationPane>;

export default meta;
type Story = StoryObj<typeof AdminGoogleMigrationPane>;

export const AfterAMove: Story = {
  tags: ["vitest-ci"],
  render: () => (
    <AdminStoryScope>
      <AdminGoogleMigrationPane api={api} />
    </AdminStoryScope>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("102524986582119548947")).toBeInTheDocument();
    await expect(
      await canvas.findByText("Google form files cannot be exported."),
    ).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: /Look up people/ }));
    await expect(await canvas.findByDisplayValue("lotte")).toBeInTheDocument();
    await expect(
      canvas.getByRole("checkbox", { name: "Make sam@example.org an admin" }),
    ).toBeChecked();
  },
};

export const NotConnected: Story = {
  render: () => (
    <AdminStoryScope>
      <AdminGoogleMigrationPane
        api={{
          ...api,
          state: async () =>
            ({
              connection: {
                connected: false,
                hosted: false,
                clientId: "",
                serviceAccount: "",
                adminEmail: "",
              },
              run: null,
              tabDriveLimitBytes: 5 * 1024 * MB,
            }) as never,
        }}
      />
    </AdminStoryScope>
  ),
};
