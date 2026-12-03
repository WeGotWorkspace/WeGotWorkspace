import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import {
  chatFileVerdict,
  type ChatComposerFilePicker,
} from "@/chat-ui/src/use-chat-composer-files";
import type { ChatFileAccessNode, ChatFileAccessResult } from "@/lib/models/chat-types";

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
  onSend?: () => void;
}) {
  const checkAccess = vi.fn<() => Promise<ChatFileAccessResult>>(async () => opts.result);
  const onNotice = vi.fn();
  const onSend = opts.onSend ?? vi.fn();
  let pick: (id: string) => void = () => undefined;
  const renderPicker = (picker: ChatComposerFilePicker) => {
    pick = picker.onPick;
    return null;
  };
  render(
    <TooltipProvider>
      <ChatComposer
        onSend={onSend}
        files={{ checkAccess, renderPicker, onNotice, disabledReason: opts.disabledReason }}
      />
    </TooltipProvider>,
  );
  return { checkAccess, onNotice, onSend, pick: (id: string) => pick(id) };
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

  it("refuses with a message and adds no chip", async () => {
    const { pick, onNotice } = renderComposer({
      result: { nodes: [node({ canGrant: false, everyoneCanOpen: false })], notFound: [] },
    });
    pick("fn-1");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(chatUiLabels.fileRefused));
    expect(screen.queryByText("Plan.docx")).toBeNull();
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
