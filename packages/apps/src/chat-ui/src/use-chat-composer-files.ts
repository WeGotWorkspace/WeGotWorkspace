import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  ChatFileAccessLevel,
  ChatFileAccessPerson,
} from "@/chat-ui/src/chat-file-access-dialog";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { chatFileNodeIdsFromText } from "@/lib/files/chat-file-links";
import type {
  ChatFileAccessCheck,
  ChatFileAccessNode,
  ChatFileGrant,
  ChatSendFile,
} from "@/lib/models/chat-types";

/** Images and files together ride on one message up to this many (the API caps it too). */
export const CHAT_ATTACHMENTS_MAX = 10;

export type ChatComposerFilesOptions = {
  /** What sending a file needs: who can open it and what the sender may grant. */
  checkAccess: ChatFileAccessCheck;
  /** Renders the Drive file picker; `onPick` answers the chosen file's node id. */
  renderPicker?: (picker: ChatComposerFilePicker) => ReactNode;
  /** Why files cannot be attached right now (offline); the button is then disabled. */
  disabledReason?: string | null;
  onNotice?: (message: string) => void;
};

/** What the picker already knows of the chosen file: the chip shows it with no round trip. */
export type ChatPickedFileInfo = { name: string; size?: number; type?: string };

export type ChatComposerFilePicker = {
  open: boolean;
  onClose: () => void;
  onPick: (nodeId: string, info?: ChatPickedFileInfo) => void;
};

/** A chip in the tray; `loading` until the access check has filled in its name and size. */
export type ChatComposerFile = ChatSendFile & { loading?: boolean };

/** What the access dialog is asking: the files, and the Team or the people who lack access. */
export type ChatComposerFileQuestion = {
  nodes: ChatFileAccessNode[];
  team?: { name: string; groupSlug: string };
  people: ChatFileAccessPerson[];
};

export type ChatComposerFiles = {
  files: readonly ChatComposerFile[];
  question: ChatComposerFileQuestion | null;
  /** The access check is running at Send: Send waits. */
  preparing: boolean;
  /**
   * Adds a chip at once (a pasted link shows a loading chip) and checks the node in the
   * background for its name and size and to learn that it is gone. No question, no refusal.
   */
  add: (nodeIds: string[], source: "picker" | "paste", info?: ChatPickedFileInfo) => void;
  /** Pasted text: every file link on this instance in it becomes a chip. */
  onPasteText: (text: string) => void;
  remove: (nodeId: string) => void;
  answer: (
    choice: { team: ChatFileAccessLevel } | { people: Record<string, ChatFileAccessLevel> },
  ) => void;
  cancelQuestion: () => void;
  /**
   * At Send: checks the files again and, if someone cannot open one, asks for access.
   * Answers the files to send with their grants, or null when nothing should be sent
   * (refused, gone, check failed, or the question was cancelled): chips and text stay.
   */
  prepare: () => Promise<ChatSendFile[] | null>;
  clear: () => void;
};

type Verdict = "add" | "ask" | "refuse";

/** The client rules of the spec, per node. */
export function chatFileVerdict(node: ChatFileAccessNode): Verdict {
  const missing = node.team ? node.team.missing : (node.missing?.length ?? 0) > 0;
  if (node.canGrant) return missing ? "ask" : "add";
  if (!node.everyoneCanOpen) return "refuse";
  if (node.team?.missing) return "refuse";
  return "add";
}

function toSendFile(node: ChatFileAccessNode, grants?: ChatFileGrant[]): ChatSendFile {
  return {
    nodeId: node.nodeId,
    name: node.name,
    size: node.size,
    type: node.type,
    ...(grants?.length ? { grants } : {}),
  };
}

/** Fills the chips in from the check (keeping their grants) and drops the ones that are gone. */
function settleChips(
  chips: ChatComposerFile[],
  nodes: ChatFileAccessNode[],
  gone: string[],
): ChatComposerFile[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  return chips.flatMap((chip) => {
    const node = byId.get(chip.nodeId);
    if (gone.includes(chip.nodeId)) return [];
    return [node ? { ...toSendFile(node), ...(chip.grants ? { grants: chip.grants } : {}) } : chip];
  });
}

