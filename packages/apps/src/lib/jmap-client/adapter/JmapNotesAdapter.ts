import type { JmapClient } from "../core/JmapClient.js";
import { NOTES_CAPABILITY, type JmapId } from "../core/types.js";
import { JmapNotesClient } from "../notes/JmapNotesClient.js";
import type { JmapNote, JmapNotebook } from "../notes/types.js";
import { JmapInboundAdapter } from "./JmapInboundAdapter.js";

const NOTEBOOK_TYPE = "Notebook";
const NOTE_TYPE = "Note";

/** Every Note property the app reads, except `body`. */
export const NOTE_METADATA_PROPERTIES = [
  "notebookId",
  "title",
  "categories",
  "status",
  "archived",
  "etag",
  "starred",
  "updatedAt",
  "contentUpdatedAt",
] as const;

export type JmapNotesAdapterOptions = {
  client: JmapClient;
  accountId?: JmapId;
  onSyncError?: (error: unknown) => void;
  onRemoteNote?: (note: JmapNote) => void;
  onRemoteNoteDestroyed?: (noteId: JmapId) => void | Promise<void | "skipped-pending">;
  onRemoteNotebook?: (notebook: JmapNotebook) => void;
  onRemoteNotebookDestroyed?: (notebookId: JmapId) => void;
  onRefetchAll?: (snapshot: { notebooks: JmapNotebook[]; notes: JmapNote[] }) => void;
  /**
   * True while a live collab room in this tab holds the note's body. A sync
   * then fetches that note without `body` (docs/architecture/jmap-push.md,
   * "Collab rooms lead"), and `onRemoteNote` gets it without one.
   */
  bodyInRoom?: (noteId: JmapId) => boolean;
};

/**
 * Inbound-only JMAP adapter: Notebook/Note `/changes` polling.
 * Mutations stay on REST `/notes/*`.
 */
export class JmapNotesAdapter extends JmapInboundAdapter {
  #notes: JmapNotesClient;
  #options: JmapNotesAdapterOptions;
  #accountId: JmapId | null = null;

  constructor(options: JmapNotesAdapterOptions) {
    super();
    this.#options = options;
    this.#notes = new JmapNotesClient(options.client);
  }

  protected readonly pushTypes = [NOTEBOOK_TYPE, NOTE_TYPE];

  protected get jmapClient(): JmapClient {
    return this.#options.client;
  }

  protected reportSyncError(error: unknown): void {
    this.#options.onSyncError?.(error);
  }

  get accountId(): JmapId {
    if (this.#accountId) return this.#accountId;
    this.#accountId =
      this.#options.accountId ?? this.#options.client.primaryAccountId(NOTES_CAPABILITY);
    return this.#accountId;
  }

  async initialize(): Promise<void> {
    if (!this.#options.client.isConnected) await this.#options.client.connect();
    // Empty ids: record envelope state without re-listing every body.
    await this.#notes.getNotebooks(this.accountId, []);
    await this.#notes.getNotes(this.accountId, []);
  }

  protected async pullChanges(): Promise<void> {
    const client = this.#options.client;
    const notebookState = client.getState(this.accountId, NOTEBOOK_TYPE);
    if (notebookState) {
      const changes = await this.#notes.notebookChanges(this.accountId, notebookState);
      const changedIds = [...changes.created, ...changes.updated];
      if (changedIds.length) {
        const fetched = await this.#notes.getNotebooks(this.accountId, changedIds);
        for (const notebook of fetched.list) {
          this.#options.onRemoteNotebook?.(notebook);
        }
      }
      for (const id of changes.destroyed) {
        this.#options.onRemoteNotebookDestroyed?.(id);
      }
    }

    const noteState = client.getState(this.accountId, NOTE_TYPE);
    if (noteState) {
      const changes = await this.#notes.noteChanges(this.accountId, noteState);
      const created = new Set(changes.created);
      const updated = changes.updated.filter((id) => !created.has(id));
      const changedIds = [...changes.created, ...updated];
      const destroyed = changes.destroyed.filter((id) => !created.has(id) && !updated.includes(id));
      if (changedIds.length) {
        for (const note of await this.#getChangedNotes(changedIds)) {
          this.#options.onRemoteNote?.(note);
        }
      }
      let holdNoteState = false;
      for (const id of destroyed) {
        const result = await this.#options.onRemoteNoteDestroyed?.(id);
        if (result === "skipped-pending") holdNoteState = true;
      }
      if (holdNoteState) {
        client.setState(this.accountId, NOTE_TYPE, noteState);
      }
    }
  }

  /** Full notes, body included, for ids a metadata-only fetch could not complete. */
  async fetchNotes(ids: JmapId[]): Promise<JmapNote[]> {
    return (await this.#notes.getNotes(this.accountId, ids)).list;
  }

  /** Changed notes; a note whose body a live room holds comes without it. */
  async #getChangedNotes(ids: JmapId[]): Promise<JmapNote[]> {
    const inRoom = this.#options.bodyInRoom;
    const withoutBody = inRoom ? ids.filter((id) => inRoom(id)) : [];
    const withBody = ids.filter((id) => !withoutBody.includes(id));
    const notes: JmapNote[] = [];
    if (withoutBody.length) {
      const fetched = await this.#notes.getNotes(
        this.accountId,
        withoutBody,
        NOTE_METADATA_PROPERTIES,
      );
      notes.push(...fetched.list);
    }
    if (withBody.length) {
      notes.push(...(await this.#notes.getNotes(this.accountId, withBody)).list);
    }
    return notes;
  }

  protected async refetchAll(): Promise<void> {
    const notebooks = await this.#notes.getNotebooks(this.accountId);
    const notes = await this.#notes.getAllNotes(this.accountId);
    if (this.#options.onRefetchAll) {
      this.#options.onRefetchAll({ notebooks: notebooks.list, notes: notes.list });
      return;
    }
    for (const notebook of notebooks.list) {
      this.#options.onRemoteNotebook?.(notebook);
    }
    for (const note of notes.list) {
      this.#options.onRemoteNote?.(note);
    }
  }
}
