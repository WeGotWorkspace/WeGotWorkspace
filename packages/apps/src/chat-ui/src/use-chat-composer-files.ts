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
  /** Checks these nodes and adds the ones that may go; may open the question. */
  add: (nodeIds: string[], source: "picker" | "paste") => void;
  /** Pasted text: every file link on this instance in it becomes a chip. */
  onPasteText: (text: string) => void;
  remove: (nodeId: string) => void;
  answer: (
    choice: { team: ChatFileAccessLevel } | { people: Record<string, ChatFileAccessLevel> },
  ) => void;
  cancelQuestion: () => void;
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
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => controllerRef.current?.abort(), []);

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
      const known = new Set(filesRef.current.map((file) => file.nodeId));
      const fresh = [...new Set(nodeIds)].filter((id) => !known.has(id));
      const room = Math.max(
        0,
        CHAT_ATTACHMENTS_MAX - filesRef.current.length - imageCountRef.current(),
      );
      const ids = fresh.slice(0, room);
      if (fresh.length > ids.length && source === "picker") opts.onNotice?.(chatUiLabels.filesMax);
      if (ids.length === 0) return;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      opts.checkAccess(ids, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return;
          if (source === "picker" && result.notFound.length > 0) {
            opts.onNotice?.(chatUiLabels.fileNotFound);
          }
          const toAdd: ChatSendFile[] = [];
          const toAsk: ChatFileAccessNode[] = [];
          let refused = 0;
          for (const node of result.nodes) {
            const verdict = chatFileVerdict(node);
            if (verdict === "add") toAdd.push(toSendFile(node));
            else if (verdict === "ask") toAsk.push(node);
            else refused += 1;
          }
          if (refused > 0) opts.onNotice?.(chatUiLabels.fileRefused);
          addFiles(toAdd);
          if (toAsk.length > 0) setQuestion(questionFor(toAsk));
        },
        () => {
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

  const answer = useCallback<ChatComposerFiles["answer"]>(
    (choice) => {
      const asked = questionRef.current;
      if (!asked) return;
      setQuestion(null);
      addFiles(
        asked.nodes.map((node) => {
          if ("team" in choice && node.team) {
            return toSendFile(node, [{ groupSlug: node.team.groupSlug, access: choice.team }]);
          }
          const people = "people" in choice ? choice.people : {};
          const grants = (node.missing ?? []).map<ChatFileGrant>((person) => ({
            username: person.username,
            access: people[person.username] ?? "view",
          }));
          return toSendFile(node, grants);
        }),
      );
    },
    [addFiles],
  );

  const remove = useCallback((nodeId: string) => {
    filesRef.current = filesRef.current.filter((file) => file.nodeId !== nodeId);
    setFiles(filesRef.current);
  }, []);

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
    cancelQuestion: useCallback(() => setQuestion(null), []),
    clear,
  };
}
