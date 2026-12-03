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

export type ChatComposerFilePicker = {
  open: boolean;
  onClose: () => void;
  onPick: (nodeId: string) => void;
};

/** What the access dialog is asking: the files, and the Team or the people who lack access. */
export type ChatComposerFileQuestion = {
  nodes: ChatFileAccessNode[];
  team?: { name: string; groupSlug: string };
  people: ChatFileAccessPerson[];
};

export type ChatComposerFiles = {
  files: readonly ChatSendFile[];
  question: ChatComposerFileQuestion | null;
  /** The access check is running at Send: Send waits. */
  preparing: boolean;
  /** Checks these nodes for name, size and a refusal, and adds a chip at once. No question. */
  add: (nodeIds: string[], source: "picker" | "paste") => void;
  /** Pasted text: every file link on this instance in it becomes a chip. */
  onPasteText: (text: string) => void;
  remove: (nodeId: string) => void;
  /** How many picked files are still being checked (they count toward the cap). */
  checking: () => number;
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
  const [files, setFiles] = useState<ChatSendFile[]>([]);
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

  const addFiles = useCallback((next: ChatSendFile[]) => {
    if (next.length === 0) return;
    const known = new Set(filesRef.current.map((file) => file.nodeId));
    filesRef.current = [...filesRef.current, ...next.filter((file) => !known.has(file.nodeId))];
    setFiles(filesRef.current);
  }, []);

  const add = useCallback(
    (nodeIds: string[], source: "picker" | "paste") => {
      const opts = optionsRef.current;
      if (!opts || opts.disabledReason) return;
      const inFlight = [...checksRef.current].flatMap((check) => check.ids);
      const known = new Set([...filesRef.current.map((file) => file.nodeId), ...inFlight]);
      const fresh = [...new Set(nodeIds)].filter((id) => !known.has(id));
      const room = Math.max(
        0,
        CHAT_ATTACHMENTS_MAX - filesRef.current.length - inFlight.length - imageCountRef.current(),
      );
      const ids = fresh.slice(0, room);
      if (fresh.length > ids.length && source === "picker") opts.onNotice?.(chatUiLabels.filesMax);
      if (ids.length === 0) return;
      const controller = new AbortController();
      const check = { controller, ids };
      checksRef.current.add(check);
      opts.checkAccess(ids, controller.signal).then(
        (result) => {
          checksRef.current.delete(check);
          if (controller.signal.aborted) return;
          if (source === "picker" && result.notFound.length > 0) {
            opts.onNotice?.(chatUiLabels.fileNotFound);
          }
          // The chip goes in at once; the question waits for Send. A file that can never be
          // sent (the sender may not share it, and someone cannot open it) is refused here.
          const toAdd = result.nodes.filter((node) => chatFileVerdict(node) !== "refuse");
          if (toAdd.length < result.nodes.length) opts.onNotice?.(chatUiLabels.fileRefused);
          addFiles(toAdd.map((node) => toSendFile(node)));
        },
        () => {
          checksRef.current.delete(check);
          if (controller.signal.aborted) return;
          // A paste that cannot be checked stays plain text; a pick says so.
          if (source === "picker") opts.onNotice?.(chatUiLabels.fileCheckFailed);
        },
      );
    },
    [addFiles],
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

  const [preparing, setPreparing] = useState(false);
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
      finishQuestion(
        filesRef.current.map((file) => {
          const grants = grantsByNode.get(file.nodeId);
          return grants?.length ? { ...file, grants } : file;
        }),
      );
    },
    [finishQuestion],
  );

  const prepare = useCallback(async (): Promise<ChatSendFile[] | null> => {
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
    const asks = result.nodes.filter((node) => chatFileVerdict(node) === "ask");
    if (asks.length === 0) return current;
    return new Promise((resolve) => {
      resolverRef.current = resolve;
      setQuestion(questionFor(asks));
    });
  }, [remove]);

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
    checking: useCallback(
      () => [...checksRef.current].reduce((n, check) => n + check.ids.length, 0),
      [],
    ),
    answer,
    cancelQuestion: useCallback(() => finishQuestion(null), [finishQuestion]),
    preparing,
    prepare,
    clear,
  };
}
