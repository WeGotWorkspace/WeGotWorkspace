import { describe, expect, it } from "vitest";
import {
  chatPreviewDisplayUrl,
  chatPreviewHost,
  chatPreviewLinkMarkdown,
  escapeChatLinkText,
  isChatPreviewWebUrl,
} from "@/chat-ui/src/chat-link-preview-url";
import type { ChatLinkPreview } from "@/lib/models/chat-types";

function external(url: string, title: string): ChatLinkPreview {
  return { url, kind: "external", title };
}

describe("chatPreviewLinkMarkdown", () => {
  it("turns a bare previewed URL into a titled link", () => {
    expect(
      chatPreviewLinkMarkdown("Read https://a.example/x first", [
        external("https://a.example/x", "The Method"),
      ]),
    ).toBe("Read [The Method](<https://a.example/x>) first");
  });

  it("keeps the title text: markdown and HTML from the outside site stay literal", () => {
    expect(
      chatPreviewLinkMarkdown("https://a.example/x", [
        external("https://a.example/x", "<img src=x onerror=alert(1)> **bold** [x](javascript:y)"),
      ]),
    ).toBe(
      "[\\<img src=x onerror=alert(1)\\> \\*\\*bold\\*\\* \\[x\\](javascript:y)](<https://a.example/x>)",
    );
  });

  it("never links a preview whose URL is not a web link", () => {
    const body = "javascript:alert(1)";
    expect(chatPreviewLinkMarkdown(body, [external("javascript:alert(1)", "Click")])).toBe(body);
    expect(chatPreviewLinkMarkdown("data:text/html,x", [external("data:text/html,x", "x")])).toBe(
      "data:text/html,x",
    );
  });

  it("keeps a URL with parentheses whole", () => {
    expect(
      chatPreviewLinkMarkdown("see https://a.example/Foo_(bar) now", [
        external("https://a.example/Foo_(bar)", "Foo"),
      ]),
    ).toBe("see [Foo](<https://a.example/Foo_(bar)>) now");
  });

  it("leaves URLs in inline code, fenced code, links and autolinks alone", () => {
    const previews = [external("https://a.example/x", "T")];
    for (const body of [
      "`https://a.example/x`",
      "```\nhttps://a.example/x\n```",
      "[mine](https://a.example/x)",
      "<https://a.example/x>",
    ]) {
      expect(chatPreviewLinkMarkdown(body, previews)).toBe(body);
    }
  });

  it("does not match a longer URL that only starts with the previewed one", () => {
    expect(
      chatPreviewLinkMarkdown("https://a.example/xy", [external("https://a.example/x", "T")]),
    ).toBe("https://a.example/xy");
  });

  it("replaces every occurrence and keeps trailing punctuation outside", () => {
    expect(
      chatPreviewLinkMarkdown("https://a.example/x, and https://a.example/x.", [
        external("https://a.example/x", "T"),
      ]),
    ).toBe("[T](<https://a.example/x>), and [T](<https://a.example/x>).");
  });
});

describe("preview URL helpers", () => {
  it("accepts only http and https", () => {
    expect(isChatPreviewWebUrl("https://a.example")).toBe(true);
    expect(isChatPreviewWebUrl("http://a.example")).toBe(true);
    expect(isChatPreviewWebUrl("javascript:alert(1)")).toBe(false);
    expect(isChatPreviewWebUrl("not a url")).toBe(false);
  });

  it("shows the real host and a short display URL", () => {
    expect(chatPreviewHost("https://www.Linear.app/method")).toBe("linear.app");
    expect(chatPreviewDisplayUrl("https://www.linear.app/method/?a=1")).toBe(
      "linear.app/method/?a=1",
    );
    expect(chatPreviewDisplayUrl("https://linear.app/")).toBe("linear.app");
  });

  it("collapses whitespace in link text", () => {
    expect(escapeChatLinkText("  a \n b  ")).toBe("a b");
  });
});
