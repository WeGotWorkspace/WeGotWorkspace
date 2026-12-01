import type {
  ChatAuthorPresenceMap,
  ChatLinkPreview,
  ChatMentionPrincipal,
  ChatMessage,
  ChatUnfurlMap,
} from "@/lib/models/chat-types";
import { mapChatPreviews } from "@/lib/meetings/meet-chat-urls";
import {
  LINK_PREVIEW_FIXTURE_ICON,
  LINK_PREVIEW_FIXTURE_IMAGE,
} from "@/lib/api/mock/link-preview-fixture-images";

export const CHAT_STORY_CURRENT_USER_ID = "demo.user";

export const CHAT_STORY_PRINCIPALS: ChatMentionPrincipal[] = [
  { id: "ada.lovelace", displayName: "Ada Lovelace" },
  { id: "grace.hopper", displayName: "Grace Hopper" },
  { id: "demo.user", displayName: "Demo User" },
];

export const CHAT_STORY_AUTHOR_PRESENCE: ChatAuthorPresenceMap = {
  "ada.lovelace": "online",
  "grace.hopper": "offline",
  "demo.user": "online",
};

export const CHAT_STORY_UNFURL: ChatUnfurlMap = {
  "https://docs.example.com/notes/sprint": {
    url: "https://docs.example.com/notes/sprint",
    kind: "internal-docs",
    title: "Sprint notes",
    docsId: "doc-sprint",
    content: "# Sprint notes\n\nShip **chat** and voice in the same workspace.",
  },
  "https://drive.example.com/files/brief": {
    url: "https://drive.example.com/files/brief",
    kind: "internal-file",
    title: "Brief.pdf",
    fileId: "file-brief",
  },
  "https://example.com/blog": {
    url: "https://example.com/blog",
    kind: "external",
    title: "Example blog",
    description: "A fixture OG card",
    siteName: "example.com",
  },
};

export const CHAT_STORY_PREVIEW_DOCS = CHAT_STORY_UNFURL["https://docs.example.com/notes/sprint"]!;
export const CHAT_STORY_PREVIEW_FILE = CHAT_STORY_UNFURL["https://drive.example.com/files/brief"]!;
export const CHAT_STORY_PREVIEW_EXTERNAL = CHAT_STORY_UNFURL["https://example.com/blog"]!;

const START = Date.parse("2026-09-01T09:00:00.000Z");

function message(
  partial: Partial<ChatMessage> & Pick<ChatMessage, "id" | "authorId" | "authorName" | "body">,
): ChatMessage {
  return {
    createdAt: START,
    reactions: [],
    mentions: [],
    previews: [],
    ...partial,
  };
}

export const CHAT_STORY_MESSAGE_DOCS = message({
  id: "msg-docs",
  authorId: "ada.lovelace",
  authorName: "Ada Lovelace",
  body: "Morning — notes are in https://docs.example.com/notes/sprint",
  createdAt: START,
  reactions: [{ emoji: "👍", authors: [CHAT_STORY_CURRENT_USER_ID] }],
  previews: [CHAT_STORY_PREVIEW_DOCS],
});

export const CHAT_STORY_MESSAGE_FILE = message({
  id: "msg-file",
  authorId: "grace.hopper",
  authorName: "Grace Hopper",
  body: "Shared the brief: https://drive.example.com/files/brief",
  createdAt: START + 75 * 60_000,
  previews: [CHAT_STORY_PREVIEW_FILE],
});

export const CHAT_STORY_MESSAGE_EXTERNAL = message({
  id: "msg-external",
  authorId: "ada.lovelace",
  authorName: "Ada Lovelace",
  body: "Worth a read: https://example.com/blog",
  createdAt: START + 80 * 60_000,
  previews: [CHAT_STORY_PREVIEW_EXTERNAL],
});

export const CHAT_STORY_MESSAGE_MISSING = message({
  id: "msg-missing",
  authorId: "grace.hopper",
  authorName: "Grace Hopper",
  body: "This link has no unfurl: https://unknown.example/x",
  createdAt: START + 85 * 60_000,
  previews: [],
});

export const CHAT_STORY_MESSAGE_EDITED = message({
  id: "msg-edited",
  authorId: "demo.user",
  authorName: "Demo User",
  body: "Updated the **agenda** after standup.",
  createdAt: START + 90 * 60_000,
  editedAt: START + 95 * 60_000,
});

export const CHAT_STORY_MESSAGE_DELETED = message({
  id: "msg-deleted",
  authorId: "ada.lovelace",
  authorName: "Ada Lovelace",
  body: "",
  createdAt: START + 100 * 60_000,
  deletedAt: START + 101 * 60_000,
});

export const CHAT_STORY_MESSAGE_PLAIN = message({
  id: "msg-plain",
  authorId: "ada.lovelace",
  authorName: "Ada Lovelace",
  body: "Hey @Demo User — can you review the notes?",
  createdAt: START + 5 * 60_000,
  mentions: [{ id: "demo.user", displayName: "Demo User" }],
  replyCount: 2,
});

