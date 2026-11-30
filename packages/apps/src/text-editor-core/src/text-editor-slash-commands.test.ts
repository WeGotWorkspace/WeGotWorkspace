import { describe, expect, it, vi } from "vitest";
import { slashCommands } from "./text-editor-slash-commands";

const titles = (options: Parameters<typeof slashCommands>[0]) =>
  slashCommands(options).map((command) => command.title);

describe("slashCommands", () => {
  it("offers Page break when the host has pages (Docs)", () => {
    const page = slashCommands({ pageBreak: true }).find((c) => c.title === "Page break");
    expect(page).toBeDefined();
    expect(page?.keywords).toEqual(expect.stringContaining("new page"));
  });

  it("asks the editor whether a break fits at the caret", () => {
    const page = slashCommands({ pageBreak: true }).find((c) => c.title === "Page break");
    const editorWith = (fits: boolean) =>
      ({ can: () => ({ setPageBreak: () => fits }) }) as unknown as Parameters<
        NonNullable<NonNullable<typeof page>["isAvailable"]>
      >[0];
    expect(page?.isAvailable?.(editorWith(true))).toBe(true);
    expect(page?.isAvailable?.(editorWith(false))).toBe(false);
  });

  it("leaves Page break out otherwise (Notes)", () => {
    expect(titles({})).not.toContain("Page break");
    expect(titles({ onInsertImage: vi.fn() })).not.toContain("Page break");
  });

  it("keeps Image tied to its own option", () => {
    expect(titles({ pageBreak: true })).not.toContain("Image");
    expect(titles({ pageBreak: true, onInsertImage: vi.fn() })).toContain("Image");
  });
});

describe("slashCommands: attached images", () => {
  it("offers Image without an image node when the host keeps pictures beside the text", () => {
    const open = vi.fn();
    const image = slashCommands({ onAttachImage: open }).find((c) => c.title === "Image");
    expect(image).toBeTruthy();
    expect(image?.requires).toBeUndefined();
  });

  it("keeps the image-node requirement for pictures placed in the text", () => {
    const image = slashCommands({ onInsertImage: vi.fn() }).find((c) => c.title === "Image");
    expect(image?.requires).toBe("image");
  });
});
