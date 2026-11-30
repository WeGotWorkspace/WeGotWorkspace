import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TagEditDialog } from "@/tag/src/tag-edit-dialog";
import { TooltipProvider } from "@/ui/tooltip";

afterEach(cleanup);

const LABELS = {
  title: "Tags",
  description: "d",
  done: "Done",
  add: "New tag",
  addAria: "Add a tag",
  removeAria: (label: string) => `Remove tag ${label}`,
  rejectHint: "h",
};

function chips(): string[] {
  return screen
    .getAllByRole("button", { name: /^Remove tag / })
    .map((button) => button.getAttribute("aria-label")?.replace("Remove tag ", "") ?? "");
}

describe("TagEditDialog chip order (#2402)", () => {
  it("shows a tag added while open last, and A-Z again when reopened", () => {
    const ui = (open: boolean, tags: string[]) => (
      <TooltipProvider>
        <TagEditDialog
          open={open}
          labels={LABELS}
          tags={tags}
          onAdd={() => undefined}
          onRemove={() => undefined}
          onClose={() => undefined}
        />
      </TooltipProvider>
    );
    const { rerender } = render(ui(true, ["alpha", "gamma"]));
    expect(chips()).toEqual(["alpha", "gamma"]);

    rerender(ui(true, ["alpha", "beta", "gamma"]));
    expect(chips()).toEqual(["alpha", "gamma", "beta"]);

    rerender(ui(false, ["alpha", "beta", "gamma"]));
    rerender(ui(true, ["alpha", "beta", "gamma"]));
    expect(chips()).toEqual(["alpha", "beta", "gamma"]);
  });
});

describe("TagEditDialog save state (#2402)", () => {
  it("shows Saving while an edit runs, then Saved", async () => {
    let finish: () => void = () => undefined;
    const write = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    render(
      <TooltipProvider>
        <TagEditDialog
          open
          labels={LABELS}
          tags={["alpha"]}
          onAdd={write}
          onRemove={write}
          onClose={() => undefined}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove tag alpha" }));
    expect(await screen.findByText("Saving")).not.toBeNull();

    await act(async () => finish());
    expect(await screen.findByText("Saved")).not.toBeNull();
  });
});
