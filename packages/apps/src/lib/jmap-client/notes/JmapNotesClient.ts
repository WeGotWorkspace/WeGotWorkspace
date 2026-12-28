import { fetchAllByQuery } from "../core/fetch-all.js";
import { getInChunks, maxObjectsInGet } from "../core/get-chunks.js";
import type { JmapClient } from "../core/JmapClient.js";
import { JmapMethodError, JmapRequestError, JmapSetItemError } from "../core/errors.js";
import { CORE_CAPABILITY, NOTES_CAPABILITY } from "../core/types.js";
import type {
  ChangesResponse,
  GetResponse,
  JmapId,
  JmapInvocation,
  JmapMethodErrorArgs,
  JmapResponse,
  JmapState,
  SetArgs,
  SetResponse,
} from "../core/types.js";
import type { JmapNote, JmapNotebook } from "./types.js";

const NOTEBOOK_TYPE = "Notebook";
const NOTE_TYPE = "Note";

export const NOTES_USING = [CORE_CAPABILITY, NOTES_CAPABILITY];

function assertSetSucceeded<T>(response: SetResponse<T>): void {
  const notCreated = Object.entries(response.notCreated ?? {});
  if (notCreated.length) throw new JmapSetItemError("create", notCreated[0][0], notCreated[0][1]);
  const notUpdated = Object.entries(response.notUpdated ?? {});
  if (notUpdated.length) throw new JmapSetItemError("update", notUpdated[0][0], notUpdated[0][1]);
  const notDestroyed = Object.entries(response.notDestroyed ?? {});
  if (notDestroyed.length)
    throw new JmapSetItemError("destroy", notDestroyed[0][0], notDestroyed[0][1]);
}

function invocation(response: JmapResponse, name: string, callId: string): Record<string, unknown> {
  const found = response.methodResponses.find(([, , id]) => id === callId);
  if (!found) throw new JmapRequestError(`No response for method call ${name} (${callId})`);
  if (found[0] === "error") {
    throw new JmapMethodError(name, callId, found[1] as JmapMethodErrorArgs);
  }
  return found[1];
}

/** Note/set arguments; `ifMatch` is the vendor `wgw:ifMatch` (`{noteId: etag}`). */
export type JmapNoteWriteArgs = {
  create?: Record<string, Record<string, unknown>>;
  update?: Record<JmapId, Record<string, unknown>>;
  destroy?: JmapId[];
  ifMatch?: Record<JmapId, string>;
};

/** Notebook/set arguments, with the destroy options. */
export type JmapNotebookWriteArgs = {
  create?: Record<string, Record<string, unknown>>;
  update?: Record<JmapId, Record<string, unknown>>;
  destroy?: JmapId[];
  onDestroyRemoveContents?: boolean;
  /** Vendor `wgw:moveNotesTo`: move the destroyed notebook's notes here first. */
  moveNotesTo?: JmapId;
};

/** A /set answer, with each updated record as read right after the write. */
export type JmapWriteResult<T> = {
  set: SetResponse<T>;
  /** Created records as answered, and updated records as read after the write. */
  records: Map<JmapId, T>;
};

/** A `/changes` answer with the created and updated records, from one request. */
export type JmapNoteChangesPull = {
  changes: ChangesResponse;
  notes: JmapNote[];
};

/** Every notebook and every note, as opening Notes reads them. */
export type JmapNotesOpenLists = {
  notebooks: GetResponse<JmapNotebook>;
  notes: JmapNote[];
  /** The Note state of the first page: a change made while later pages load is in the next `/changes`. */
  noteState: JmapState;
  total: number;
};

/** A listing whose `queryState` moved between pages is started again this often. */
const MAX_OPEN_ATTEMPTS = 3;

/**
 * Typed Notebook / Note methods over {@link JmapClient}.
 */
export class JmapNotesClient {
  readonly client: JmapClient;

  constructor(client: JmapClient) {
    this.client = client;
  }

