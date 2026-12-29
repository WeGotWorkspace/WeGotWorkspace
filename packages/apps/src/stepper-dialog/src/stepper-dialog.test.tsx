/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StepperDialog } from "@/stepper-dialog/src/stepper-dialog";

const labels = { cancel: "Cancel", back: "Back", next: "Next" };

function open(busy: boolean) {
  render(
    <StepperDialog
      open
      steps={[
        {
          id: "one",
          title: "Connect",
          dotLabel: "Sign in",
          actionLabel: busy ? "Connecting…" : "Connect",
          content: null,
        },
      ]}
      labels={labels as never}
      finishLabel="Connect"
      busy={busy}
      onCancel={() => undefined}
      onFinish={() => undefined}
    />,
  );
}

afterEach(cleanup);

describe("StepperDialog while busy", () => {
  it("shows a spinner in the action button and keeps its label", () => {
    open(true);
    const button = screen.getByRole("button", { name: "Connecting…" });
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.className).toContain("button--busy");
    expect(button.querySelector(".animate-spin")).not.toBeNull();
  });

  it("shows no spinner when idle", () => {
    open(false);
    const button = screen.getByRole("button", { name: "Connect" });
    expect(button.getAttribute("aria-busy")).toBeNull();
    expect(button.querySelector(".animate-spin")).toBeNull();
  });
});
