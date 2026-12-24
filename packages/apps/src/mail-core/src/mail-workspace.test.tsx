/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MailUIData } from "@/lib/models/mail-types";
import { MailWorkspace } from "@/mail-core/src/mail-workspace";
import type { MailWorkspaceProps } from "@/mail-core/src/mail-workspace-props";

const controller = vi.fn();
let scoped: MailUIData;
vi.mock("@/mail-core/src/use-mail-controller", () => ({
  useMailController: (args: unknown) => controller(args),
}));
vi.mock("@/mail-core/src/use-mail-project-scope", () => ({
  useMailProjectScope: () => scoped,
}));
vi.mock("@/mail-core/src/use-mail-sidebar-model", () => ({}));
vi.mock("@/mail-core/src/mail-sidebar-model", () => ({
  useMailSidebarModel: () => ({ primaryItems: [], accountSections: [], tagEntries: [] }),
}));
vi.mock("@/mail-core/src/mail-list-panel", () => ({ MailListPanel: () => ({}) }));
vi.mock("@/mail-core/src/mail-compose-dialog", () => ({ MailComposeDialog: () => null }));
vi.mock("@/lib/document-title", () => ({ useDocumentTitle: () => undefined }));
vi.mock("@/workspace-app/src/workspace-app", () => ({
  WorkspaceApp: ({ main }: { main?: (chrome: unknown) => React.ReactNode }) => (
    <div>{main?.({})}</div>
  ),
}));
vi.mock("@/workspace-shell/src/workspace-app-layout", () => ({
  WorkspaceSidebarAccountFooter: () => null,
}));

const box = (id: string, accountId: string) => ({ id, accountId });
const full = {
  accounts: [
    { id: "me", kind: "personal" },
    { id: "design", kind: "team" },
  ],
  mailboxes: [box("me:inbox", "me"), box("design:inbox", "design")],
  threads: [],
  contacts: [],
} as unknown as MailUIData;
const designOnly = {
  ...full,
  accounts: [full.accounts[1]],
  mailboxes: [full.mailboxes[1]],
} as unknown as MailUIData;

function shell(view: string, setView = vi.fn()) {
  return {
    shell: { L: {}, view, viewLabel: "", visibleThreads: [], searching: false, setView },
    list: { active: null, activeId: null, selectedIds: [] },
    mutations: {},
    composer: { compose: null },
    selectView: vi.fn(),
  };
}

const props = (data: MailUIData, extra: Partial<MailWorkspaceProps> = {}) =>
  ({ data, session: {}, ...extra }) as unknown as MailWorkspaceProps;

describe("MailWorkspace", () => {
  beforeEach(() => controller.mockReset());

  it("keeps the shell and shows an empty state, not Compose, when the filter keeps no mailbox", () => {
    scoped = { ...full, accounts: [], mailboxes: [], threads: [] } as unknown as MailUIData;
    render(<MailWorkspace {...props(full)} />);
    expect(screen.getByText(/filter keeps no mailbox/)).toBeTruthy();
    expect(screen.queryByText("Compose")).toBeNull();
    expect(controller).not.toHaveBeenCalled();
  });

  it("falls back to All inboxes when the filter hides the open mailbox", () => {
    const setView = vi.fn();
    controller.mockReturnValue(shell("mb:me:inbox", setView));
    scoped = full;
    const { rerender } = render(<MailWorkspace {...props(full)} />);
    expect(setView).not.toHaveBeenCalled();
    scoped = designOnly;
    rerender(<MailWorkspace {...props(full)} />);
    expect(setView).toHaveBeenCalledWith("all-inboxes");
  });

  it("keeps a mailbox view from the URL while the mailboxes are not loaded yet", () => {
    const setView = vi.fn();
    const empty = {
      accounts: [],
      mailboxes: [],
      threads: [],
      contacts: [],
    } as unknown as MailUIData;
    controller.mockReturnValue(shell("mb:me:inbox", setView));
    scoped = empty;
    const { rerender } = render(<MailWorkspace {...props(empty)} />);
    scoped = full;
    rerender(<MailWorkspace {...props(full)} />);
    expect(setView).not.toHaveBeenCalled();
  });
});
