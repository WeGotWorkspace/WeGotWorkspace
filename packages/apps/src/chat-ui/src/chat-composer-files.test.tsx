import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import {
  chatFileVerdict,
  type ChatComposerFilePicker,
} from "@/chat-ui/src/use-chat-composer-files";
import type { ChatFileAccessNode, ChatFileAccessResult } from "@/lib/models/chat-types";

vi.mock("@/lib/files/image-downscale", () => ({
  downscaleImage: vi.fn(async (file: File) => file),
}));

function node(overrides: Partial<ChatFileAccessNode> = {}): ChatFileAccessNode {
  return {
    nodeId: "fn-1",
    name: "Plan.docx",
    type: "application/msword",
    size: 10,
    canGrant: true,
    everyoneCanOpen: true,
    ...overrides,
  };
}

describe("chatFileVerdict", () => {
  it("adds without a question when nothing is missing", () => {
    expect(chatFileVerdict(node({ team: { groupSlug: "t", name: "T", missing: false } }))).toBe(
      "add",
    );
    expect(chatFileVerdict(node({ missing: [] }))).toBe("add");
  });

  it("asks when the sender may grant and something is missing", () => {
    expect(chatFileVerdict(node({ team: { groupSlug: "t", name: "T", missing: true } }))).toBe(
      "ask",
    );
    expect(chatFileVerdict(node({ missing: [{ username: "a", displayName: "A" }] }))).toBe("ask");
  });

  it("refuses a file the sender may not share when someone cannot open it", () => {
    expect(chatFileVerdict(node({ canGrant: false, everyoneCanOpen: false }))).toBe("refuse");
  });

  it("refuses a non-granting sender in a Team channel when the Team is missing", () => {
    const team = { groupSlug: "t", name: "T", missing: true };
    expect(chatFileVerdict(node({ canGrant: false, team }))).toBe("refuse");
    expect(chatFileVerdict(node({ canGrant: false, team: { ...team, missing: false } }))).toBe(
      "add",
    );
    expect(chatFileVerdict(node({ canGrant: false }))).toBe("add");
  });
});

function renderComposer(opts: {
  result: ChatFileAccessResult;
  disabledReason?: string | null;
  onSend?: () => void | Promise<unknown>;
  initialContent?: string;
  images?: React.ComponentProps<typeof ChatComposer>["images"];
  checkImpl?: (ids: string[]) => Promise<ChatFileAccessResult>;
}) {
  const checkAccess = vi.fn<(ids: string[]) => Promise<ChatFileAccessResult>>(
    opts.checkImpl ?? (async () => opts.result),
  );
  const onNotice = vi.fn();
  const onSend = opts.onSend ?? vi.fn();
  let pick: (id: string, info?: { name: string; size?: number }) => void = () => undefined;
  const renderPicker = (picker: ChatComposerFilePicker) => {
    pick = picker.onPick;
    return null;
  };
  render(
    <TooltipProvider>
      <ChatComposer
        onSend={onSend}
        initialContent={opts.initialContent}
        images={opts.images}
        files={{ checkAccess, renderPicker, onNotice, disabledReason: opts.disabledReason }}
      />
    </TooltipProvider>,
  );
  return {
    checkAccess,
    onNotice,
    onSend,
    pick: (id: string, info?: { name: string; size?: number }) => act(() => pick(id, info)),
  };
}

