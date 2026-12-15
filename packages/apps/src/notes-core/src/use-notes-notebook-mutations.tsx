import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { useCallback, useState } from "react";
import type { CollectionShareWith } from "@/lib/sharing/collection-share";
import type {
  ProjectDialogConfirmInput,
  ProjectDialogState,
} from "@/project-dialog/src/project-dialog";
import { taskListDotColor } from "@/lib/models/task-lists";
import { notebookViewKey } from "@/notes-core/src/use-notes-sidebar-model";
import { useNotesNotebookDelete } from "@/notes-core/src/use-notes-notebook-delete";
import { notesWithRenamedNotebook } from "@/lib/models/note-list-model";
import {
  canChangeNotebookOwner,
  canDeleteNotebook,
  findNotebookCollection,
} from "@/notes-core/src/notes-notebook-write";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import type { NotesShellState } from "@/notes-core/src/use-notes-shell";

function notebookPatchFromDialog(
  current: NotesNotebookCollection,
  { name, color, groupSlug }: ProjectDialogConfirmInput,
): {
  name?: string;
  color?: string | null;
  groupSlug?: string | null;
} {
  const patch: {
    name?: string;
    color?: string | null;
    groupSlug?: string | null;
  } = {};
  const trimmed = name.trim();
  if (trimmed !== current.name) patch.name = trimmed;
  const displayColor = taskListDotColor({ id: current.id, color: current.color }).toLowerCase();
  const selectedColor = (color?.trim() || displayColor).toLowerCase();
  if (selectedColor !== displayColor) {
    patch.color = color?.trim() || null;
  }
  const nextGroupSlug = groupSlug !== undefined ? groupSlug?.trim() || null : undefined;
  const currentGroupSlug = current.groupSlug?.trim() || null;
  const canChangeOwner = canChangeNotebookOwner(current);
  if (canChangeOwner && nextGroupSlug !== undefined && nextGroupSlug !== currentGroupSlug) {
    patch.groupSlug = nextGroupSlug;
  }
  return patch;
}

type UseNotesNotebookMutationsArgs = {
  shell: NotesShellState;
};

/** Someone from outside has no personal notebooks, only the Project's. */
function canManageOwnNotebooks(
  operations: { createNotebook?: unknown; patchNotebook?: unknown } | undefined,
): boolean {
  return Boolean(operations?.createNotebook && operations?.patchNotebook) && !isExternalAccount();
}