export const CHAT_STORY_MESSAGE_YESTERDAY = message({
  id: "msg-yesterday",
  authorId: "grace.hopper",
  authorName: "Grace Hopper",
  body: "Parking yesterday's recap here so we can start fresh tomorrow.",
  createdAt: START - 18 * 60 * 60_000,
});

export const CHAT_STORY_MESSAGES: ChatMessage[] = [
  CHAT_STORY_MESSAGE_YESTERDAY,
  CHAT_STORY_MESSAGE_DOCS,
  CHAT_STORY_MESSAGE_PLAIN,
  CHAT_STORY_MESSAGE_FILE,
  CHAT_STORY_MESSAGE_EXTERNAL,
  CHAT_STORY_MESSAGE_MISSING,
  CHAT_STORY_MESSAGE_EDITED,
];

export function attachChatStoryPreviews(body: string): ChatLinkPreview[] {
  return mapChatPreviews(body, CHAT_STORY_UNFURL);
}

// --- outside-link previews (#2492) -----------------------------------------------------------
export const CHAT_STORY_PREVIEW_METHOD: ChatLinkPreview = {
  url: "https://studio.example.org/method",
  kind: "external",
  id: "lp-method",
  title: "The Studio Method",
  description:
    "Practices for building software with focus, momentum and quality, one cycle at a time.",
  siteName: "Studio",
  iconSrc: LINK_PREVIEW_FIXTURE_ICON,
  image: { src: LINK_PREVIEW_FIXTURE_IMAGE, width: 1200, height: 630 },
};

export const CHAT_STORY_PREVIEW_NO_IMAGE: ChatLinkPreview = {
  url: "https://notes.example.net/2026/async-standups",
  kind: "external",
  id: "lp-no-image",
  title: "Async stand-ups that people actually read",
  description: "Three questions, one thread, no meeting.",
  iconSrc: LINK_PREVIEW_FIXTURE_ICON,
};

export const CHAT_STORY_PREVIEW_NO_ICON: ChatLinkPreview = {
  url: "https://www.example.com/handbook",
  kind: "external",
  id: "lp-no-icon",
  title: "Team handbook",
  description: "How we work, plan and ship.",
  image: { src: LINK_PREVIEW_FIXTURE_IMAGE, width: 1200, height: 630 },
};

/** The outside site picks the title: the card and the inline link still show the real domain. */
export const CHAT_STORY_PREVIEW_PHISHING: ChatLinkPreview = {
  url: "https://secure-login.example.net/verify",
  kind: "external",
  id: "lp-phishing",
  title: "Your Bank – sign in to your account",
  description: "Confirm your details to keep your account active.",
  siteName: "Your Bank",
  iconSrc: LINK_PREVIEW_FIXTURE_ICON,
};

export const CHAT_STORY_PREVIEW_LONG: ChatLinkPreview = {
  url: "https://blog.example.org/posts/a-very-long-article-slug-about-distributed-teams",
  kind: "external",
  id: "lp-long",
  title:
    "A very long article title about distributed teams, time zones, async writing and the quiet cost of meetings that could have been a document",
  description:
    "An equally long description that keeps going well past one line so the card has to cut it off with an ellipsis instead of growing taller.",
  iconSrc: LINK_PREVIEW_FIXTURE_ICON,
  image: { src: LINK_PREVIEW_FIXTURE_IMAGE, width: 1200, height: 630 },
};

/** The stored icon and image were pruned: the card falls back to text and the link glyph. */
export const CHAT_STORY_PREVIEW_BROKEN: ChatLinkPreview = {
  url: "https://studio.example.org/changelog",
  kind: "external",
  id: "lp-broken",
  title: "Changelog",
  description: "What shipped this week.",
  iconSrc: "/link-previews/images/pruned-icon",
  image: { src: "/link-previews/images/pruned-image", width: 1200, height: 630 },
};

export const CHAT_STORY_MESSAGE_OUTSIDE_LINK = message({
  id: "msg-outside-link",
  authorId: "demo.user",
  authorName: "Demo User",
  body: "Lees eerst https://studio.example.org/method, daarna kijken we samen naar de planning.",
  createdAt: START + 85 * 60_000,
  previews: [CHAT_STORY_PREVIEW_METHOD],
});

export const CHAT_STORY_MESSAGE_PHISHING_LINK = message({
  id: "msg-phishing-link",
  authorId: "grace.hopper",
  authorName: "Grace Hopper",
  body: "Can you check this? https://secure-login.example.net/verify",
  createdAt: START + 86 * 60_000,
  previews: [CHAT_STORY_PREVIEW_PHISHING],
});

export const CHAT_STORY_MESSAGE_TWO_LINKS = message({
  id: "msg-two-links",
  authorId: "ada.lovelace",
  authorName: "Ada Lovelace",
  body: "Background: https://notes.example.net/2026/async-standups and https://www.example.com/handbook — and `https://studio.example.org/method` stays code.",
  createdAt: START + 87 * 60_000,
  previews: [CHAT_STORY_PREVIEW_NO_IMAGE, CHAT_STORY_PREVIEW_NO_ICON, CHAT_STORY_PREVIEW_METHOD],
});
