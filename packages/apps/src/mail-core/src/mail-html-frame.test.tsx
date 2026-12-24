// @vitest-environment jsdom
import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { defaultMailLabels } from "@/mail-core/src/mail-labels";
import { MailHtmlFrame } from "@/mail-core/src/mail-html-frame";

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
        L={defaultMailLabels}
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
        L={defaultMailLabels}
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
});
