import type { JmapClient } from "../core/JmapClient.js";
import { JmapMethodError } from "../core/errors.js";
import { CHAT_CAPABILITY, type JmapId, type JmapMethodErrorArgs } from "../core/types.js";
import { CHAT_USING, JmapChatClient } from "../chat/JmapChatClient.js";
import type { JmapChatChannel, JmapChatMessage } from "../chat/types.js";
import { pullChangesRound } from "./changes-round.js";
import { JmapInboundAdapter } from "./JmapInboundAdapter.js";

const CHANNEL_TYPE = "ChatChannel";
const MESSAGE_TYPE = "ChatMessage";

export type JmapChatAdapterOptions = {
  client: JmapClient;
  accountId?: JmapId;
  onSyncError?: (error: unknown) => void;
  onRemoteMessage?: (message: JmapChatMessage) => void;
  onRemoteMessageDestroyed?: (messageId: JmapId) => void;
  onRemoteChannel?: (channel: JmapChatChannel) => void;
  onRemoteChannelDestroyed?: (channelId: JmapId) => void;
  onRefetchAll?: (snapshot: { channels: JmapChatChannel[]; messages: JmapChatMessage[] }) => void;
  /**
   * The round's own pull, when the caller keeps the cursor (the web app's chat cache,
   * #3218): it reads from that cursor, writes the cache and leaves the client's states
   * at the cursor it stored. `reset` lists everything again. The `onRemote*` callbacks
   * are not used then.
   */
  pull?: (options: { reset: boolean }) => Promise<void>;
  /** With `pull`: the stored cursor, so the adapter starts without a request. */
  readCursor?: () => Promise<Record<string, string> | null>;
};

/**
 * Inbound-only JMAP adapter: ChatChannel/ChatMessage `/changes` →
 * `/get` changed ids, all in one request per round ({@link pullChangesRound},
 * #2986). Writes go through `ChatMessage/set` / `ChatChannel/set` (`meet-chat-jmap.ts`). Chat volume makes
 * `hasMoreChanges` real, so the round is followed up until it clears.
 */
export class JmapChatAdapter extends JmapInboundAdapter {
  #chat: JmapChatClient;
  #options: JmapChatAdapterOptions;
  #accountId: JmapId | null = null;

  constructor(options: JmapChatAdapterOptions) {
    super();
    this.#options = options;
    this.#chat = new JmapChatClient(options.client);
  }

  protected readonly pushTypes = [CHANNEL_TYPE, MESSAGE_TYPE];

  protected get jmapClient(): JmapClient {
    return this.#options.client;
  }

  protected reportSyncError(error: unknown): void {
    this.#options.onSyncError?.(error);
  }

  get accountId(): JmapId {
    if (this.#accountId) return this.#accountId;
    this.#accountId =
      this.#options.accountId ?? this.#options.client.primaryAccountId(CHAT_CAPABILITY);
    return this.#accountId;
  }

  async initialize(): Promise<void> {
    const client = this.#options.client;
    if (!client.isConnected) await client.connect();
    if (this.#options.pull) {
      // The caller's cursor: no request. Without one, the first round lists everything.
      const cursor = (await this.#options.readCursor?.()) ?? null;
      for (const type of [CHANNEL_TYPE, MESSAGE_TYPE]) {
        const state = cursor?.[type];
        if (state) client.setState(this.accountId, type, state);
      }
      return;
    }
    // Empty ids: record envelope state without re-listing every object. Both
    // types in one request (#2986).
    const accountId = this.accountId;
    const calls = [CHANNEL_TYPE, MESSAGE_TYPE].map((type) => ({
      type,
      callId: client.nextCallId(),
    }));
    const response = await client.request(
      calls.map(({ type, callId }) => [`${type}/get`, { accountId, ids: [] }, callId]),
      CHAT_USING,
    );
    for (const { type, callId } of calls) {
      const invocation = response.methodResponses.find(([, , id]) => id === callId);
      if (!invocation || invocation[0] === "error") {
        const args = invocation?.[1] ?? { type: "serverFail" };
        throw new JmapMethodError(`${type}/get`, callId, args as JmapMethodErrorArgs);
      }
      client.recordGetState(accountId, type, (invocation[1] as { state: string }).state, []);
    }
  }

  /** One request per round: both types' `/changes` and `/get` (#2986). */
  protected async pullChanges(): Promise<void> {
    if (this.#options.pull) {
      await this.#options.pull({ reset: false });
      return;
    }
    const round = await pullChangesRound({
      client: this.#options.client,
      accountId: this.accountId,
      using: CHAT_USING,
      types: [CHANNEL_TYPE, MESSAGE_TYPE],
    });
    const channels = round.get(CHANNEL_TYPE);
    if (channels) {
      for (const channel of channels.records as JmapChatChannel[]) {
        this.#options.onRemoteChannel?.(channel);
      }
      for (const id of channels.destroyed) {
        this.#options.onRemoteChannelDestroyed?.(id);
      }
    }
    const messages = round.get(MESSAGE_TYPE);
    if (messages) {
      for (const message of messages.records as JmapChatMessage[]) {
        this.#options.onRemoteMessage?.(message);
      }
      for (const id of messages.destroyed) {
        this.#options.onRemoteMessageDestroyed?.(id);
      }
    }
  }

  /** Full resync after `cannotCalculateChanges` (server pruned the change log). */
  protected async refetchAll(): Promise<void> {
    if (this.#options.pull) {
      await this.#options.pull({ reset: true });
      return;
    }
    const channels = await this.#chat.getAllChannels(this.accountId);
    const messages = await this.#chat.getAllMessages(this.accountId);
    if (this.#options.onRefetchAll) {
      this.#options.onRefetchAll({ channels: channels.list, messages: messages.list });
      return;
    }
    for (const channel of channels.list) {
      this.#options.onRemoteChannel?.(channel);
    }
    for (const message of messages.list) {
      this.#options.onRemoteMessage?.(message);
    }
  }
}
