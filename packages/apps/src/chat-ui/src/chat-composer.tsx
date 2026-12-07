import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Editor } from "@tiptap/react";
import { ImagePlus, Paperclip, X } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { ComposerSendButton } from "@/button/src/composer-send-button";
import { Popover, PopoverAnchor, PopoverContent } from "@/ui/popover";
import { focusTextEditorFromChromeEvent } from "@/text-editor-core/src/text-editor-chrome-focus";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { getTextEditorContent } from "@/text-editor-core/src/text-editor-content";
import type { TextEditorFeature } from "@/text-editor-core/src/text-editor-extensions";
import { CHAT_COMPOSER_BASIC } from "@/chat-ui/src/chat-composer-allow";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";
import { ChatMentionMenu } from "@/chat-ui/src/chat-mention-menu";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { parseChatMentions } from "@/chat-ui/src/chat-mention-utils";
import { ChatMentionNode } from "@/chat-ui/src/chat-mention-node";
import { shouldSendChatOnEnter } from "@/chat-ui/src/chat-send-on-enter";
import type {
  ChatImageUploader,
  ChatLinkPreview as ChatLinkPreviewModel,
  ChatLinkPreviewRequest,
  ChatMentionPrincipal,
  ChatSendPayload,
} from "@/lib/models/chat-types";
import { ChatComposerImageTray } from "@/chat-ui/src/chat-composer-image-tray";
import { ChatComposerFileTray } from "@/chat-ui/src/chat-composer-file-tray";
import type { ChatFileRef, ChatSendFile } from "@/lib/models/chat-types";
import { ChatFileAccessDialog } from "@/chat-ui/src/chat-file-access-dialog";
import {
  useChatComposerFiles,
  type ChatComposerFilesOptions,
} from "@/chat-ui/src/use-chat-composer-files";
import { ChatLinkPreview } from "@/chat-ui/src/chat-link-preview";
import {
  CHAT_IMAGE_TYPES,
  chatImageFilesFromTransfer,
  useChatComposerImages,
} from "@/chat-ui/src/use-chat-composer-images";
import { useChatComposerMentions } from "@/chat-ui/src/use-chat-composer-mentions";
import { useChatComposerLinkPreviews } from "@/chat-ui/src/use-chat-composer-link-previews";
import { useChatLinkPreviewSources } from "@/chat-ui/src/use-chat-link-preview-sources";
import { cn } from "@/lib/utils";
import "@/text-editor-core/src/text-editor.css";
import "@/chat-ui/src/chat-ui.css";
import "@/chat-ui/src/chat-composer.css";

/** Stable across renders: the editor reads its extensions once. */
const CHAT_COMPOSER_EXTENSIONS = [ChatMentionNode];

export type ChatComposerImagesOptions = {
  /** Stores one image; the message then carries what it answers. */
  upload: ChatImageUploader;
  /** Why images cannot be added right now (offline); the button is then disabled. */
  disabledReason?: string | null;
  /** A short notice for the person, e.g. files that were not images. */
  onNotice?: (message: string) => void;
};

