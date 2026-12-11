import { describe, expect, it, vi } from "vitest";
import {
  installSkipWaitingHandler,
  isSkipWaitingMessage,
} from "@/lib/offline/core/sw-skip-waiting-message";

describe("isSkipWaitingMessage", () => {
  it("accepts the message workbox-window posts to a waiting worker", () => {
    expect(isSkipWaitingMessage({ type: "SKIP_WAITING" })).toBe(true);
  });

  it("ignores other messages and non-objects", () => {
    expect(isSkipWaitingMessage({ type: "wgw-signaling-lane" })).toBe(false);
    expect(isSkipWaitingMessage({})).toBe(false);
    expect(isSkipWaitingMessage(null)).toBe(false);
    expect(isSkipWaitingMessage(undefined)).toBe(false);
    expect(isSkipWaitingMessage("SKIP_WAITING")).toBe(false);
  });
});

describe("installSkipWaitingHandler", () => {
  function install() {
    let listener: (event: { data?: unknown }) => void = () => {};
    const skipWaiting = vi.fn(() => Promise.resolve());
    installSkipWaitingHandler({
      addEventListener: (_type, next) => {
        listener = next;
      },
      skipWaiting,
    });
    return { send: (data: unknown) => listener({ data }), skipWaiting };
  }

  it("activates the waiting worker when a page asks for it", () => {
    const { send, skipWaiting } = install();
    send({ type: "SKIP_WAITING" });
    expect(skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("leaves the worker waiting for any other message", () => {
    const { send, skipWaiting } = install();
    send({ type: "wgw-signaling-lane", signal: "open" });
    send(undefined);
    expect(skipWaiting).not.toHaveBeenCalled();
  });
});
