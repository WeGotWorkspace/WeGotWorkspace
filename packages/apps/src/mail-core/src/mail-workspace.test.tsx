/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MailUIData } from "@/lib/models/mail-types";
import { MailWorkspace } from "@/mail-core/src/mail-workspace";
import type { MailWorkspaceProps } from "@/mail-core/src/mail-workspace-props";

const controller = vi.fn();
let scoped: MailUIData;
const closeMobileDetail = vi.fn();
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
vi.mock("@/mail-core/src/mail-compose-dialog", () => ({ MailComposeWindow: () => null }));
vi.mock("@/lib/document-title", () => ({ useDocumentTitle: () => undefined }));
vi.mock("@/workspace-app/src/workspace-app", () => ({
  WorkspaceApp: ({
    sidebar,
    list,
    detail,
    actionBar,
  }: {
    sidebar: (chrome: unknown) => React.ReactNode;
    list: (chrome: unknown) => { header?: React.ReactNode };
    detail: () => React.ReactNode;
    actionBar?: (chrome: unknown) => React.ReactNode;
  }) => {
    const chrome = {
      sidebarOpen: false,
      toggleSidebar: () => undefined,
      closeSidebar: () => {},
      detailOpenMobile: true,
      closeMobileDetail,
    };
    return (
      <div>
        {sidebar(chrome)}
        {list(chrome).header}
        {actionBar?.(chrome)}
        {detail()}
      </div>
    );
  },
}));
vi.mock("@/app-sidebar/src/app-sidebar", () => ({
  AppSidebar: ({
    primaryButton,
    children,
  }: {
    primaryButton?: React.ReactNode;
    children?: React.ReactNode;
  }) => (
    <aside>
      {primaryButton}
      {children}
    </aside>
  ),
}));
vi.mock("@/sidebar-segmented-new-menu/src/sidebar-segmented-new-menu", () => ({
  SidebarSegmentedNewMenu: () => <button>Compose</button>,
}));
vi.mock("@/view-header/src/view-header", () => ({
  ViewHeader: ({ onToggleSidebar }: { onToggleSidebar?: () => void }) => (
    <button aria-label="Toggle sidebar" onClick={onToggleSidebar} />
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

function shell(
  view: string,
  setView = vi.fn(),
  composer: object = { compose: null, composeStore: { current: null } },
) {
  return {
    shell: {
      L: {},
      view,
      viewLabel: "",
      visibleThreads: [],
      searching: false,
      setView,
      mailboxes: [],
    },
    list: { active: null, activeId: null, selectedIds: [] },
    mutations: {},
    composer,
    selectView: vi.fn(),
  };
}

const props = (data: MailUIData, extra: Partial<MailWorkspaceProps> = {}) =>
  ({
    data,
    session: { user: { displayName: "Me", username: "me" } },
    ...extra,
  }) as unknown as MailWorkspaceProps;

describe("MailWorkspace", () => {
  beforeEach(() => controller.mockReset());

  it("keeps the workspace, the sidebar toggle and no Compose when the filter keeps no mailbox", () => {
    controller.mockReturnValue(shell("mb:me:inbox"));
    scoped = { ...full, accounts: [], mailboxes: [], threads: [] } as unknown as MailUIData;
    render(<MailWorkspace {...props(full)} />);
    expect(screen.getAllByText(/filter keeps no mailbox/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Toggle sidebar")).toBeTruthy();
    expect(screen.queryByText("New email")).toBeNull();
    expect(controller).toHaveBeenCalled();
  });

  it("offers a Back control over the filtered-out pane on a phone", () => {
    closeMobileDetail.mockReset();
    controller.mockReturnValue(shell("mb:me:inbox"));
    scoped = { ...full, accounts: [], mailboxes: [], threads: [] } as unknown as MailUIData;
    render(<MailWorkspace {...props(full)} />);
    fireEvent.click(document.querySelector(".action-bar__back") as Element);
    expect(closeMobileDetail).toHaveBeenCalled();
  });

  it("keeps the open mailbox view through a filter that keeps no mailbox", () => {
    const setView = vi.fn();
    controller.mockReturnValue(shell("mb:me:inbox", setView));
    scoped = full;
    const { rerender } = render(<MailWorkspace {...props(full)} />);
    scoped = { ...full, accounts: [], mailboxes: [], threads: [] } as unknown as MailUIData;
    rerender(<MailWorkspace {...props(full)} />);
    scoped = full;
    rerender(<MailWorkspace {...props(full)} />);
    expect(setView).not.toHaveBeenCalled();
    expect(controller).toHaveBeenCalledTimes(3);
  });

  it("saves and closes an open draft when the filter keeps no mailbox", () => {
    const closeCompose = vi.fn();
    controller.mockReturnValue(
      shell("mb:me:inbox", vi.fn(), {
        compose: { sessionKey: "s1", accountId: "me" },
        composeStore: { current: { draft: { accountId: "me" } } },
        closeCompose,
      }),
    );
    scoped = { ...full, accounts: [], mailboxes: [], threads: [] } as unknown as MailUIData;
    render(<MailWorkspace {...props(full)} />);
    expect(closeCompose).toHaveBeenCalled();
  });

  it("moves an open draft to the first kept account when its mailbox is filtered out", () => {
    const changeDraft = vi.fn();
    const draft = { accountId: "me" };
    controller.mockReturnValue(
      shell("all-inboxes", vi.fn(), {
        compose: { sessionKey: "s1", accountId: "me" },
        composeStore: { current: { draft } },
        changeDraft,
        closeCompose: vi.fn(),
      }),
    );
    scoped = designOnly;
    render(<MailWorkspace {...props(full)} />);
    expect(changeDraft).toHaveBeenCalledWith({ accountId: "design" });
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
