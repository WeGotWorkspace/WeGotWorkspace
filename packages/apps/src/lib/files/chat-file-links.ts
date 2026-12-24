import { isFileNodeId } from "@/lib/files/file-node-id";
import { extractChatUrls } from "@/lib/meetings/meet-chat-urls";

/** The suite apps that open a Drive file by `?id=`; version 1 reads only these links. */
const FILE_LINK_PATHS = new Set(["/docs", "/sheets"]);

function ownOrigin(): string | null {
  return globalThis.location?.origin ?? null;
}

/**
 * The FileNode id a link on this instance names (`/docs?id=fn-…` or `/sheets?id=fn-…`), or
 * null. A Drive path link, the older `?file=` form and links to other hosts are plain links.
 */
export function chatFileNodeIdFromUrl(
  url: string,
  origin: string | null = ownOrigin(),
): string | null {
  if (!origin) return null;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) return null;
    if (!FILE_LINK_PATHS.has(parsed.pathname.replace(/\/+$/u, ""))) return null;
    const id = parsed.searchParams.get("id")?.trim() ?? "";
    return isFileNodeId(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Every distinct file node id named by a link in pasted text, in order. */
export function chatFileNodeIdsFromText(
  text: string,
  origin: string | null = ownOrigin(),
): string[] {
  const ids: string[] = [];
  for (const url of extractChatUrls(text)) {
    const id = chatFileNodeIdFromUrl(url, origin);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

const MARKDOWN_FILE_LINK = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/gu;
const BARE_URL = /(?:https?:\/\/|www\.)[^\s]+/giu;

/**
 * A message body without the links to this instance's files, for readers who cannot see
 * the file (room guests): a link would carry the node id. A markdown link goes with its
 * text; what caption remains is kept.
 */
export function chatBodyWithoutFileLinks(
  body: string,
  origin: string | null = ownOrigin(),
): string {
  const withoutMarkdown = body.replace(MARKDOWN_FILE_LINK, (whole, target: string) =>
    chatFileNodeIdFromUrl(target, origin) ? "" : whole,
  );
  const withoutBare = withoutMarkdown.replace(BARE_URL, (raw) => {
    const trimmed = raw.replace(/[),.;!?]+$/u, "");
    return chatFileNodeIdFromUrl(
      /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`,
      origin,
    )
      ? raw.slice(trimmed.length)
      : raw;
  });
  return withoutBare
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/gu, " ").trim())
    .filter((line, index, lines) => line !== "" || (index > 0 && lines[index - 1] !== ""))
    .join("\n")
    .trim();
}
