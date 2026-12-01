import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { ChatComposer, type ChatComposerImagePicker } from "@/chat-ui/src/chat-composer";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import type { ChatAttachment, ChatImageUploader } from "@/lib/models/chat-types";

function image(name: string, type = "image/png"): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

function attachment(name: string, nodeId = "fn-00000000000000000000000000000001"): ChatAttachment {
  return { nodeId, name, type: "image/png", size: 3 };
}

/** An uploader whose answers the test settles by hand. */
function heldUploader() {
  const pending: Array<{ file: File; resolve: (a: ChatAttachment) => void; reject: () => void }> =
    [];
  const upload = vi.fn<ChatImageUploader>(
    (file) =>
      new Promise<ChatAttachment>((resolve, reject) => {
        pending.push({ file, resolve, reject: () => reject(new Error("nope")) });
      }),
  );
  return { upload, pending };
}

function renderComposer(props: Partial<Parameters<typeof ChatComposer>[0]> = {}) {
  const onSend = props.onSend ?? vi.fn();
  render(
    <TooltipProvider delayDuration={0}>
      <ChatComposer onSend={onSend} {...props} />
    </TooltipProvider>,
  );
  return { onSend };
}

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).toBeInstanceOf(HTMLInputElement);
  return input!;
}

function pick(files: File[]) {
  fireEvent.change(fileInput(), { target: { files } });
}

describe("ChatComposer images", () => {
  beforeEach(() => {
    let n = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++n}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows no image button without an uploader", () => {
    renderComposer();
    expect(screen.queryByRole("button", { name: chatUiLabels.addImage })).toBeNull();
  });

  it("uploads a picked image at once and holds Send until it is stored", async () => {
    const uploader = heldUploader();
    const { onSend } = renderComposer({ images: { upload: uploader.upload } });

    pick([image("a.png")]);

    expect(uploader.upload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("img", { name: "a.png" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(chatUiLabels.imageUploading);
    const send = screen.getByRole("button", { name: chatUiLabels.send });
    expect((send as HTMLButtonElement).disabled).toBe(true);

    await act(async () => uploader.pending[0]!.resolve(attachment("a.png")));

    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    // No text: the images go on their own.
    expect(onSend).toHaveBeenCalledWith({
      body: "",
      mentions: [],
      attachments: [attachment("a.png")],
    });
    expect(screen.queryByRole("img", { name: "a.png" })).toBeNull();
  });

  it("leaves non-images out and says so", () => {
    const uploader = heldUploader();
    const onNotice = vi.fn();
    renderComposer({ images: { upload: uploader.upload, onNotice } });

    pick([image("a.png"), image("notes.pdf", "application/pdf"), image("x.svg", "image/svg+xml")]);

    expect(uploader.upload).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith(chatUiLabels.imagesSkipped(2));
  });

  it("aborts the upload of an image removed before it is stored", () => {
    const uploader = heldUploader();
    renderComposer({ images: { upload: uploader.upload } });
    pick([image("a.png")]);
    const signal = uploader.upload.mock.calls[0]![1]!.signal!;

    fireEvent.click(screen.getByRole("button", { name: `${chatUiLabels.removeImage} a.png` }));

    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("img", { name: "a.png" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: chatUiLabels.send }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("keeps a failed upload in the tray until it is retried", async () => {
    const uploader = heldUploader();
    renderComposer({ images: { upload: uploader.upload } });
    pick([image("a.png")]);

    await act(async () => uploader.pending[0]!.reject());

    const retry = await screen.findByTitle(chatUiLabels.imageFailed);
    expect(
      (screen.getByRole("button", { name: chatUiLabels.send }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(retry);
    expect(uploader.upload).toHaveBeenCalledTimes(2);
  });

  it("adds a pasted image", async () => {
    const uploader = heldUploader();
    renderComposer({ images: { upload: uploader.upload } });
    const prose = await waitFor(() => {
      const el = document.querySelector(".ProseMirror");
      expect(el).toBeInstanceOf(HTMLElement);
      return el as HTMLElement;
    });

    const file = image("shot.png");
    fireEvent.paste(prose, {
      clipboardData: { files: [file], types: ["Files"], getData: () => "" },
    });

    expect(uploader.upload).toHaveBeenCalledWith(file, expect.anything());
  });

  it("disables the image button while images cannot be added", () => {
    renderComposer({
      images: { upload: vi.fn(), disabledReason: chatUiLabels.addImageOffline },
    });
    expect(
      (screen.getByRole("button", { name: chatUiLabels.addImageOffline }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("caps one message at ten images", () => {
    const uploader = heldUploader();
    const onNotice = vi.fn();
    renderComposer({ images: { upload: uploader.upload, onNotice } });

    pick(Array.from({ length: 12 }, (_, i) => image(`${i}.png`)));

    expect(uploader.upload).toHaveBeenCalledTimes(10);
    expect(onNotice).toHaveBeenCalledWith(chatUiLabels.imagesSkipped(2));
  });

  it("opens the host's image dialog instead of the file chooser, and takes its files", () => {
    const uploader = heldUploader();
    const renderPicker = vi.fn((picker: ChatComposerImagePicker) =>
      picker.open ? (
        <button type="button" onClick={() => picker.onFiles([image("drive.png")])}>
          Pick from Drive
        </button>
      ) : null,
    );
    renderComposer({ images: { upload: uploader.upload, renderPicker } });

    fireEvent.click(screen.getByRole("button", { name: chatUiLabels.addImage }));
    fireEvent.click(screen.getByRole("button", { name: "Pick from Drive" }));

    expect(uploader.upload).toHaveBeenCalledWith(
      expect.objectContaining({ name: "drive.png" }),
      expect.anything(),
    );
    expect(screen.queryByRole("button", { name: "Pick from Drive" })).toBeNull();
  });
});
