import { isExternalAccount } from "@/lib/api/wgw/external-account";
import {
  createWorkspaceSource,
  mocksInBuild,
  mocksNotInBuild,
} from "@/lib/api/create-workspace-source";
import { createMeetAppBootstrap } from "@/lib/api/mock/meet-bootstrap";
import { createMeetChatOperations } from "@/lib/api/mock/meet-chat-operations";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import {
  createHybridMeetChatOperations,
  loadMeetChatBootstrapHybrid,
} from "@/lib/offline/meet-chat/meet-chat-hybrid-operations";
import { resolveMeetChatOfflineUsername } from "@/lib/offline/core/offline-session";
import type { MeetAppBootstrap, MeetChatOperations } from "@/lib/models/meet-types";

export type MeetChatApiSource = {
  loadBootstrap: () => Promise<MeetAppBootstrap>;
  createOperations: (bootstrap?: MeetAppBootstrap) => MeetChatOperations | undefined;
};

export function createHybridMeetChatApiSource(): MeetChatApiSource {
  return {
    loadBootstrap: loadMeetChatBootstrapHybrid,
    createOperations: (bootstrap) => {
      // An external account keeps no device copy (#2840 chunk F): no outbox, no cached history.
      // Empty operations still let the call layer add startCall, so a Project collaborator calls
      // in the Project channel (#2841 chunk E); channel chat for them needs a server-only source.
      if (isExternalAccount()) return bootstrap?.session.user.username ? {} : undefined;
      const username = resolveMeetChatOfflineUsername(bootstrap?.session.user.username);
      if (!username) return undefined;
      return createHybridMeetChatOperations(username, {
        id: username,
        displayName: bootstrap?.session.user.displayName || username,
      });
    },
  };
}

function createMockMeetChatApiSource(): MeetChatApiSource {
  return {
    loadBootstrap: () => Promise.resolve(createMeetAppBootstrap()),
    createOperations: (bootstrap) => {
      if (!bootstrap) return undefined;
      return createMeetChatOperations({
        channels: bootstrap.data.channels ?? [],
        messages: bootstrap.data.messages ?? [],
        unfurl: bootstrap.data.unfurl,
        directory: bootstrap.data.directory,
        author: {
          id: bootstrap.session.user.username ?? "demo.user",
          displayName: bootstrap.session.user.displayName,
        },
      });
    },
  };
}

export function createDefaultMeetChatApiSource(): MeetChatApiSource {
  return createWorkspaceSource<MeetChatApiSource>({
    isLive: wgwLiveApiEnabled(),
    createMockSource: mocksInBuild ? createMockMeetChatApiSource : mocksNotInBuild,
    createLiveSource: createHybridMeetChatApiSource,
  });
}