  async getNotebooks(accountId: JmapId, ids?: JmapId[] | null): Promise<GetResponse<JmapNotebook>> {
    const response = await this.client.call<GetResponse<JmapNotebook>>(
      "Notebook/get",
      { accountId, ids: ids ?? null },
      NOTES_USING,
    );
    this.client.recordGetState(accountId, NOTEBOOK_TYPE, response.state, ids);
    return response;
  }

  async notebookChanges(accountId: JmapId, sinceState: JmapState, maxChanges?: number) {
    const response = await this.client.call<ChangesResponse>(
      "Notebook/changes",
      {
        accountId,
        sinceState,
        ...(maxChanges !== undefined ? { maxChanges } : {}),
      },
      NOTES_USING,
    );
    this.client.setState(accountId, NOTEBOOK_TYPE, response.newState);
    return response;
  }

  /**
   * `ids` longer than the server's `maxObjectsInGet` are fetched in several requests.
   * `properties` limits what comes back; the server always adds `id`.
   */
  async getNotes(
    accountId: JmapId,
    ids?: JmapId[] | null,
    properties?: readonly string[],
  ): Promise<GetResponse<JmapNote>> {
    const getPage = (pageIds: JmapId[] | null) =>
      this.client.call<GetResponse<JmapNote>>(
        "Note/get",
        { accountId, ids: pageIds, ...(properties ? { properties: [...properties] } : {}) },
        NOTES_USING,
      );
    const response = ids
      ? await getInChunks(ids, maxObjectsInGet(this.client.session), getPage)
      : await getPage(null);
    this.client.recordGetState(accountId, NOTE_TYPE, response.state, ids);
    return response;
  }

  /** Every note, via `Note/query` and explicit-id gets (no get-all; #1792). */
  getAllNotes(accountId: JmapId): Promise<GetResponse<JmapNote>> {
    return fetchAllByQuery<JmapNote>(this.client, {
      accountId,
      type: NOTE_TYPE,
      using: NOTES_USING,
    });
  }

  async noteChanges(accountId: JmapId, sinceState: JmapState, maxChanges?: number) {
    const response = await this.client.call<ChangesResponse>(
      "Note/changes",
      {
        accountId,
        sinceState,
        ...(maxChanges !== undefined ? { maxChanges } : {}),
      },
      NOTES_USING,
    );
    this.client.setState(accountId, NOTE_TYPE, response.newState);
    return response;
  }

  async setNotebooks(
    args: Omit<SetArgs<JmapNotebook>, "accountId"> & {
      accountId: JmapId;
      onDestroyRemoveContents?: boolean;
    },
  ): Promise<SetResponse<JmapNotebook>> {
    const response = await this.client.call<SetResponse<JmapNotebook>>(
      "Notebook/set",
      args,
      NOTES_USING,
    );
    this.client.setState(args.accountId, NOTEBOOK_TYPE, response.newState);
    assertSetSucceeded(response);
    return response;
  }

  async setNotes(
    args: Omit<SetArgs<Omit<JmapNote, "id">>, "accountId"> & { accountId: JmapId },
  ): Promise<SetResponse<JmapNote>> {
    const response = await this.client.call<SetResponse<JmapNote>>("Note/set", args, NOTES_USING);
    this.client.setState(args.accountId, NOTE_TYPE, response.newState);
    assertSetSucceeded(response);
    return response;
  }