export type ChatComposerProps = {
  principals?: readonly ChatMentionPrincipal[];
  initialContent?: string;
  placeholder?: string;
  disabled?: boolean;
  /** A promise lets a send with files keep the text and chips until the save resolves. */
  onSend: (payload: ChatSendPayload) => void | Promise<unknown>;
  onCancel?: () => void;
  /**
   * Typing activity: `true` on every edit that leaves content in the composer,
   * `false` when it empties, blurs, or a message is sent. Callers throttle.
   */
  onTypingChange?: (typing: boolean) => void;
  /** A text send button ("Comment") instead of the send icon, with its shortcut shown. */
  submitLabel?: string;
  submitShortcut?: string;
  /** Before the input, e.g. the author's avatar. */
  leading?: ReactNode;
  /**
   * What the input may hold besides text and mentions. Typing, pasting and pasted markdown
   * are all held to it: a heading or table pasted in keeps its text and loses its shape.
   * Pass a stable array (`CHAT_COMPOSER_BASIC`, `CHAT_COMPOSER_RICH`).
   */
  allow?: readonly TextEditorFeature[];
  /**
   * Lets the person add images (button, paste, drop). The text becomes their caption
   * and may then be empty. Absent: text only.
   */
  images?: ChatComposerImagesOptions;
  /** Lets the person attach Drive files (button, tray). Absent: no file button. */
  files?: ChatComposerFilesOptions;
  /**
   * Asks for a preview of a pasted outside link (#2492). The card shows above the text
   * until sent and has a remove button; a removed card is not sent. Absent: no cards.
   */
  requestLinkPreview?: ChatLinkPreviewRequest;
  /** Cards shown from the start (stories, tests); pasted ones join them. */
  linkPreviews?: readonly ChatLinkPreviewModel[];
  onRemoveLinkPreview?: (url: string) => void;
  className?: string;
};