function questionFor(nodes: ChatFileAccessNode[]): ChatComposerFileQuestion {
  const team = nodes.find((node) => node.team)?.team;
  const people = new Map<string, ChatFileAccessPerson>();
  for (const node of nodes) {
    for (const person of node.missing ?? []) people.set(person.username, person);
  }
  return {
    nodes,
    ...(team ? { team: { name: team.name, groupSlug: team.groupSlug } } : {}),
    people: [...people.values()],
  };
}

function pendingChip(nodeId: string, picked?: ChatPickedFileInfo): ChatComposerFile {
  if (!picked) return { nodeId, name: "", size: 0, loading: true };
  return {
    nodeId,
    name: picked.name,
    size: picked.size ?? 0,
    ...(picked.type ? { type: picked.type } : {}),
  };
}

function grantsForChoice(
  asked: ChatComposerFileQuestion,
  choice: Parameters<ChatComposerFiles["answer"]>[0],
): Map<string, ChatFileGrant[]> {
  const grantsByNode = new Map<string, ChatFileGrant[]>();
  for (const node of asked.nodes) {
    if ("team" in choice && node.team) {
      grantsByNode.set(node.nodeId, [{ groupSlug: node.team.groupSlug, access: choice.team }]);
      continue;
    }
    const people = "people" in choice ? choice.people : {};
    grantsByNode.set(
      node.nodeId,
      (node.missing ?? []).map((person) => ({
        username: person.username,
        access: people[person.username] ?? "view",
      })),
    );
  }
  return grantsByNode;
}

/**
 * Drive files waiting in a composer. A pick or a pasted file link is checked first; what
 * everyone can open joins at once, what someone cannot open asks for access, and what the
 * sender may not share is refused. Chosen grants ride on the file until Send.
 */
