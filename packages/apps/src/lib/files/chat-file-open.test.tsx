import { afterEach, describe, expect, it, vi } from "vitest";
import { chatFileHref, openChatFileInDrive } from "@/lib/files/chat-file-open";

const mocks = vi.hoisted(() => ({ locate: vi.fn() }));
vi.mock("@/lib/api/wgw/drive-node-locate", () => ({ fetchDriveFileNodeLocation: mocks.locate }));

describe("chatFileHref", () => {
  it("opens text formats in Docs and spreadsheets in Sheets, by node id", () => {
    expect(chatFileHref("fn-1", "Plan.md")).toBe("/docs?id=fn-1");
    expect(chatFileHref("fn-2", "Budget.ycsv")).toBe("/sheets?id=fn-2");
    expect(chatFileHref("fn-3", "Data.csv")).toBe("/sheets?id=fn-3");
  });

  it("has no editor link for other files", () => {
    expect(chatFileHref("fn-4", "Brand.pdf")).toBeNull();
  });
});

describe("openChatFileInDrive", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opens the file's current folder in a new tab", async () => {
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    mocks.locate.mockResolvedValue({ id: "fn-4", path: "/users/amy/Brand/Brand.pdf" });
    await openChatFileInDrive("fn-4", "amy");
    expect(tab.location.href).toBe("/drive?view=folder&path=My%20Drive%2FBrand");
    expect(tab.opener).toBeNull();
  });

  it("closes the tab and rethrows when the lookup fails", async () => {
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    mocks.locate.mockRejectedValue(new Error("403"));
    await expect(openChatFileInDrive("fn-4", "amy")).rejects.toThrow("403");
    expect(tab.close).toHaveBeenCalled();
  });
});
