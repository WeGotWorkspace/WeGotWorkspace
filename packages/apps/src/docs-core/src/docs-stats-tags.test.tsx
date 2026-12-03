import { cleanup, fireEvent, render, screen, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { formatDocLastEdited } from "@/docs-core/src/docs-last-edited";
import { DocsStatsTags } from "@/docs-core/src/docs-stats-tags";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { TooltipProvider } from "@/ui/tooltip";
import { detailFooterLastEditedTag } from "@/workspace-shell/src/detail-footer-last-edited-tag";
import { WorkspaceDetailFooter } from "@/workspace-shell/src/workspace-detail-footer";

afterEach(() => {
  cleanup();
});

function renderFooter(ui: ReactElement): RenderResult {
  return render(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>);
}

describe("Docs detail footer via WorkspaceDetailFooter + last-edited tag", () => {
  it("puts presence in start and word/char + last-edited tags before status in the end group", () => {
    const lastEdited = formatDocLastEdited("2026-08-10T12:00:00.000Z");
    expect(lastEdited).toBe(formatListDateTime("2026-08-10T12:00:00.000Z"));

    const { container } = renderFooter(
      <WorkspaceDetailFooter
        className="docs-workspace__stats-footer"
        start={<span data-testid="presence">peers</span>}
        tags={
          <>
            <DocsStatsTags
              wordCount={12}
              characterCount={34}
              statsWordsLabel={(n) => `${n} words`}
              statsCharactersLabel={(n) => `${n} characters`}
            />
            {detailFooterLastEditedTag({
              lastEdited,
              editedLabel: "Last edited",
            })}
          </>
        }
        end={<span data-testid="status">Editing offline</span>}
      />,
    );

    const footer = container.querySelector(".docs-workspace__stats-footer");
    expect(footer).toBeTruthy();
    expect(footer!.className).toContain("workspace-detail-footer");

    const groups = footer!.querySelectorAll(".workspace-chrome-footer__group");
    expect(groups.length).toBe(2);
    expect(groups[0]!.querySelector("[data-testid='presence']")).toBeTruthy();
    expect(groups[1]!.className).toContain("workspace-chrome-footer__group--end");
    // One count, words by default; characters sit in the menu.
    expect(screen.getByText("12 words")).toBeTruthy();
    expect(screen.queryByText("34 characters")).toBeNull();
    expect(groups[1]!.querySelector(".docs-workspace__stats-footer-tag--stat")).toBeTruthy();
    expect(groups[1]!.querySelector(".docs-workspace__stats-footer-tag--pages")).toBeNull();
    const chip = groups[1]!.querySelector(".workspace-detail-footer__meta-tag--edited");
    expect(chip).toBeTruthy();
    expect(chip!.getAttribute("aria-label")).toBe("Last edited");
    expect(chip!.textContent).toBe(lastEdited);
    expect(groups[1]!.querySelector("[data-testid='status']")).toBeTruthy();
    expect(screen.getByText("Editing offline")).toBeTruthy();
  });

  it("shows a spinner on the last-edited tag while busy instead of a calendar icon", () => {
    const lastEdited = formatDocLastEdited("2026-08-10T12:00:00.000Z");
    const { container } = renderFooter(
      <WorkspaceDetailFooter
        className="docs-workspace__stats-footer"
        tags={detailFooterLastEditedTag({
          lastEdited,
          editedLabel: "Last edited",
          busy: true,
          busyLabel: "Unsaved changes",
        })}
      />,
    );

    const chip = container.querySelector(".workspace-detail-footer__meta-tag--busy");
    expect(chip).toBeTruthy();
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    expect(container.querySelector(".loading-spinner")).toBeTruthy();
    expect(screen.getByText(lastEdited)).toBeTruthy();
  });

  it("still renders the count tag without a presence start slot or last-edited chip", () => {
    const { container } = renderFooter(
      <WorkspaceDetailFooter
        className="docs-workspace__stats-footer"
        tags={
          <DocsStatsTags
            wordCount={1}
            characterCount={2}
            statsWordsLabel={(n) => `${n} words`}
            statsCharactersLabel={(n) => `${n} characters`}
          />
        }
      />,
    );

    expect(container.querySelector("[data-testid='presence']")).toBeNull();
    expect(container.querySelector(".workspace-detail-footer__meta-tag--edited")).toBeNull();
    expect(screen.getByText("1 words")).toBeTruthy();
    expect(screen.queryByText("2 characters")).toBeNull();
    const groups = container.querySelectorAll(".workspace-chrome-footer__group");
    expect(groups.length).toBe(1);
    expect(groups[0]!.className).toContain("workspace-chrome-footer__group--end");
  });
});

describe("DocsStatsTags pages and menu", () => {
  it("offers pages as a third, selectable count only when there is a page count", () => {
    const props = {
      wordCount: 5,
      characterCount: 20,
      statsWordsLabel: (n: number) => `${n} words`,
      statsCharactersLabel: (n: number) => `${n} characters`,
      statsPagesLabel: (n: number) => (n === 1 ? "1 page" : `${n} pages`),
    };
    const { container, rerender } = renderFooter(<DocsStatsTags {...props} pageCount={3} />);
    // Not a tag of its own any more.
    expect(container.querySelector("[class*='--pages']")).toBeNull();
    fireEvent.pointerDown(screen.getByTestId("docs-stat"), { button: 0, ctrlKey: false });
    const rows = screen.getAllByRole("menuitem");
    expect(rows.map((row) => row.textContent)).toEqual(["5 words", "20 characters", "3 pages"]);

    // Choosing it shows the pages in the footer, and the choice outlives the paper.
    fireEvent.click(rows[2]!);
    expect(screen.getByTestId("docs-stat").textContent).toBe("3 pages");
    rerender(
      <TooltipProvider delayDuration={0}>
        <DocsStatsTags {...props} pageCount={null} />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("docs-stat").textContent).toBe("5 words");
    fireEvent.pointerDown(screen.getByTestId("docs-stat"), { button: 0, ctrlKey: false });
    expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual([
      "5 words",
      "20 characters",
    ]);
  });
});