export function useNotesNotebookMutations({ shell }: UseNotesNotebookMutationsArgs) {
  const {
    L,
    operations,
    notebooks,
    setNotebooks,
    notebookCollections,
    setNotebookCollections,
    setNotes,
    selectView,
    view,
    show,
    showMutationError,
  } = shell;
  const [notebookDialog, setNotebookDialog] = useState<ProjectDialogState>(null);
  const notebookDelete = useNotesNotebookDelete({
    shell,
    onCreateNotebook: () => setNotebookDialog({ mode: "create" }),
    onFinished: () => setNotebookDialog(null),
  });
  const { requestDeleteNotebook, acceptCreatedNotebook, notebookDeleteDialog } = notebookDelete;

  const canManageNotebooks = canManageOwnNotebooks(operations);

  const createNotebook = useCallback(
    async (
      { name, color, groupSlug }: ProjectDialogConfirmInput,
      opts?: { requireServer?: boolean },
    ): Promise<NotesNotebookCollection | undefined> => {
      if (!operations?.createNotebook) return undefined;
      const trimmed = name.trim();
      if (!trimmed) return undefined;
      try {
        const created = await operations.createNotebook(trimmed, {
          ...(color?.trim() ? { color: color.trim() } : {}),
          ...(groupSlug?.trim() ? { groupSlug: groupSlug.trim() } : {}),
          ...(opts?.requireServer ? { requireServer: true } : {}),
        });
        const collection: NotesNotebookCollection = created ?? {
          id: trimmed,
          name: trimmed,
          color: color?.trim() || null,
          isSharee: false,
          scope: groupSlug?.trim() ? "group" : "personal",
          groupSlug: groupSlug?.trim() || null,
        };
        setNotebookCollections((prev) =>
          prev.some((item) => item.id === collection.id || item.name === collection.name)
            ? prev
            : [...prev, collection],
        );
        if (!collection.groupSlug) {
          setNotebooks((prev) =>
            prev.includes(collection.name) ? prev : [...prev, collection.name],
          );
        }
        selectView(notebookViewKey(collection.id));
        show(L.toastNotebookCreated);
        setNotebookDialog(null);
        acceptCreatedNotebook(collection);
        return collection;
      } catch (error) {
        showMutationError(undefined, error);
        return undefined;
      }
    },
    [
      L.toastNotebookCreated,
      acceptCreatedNotebook,
      operations,
      selectView,
      setNotebookCollections,
      setNotebooks,
      show,
      showMutationError,
    ],
  );

  const updateNotebook = useCallback(
    async (notebookId: string, input: ProjectDialogConfirmInput) => {
      if (!operations?.patchNotebook) return;
      const trimmed = input.name.trim();
      if (!trimmed) return;
      const current = findNotebookCollection(notebookCollections, notebookId);
      const patch = current
        ? notebookPatchFromDialog(current, input)
        : {
            name: trimmed,
            ...(input.color !== undefined ? { color: input.color } : {}),
            ...(input.groupSlug !== undefined
              ? { groupSlug: input.groupSlug?.trim() || null }
              : {}),
          };
      if (Object.keys(patch).length === 0) {
        setNotebookDialog(null);
        return;
      }
      try {
        const targetId = current?.id ?? notebookId;
        const updated = await operations.patchNotebook(targetId, patch);
        const nextName = updated.name.trim() || trimmed;
        const previousName = current?.name;
        setNotebookCollections((prev) => {
          if (prev.some((item) => item.id === targetId)) {
            return prev.map((item) => (item.id === targetId ? { ...item, ...updated } : item));
          }
          return [...prev, updated];
        });
        if (previousName !== nextName) {
          setNotes((prev) =>
            notesWithRenamedNotebook(prev, {
              notebookId: targetId,
              fromName: previousName ?? nextName,
              toName: nextName,
            }),
          );
        }
        if (current && nextName !== current.name && current.scope !== "group") {
          setNotebooks((prev) => prev.map((item) => (item === current.name ? nextName : item)));
        }
        show(L.toastNotebookUpdated);
        setNotebookDialog(null);
      } catch (error) {
        showMutationError(undefined, error);
      }
    },
    [
      L.toastNotebookUpdated,
      notebookCollections,
      operations,
      setNotebookCollections,
      setNotebooks,
      setNotes,
      show,
      showMutationError,
    ],
  );

  const patchShareWith = useCallback(
    async (notebookId: string, shareWith: CollectionShareWith) => {
      if (!operations?.patchNotebook) {
        throw new Error(L.shareNotebookOffline);
      }
      try {
        const updated = await operations.patchNotebook(notebookId, { shareWith });
        setNotebookCollections((prev) =>
          prev.map((item) => (item.id === notebookId ? { ...item, ...updated } : item)),
        );
        setNotebookDialog((current) =>
          current?.mode === "edit" && current.listId === notebookId
            ? { ...current, shareWith: updated.shareWith ?? null }
            : current,
        );
      } catch (error) {
        showMutationError();
        throw error;
      }
    },
    [L.shareNotebookOffline, operations, setNotebookCollections, showMutationError],
  );

  const removeSharedNotebook = useCallback(
    async (notebookId: string) => {
      if (!operations?.deleteNotebook) return;
      const current = notebookCollections.find((item) => item.id === notebookId);
      if (!current || !current.isSharee) return;
      try {
        await operations.deleteNotebook(current.id, { kind: "purge" });
        setNotebookCollections((prev) => prev.filter((item) => item.id !== notebookId));
        if (view === notebookViewKey(notebookId) || view === `nb:${current.name}`) {
          selectView("all");
        }
        show(L.toastNotebookShareRemoved);
        setNotebookDialog(null);
      } catch {
        showMutationError();
      }
    },
    [
      L.toastNotebookShareRemoved,
      notebookCollections,
      operations,
      selectView,
      setNotebookCollections,
      show,
      showMutationError,
      view,
    ],
  );

  const deleteNotebookCollection = requestDeleteNotebook;

  const openCreateNotebookDialog = useCallback(() => {
    setNotebookDialog({ mode: "create" });
  }, []);

  const openEditNotebookDialog = useCallback(
    (notebook: NotesNotebookCollection) => {
      const current = findNotebookCollection(notebookCollections, notebook.id) ?? notebook;
      setNotebookDialog({
        mode: "edit",
        listId: current.id,
        name: current.name,
        color: current.color ?? null,
        scope: current.scope === "group" ? "group" : "personal",
        groupSlug: current.groupSlug ?? null,
        mayShare: current.myRights?.mayShare === true || current.isSharee !== true,
        isSharee: current.isSharee === true,
        shareWith: current.shareWith ?? null,
        canChangeOwner: canChangeNotebookOwner(current),
        mayDelete: canDeleteNotebook(current) && Boolean(operations?.deleteNotebook),
      });
    },
    [notebookCollections, operations?.deleteNotebook],
  );

  return {
    canManageNotebooks,
    notebookDialog,
    setNotebookDialog,
    openCreateNotebookDialog,
    openEditNotebookDialog,
    createNotebook,
    updateNotebook,
    deleteNotebookCollection,
    notebookDeleteDialog,
    patchShareWith,
    removeSharedNotebook,
    notebooks,
  };
}
