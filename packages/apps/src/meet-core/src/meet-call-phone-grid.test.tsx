/**
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MeetCallPhoneGrid } from "@/meet-core/src/meet-call-phone-grid";
import { meetLabels } from "@/meet-core/src/meet-labels";

const stream = {} as MediaStream;

describe("MeetCallPhoneGrid", () => {
  it("shows a tile per shown person, one overflow tile with a stack, and the self view", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const overflow = ["e", "f", "g", "h", "i"].map((id) => ({ id, name: `Person ${id}`, stream }));
    const { container } = render(
      <MeetCallPhoneGrid
        shown={["a", "b", "c", "d"]}
        overflow={overflow}
        self={<div data-testid="self" />}
        renderTile={(id) => <div data-testid={`tile-${id}`} />}
      />,
    );
    expect(container.querySelectorAll("[data-testid^='tile-']")).toHaveLength(4);
    expect(screen.getByRole("img", { name: meetLabels.gridOverflowLabel(5) })).toBeTruthy();
    // Three faces, "+2" for the rest.
    expect(screen.getByText(meetLabels.gridMore(2))).toBeTruthy();
    // Everyone in the overflow keeps their voice: one audio element each, no video.
    expect(container.querySelectorAll("audio")).toHaveLength(5);
    expect(container.querySelectorAll("video")).toHaveLength(0);
    expect(container.querySelector(".meet-call-phone__self [data-testid='self']")).not.toBeNull();
  });

  it("has no overflow tile when everyone has a tile", () => {
    const { container } = render(
      <MeetCallPhoneGrid
        shown={["a", "b"]}
        overflow={[]}
        self={<div />}
        renderTile={(id) => <div data-testid={`tile-${id}`} />}
      />,
    );
    expect(container.querySelector(".meet-call-phone__overflow")).toBeNull();
    expect(container.querySelector("audio")).toBeNull();
  });
});
