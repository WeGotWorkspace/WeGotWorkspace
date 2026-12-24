/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MailUIData } from "@/lib/models/mail-types";
import { MailWorkspace } from "@/mail-core/src/mail-workspace";
import type { MailWorkspaceProps } from "@/mail-core/src/mail-workspace-props";

const controller = vi.fn();
vi.mock("@/mail-core/src/use-mail-controller", () => ({
  useMailController: (args: unknown) => controller(args),
}));
vi.mock("@/mail-core/src/use-mail-project-scope", () => ({
  useMailProjectScope: () => ({ accounts: [], mailboxes: [], threads: [], contacts: [] }),
}));

describe("MailWorkspace", () => {
  it("shows an empty state, not the shell with Compose, when the filter keeps no mailbox", () => {
    const data = {
      accounts: [{ id: "me", kind: "personal" }],
      mailboxes: [],
      threads: [],
      contacts: [],
    } as unknown as MailUIData;
    render(<MailWorkspace {...({ data, session: {} } as unknown as MailWorkspaceProps)} />);
    expect(screen.getByText(/filter keeps no mailbox/)).toBeTruthy();
    expect(screen.queryByText("Compose")).toBeNull();
    expect(controller).not.toHaveBeenCalled();
  });
});
