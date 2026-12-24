/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryMailImageSenders } from "@/lib/mail/mail-image-senders";
import { MailHtmlFrame, type MailHtmlFrameProps } from "@/mail-core/src/mail-html-frame";
import { defaultMailLabels as L } from "@/mail-core/src/mail-labels";

const connectivity = vi.hoisted(() => ({ online: true }));
vi.mock("@/hooks/use-connectivity", () => ({ useConnectivity: () => connectivity }));

const PROXY = "https://suite.example/api/v1/mail/images?url=a&sig=s";
const HTML =
  '<p>News</p><img src="https://shop.example/a.png"><img src="https://tracker.example/p.gif">';
const images = [{ url: "https://shop.example/a.png", proxyUrl: PROXY }];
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
      {...props}
    />,
  );
  const srcDoc = () => screen.getByTitle(L.htmlBodyTitle).getAttribute("srcdoc") ?? "";
  return { ...view, srcDoc };
}

afterEach(() => {
  cleanup();
  connectivity.online = true;
});

describe("MailHtmlFrame remote images", () => {
  it("Ask: holds images back behind the banner, without any proxy or sender URL allowed", () => {
    const { srcDoc } = frame();
    expect(screen.getByRole("status").textContent).toContain(L.remoteImagesBlocked);
    expect(srcDoc()).toContain('img-src data: cid:">');
    expect(srcDoc()).not.toContain("suite.example");
    expect(srcDoc()).not.toMatch(/img-src[^;"]*https/);
  });

  it("Load images: the listed image loads through the proxy only; the rest stays blocked", () => {
    const { srcDoc } = frame();
    fireEvent.click(screen.getByRole("button", { name: L.loadRemoteImages }));
    expect(screen.queryByRole("status")).toBeNull();
    const doc = srcDoc();
    expect(doc).toContain(PROXY.replace(/&/g, "&amp;"));
    expect(doc).not.toContain("https://shop.example/a.png");
    expect(doc).toContain("https://tracker.example/p.gif");
    expect(doc).toContain("img-src data: cid: https://suite.example/api/v1/mail/images");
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

  it("Always: loads through the proxy without a banner", () => {
    const { srcDoc } = frame({ remoteImages: "always" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(srcDoc()).toContain(PROXY.replace(/&/g, "&amp;"));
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
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: L.alwaysFromSender }));
    });
    expect(add).toHaveBeenCalledWith("News@Shop.example");
    expect(store.getSnapshot().senders.map((sender) => sender.address)).toEqual([
      "news@shop.example",
    ]);
    expect(screen.queryByRole("status")).toBeNull();
    expect(srcDoc()).toContain(PROXY.replace(/&/g, "&amp;"));
  });

  it("offline: Always from this sender is disabled with the reason; Load images still works", () => {
    connectivity.online = false;
    frame({ imageSenders: createMemoryMailImageSenders() });
    expect(
      (screen.getByRole("button", { name: L.alwaysFromSender }) as HTMLButtonElement).disabled,
    ).toBe(true);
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

  it("shows no banner for a message without remote images", () => {
    frame({ html: "<p>Plain</p>", images: [] });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
