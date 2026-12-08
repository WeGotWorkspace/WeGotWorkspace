import { describe, expect, it } from "vitest";
import {
  chatBodyWithoutFileLinks,
  chatFileNodeIdFromUrl,
  chatFileNodeIdsFromText,
} from "@/lib/files/chat-file-links";

const ORIGIN = "https://suite.example";
const A = `fn-${"a".repeat(32)}`;
const B = `fn-${"b".repeat(32)}`;

describe("chatFileNodeIdFromUrl", () => {
  it("reads docs and sheets id links on this instance", () => {
    expect(chatFileNodeIdFromUrl(`${ORIGIN}/docs?id=${A}`, ORIGIN)).toBe(A);
    expect(chatFileNodeIdFromUrl(`${ORIGIN}/sheets?id=${B}&view=x`, ORIGIN)).toBe(B);
  });

  it("leaves other links alone", () => {
    expect(chatFileNodeIdFromUrl(`https://other.example/docs?id=${A}`, ORIGIN)).toBeNull();
    expect(chatFileNodeIdFromUrl(`${ORIGIN}/drive?path=users/a/b.docx`, ORIGIN)).toBeNull();
    expect(chatFileNodeIdFromUrl(`${ORIGIN}/docs?file=/a/b.docx`, ORIGIN)).toBeNull();
    expect(chatFileNodeIdFromUrl(`${ORIGIN}/docs?id=nope`, ORIGIN)).toBeNull();
    expect(chatFileNodeIdFromUrl("not a url", ORIGIN)).toBeNull();
    expect(chatFileNodeIdFromUrl(`${ORIGIN}/docs?id=${A}`, null)).toBeNull();
  });
});

describe("chatFileNodeIdsFromText", () => {
  it("collects every distinct id link in order", () => {
    const text = `see ${ORIGIN}/docs?id=${A} and ${ORIGIN}/sheets?id=${B} and ${ORIGIN}/docs?id=${A}`;
    expect(chatFileNodeIdsFromText(text, ORIGIN)).toEqual([A, B]);
  });
});

describe("chatBodyWithoutFileLinks", () => {
  it("is empty for a body that is only file links", () => {
    expect(chatBodyWithoutFileLinks(`${ORIGIN}/docs?id=${A}`, ORIGIN)).toBe("");
    expect(chatBodyWithoutFileLinks(`[Plan](${ORIGIN}/sheets?id=${B})`, ORIGIN)).toBe("");
  });

  it("keeps the other caption text and outside links", () => {
    expect(
      chatBodyWithoutFileLinks(`Check ${ORIGIN}/docs?id=${A} and https://other.example/x`, ORIGIN),
    ).toBe("Check and https://other.example/x");
  });

  it("keeps trailing punctuation that belonged to the sentence", () => {
    expect(chatBodyWithoutFileLinks(`Look at ${ORIGIN}/docs?id=${A}.`, ORIGIN)).toBe("Look at .");
  });
});
