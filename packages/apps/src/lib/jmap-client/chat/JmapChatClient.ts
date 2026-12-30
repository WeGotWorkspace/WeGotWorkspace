import { fetchAllByQuery } from "../core/fetch-all.js";
import { getInChunks, maxObjectsInGet } from "../core/get-chunks.js";
import { walkQueryPages } from "../core/query-pages.js";
import type { JmapClient } from "../core/JmapClient.js";
import { CHAT_CAPABILITY, CORE_CAPABILITY } from "../core/types.js";
import type { ChangesResponse, GetResponse, JmapId, JmapState } from "../core/types.js";
import type { JmapChatChannel, JmapChatMessage } from "./types.js";

const CHANNEL_TYPE = "ChatChannel";
const MESSAGE_TYPE = "ChatMessage";

export const CHAT_USING = [CORE_CAPABILITY, CHAT_CAPABILITY];

/**
 * Channels per page of the channel list. Every list on JMAP pages through its
 * `/query` (paging rule #3134): one page at a time, never every id.
 */
export const CHAT_CHANNEL_PAGE_SIZE = 100;

/**
 * Typed ChatChannel / ChatMessage read methods over {@link JmapClient}. Writes are
 * `ChatMessage/set` / `ChatChannel/set` in `lib/api/wgw/meet-chat-jmap.ts`, which keeps
 * the REST status of each refusal for the offline outbox.
 *
 * Contract assumptions against the not-yet-built chunk D methods are documented
 * in `packages/apps/docs/meet-chat-client.md`.
 */
export class JmapChatClient {
  readonly client: JmapClient;

  constructor(client: JmapClient) {
    this.client = client;
  }

  async getChannels(
    accountId: JmapId,
    ids?: JmapId[] | null,
  ): Promise<GetResponse<JmapChatChannel>> {
    const response = await this.client.call<GetResponse<JmapChatChannel>>(
      "ChatChannel/get",
      { accountId, ids: ids ?? null },
      CHAT_USING,
    );
    this.client.recordGetState(accountId, CHANNEL_TYPE, response.state, ids);
    return response;
  }

  /**
   * Every channel, one `ChatChannel/query` page per request with its `/get` by
   * reference. The recorded state is the first page's: a change made while the
   * pages load comes with the next `/changes`.
   */
  async getAllChannels(accountId: JmapId): Promise<GetResponse<JmapChatChannel>> {
    const walk = await walkQueryPages<JmapChatChannel>(this.client, {
      accountId,
      type: CHANNEL_TYPE,
      using: CHAT_USING,
      limit: Math.min(CHAT_CHANNEL_PAGE_SIZE, maxObjectsInGet(this.client.session)),
    });
    this.client.setState(accountId, CHANNEL_TYPE, walk.state);
    return { accountId, state: walk.state, list: walk.list, notFound: [] };
  }

  async channelChanges(
    accountId: JmapId,
    sinceState: JmapState,
    maxChanges?: number,
  ): Promise<ChangesResponse> {
    const response = await this.client.call<ChangesResponse>(
      "ChatChannel/changes",
      {
        accountId,
        sinceState,
        ...(maxChanges !== undefined ? { maxChanges } : {}),
      },
      CHAT_USING,
    );
    this.client.setState(accountId, CHANNEL_TYPE, response.newState);
    return response;
  }

  async getMessages(
    accountId: JmapId,
    ids?: JmapId[] | null,
  ): Promise<GetResponse<JmapChatMessage>> {
    // `ids` longer than the server's `maxObjectsInGet` go in several requests.
    const getPage = (pageIds: JmapId[] | null) =>
      this.client.call<GetResponse<JmapChatMessage>>(
        "ChatMessage/get",
        { accountId, ids: pageIds },
        CHAT_USING,
      );
    const response = ids
      ? await getInChunks(ids, maxObjectsInGet(this.client.session), getPage)
      : await getPage(null);
    // With explicit ids a stored token is the `/changes` resume cursor: it stays.
    this.client.recordGetState(accountId, MESSAGE_TYPE, response.state, ids);
    return response;
  }

  /** Every message, via `ChatMessage/query` and explicit-id gets (no get-all; #1792). */
  getAllMessages(accountId: JmapId): Promise<GetResponse<JmapChatMessage>> {
    return fetchAllByQuery<JmapChatMessage>(this.client, {
      accountId,
      type: MESSAGE_TYPE,
      using: CHAT_USING,
    });
  }

  async messageChanges(
    accountId: JmapId,
    sinceState: JmapState,
    maxChanges?: number,
  ): Promise<ChangesResponse> {
    const response = await this.client.call<ChangesResponse>(
      "ChatMessage/changes",
      {
        accountId,
        sinceState,
        ...(maxChanges !== undefined ? { maxChanges } : {}),
      },
      CHAT_USING,
    );
    this.client.setState(accountId, MESSAGE_TYPE, response.newState);
    return response;
  }
}
