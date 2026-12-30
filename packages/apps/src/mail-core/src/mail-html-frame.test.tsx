/** @vitest-environment jsdom */
import type { ReactElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render as renderRaw,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryMailImageSenders } from "@/lib/mail/mail-image-senders";
import { MailHtmlFrame, type MailHtmlFrameProps } from "@/mail-core/src/mail-html-frame";
import { defaultMailLabels as L } from "@/mail-core/src/mail-labels";
import { TooltipProvider } from "@/ui/tooltip";

/** The menu beside Load images is an icon button: its label shows as a tooltip. */
const render = (ui: ReactElement) => renderRaw(ui, { wrapper: TooltipProvider });

/** Opens the menu beside Load images (Radix opens on pointer down). */
function openImagesMenu(): void {
  fireEvent.pointerDown(screen.getByRole("button", { name: L.remoteImagesOptions }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

const connectivity = vi.hoisted(() => ({ online: true }));
vi.mock("@/hooks/use-connectivity", () => ({
  useConnectivity: () => connectivity,
  useOnReconnect: () => undefined,
}));

const PROXY = "https://suite.example/api/v1/mail/images?url=a&sig=s";
const HTML =
  '<p>News</p><img src="https://shop.example/a.png"><img src="https://tracker.example/p.gif">';
const images = [{ url: "https://shop.example/a.png", proxyUrl: PROXY }];
const LOCAL = "blob:http://app/shop-a";
/** Stands in for the app's fetch through the proxy; records what it was asked for. */
const remoteImageUrl = vi.fn((proxyUrl: string) =>
  proxyUrl === PROXY ? Promise.resolve(LOCAL) : Promise.reject(new Error("not signed")),
);
let nextId = 0;

function frame(props: Partial<MailHtmlFrameProps> = {}) {
  nextId += 1;
  const view = render(
    <MailHtmlFrame
      html={HTML}
      remoteImages="ask"
      L={L}
      messageId={`m${nextId}`}
      images={images}
      sender="News@Shop.example"
      remoteImageUrl={remoteImageUrl}
      {...props}
    />,
  );
  const srcDoc = () => screen.getByTitle(L.htmlBodyTitle).getAttribute("srcdoc") ?? "";
  return { ...view, srcDoc };
}

afterEach(() => {
  cleanup();
  remoteImageUrl.mockClear();
  connectivity.online = true;
});

describe("MailHtmlFrame remote images", () => {
  it("Ask: holds images back behind the banner, without any proxy or sender URL allowed", () => {
    const { srcDoc } = frame();
    expect(screen.getByRole("status").textContent).toContain(L.remoteImagesBlocked);
    expect(remoteImageUrl).not.toHaveBeenCalled();
    expect(srcDoc()).toContain('img-src data: blob: cid:">');
    expect(srcDoc()).not.toContain("suite.example");
    expect(srcDoc()).not.toMatch(/img-src[^;"]*https/);
  });

  it("Load images: the app fetches the listed image through the proxy; the frame stays offline", async () => {
    const { srcDoc } = frame();
    fireEvent.click(screen.getByRole("button", { name: L.loadRemoteImages }));
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(srcDoc()).toContain(LOCAL));
    const doc = srcDoc();
    expect(remoteImageUrl).toHaveBeenCalledWith(PROXY);
    expect(doc).not.toContain("https://shop.example/a.png");
    expect(doc).not.toContain("suite.example");
    // The unsigned image never loads: no source at all, a quiet tile instead.
    expect(doc).not.toContain("https://tracker.example/p.gif");
    expect(doc).toContain("data-unloaded");
    expect(doc).toContain('img-src data: blob: cid:">');
  });

  it("Load images holds for the same message for the rest of the session", () => {
    const first = render(
      <MailHtmlFrame html={HTML} remoteImages="ask" L={L} messageId="kept" images={images} />,
    );
    fireEvent.click(screen.getByRole("button", { name: L.loadRemoteImages }));
    first.unmount();
    render(<MailHtmlFrame html={HTML} remoteImages="ask" L={L} messageId="kept" images={images} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("Always: loads through the proxy without a banner", async () => {
    const { srcDoc } = frame({ remoteImages: "always" });
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(srcDoc()).toContain(LOCAL));
  });

  it("Never: states it, offers nothing, and never asks for the list", () => {
    const store = createMemoryMailImageSenders(["news@shop.example"]);
    const ensureLoaded = vi.spyOn(store, "ensureLoaded");
    frame({ remoteImages: "never", imageSenders: store });
    expect(screen.getByRole("status").textContent).toContain(L.remoteImagesBlocked);
    expect(screen.queryByRole("button")).toBeNull();
    expect(ensureLoaded).not.toHaveBeenCalled();
  });

  it("a sender on the list loads without a banner", async () => {
    const store = createMemoryMailImageSenders(["news@shop.example"]);
    frame({ imageSenders: store });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("Always from this sender adds the sender, updates the list and loads", async () => {
    const store = createMemoryMailImageSenders();
    const add = vi.spyOn(store, "add");
    const { srcDoc } = frame({ imageSenders: store });
    openImagesMenu();
    const always = await screen.findByRole("menuitem", { name: L.alwaysFromSender });
    await act(async () => {
      fireEvent.click(always);
    });
    expect(add).toHaveBeenCalledWith("News@Shop.example");
    expect(store.getSnapshot().senders.map((sender) => sender.address)).toEqual([
      "news@shop.example",
    ]);
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(srcDoc()).toContain(LOCAL));
  });

  it("offline: Always from this sender is left out with the reason; Load images still works", () => {
    connectivity.online = false;
    frame({ imageSenders: createMemoryMailImageSenders() });
    // No menu beside Load images: its one choice needs a connection.
    expect(screen.queryByRole("button", { name: L.remoteImagesOptions })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(L.alwaysFromSenderOffline);
    expect(
      (screen.getByRole("button", { name: L.loadRemoteImages }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("offers no Load images when the server signed nothing (only states it)", () => {
    frame({ images: [], imageSenders: createMemoryMailImageSenders() });
    expect(screen.getByRole("status").textContent).toContain(L.remoteImagesBlocked);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows quiet lines until the message has loaded, then the message at its height", () => {
    const { container } = frame({ html: "<p>Hi</p>", images: [] });
    const box = container.querySelector(".mail-html__box");
    expect(container.querySelector(".mail-html__placeholder")).not.toBeNull();
    expect(box?.getAttribute("data-shown")).toBeNull();
    fireEvent.load(screen.getByTitle(L.htmlBodyTitle));
    expect(container.querySelector(".mail-html__placeholder")).toBeNull();
    expect(box?.getAttribute("data-shown")).toBe("true");
  });

  it("waits for the message's own images before it loads the frame, not past the limit", () => {
    vi.useFakeTimers();
    try {
      const { container } = frame({
        html: '<img src="cid:logo">',
        images: [],
        inlineImages: [{ cid: "logo", attachmentId: "a1" }],
        inlineImageUrl: () => new Promise<string>(() => undefined),
      });
      expect(container.querySelector("iframe")).toBeNull();
      act(() => vi.advanceTimersByTime(1500));
      expect(container.querySelector("iframe")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no banner for a message without remote images", () => {
    frame({ html: "<p>Plain</p>", images: [] });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("MailHtmlFrame inline images", () => {
  it("fetches a failed cid image again when the browser is back online", async () => {
    const inlineImages = [{ cid: "logo", attachmentId: "a1" }];
    const inlineImageUrl = vi
      .fn<(id: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("blob:logo");
    const { container } = render(
      <MailHtmlFrame
        html='<img src="cid:logo">'
        remoteImages="never"
        L={L}
        inlineImages={inlineImages}
        inlineImageUrl={inlineImageUrl}
      />,
    );
    await waitFor(() => expect(inlineImageUrl).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(inlineImageUrl).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("blob:logo"),
    );
  });

  it("fetches again when the connection came back while the fetch was in flight", async () => {
    let fail: (error: Error) => void = () => undefined;
    const inlineImageUrl = vi
      .fn<(id: string) => Promise<string>>()
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockResolvedValue("blob:logo");
    const { container } = render(
      <MailHtmlFrame
        html='<img src="cid:logo">'
        remoteImages="never"
        L={L}
        inlineImages={[{ cid: "logo", attachmentId: "a1" }]}
        inlineImageUrl={inlineImageUrl}
      />,
    );
    await waitFor(() => expect(inlineImageUrl).toHaveBeenCalledTimes(1));
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await act(async () => {
      fail(new Error("offline"));
    });
    await waitFor(() => expect(inlineImageUrl).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("blob:logo"),
    );
  });

  it("shows cid images while remote ones wait for Ask, then both after Load images", async () => {
    const { srcDoc } = frame({
      html: `<img src="cid:logo">${HTML}`,
      inlineImages: [{ cid: "logo", attachmentId: "a1" }],
      inlineImageUrl: () => Promise.resolve("blob:logo"),
    });
    await waitFor(() =>
      expect(srcDoc()).toContain('<img loading="lazy" decoding="async" src="blob:logo">'),
    );
    expect(screen.getByRole("status").textContent).toContain(L.remoteImagesBlocked);
    expect(srcDoc()).not.toContain("suite.example");
    fireEvent.click(screen.getByRole("button", { name: L.loadRemoteImages }));
    await waitFor(() => expect(srcDoc()).toContain(LOCAL));
    const doc = srcDoc();
    expect(doc).toContain('<img loading="lazy" decoding="async" src="blob:logo">');
    expect(doc).toContain('img-src data: blob: cid:">');
  });
});
