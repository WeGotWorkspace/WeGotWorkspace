import { beforeEach, describe, expect, it, vi } from "vitest";
import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { createWgwMailImageSendersTransport } from "@/lib/api/wgw/mail-image-senders";
import { mailImageProxyUrl, mailRemoteImages } from "@/lib/api/wgw/mail-image-proxy";

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch: vi.fn(),
  wgwReadJson: vi.fn(),
  wgwApiBaseUrl: () => "/api/v1",
  wgwLiveApiEnabled: () => true,
  wgwSignedInUsername: () => null,
}));

const fetchMock = vi.mocked(wgwFetch);
const readMock = vi.mocked(wgwReadJson);

describe("mail image senders over REST", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    readMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
  });

  it("lists, adds (address only in the body) and removes by id", async () => {
    const t = createWgwMailImageSendersTransport();
    readMock.mockResolvedValueOnce({ senders: [{ id: "1", address: "a@b.example" }] });
    await expect(t.list()).resolves.toEqual([{ id: "1", address: "a@b.example" }]);
    expect(fetchMock).toHaveBeenLastCalledWith("/mail/image-senders");

    readMock.mockResolvedValueOnce({ id: "2", address: "c@d.example" });
    await expect(t.add("c@d.example")).resolves.toEqual({ id: "2", address: "c@d.example" });
    const [path, init] = fetchMock.mock.calls.at(-1)!;
    expect(path).toBe("/mail/image-senders");
    expect(init).toMatchObject({
      method: "POST",
      body: JSON.stringify({ address: "c@d.example" }),
    });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await t.remove("2");
    expect(fetchMock).toHaveBeenLastCalledWith("/mail/image-senders/2", { method: "DELETE" });
  });

  it("throws with the status when the server refuses", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "limit_reached", message: "full" }), { status: 422 }),
    );
    await expect(createWgwMailImageSendersTransport().add("x@y.example")).rejects.toMatchObject({
      status: 422,
    });
  });
});

describe("mailImageProxyUrl", () => {
  it("puts the URL and its signature in the query of the proxy path", () => {
    const proxy = new URL(
      mailImageProxyUrl("https://t.example/a b.png?x=1&y=2", "sig"),
      "http://h",
    );
    expect(proxy.pathname).toBe("/api/v1/mail/images");
    expect(proxy.searchParams.get("url")).toBe("https://t.example/a b.png?x=1&y=2");
    expect(proxy.searchParams.get("sig")).toBe("sig");
  });

  it("skips entries without a signature", () => {
    expect(mailRemoteImages([{ url: "https://t.example/a.png" } as never])).toEqual([]);
  });
});