export function useChatComposerFiles(
  options: ChatComposerFilesOptions | undefined,
  /** Images already in the composer: they share the cap. */
  imageCount: () => number,
): ChatComposerFiles {
  const [files, setFiles] = useState<ChatComposerFile[]>([]);
  const filesRef = useRef(files);
  filesRef.current = files;
  const [question, setQuestion] = useState<ChatComposerFileQuestion | null>(null);
  const questionRef = useRef(question);
  questionRef.current = question;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const imageCountRef = useRef(imageCount);
  imageCountRef.current = imageCount;
  // Every check has its own controller and its ids count toward the cap while it runs.
  const checksRef = useRef(new Set<{ controller: AbortController; ids: string[] }>());
  useEffect(
    () => () => {
      for (const check of checksRef.current) check.controller.abort();
    },
    [],
  );

  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);

  const addFiles = useCallback((next: ChatComposerFile[]) => {
    if (next.length === 0) return;
    const known = new Set(filesRef.current.map((file) => file.nodeId));
    filesRef.current = [...filesRef.current, ...next.filter((file) => !known.has(file.nodeId))];
    setFiles(filesRef.current);
  }, []);

  const settle = useCallback((nodes: ChatFileAccessNode[], gone: string[]) => {
    filesRef.current = settleChips(filesRef.current, nodes, gone);
    setFiles(filesRef.current);
  }, []);

  const add = useCallback(
    (nodeIds: string[], source: "picker" | "paste", info?: ChatPickedFileInfo) => {
      const opts = optionsRef.current;
      if (!opts || opts.disabledReason) return;
      // The Send-time check covers the tray as it was; nothing joins until it is settled.
      if (preparingRef.current) return;
      const known = new Set(filesRef.current.map((file) => file.nodeId));
      const fresh = [...new Set(nodeIds)].filter((id) => !known.has(id));
      const room = Math.max(
        0,
        CHAT_ATTACHMENTS_MAX - filesRef.current.length - imageCountRef.current(),
      );
      const ids = fresh.slice(0, room);
      if (fresh.length > ids.length && source === "picker") opts.onNotice?.(chatUiLabels.filesMax);
      if (ids.length === 0) return;
      // The chip is there before the check answers: a picked file shows what the picker
      // knows, a pasted link a loading chip.
      const picked = ids.length === 1 ? info : undefined;
      addFiles(ids.map((nodeId) => pendingChip(nodeId, picked)));
      const controller = new AbortController();
      const check = { controller, ids };
      checksRef.current.add(check);
      opts.checkAccess(ids, controller.signal).then(
        (result) => {
          checksRef.current.delete(check);
          if (controller.signal.aborted) return;
          // Refusal (cannot share, someone cannot open it) waits for Send; only a node that
          // is gone drops its chip here.
          if (result.notFound.length > 0) opts.onNotice?.(chatUiLabels.fileNotFound);
          settle(result.nodes, result.notFound);
        },
        () => {
          checksRef.current.delete(check);
          if (controller.signal.aborted) return;
          // A pasted link that cannot be checked goes back to plain text; a pick keeps its
          // chip (Send checks again) and says so.
          settle(
            [],
            ids.filter((id) => filesRef.current.find((f) => f.nodeId === id)?.loading),
          );
          if (source === "picker") opts.onNotice?.(chatUiLabels.fileCheckFailed);
        },
      );
    },
    [addFiles, settle],
  );

  const onPasteText = useCallback(
    (text: string) => {
      if (!optionsRef.current || !text) return;
      const ids = chatFileNodeIdsFromText(text);
      if (ids.length > 0) add(ids, "paste");
    },
    [add],
  );

  const remove = useCallback((nodeId: string) => {
    filesRef.current = filesRef.current.filter((file) => file.nodeId !== nodeId);
    setFiles(filesRef.current);
  }, []);

  const resolverRef = useRef<((files: ChatSendFile[] | null) => void) | null>(null);

  const finishQuestion = useCallback((files: ChatSendFile[] | null) => {
    resolverRef.current?.(files);
    resolverRef.current = null;
    setQuestion(null);
  }, []);

  const answer = useCallback<ChatComposerFiles["answer"]>(
    (choice) => {
      const asked = questionRef.current;
      if (!asked) return;
      const grantsByNode = grantsForChoice(asked, choice);
      finishQuestion(
        filesRef.current.map((file) => {
          const grants = grantsByNode.get(file.nodeId);
          return grants?.length ? { ...file, grants } : file;
        }),
      );
    },
    [finishQuestion],
  );

  const prepareChecked = useCallback(async (): Promise<ChatSendFile[] | null> => {
    const opts = optionsRef.current;
    const current = filesRef.current;
    if (!opts || current.length === 0) return [];
    setPreparing(true);
    let result;
    try {
      // State may have changed since the chip went in: ask again.
      result = await opts.checkAccess(current.map((file) => file.nodeId));
    } catch {
      opts.onNotice?.(chatUiLabels.fileCheckFailed);
      return null;
    } finally {
      setPreparing(false);
    }
    const found = new Set(result.nodes.map((node) => node.nodeId));
    const lost = new Set(result.notFound);
    const gone = current.filter((file) => !found.has(file.nodeId) || lost.has(file.nodeId));
    if (gone.length > 0) {
      for (const file of gone) remove(file.nodeId);
      opts.onNotice?.(chatUiLabels.fileNotFound);
      return null;
    }
    if (result.nodes.some((node) => chatFileVerdict(node) === "refuse")) {
      opts.onNotice?.(chatUiLabels.fileRefused);
      return null;
    }
    settle(result.nodes, []);
    const sendable = settleChips(current, result.nodes, []).map(
      ({ loading: _loading, ...file }) => file,
    );
    const asks = result.nodes.filter((node) => chatFileVerdict(node) === "ask");
    if (asks.length === 0) return sendable;
    return new Promise((resolve) => {
      resolverRef.current = resolve;
      setQuestion(questionFor(asks));
    });
  }, [remove, settle]);

  // The tray is frozen from Send until the check (and the question) is settled, so what
  // comes back is exactly the set that was checked.
  const prepare = useCallback((): Promise<ChatSendFile[] | null> => {
    preparingRef.current = true;
    // Checks from picks and pastes are superseded by the Send-time check: their handlers
    // return when aborted, so they cannot drop a chip meanwhile.
    for (const check of checksRef.current) check.controller.abort();
    checksRef.current.clear();
    const settled = prepareChecked();
    const release = () => {
      preparingRef.current = false;
    };
    settled.then(release, release);
    return settled;
  }, [prepareChecked]);

  const clear = useCallback(() => {
    filesRef.current = [];
    setFiles([]);
  }, []);

  return {
    files,
    question,
    add,
    onPasteText,
    remove,
    answer,
    cancelQuestion: useCallback(() => finishQuestion(null), [finishQuestion]),
    preparing,
    prepare,
    clear,
  };
}
