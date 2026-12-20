/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { meetWorkspaceInitialPanelOpen } from "@/meet-core/src/meet-call-chat-panel";

/** The sidebar overlays (and the rail would cover the call) below the sidebar breakpoint. */
function windowIs(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

describe("meetWorkspaceInitialPanelOpen", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts closed on a phone, also when the page opens straight into a call", () => {
    windowIs(true);
    expect(meetWorkspaceInitialPanelOpen({ threadOpen: false })).toBe(false);
  });

  it("starts open where the rail fits beside the call", () => {
    windowIs(false);
    expect(meetWorkspaceInitialPanelOpen({ threadOpen: false })).toBe(true);
  });

  it("shows an open thread on any screen", () => {
    windowIs(true);
    expect(meetWorkspaceInitialPanelOpen({ threadOpen: true })).toBe(true);
  });
});