export function ChatComposer({
  principals = [],
  initialContent = "",
  placeholder = chatUiLabels.composerPlaceholder,
  disabled = false,
  onSend,
  onCancel,
  onTypingChange,
  submitLabel,
  submitShortcut,
  leading,
  allow = CHAT_COMPOSER_BASIC,
  images,
  files: fileOptions,
  requestLinkPreview,
  linkPreviews: initialLinkPreviews,
  onRemoveLinkPreview,
  className,
}: ChatComposerProps) {
  const linkPreviewState = useChatComposerLinkPreviews(requestLinkPreview, initialLinkPreviews);
  const linkPreviewStateRef = useRef(linkPreviewState);
  linkPreviewStateRef.current = linkPreviewState;
  const shownLinkPreviews = useChatLinkPreviewSources(linkPreviewState.previews);
  const fileCountRef = useRef<() => number>(() => 0);
  const imageState = useChatComposerImages(images?.upload, () => fileCountRef.current());
  const imageStateRef = useRef(imageState);
  imageStateRef.current = imageState;
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const fileState = useChatComposerFiles(fileOptions, () => imageStateRef.current.images.length);
  const fileStateRef = useRef(fileState);
  fileStateRef.current = fileState;
  fileCountRef.current = () => fileStateRef.current.files.length;
  const fileOptionsRef = useRef(fileOptions);
  fileOptionsRef.current = fileOptions;
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [sending, setSending] = useState(false);
  const frozen = sending || fileState.preparing;
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const imagesEnabled = Boolean(images) && !images?.disabledReason && !disabled && !frozen;
  const imagesEnabledRef = useRef(imagesEnabled);
  imagesEnabledRef.current = imagesEnabled;
  /** Adds what it can from `files`; true when the event carried any file. */
  const addImageFiles = useCallback((files: File[], total: number): boolean => {
    if (total === 0) return false;
    // Frozen from Send until the save settles: what was checked is what goes out.
    if (!imagesEnabledRef.current || frozenRef.current) return true;
    const { skipped } = imageStateRef.current.add(files);
    const notSkipped = files.length - skipped;
    const left = total - notSkipped;
    if (left > 0) imagesRef.current?.onNotice?.(chatUiLabels.imagesSkipped(left));
    return true;
  }, []);
  /** Files from the chooser or the host dialog: only the image types we take. */
  const addPickedFiles = useCallback(
    (files: File[]) => {
      addImageFiles(
        files.filter((file) => (CHAT_IMAGE_TYPES as readonly string[]).includes(file.type)),
        files.length,
      );
    },
    [addImageFiles],
  );
  // Images come from the device only (chooser, paste, drop); Drive files use Attach file.
  const openImages = useCallback(() => {
    if (!imagesEnabledRef.current) return;
    uploadInputRef.current?.click();
  }, []);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const onTypingChangeRef = useRef(onTypingChange);
  onTypingChangeRef.current = onTypingChange;
  const mentionKeyRef = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const editorRef = useRef<Editor | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // Sending a stored body nobody touched sends it as stored: the editor's schema can be
  // narrower than what an earlier composer wrote, and re-serializing would flatten it.
  const editedRef = useRef(false);
  const initialRef = useRef(initialContent);
  initialRef.current = initialContent;

  const sendingRef = useRef(false);
  const submit = useCallback(
    (current: Editor) => {
      // What would be sent right now; read again after the Send-time check, so a change made
      // while it ran is what goes out.
      const readDraft = () => {
        const unedited = !editedRef.current && initialRef.current.trim() !== "";
        const body = unedited
          ? initialRef.current.trim()
          : getTextEditorContent(current, "markdown").trim();
        return { body, pending: imageStateRef.current, files: fileStateRef.current.files };
      };
      const { body, pending, files: sendFiles } = readDraft();
      // Images still uploading (or failed) hold the send: it would lose them.
      if (pending.images.length > 0 && !pending.ready) return;
      if (!body && pending.attachments.length === 0 && sendFiles.length === 0) return;
      // Files never wait in the outbox: offline, Send is refused and the chips stay.
      const filesOffline = fileOptionsRef.current?.disabledReason;
      if (sendFiles.length > 0 && filesOffline) {
        fileOptionsRef.current?.onNotice?.(chatUiLabels.sendFilesOffline);
        return;
      }
      if (fileStateRef.current.preparing || sendingRef.current) return;
      const unfreeze = () => {
        sendingRef.current = false;
        setSending(false);
      };
      const finish = (files: ChatSendFile[]) => {
        // The composer was frozen since Send, so this is the draft that was checked.
        const now = readDraft();
        const attachments = now.pending.attachments;
        if (!now.body && attachments.length === 0 && files.length === 0) {
          unfreeze();
          return;
        }
        const previews = linkPreviewStateRef.current.take();
        const sent = onSendRef.current({
          body: now.body,
          mentions: parseChatMentions(now.body, principals),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(previews.length > 0 ? { previews } : {}),
          ...(files.length > 0 ? { files } : {}),
        });
        const clearAll = () => {
          current.commands.clearContent();
          now.pending.clear();
          fileStateRef.current.clear();
          onTypingChangeRef.current?.(false);
        };
        // A send with files is not queued: text and chips stay until the save resolves,
        // and come back untouched when it fails.
        if (files.length === 0 || !sent) {
          unfreeze();
          // The caller reports a failure; text without files falls back to the outbox.
          void Promise.resolve(sent).catch(() => undefined);
          clearAll();
          return;
        }
        sent.then(clearAll, () => undefined).finally(unfreeze);
      };
      if (sendFiles.length === 0) {
        finish([]);
        return;
      }
      sendingRef.current = true;
      setSending(true);

      // Access is checked now, not when the chip went in: if someone cannot open a file,
      // the question comes first. Null (refused or cancelled) leaves text and chips alone.
      void fileStateRef.current.prepare().then((prepared) => {
        if (prepared) finish(prepared);
        else unfreeze();
      }, unfreeze);
    },
    [principals],
  );
  // The editor keeps its first `handleKeyDown`; read the latest submit (and
  // so the latest principals) through a ref, or Enter sends no mentions.
  const submitRef = useRef(submit);
  submitRef.current = submit;

  const editor = useTextEditor({
    content: initialContent,
    format: "markdown",
    extraExtensions: CHAT_COMPOSER_EXTENSIONS,
    // An existing body loads with the schema the reader (`ChatMarkdownBody`) uses, so a stored
    // heading, table, task list or strikethrough survives an edit. A new message is held to `allow`.
    ...(initialContent.trim()
      ? { links: { linkify: true, openOnClick: false }, hardBreakHtml: false }
      : { allow }),
    editable: !disabled,
    placeholder,
    onUpdate: ({ content }) => {
      editedRef.current = true;
      onTypingChangeRef.current?.(content.trim().length > 0);
    },
    editorProps: {
      handleDOMEvents: {
        blur: () => {
          onTypingChangeRef.current?.(false);
          return false;
        },
      },
      // A pasted or dropped image joins the tray; other files are not the text's to keep.
      // A pasted outside link also asks for its preview card; the text pastes as usual.
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) {
          const text = event.clipboardData?.getData("text/plain") ?? "";
          linkPreviewStateRef.current.onPasteText(text);
          // A link to a file on this instance also becomes a file chip; the text pastes as usual.
          if (!frozenRef.current) fileStateRef.current.onPasteText(text);
          return false;
        }
        return addImageFiles(chatImageFilesFromTransfer(event.clipboardData), files.length);
      },
      handleDrop: (_view, event) => {
        const transfer = (event as globalThis.DragEvent).dataTransfer;
        const files = Array.from(transfer?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        return addImageFiles(chatImageFilesFromTransfer(transfer), files.length);
      },
      handleKeyDown: (_view, event) => {
        if (mentionKeyRef.current(event)) return true;
        if (event.key === "Escape" && onCancelRef.current) {
          event.preventDefault();
          onCancelRef.current();
          return true;
        }
        const current = editorRef.current;
        // Enter sends everywhere (Chat, Meet, task and Docs comments);
        // Shift+Enter starts a new line.
        if (current && shouldSendChatOnEnter(event)) {
          event.preventDefault();
          submitRef.current(current);
          return true;
        }
        return false;
      },
    },
  });
  editorRef.current = editor;
  useEffect(() => {
    // No `update` event: a stored body nobody touched must not count as edited.
    editor?.setEditable(!disabled && !frozen, false);
  }, [editor, disabled, frozen]);

  const mentions = useChatComposerMentions(editor, principals);
  mentionKeyRef.current = mentions.onMenuKeyDown;

  const onCardMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    focusTextEditorFromChromeEvent(event, editor);
  };
  // A drop on the card's chrome (the tray, the padding) counts like one on the text.
  const onCardDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (images && event.dataTransfer.types.includes("Files")) event.preventDefault();
  };
  const onCardDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!images || event.defaultPrevented) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    addImageFiles(chatImageFilesFromTransfer(event.dataTransfer), files.length);
  };
  const filesHoldSend = fileState.question !== null || fileState.preparing;
  const imagesHoldSend = imageState.images.length > 0 && !imageState.ready;
  const sendDisabled = disabled || imagesHoldSend || filesHoldSend;

  // One line to start, growing with the text. Markdown comes from typing (`**bold**`,
  // `- list`) and the editor shortcuts; there is no format bar.
  return (
    <div
      className={cn("chat-ui chat-composer", leading ? "chat-composer--leading" : null, className)}
    >
      {leading ? <div className="chat-composer__leading">{leading}</div> : null}
      <Popover
        open={mentions.query !== null}
        onOpenChange={(open) => {
          if (!open) mentions.dismiss();
        }}
      >
        <PopoverAnchor asChild>
          <div
            ref={cardRef}
            className="chat-composer__card"
            onMouseDown={onCardMouseDown}
            onDragOver={onCardDragOver}
            onDrop={onCardDrop}
          >
            <ChatComposerImageTray
              images={imageState.images}
              onRemove={(key) => {
                if (!frozen) imageState.remove(key);
              }}
              onRetry={imageState.retry}
            />
            {fileOptions ? (
              <ChatComposerFileTray
                files={fileState.files.map(
                  ({ nodeId, name, size, type, loading }): ChatFileRef => ({
                    nodeId,
                    state: "open",
                    name: loading ? chatUiLabels.fileChecking : name,
                    size,
                    ...(type ? { type } : {}),
                  }),
                )}
                onRemove={(nodeId) => {
                  if (!frozen) fileState.remove(nodeId);
                }}
              />
            ) : null}
            {shownLinkPreviews.length > 0 ? (
              <ul className="chat-composer__link-previews">
                {shownLinkPreviews.map((preview) => (
                  <li key={preview.url}>
                    <ChatLinkPreview
                      preview={preview}
                      onRemove={() => {
                        linkPreviewState.remove(preview.url);
                        onRemoveLinkPreview?.(preview.url);
                      }}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="chat-composer__row">
              <div className="chat-composer__sheet">
                <TextEditorSheet
                  editor={editor}
                  variant="inline"
                  onAttachImage={imagesEnabled ? openImages : undefined}
                />
              </div>
              {images ? (
                <>
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept={CHAT_IMAGE_TYPES.join(",")}
                    multiple
                    hidden
                    tabIndex={-1}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      addPickedFiles(files);
                    }}
                  />
                  <IconButton
                    label={images.disabledReason ?? chatUiLabels.addImage}
                    icon={<ImagePlus />}
                    size="md"
                    variant="ghost"
                    onClick={openImages}
                    disabled={!imagesEnabled}
                  />
                </>
              ) : null}
              {fileOptions ? (
                <IconButton
                  label={fileOptions.disabledReason ?? chatUiLabels.attachFile}
                  icon={<Paperclip />}
                  size="md"
                  variant="ghost"
                  onClick={() => setFilePickerOpen(true)}
                  disabled={disabled || frozen || Boolean(fileOptions.disabledReason)}
                />
              ) : null}
              {onCancel ? (
                <IconButton
                  label={chatUiLabels.cancel}
                  icon={<X />}
                  size="md"
                  variant="ghost"
                  onClick={onCancel}
                  disabled={disabled}
                />
              ) : null}
              {submitLabel ? (
                <Button
                  className="chat-composer__submit"
                  variant="outline"
                  size="md"
                  onClick={() => {
                    if (editor) submit(editor);
                  }}
                  disabled={sendDisabled}
                  aria-keyshortcuts="Enter"
                >
                  {submitLabel}
                  {submitShortcut ? (
                    <kbd className="chat-composer__shortcut" aria-hidden>
                      {submitShortcut}
                    </kbd>
                  ) : null}
                </Button>
              ) : (
                <ComposerSendButton
                  onClick={() => {
                    if (editor) submit(editor);
                  }}
                  disabled={sendDisabled}
                  busy={fileState.preparing}
                />
              )}
            </div>
          </div>
        </PopoverAnchor>
        <PopoverContent
          frost
          side="top"
          align="start"
          sideOffset={8}
          className="chat-composer__mentions"
          // The caret stays in the composer: typing keeps filtering the list.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // A click in the composer itself moves the caret; it is not "outside".
          onInteractOutside={(event) => {
            const target = event.target as Node | null;
            if (target && cardRef.current?.contains(target)) event.preventDefault();
          }}
        >
          {mentions.query ? (
            <ChatMentionMenu
              principals={principals}
              query={mentions.query.query}
              open
              activeIndex={mentions.activeIndex}
              onSelect={mentions.selectPrincipal}
            />
          ) : null}
        </PopoverContent>
      </Popover>
      {/* Outside the card: a dialog's clicks and drops must not reach the card's handlers. */}
      {fileOptions?.renderPicker?.({
        open: filePickerOpen,
        onClose: () => setFilePickerOpen(false),
        onPick: (nodeId, info) => {
          setFilePickerOpen(false);
          fileState.add([nodeId], "picker", info);
        },
      })}
      {fileState.question ? (
        <ChatFileAccessDialog
          open
          fileNames={fileState.question.nodes.map((node) => node.name)}
          team={fileState.question.team}
          people={fileState.question.people}
          onCancel={fileState.cancelQuestion}
          onConfirm={fileState.answer}
        />
      ) : null}
    </div>
  );
}
