import { beforeEach, describe, expect, it, vi } from "vitest";
import { serverRefusalReason } from "@/lib/api/refusal-reason";
import { wgwFetch } from "@/lib/api/wgw/http";
import { createTaskList } from "@/lib/api/wgw/tasks";
import { resetTasksJmapClientForTests } from "@/lib/api/wgw/tasks-jmap";
import { listNotebooks } from "@/lib/api/wgw/notes-vjournal";
import { sendChatMessage } from "@/lib/api/wgw/meet-chat";
import { resetMeetChatJmapForTests } from "@/lib/api/wgw/meet-chat-jmap";
import { CHAT_CAPABILITY } from "@/lib/jmap-client/core/types";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch: vi.fn(),
  wgwApiBaseUrl: () => "/api/v1",
  wgwFetchPrincipal: vi.fn(),
  wgwReadJson: vi.fn(),
  wgwSettingsStateRead: { read: vi.fn() },
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "alice",
}));
vi.mock("@/lib/offline/core/collection-check-now", () => ({
  cachedCollectionAudience: vi.fn(() => null),
  cachedItemAudience: vi.fn(() => null),
  wakeAfterCollectionWrite: vi.fn(),
}));

const message = "Only a team admin can add a collection to a team.";

async function rejection(call: () => Promise<unknown>): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

describe("403 team_admin_only reaches serverRefusalReason", () => {
  beforeEach(() => {
    vi.mocked(wgwFetch).mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: message, code: "team_admin_only" }), { status: 403 }),
    );
  });

  it.each([["notes", () => listNotebooks()]])("%s", async (_name, call) => {
    const error = await rejection(call);
    expect((error as { code?: string }).code).toBe("team_admin_only");
    expect(serverRefusalReason(error)).toBe(message);
  });
});

describe("a TaskList/set forbidden reaches serverRefusalReason (#3170)", () => {
  beforeEach(() => {
    resetTasksJmapClientForTests();
    vi.mocked(wgwFetch).mockImplementation(async (path: string) => {
      if (path.includes("jmap/session")) {
        return new Response(
          JSON.stringify({
            capabilities: { "urn:ietf:params:jmap:core": {}, "urn:ietf:params:jmap:tasks": {} },
            accounts: { ada: {} },
            primaryAccounts: { "urn:ietf:params:jmap:tasks": "ada" },
            apiUrl: "/jmap",
            state: "s",
          }),
        );
      }
      return new Response(
        JSON.stringify({
          sessionState: "s",
          methodResponses: [
            [
              "TaskList/set",
              {
                accountId: "ada",
                newState: "1",
                notCreated: { new: { type: "forbidden", description: message } },
              },
              "c1",
            ],
          ],
        }),
      );
    });
  });

  it("tasks", async () => {
    const error = await rejection(() => createTaskList({ name: "Team list", groupSlug: "t" }));
    expect((error as { status?: number }).status).toBe(403);
    expect(serverRefusalReason(error)).toBe(message);
  });
});

describe("a ChatMessage/set forbidden reaches serverRefusalReason (#3218)", () => {
  beforeEach(() => {
    resetMeetChatJmapForTests();
    vi.mocked(wgwFetch).mockImplementation(async (path: string) => {
      if (path.includes("jmap/session")) {
        return new Response(
          JSON.stringify({
            capabilities: {
              "urn:ietf:params:jmap:core": {},
              "urn:ietf:params:jmap:calendars": {},
              [CHAT_CAPABILITY]: {},
            },
            accounts: { ada: {} },
            primaryAccounts: { [CHAT_CAPABILITY]: "ada" },
            apiUrl: "/jmap",
            state: "s",
          }),
        );
      }
      return new Response(
        JSON.stringify({
          sessionState: "s",
          methodResponses: [
            [
              "ChatMessage/set",
              {
                accountId: "ada",
                newState: "1",
                notCreated: { c0: { type: "forbidden", description: message } },
              },
              "c1",
            ],
          ],
        }),
      );
    });
  });

  it("meet chat", async () => {
    const error = await rejection(() =>
      sendChatMessage("chat-team", { id: "01J0000000AAAAAAAAAAAAAAAA", body: "hi" } as never),
    );
    expect((error as { status?: number }).status).toBe(403);
    expect(serverRefusalReason(error)).toBe(message);
  });
});
