import type { JmapClient } from "../core/JmapClient.js";
import { JmapMethodError, JmapRequestError, JmapSetItemError } from "../core/errors.js";
import {
  CORE_CAPABILITY,
  TEAMS_CAPABILITY,
  type JmapId,
  type JmapMethodErrorArgs,
  type JmapSetError,
} from "../core/types.js";
import type { JmapTeamCandidatePage, JmapTeamGetResponse, JmapTeamPatch } from "./types.js";

export const TEAMS_USING = [CORE_CAPABILITY, TEAMS_CAPABILITY];

/**
 * `Team/get`, `Team/set` and the candidate search (`TeamCandidate/query` + `TeamCandidate/get`
 * in one request) over {@link JmapClient}. Method errors throw {@link JmapMethodError}; a refused
 * update throws {@link JmapSetItemError}.
 */
export class JmapTeamsClient {
  readonly client: JmapClient;

  constructor(client: JmapClient) {
    this.client = client;
  }

  accountId(): JmapId {
    return this.client.primaryAccountId(TEAMS_CAPABILITY);
  }

  /** True when the connected server offers the capability. */
  isSupported(): boolean {
    return this.client.isConnected && TEAMS_CAPABILITY in this.client.session.capabilities;
  }

  /** The Teams with these ids (slugs), or the caller's own Teams for `null`. */
  getTeams(
    ids: string[] | null,
    accountId: JmapId = this.accountId(),
  ): Promise<JmapTeamGetResponse> {
    return this.client.call<JmapTeamGetResponse>("Team/get", { accountId, ids }, TEAMS_USING);
  }

  async updateTeam(
    teamId: string,
    patch: JmapTeamPatch,
    accountId: JmapId = this.accountId(),
  ): Promise<void> {
    const response = await this.client.call<{
      updated?: Record<string, unknown> | null;
      notUpdated?: Record<string, JmapSetError> | null;
    }>("Team/set", { accountId, update: { [teamId]: patch } }, TEAMS_USING);
    const refused = response.notUpdated?.[teamId];
    if (refused) throw new JmapSetItemError("update", teamId, refused, response);
  }

  /** One page of users whose name, username or email contains `text`, in one request. */
  async searchCandidates(
    teamId: string,
    text: string,
    accountId: JmapId = this.accountId(),
  ): Promise<JmapTeamCandidatePage> {
    const query = this.client.nextCallId();
    const get = this.client.nextCallId();
    const response = await this.client.request(
      [
        ["TeamCandidate/query", { accountId, filter: { teamId, text } }, query],
        [
          "TeamCandidate/get",
          {
            accountId,
            teamId,
            "#ids": { resultOf: query, name: "TeamCandidate/query", path: "/ids" },
          },
          get,
        ],
      ],
      TEAMS_USING,
    );
    const byId = new Map(response.methodResponses.map((entry) => [entry[2], entry] as const));
    const queried = byId.get(query);
    const got = byId.get(get);
    if (!queried || !got) throw new JmapRequestError("No response for TeamCandidate/query");
    // The query's error is the reason; the get only fails because its reference did.
    for (const [name, args, callId] of [queried, got]) {
      if (name === "error") {
        const method = callId === query ? "TeamCandidate/query" : "TeamCandidate/get";
        throw new JmapMethodError(method, callId, args as JmapMethodErrorArgs);
      }
    }
    return {
      total: (queried[1] as { total?: number }).total ?? 0,
      list: (got[1] as Pick<JmapTeamCandidatePage, "list">).list ?? [],
    };
  }
}
