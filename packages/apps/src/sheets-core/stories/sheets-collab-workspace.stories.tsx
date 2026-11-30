import type { Meta, StoryObj } from "@storybook/react-vite";
import { createWgwDocsCollabWire } from "@/docs-core/src/docs-collab-wgw-wire";
import { encodeFileRoomId } from "@/lib/rtc/room-id";
import { SheetsCollabWorkspace } from "@/sheets-core/src/sheets-collab-workspace";
import "@/sheets-core/src/sheets-workspace.css";

/**
 * Live tier, like Docs' "Docs collab" story: `SheetsCollabWorkspace` is the spreadsheet
 * on the shared collab session, so it needs a running API. The mock-tier pieces are
 * "Features/Sheets/Workspace" (the grid on a mock doc) and "Features/Sheets/Home".
 */
const devUser = (import.meta.env.VITE_WGW_DEV_USERNAME as string | undefined) ?? "admin";
const devPassword =
  (import.meta.env.VITE_WGW_DEV_PASSWORD as string | undefined) ?? "storybook-dev";
const liveApiOrigin =
  (import.meta.env.VITE_WGW_LIVE_ORIGIN as string | undefined)?.trim() ||
  "https://wegotworkspace.localhost";
const room = "/users/admin/sheets-collab-room.ycsv";

function collabStoryUrls() {
  const roomId = encodeFileRoomId(room);
  const pathQuery = encodeURIComponent(room);
  return {
    signalUrl: `${liveApiOrigin}/api/v1/rooms/${encodeURIComponent(roomId)}/events`,
    collabApiBaseUrl: `${liveApiOrigin}/api/v1/rooms`,
    collabRtcUrl: `${liveApiOrigin}/api/v1/rooms/${encodeURIComponent(roomId)}/configuration`,
    authTokenUrl: `${liveApiOrigin}/api/v1/auth/token`,
    authUser: devUser,
    authPassword: devPassword,
    documentUrl: `${liveApiOrigin}/api/v1/files/collaboration?path=${pathQuery}`,
    yjsUrl: `${liveApiOrigin}/api/v1/files/collaboration?path=${pathQuery}&format=yjs`,
    room,
  };
}

const meta = {
  title: "Features/Sheets/Live spreadsheet",
  component: SheetsCollabWorkspace,
  parameters: {
    layout: "fullscreen",
    routerPath: "/sheets",
    docs: {
      description: {
        component:
          "A spreadsheet on the live API: open this story in two windows to edit together. Needs `VITE_WGW_LIVE_ORIGIN` and a dev login.",
      },
    },
  },
} satisfies Meta<typeof SheetsCollabWorkspace>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Live: Story = {
  args: {
    session: {
      user: { displayName: "Admin", username: devUser, email: "" },
      viewerInboxLabel: "me",
    },
    userName: "Admin",
    title: "sheets-collab-room.ycsv",
    urls: collabStoryUrls(),
    wire: createWgwDocsCollabWire(),
  },
};
