import type { ChatAttachment } from "@/lib/models/chat-types";

/**
 * Chat images for Storybook and the mock tier: kept in memory, no network.
 * Fixture ids paint a coloured placeholder; uploads keep the picked file.
 */
const stored = new Map<string, Blob>();

const FIXTURE_COLORS: Record<string, [string, string]> = {
  "fn-00000000000000000000000000000a01": ["#2563eb", "#93c5fd"],
  "fn-00000000000000000000000000000a02": ["#059669", "#6ee7b7"],
  "fn-00000000000000000000000000000a03": ["#d97706", "#fcd34d"],
  "fn-00000000000000000000000000000a04": ["#7c3aed", "#c4b5fd"],
  "fn-00000000000000000000000000000a05": ["#db2777", "#f9a8d4"],
};

/** A fixture image that loads (see {@link loadMockChatImage}). */
export function mockChatImageFixture(index: number, name = `photo-${index}.png`): ChatAttachment {
  const nodeId = Object.keys(FIXTURE_COLORS)[index % Object.keys(FIXTURE_COLORS).length]!;
  return { nodeId, name, type: "image/png", size: 48_213 };
}

/** A fixture image the reader cannot open (deleted, or no access). */
export const MOCK_CHAT_IMAGE_UNAVAILABLE: ChatAttachment = {
  nodeId: "fn-0000000000000000000000000000dead",
  name: "gone.png",
  type: "image/png",
  size: 1_024,
};

function fixtureBlob(nodeId: string): Blob | null {
  const colors = FIXTURE_COLORS[nodeId];
  if (!colors) return null;
  const [from, to] = colors;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="640" height="480" fill="url(#g)"/></svg>`;
  return new Blob([svg], { type: "image/svg+xml" });
}

let counter = 0;

export async function storeMockChatImage(file: File): Promise<ChatAttachment> {
  counter += 1;
  const nodeId = `fn-${counter.toString(16).padStart(32, "f")}`;
  stored.set(nodeId, file);
  return {
    nodeId,
    name: file.name || "image.png",
    type: file.type || "image/png",
    size: file.size,
  };
}

export async function loadMockChatImage(nodeId: string): Promise<Blob> {
  const blob = stored.get(nodeId) ?? fixtureBlob(nodeId);
  if (!blob) throw new Error(`No mock chat image ${nodeId}`);
  return blob;
}