describe("ChatComposer files", () => {
  it("adds a chip for a file everyone can open, then sends it", async () => {
    const { pick, onSend } = renderComposer({ result: { nodes: [node()], notFound: [] } });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({
          files: [expect.objectContaining({ nodeId: "fn-1", name: "Plan.docx" })],
        }),
      ),
    );
  });

  it("adds the chip at once and asks for the Team only at Send, then sends the grant", async () => {
    const { pick, onSend } = renderComposer({
      result: {
        nodes: [node({ team: { groupSlug: "studio", name: "Studio", missing: true } })],
        notFound: [],
      },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    expect(screen.queryByRole("button", { name: chatUiLabels.fileAccessSend })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: chatUiLabels.fileAccessSend }));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({
          files: [expect.objectContaining({ grants: [{ groupSlug: "studio", access: "view" }] })],
        }),
      ),
    );
  });

  it("keeps the chip and sends nothing when the question is cancelled", async () => {
    const { pick, onSend } = renderComposer({
      result: {
        nodes: [node({ missing: [{ username: "carol", displayName: "Carol" }] })],
        notFound: [],
      },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    fireEvent.click(await screen.findByRole("button", { name: chatUiLabels.fileAccessCancel }));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText("Plan.docx")).toBeTruthy();
  });

  it("checks again at Send and refuses, keeping the chip, when the sender may not share", async () => {
    const { pick, onSend, onNotice, checkAccess } = renderComposer({
      result: { nodes: [node()], notFound: [] },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    checkAccess.mockResolvedValueOnce({
      nodes: [node({ canGrant: false, everyoneCanOpen: false })],
      notFound: [],
    });
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileRefused));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText("Plan.docx")).toBeTruthy();
  });

  it("opens the Team dialog in a Team channel when only personal grants let people in", async () => {
    const team = { groupSlug: "studio", name: "Studio", missing: true };
    const { pick, onSend } = renderComposer({
      result: { nodes: [node({ team, missing: [] })], notFound: [] },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await screen.findByRole("button", { name: chatUiLabels.fileAccessSend });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("sends without a question in a Team channel when the Team can already open it", async () => {
    const team = { groupSlug: "studio", name: "Studio", missing: false };
    const { pick, onSend } = renderComposer({
      result: {
        nodes: [node({ team, missing: [{ username: "a", displayName: "A" }] })],
        notFound: [],
      },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
  });

  it("refuses the Send for a chip that is notFound at Send, keeping text and other chips, no dialog", async () => {
    const { pick, onSend, onNotice, checkAccess } = renderComposer({
      result: { nodes: [node(), node({ nodeId: "fn-2", name: "Other.docx" })], notFound: [] },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    pick("fn-2");
    await screen.findByText("Other.docx");
    checkAccess.mockResolvedValueOnce({
      nodes: [
        node({ missing: [{ username: "c", displayName: "C" }] }),
        node({ nodeId: "fn-2", name: "Other.docx" }),
      ],
      notFound: ["fn-2"],
    });
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileNotFound));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: chatUiLabels.fileAccessSend })).toBeNull();
    expect(screen.getByText("Plan.docx")).toBeTruthy();
    expect(screen.queryByText("Other.docx")).toBeNull();
  });

  it("refuses the whole Send, with no dialog, when one chip is refused and another needs a question", async () => {
    const { pick, onSend, onNotice, checkAccess } = renderComposer({
      result: { nodes: [node(), node({ nodeId: "fn-2", name: "Other.docx" })], notFound: [] },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    pick("fn-2");
    await screen.findByText("Other.docx");
    checkAccess.mockResolvedValueOnce({
      nodes: [
        node({ missing: [{ username: "c", displayName: "C" }] }),
        node({ nodeId: "fn-2", name: "Other.docx", canGrant: false, everyoneCanOpen: false }),
      ],
      notFound: [],
    });
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileRefused));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: chatUiLabels.fileAccessSend })).toBeNull();
    expect(screen.getByText("Other.docx")).toBeTruthy();
  });

  it("keeps the text and the chips when the save of a send with files fails", async () => {
    const onSend = vi.fn(() => Promise.reject(new Error("offline")));
    const { pick } = renderComposer({
      result: { nodes: [node()], notFound: [] },
      onSend,
      initialContent: "see this",
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Plan.docx")).toBeTruthy();
    expect(document.querySelector(".ProseMirror")?.textContent).toContain("see this");
  });

  it("clears the chips once the save of a send with files resolves", async () => {
    const onSend = vi.fn(() => Promise.resolve());
    const { pick } = renderComposer({ result: { nodes: [node()], notFound: [] }, onSend });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(screen.queryByText("Plan.docx")).toBeNull());
  });

  it("keeps both chips when a paste follows a pick before the first check resolves", async () => {
    const waiting: Array<() => void> = [];
    const { pick } = renderComposer({
      result: { nodes: [], notFound: [] },
      checkImpl: (ids) =>
        new Promise((resolve) => {
          waiting.push(() =>
            resolve({
              nodes: ids.map((id) => node({ nodeId: id, name: `${id}.docx` })),
              notFound: [],
            }),
          );
        }),
    });
    pick("fn-1");
    pick("fn-2");
    waiting.forEach((release) => release());
    await screen.findByText("fn-1.docx");
    await screen.findByText("fn-2.docx");
  });

  it("never lets files being checked take the tray past the cap of 10", async () => {
    const waiting: Array<() => void> = [];
    const { pick, checkAccess } = renderComposer({
      result: { nodes: [], notFound: [] },
      checkImpl: (ids) =>
        new Promise((resolve) => {
          waiting.push(() =>
            resolve({
              nodes: ids.map((id) => node({ nodeId: id, name: `${id}.docx` })),
              notFound: [],
            }),
          );
        }),
    });
    for (let i = 1; i <= 12; i += 1) pick(`fn-${i}`);
    expect(checkAccess).toHaveBeenCalledTimes(10);
    waiting.forEach((release) => release());
    await screen.findByText("fn-10.docx");
    expect(screen.queryByText("fn-11.docx")).toBeNull();
  });

  it("counts a file still being checked toward the cap when images are added", async () => {
    let n = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++n}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const upload = vi.fn(() => new Promise<never>(() => undefined)) as unknown as NonNullable<
      NonNullable<typeof ChatComposer extends (p: infer P) => unknown ? P : never>["images"]
    >["upload"];
    const { pick } = renderComposer({
      result: { nodes: [], notFound: [] },
      checkImpl: () => new Promise(() => undefined),
      images: { upload },
    });
    pick("fn-1");
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = Array.from(
      { length: 10 },
      (_, i) => new File(["x"], `${i}.png`, { type: "image/png" }),
    );
    fireEvent.change(input, { target: { files } });
    await waitFor(() => expect(upload).toHaveBeenCalled());
    expect(upload).toHaveBeenCalledTimes(9);
  });

  it("keeps a chip for a file that cannot be shared and refuses at Send", async () => {
    const { pick, onNotice, onSend } = renderComposer({
      result: { nodes: [node({ canGrant: false, everyoneCanOpen: false })], notFound: [] },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    expect(onNotice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileRefused));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText("Plan.docx")).toBeTruthy();
  });

  it("shows a picked file's chip before the access check resolves", async () => {
    const { pick } = renderComposer({
      result: { nodes: [], notFound: [] },
      checkImpl: () => new Promise(() => undefined),
    });
    pick("fn-1", { name: "Picked.docx", size: 12 });
    expect(screen.getByText("Picked.docx")).toBeTruthy();
  });

  it("shows a loading chip for a pasted link, fills it in, and drops it when not found", async () => {
    const release: Array<() => void> = [];
    const { pick, onNotice } = renderComposer({
      result: { nodes: [], notFound: [] },
      checkImpl: (ids) =>
        new Promise((resolve) => {
          release.push(() =>
            resolve(
              ids[0] === "fn-1" ? { nodes: [node()], notFound: [] } : { nodes: [], notFound: ids },
            ),
          );
        }),
    });
    pick("fn-1");
    pick("fn-2");
    expect(screen.getAllByText(chatUiLabels.fileChecking)).toHaveLength(2);
    release.forEach((go) => go());
    await screen.findByText("Plan.docx");
    await waitFor(() => expect(screen.queryByText(chatUiLabels.fileChecking)).toBeNull());
    expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileNotFound);
  });

  it("shows a busy Send while the Send-time check runs and keeps the chips", async () => {
    const { pick, checkAccess } = renderComposer({ result: { nodes: [node()], notFound: [] } });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    checkAccess.mockImplementationOnce(() => new Promise(() => undefined));
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    expect(screen.getByRole("button", { name: /send/i }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("Plan.docx")).toBeTruthy();
  });

  it("keeps text typed after Send when the save resolves", async () => {
    let finishSave: () => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((resolve) => (finishSave = resolve)));
    const { pick } = renderComposer({ result: { nodes: [node()], notFound: [] }, onSend });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(document.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    await act(async () => {
      finishSave();
    });
    await waitFor(() => expect(screen.queryByText("Plan.docx")).toBeNull());
    expect(document.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("true");
  });

  it("does not send a file added while the Send-time check runs", async () => {
    const { pick, onSend, checkAccess } = renderComposer({
      result: { nodes: [node()], notFound: [] },
    });
    pick("fn-1");
    await screen.findByText("Plan.docx");
    let release: (result: ChatFileAccessResult) => void = () => undefined;
    checkAccess.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    checkAccess.mockClear();
    pick("fn-2", { name: "Late.docx", size: 1 });
    expect(screen.queryByText("Late.docx")).toBeNull();
    expect(checkAccess).not.toHaveBeenCalled();
    await act(async () => {
      release({ nodes: [node()], notFound: [] });
    });
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({
          files: [expect.objectContaining({ nodeId: "fn-1" })],
        }),
      ),
    );
  });

  it("sends the file when the first check fails after Send and the Send-time check passes", async () => {
    const pending: Array<{
      resolve: (result: ChatFileAccessResult) => void;
      reject: (error: Error) => void;
    }> = [];
    const onSend = vi.fn();
    const { pick } = renderComposer({
      result: { nodes: [], notFound: [] },
      onSend,
      checkImpl: () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    });
    pick("fn-1");
    expect(screen.getByText(chatUiLabels.fileChecking)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[0].reject(new Error("offline"));
      pending[1].resolve({ nodes: [node()], notFound: [] });
    });
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({ files: [expect.objectContaining({ nodeId: "fn-1" })] }),
      ),
    );
  });

  it("says so when the file is not found", async () => {
    const { pick, onNotice } = renderComposer({ result: { nodes: [], notFound: ["fn-1"] } });
    pick("fn-1");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileNotFound));
  });

  it("disables Attach file offline and does not check pasted links", () => {
    const { checkAccess } = renderComposer({
      result: { nodes: [], notFound: [] },
      disabledReason: chatUiLabels.attachFileOffline,
    });
    expect(
      screen.getByRole("button", { name: chatUiLabels.attachFileOffline }).hasAttribute("disabled"),
    ).toBe(true);
    expect(checkAccess).not.toHaveBeenCalled();
  });
});
