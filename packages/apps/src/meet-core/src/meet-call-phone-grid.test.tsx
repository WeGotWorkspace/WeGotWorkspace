/**
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MeetCallPhoneGrid } from "@/meet-core/src/meet-call-phone-grid";
import { meetLabels } from "@/meet-core/src/meet-labels";

const self = { name: "Sam", stream: null, videoOn: false, micOn: true };

describe("MeetCallPhoneGrid", () => {
  it("gives everyone their own tile, no overflow tile, and shows the self view", () => {
    const shown = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"];
    const { container } = render(
      <MeetCallPhoneGrid
        shown={shown}
        self={self}
        renderTile={(id) => <div data-testid={`tile-${id}`} />}
      />,
    );
    expect(container.querySelectorAll("[data-testid^='tile-']")).toHaveLength(11);
    expect(container.querySelector(".meet-call-phone__overflow")).toBeNull();
    // Voices play from the tiles themselves: no separate audio elements.
    expect(container.querySelector("audio")).toBeNull();
    // The self view is the call's draggable picture, named "You", without the
    // browser's own picture-in-picture button.
    const pip = container.querySelector(".meet-call-phone__pip-area > .meet-pip");
    expect(pip?.textContent).toContain(meetLabels.youLabel);
    expect(screen.queryByRole("button", { name: meetLabels.openSystemPip })).toBeNull();
  });
});
