/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultMailLabels as L } from "@/mail-core/src/mail-labels";
import { MailMessageBody } from "@/mail-core/src/mail-message-body";

const connectivity = vi.hoisted(() => ({ online: true }));
vi.mock("@/hooks/use-connectivity", () => ({
  useConnectivity: () => ({
    online: connectivity.online,
    offlineReason: connectivity.online ? null : "device",
  }),
}));

afterEach(() => {
  cleanup();
  connectivity.online = true;
});

describe("MailMessageBody while the body loads", () => {
  it("shows quiet lines, not the server preview", () => {
    const { container } = render(
      <MailMessageBody pending paragraphs={["html, body { height: 100% }"]} L={L} />,
    );
    expect(container.querySelector(".mail-body__placeholder")).not.toBeNull();
    expect(screen.queryByText(/height: 100%/)).toBeNull();
  });

  it("offline, shows the preview after all, with a line that says why", () => {
    connectivity.online = false;
    const { container } = render(
      <MailMessageBody pending paragraphs={["Your order has shipped"]} L={L} />,
    );
    expect(container.querySelector(".mail-body__placeholder")).toBeNull();
    expect(screen.getByText("Your order has shipped")).toBeTruthy();
    expect(screen.getByText(L.bodyNeedsConnection)).toBeTruthy();
  });

  it("a loaded body shows no offline line", () => {
    connectivity.online = false;
    render(<MailMessageBody paragraphs={["Hello"]} L={L} />);
    expect(screen.queryByText(L.bodyNeedsConnection)).toBeNull();
  });
});