  #maxCalls(): number {
    const core = this.client.session.capabilities[CORE_CAPABILITY] as
      { maxCallsInRequest?: unknown } | undefined;
    const value = Number(core?.maxCallsInRequest);
    return Number.isFinite(value) && value >= 2 ? Math.floor(value) : 16;
  }

  /**
   * One request: `/set` and, for the updates, a `/get` of what they wrote. A
   * refused create, update or destroy is in `set.not*`, not thrown; a refusal
   * of the whole method is.
   */
  async #write<T extends { id: JmapId }>(
    type: string,
    accountId: JmapId,
    setArgs: Record<string, unknown>,
    init?: { signal?: AbortSignal },
  ): Promise<JmapWriteResult<T>> {
    const setCall = this.client.nextCallId();
    const calls: JmapInvocation[] = [[`${type}/set`, { accountId, ...setArgs }, setCall]];
    const updateIds = Object.keys((setArgs.update as Record<string, unknown> | undefined) ?? {});
    const readCall =
      updateIds.length && updateIds.length <= maxObjectsInGet(this.client.session)
        ? this.client.nextCallId()
        : null;
    if (readCall) calls.push([`${type}/get`, { accountId, ids: updateIds }, readCall]);

    const response = await this.client.request(calls, NOTES_USING, init);
    const set = invocation(response, `${type}/set`, setCall) as unknown as SetResponse<T>;
    this.client.setState(accountId, type, set.newState);
    const records = new Map<JmapId, T>();
    for (const created of Object.values(set.created ?? {})) {
      if (created?.id) records.set(created.id, created as T);
    }
    const written = updateIds.filter((id) => set.updated && id in set.updated);
    if (readCall) {
      const got = invocation(response, `${type}/get`, readCall) as unknown as GetResponse<T>;
      for (const record of got.list)
        if (written.includes(record.id)) records.set(record.id, record);
    } else if (written.length) {
      const got = await getInChunks(written, maxObjectsInGet(this.client.session), (ids) =>
        this.client.call<GetResponse<T>>(`${type}/get`, { accountId, ids }, NOTES_USING),
      );
      for (const record of got.list) records.set(record.id, record);
    }
    return { set, records };
  }

  /** Note/set with the read of every updated note, in one request. */
  writeNotes(
    accountId: JmapId,
    args: JmapNoteWriteArgs,
    init?: { signal?: AbortSignal },
  ): Promise<JmapWriteResult<JmapNote>> {
    return this.#write<JmapNote>(
      NOTE_TYPE,
      accountId,
      {
        ...(args.create && Object.keys(args.create).length ? { create: args.create } : {}),
        ...(args.update && Object.keys(args.update).length ? { update: args.update } : {}),
        ...(args.destroy?.length ? { destroy: args.destroy } : {}),
        ...(args.ifMatch && Object.keys(args.ifMatch).length
          ? { "wgw:ifMatch": args.ifMatch }
          : {}),
      },
      init,
    );
  }

  /** Notebook/set with the read of every updated notebook, in one request. */
  writeNotebooks(
    accountId: JmapId,
    args: JmapNotebookWriteArgs,
    init?: { signal?: AbortSignal },
  ): Promise<JmapWriteResult<JmapNotebook>> {
    return this.#write<JmapNotebook>(
      NOTEBOOK_TYPE,
      accountId,
      {
        ...(args.create && Object.keys(args.create).length ? { create: args.create } : {}),
        ...(args.update && Object.keys(args.update).length ? { update: args.update } : {}),
        ...(args.destroy?.length ? { destroy: args.destroy } : {}),
        ...(args.onDestroyRemoveContents ? { onDestroyRemoveContents: true } : {}),
        ...(args.moveNotesTo ? { "wgw:moveNotesTo": args.moveNotesTo } : {}),
      },
      init,
    );
  }

  /**
   * The lists Notes opens with, in one request while the notes fit one page:
   * `Notebook/get`, `Note/query` (one page) and `Note/get` of that page by
   * back-reference. Further pages follow one request each, so the count grows
   * with the number of notes, never with the number of notebooks.
   */
  async openLists(accountId: JmapId, opts?: { pageSize?: number }): Promise<JmapNotesOpenLists> {
    const max = maxObjectsInGet(this.client.session);
    const pageSize = Math.max(1, Math.min(opts?.pageSize ?? max, max));
    for (let attempt = 1; attempt <= MAX_OPEN_ATTEMPTS; attempt++) {
      const first = await this.#notesPage(accountId, 0, pageSize, true);
      const notes = [...first.notes];
      let position = first.ids.length;
      let moved = false;
      while (position < first.total && first.ids.length > 0) {
        const page = await this.#notesPage(accountId, position, pageSize, false);
        if (page.queryState !== first.queryState) {
          moved = true;
          break;
        }
        if (page.ids.length === 0) break;
        notes.push(...page.notes);
        position += page.ids.length;
      }
      if (moved) continue;
      const notebooks = first.notebooks!;
      this.client.recordGetState(accountId, NOTEBOOK_TYPE, notebooks.state, null);
      this.client.setState(accountId, NOTE_TYPE, first.noteState);
      return { notebooks, notes, noteState: first.noteState, total: first.total };
    }
    throw new JmapRequestError(`${NOTE_TYPE}/query kept changing while it was paged`);
  }

  /** One request: a page of `Note/query` and its `Note/get` (and `Notebook/get` with the first). */
  async #notesPage(
    accountId: JmapId,
    position: number,
    limit: number,
    withNotebooks: boolean,
  ): Promise<{
    notebooks?: GetResponse<JmapNotebook>;
    ids: JmapId[];
    notes: JmapNote[];
    total: number;
    queryState: JmapState;
    noteState: JmapState;
  }> {
    const calls: JmapInvocation[] = [];
    const notebookCall = withNotebooks ? this.client.nextCallId() : "";
    if (withNotebooks) calls.push([`${NOTEBOOK_TYPE}/get`, { accountId, ids: null }, notebookCall]);
    const queryCall = this.client.nextCallId();
    const getCall = this.client.nextCallId();
    calls.push(
      [`${NOTE_TYPE}/query`, { accountId, position, limit, calculateTotal: true }, queryCall],
      [
        `${NOTE_TYPE}/get`,
        { accountId, "#ids": { resultOf: queryCall, name: `${NOTE_TYPE}/query`, path: "/ids" } },
        getCall,
      ],
    );
    const response = await this.client.request(calls, NOTES_USING);
    const query = invocation(response, `${NOTE_TYPE}/query`, queryCall) as {
      ids: JmapId[];
      total?: number;
      queryState: JmapState;
    };
    const got = invocation(
      response,
      `${NOTE_TYPE}/get`,
      getCall,
    ) as unknown as GetResponse<JmapNote>;
    return {
      ...(withNotebooks
        ? {
            notebooks: invocation(
              response,
              `${NOTEBOOK_TYPE}/get`,
              notebookCall,
            ) as unknown as GetResponse<JmapNotebook>,
          }
        : {}),
      ids: query.ids,
      notes: got.list,
      total: query.total ?? position + query.ids.length,
      queryState: query.queryState,
      noteState: got.state,
    };
  }

  /**
   * `Note/changes` since `sinceState` and the created and updated notes, in
   * one request (two back-referenced `Note/get`s). When the changed ids pass
   * `maxObjectsInGet`, the notes are fetched in chunks after it.
   */
  async pullNoteChanges(accountId: JmapId, sinceState: JmapState): Promise<JmapNoteChangesPull> {
    const changesCall = this.client.nextCallId();
    const calls: JmapInvocation[] = [
      [`${NOTE_TYPE}/changes`, { accountId, sinceState }, changesCall],
    ];
    const reads =
      this.#maxCalls() >= 3
        ? (["/created", "/updated"] as const).map((path) => {
            const callId = this.client.nextCallId();
            calls.push([
              `${NOTE_TYPE}/get`,
              { accountId, "#ids": { resultOf: changesCall, name: `${NOTE_TYPE}/changes`, path } },
              callId,
            ]);
            return callId;
          })
        : [];
    const response = await this.client.request(calls, NOTES_USING);
    const changes = invocation(
      response,
      `${NOTE_TYPE}/changes`,
      changesCall,
    ) as unknown as ChangesResponse;
    const notes: JmapNote[] = [];
    try {
      if (reads.length === 0) throw new JmapRequestError("No room for the reads in this request");
      for (const callId of reads) {
        notes.push(
          ...(invocation(response, `${NOTE_TYPE}/get`, callId) as unknown as GetResponse<JmapNote>)
            .list,
        );
      }
    } catch {
      // Too many ids for one get (or no room for the reads): fetch them in chunks.
      notes.length = 0;
      const ids = [...new Set([...changes.created, ...changes.updated])];
      if (ids.length) notes.push(...(await this.getNotes(accountId, ids)).list);
    }
    return { changes, notes };
  }
}
