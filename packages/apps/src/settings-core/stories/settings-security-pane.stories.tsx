import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import {
  createMockAppPasswordOperations,
  MOCK_ACCOUNT_PASSWORD,
  MOCK_APP_PASSWORDS,
} from "@/lib/api/mock/app-passwords";
import { createMockTwoFactorOperations } from "@/lib/api/mock/two-factor-settings";
import { createMockProjectOperations } from "@/lib/api/mock/projects";
import { createProjectsStore } from "@/lib/projects/projects-store";
import type { AppPasswordOperations } from "@/lib/api/wgw/app-passwords";
import { appPasswordLabels as labels } from "@/settings-core/src/settings-app-passwords-labels";
import { SettingsSecurityPane } from "@/settings-core/src/settings-security-pane";
import { twoFactorSettingsLabels } from "@/settings-core/src/settings-two-factor-labels";
import { twoFactorLabels } from "@/two-factor-ui/src/two-factor-labels";
import { ScopeField } from "@/settings-core/src/settings-app-passwords-fields";
import type { AppPasswordApp } from "@/settings-core/src/settings-app-passwords-labels";
import { SettingsStoryScope } from "./settings-story-scope";

const meta = {
  title: "Features/Settings/Panes/Security",
  component: SettingsSecurityPane,
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta<typeof SettingsSecurityPane>;

export default meta;
type Story = StoryObj<typeof SettingsSecurityPane>;

function story(operations: () => AppPasswordOperations, twoFactorOn = false): Story["render"] {
  return function SecurityStory() {
    const [ops] = useState(operations);
    const [projects] = useState(() =>
      createProjectsStore(createMockProjectOperations(), () => "ada"),
    );
    const [twoFactor] = useState(() =>
      twoFactorOn
        ? {
            operations: createMockTwoFactorOperations({
              enabled: true,
              recoveryCodesRemaining: 10,
            }),
          }
        : undefined,
    );
    return (
      <SettingsStoryScope>
        <SettingsSecurityPane operations={ops} twoFactor={twoFactor} projects={projects} />
      </SettingsStoryScope>
    );
  };
}

/** Opens New app password and types a name and the given account password. */
async function fillCreateDialog(canvasElement: HTMLElement, accountPassword: string) {
  const page = within(canvasElement.ownerDocument.body);
  await userEvent.click(await page.findByRole("button", { name: labels.newButton }));
  const name = await page.findByLabelText(labels.nameLabel);
  // The dialog focuses its first field when it has opened; type after that.
  await waitFor(() => expect(name).toHaveFocus());
  await userEvent.type(name, "Work laptop");
  await userEvent.type(page.getByLabelText(labels.currentPasswordLabel), accountPassword);
  await waitFor(() => expect(name).toHaveValue("Work laptop"));
}

/** No app passwords yet. The account password is `storybook-dev`; `wrong` and `throttled` fail. */
export const Empty: Story = {
  render: story(() => createMockAppPasswordOperations()),
};

export const Filled: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
};

export const LoadFailed: Story = {
  render: story(() => createMockAppPasswordOperations([], { failList: true })),
};

/** The new password, shown once in groups of four, with a copy button. */
export const JustCreated: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await userEvent.click(page.getByRole("button", { name: labels.create }));
    const secret = (await page.findByLabelText(labels.createdLabel)) as HTMLInputElement;
    await expect(secret.value).toMatch(/^[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}$/);
  },
};

const scopeButton = (page: ReturnType<typeof within>) =>
  page.getByRole("button", { name: new RegExp(labels.scopeLabel), hidden: true });

async function openScopeMenu(page: ReturnType<typeof within>) {
  await userEvent.click(await page.findByRole("button", { name: new RegExp(labels.scopeLabel) }));
  await page.findByRole("menuitem", { name: labels.scopeAllApps });
}

/** The Scope menu at its default: All Apps checked, the six apps below it. */
export const ScopeMenuAllApps: Story = {
  name: "Scope menu: All Apps",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await openScopeMenu(page);
    await expect(page.getAllByRole("menuitem")).toHaveLength(6);
  },
};

/** After ticking apps: All Apps is off, the ticked ones are checked, and the trigger shows them. */
export const ScopeMenuChosenApps: Story = {
  name: "Scope menu: chosen apps",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await openScopeMenu(page);
    await userEvent.click(page.getByRole("menuitem", { name: "Calendar" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Tasks" }));
    await expect(scopeButton(page)).toHaveTextContent("Calendar");
  },
};

/** Unticking the last chosen app checks All Apps again. */
export const ScopeMenuUntickLast: Story = {
  name: "Scope menu: untick the last app",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await openScopeMenu(page);
    await userEvent.click(page.getByRole("menuitem", { name: "Calendar" }));
    await expect(scopeButton(page)).toHaveTextContent("Calendar");
    await userEvent.click(page.getByRole("menuitem", { name: "Calendar" }));
    await expect(scopeButton(page)).toHaveTextContent(labels.scopeAllApps);
  },
};

async function pickScopeApps(page: ReturnType<typeof within>, ...apps: string[]) {
  await openScopeMenu(page);
  for (const app of apps) await userEvent.click(page.getByRole("menuitem", { name: app }));
  await userEvent.keyboard("{Escape}");
}

/** Contacts alone can be limited to one address book: Access offers All, Personal, then the Teams. */
/** With Contacts in scope and Access at All, a hint says Apple Contacts shows one address book. */
export const AccessHintForContacts: Story = {
  name: "Access hint for Contacts",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await expect(page.getByText(labels.accessContactsHint)).toBeInTheDocument();
    await userEvent.click(page.getByRole("combobox", { name: labels.accessLabel }));
    await userEvent.click(await page.findByRole("option", { name: "Design" }));
    await expect(page.queryByText(labels.accessContactsHint)).toBeNull();
  },
};

export const AccessEnabledForContacts: Story = {
  name: "Contacts only: Access enabled",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await pickScopeApps(page, "Contacts");
    const access = page.getByRole("combobox", { name: labels.accessLabel });
    await userEvent.click(access);
    await userEvent.click(await page.findByRole("option", { name: "Design" }));
    await expect(access).toHaveTextContent("Design");
  },
};

/** Access shows for any choice of apps, here two: All, Personal, then the Teams. */
export const AccessShownForTwoApps: Story = {
  name: "Two apps: Access shown",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await pickScopeApps(page, "Contacts", "Calendar");
    await expect(page.getByRole("combobox", { name: labels.accessLabel })).toBeEnabled();
  },
};

/** A Calendar-only password shows its chosen app in the list once it is made. */
export const CreateWithChosenApps: Story = {
  name: "Create with chosen apps",
  render: story(() => createMockAppPasswordOperations()),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, MOCK_ACCOUNT_PASSWORD);
    await pickScopeApps(page, "Calendar");
    await userEvent.click(page.getByRole("button", { name: labels.create }));
    await page.findByLabelText(labels.createdLabel);
    await userEvent.click(page.getByRole("button", { name: labels.done }));
    await expect(await page.findByRole("img", { name: "Calendar" })).toBeInTheDocument();
  },
};

export const WrongAccountPassword: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, "wrong");
    await userEvent.click(page.getByRole("button", { name: labels.create }));
    await expect(await page.findByText(labels.wrongPassword)).toBeInTheDocument();
  },
};

export const Throttled: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await fillCreateDialog(canvasElement, "throttled");
    await userEvent.click(page.getByRole("button", { name: labels.create }));
    await expect(await page.findByText(/^Too many tries\. Try again at .+\.$/)).toBeInTheDocument();
  },
};

/**
 * With two-factor on, a new app password asks for a current code instead of the account
 * password, like Replace recovery codes (decided by Wouter 2026-11-20). The code is `123456`.
 */
export const CreateWithTwoFactorOn: Story = {
  name: "Create with two-factor on",
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS), true),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await page.findByText(twoFactorSettingsLabels.statusOn);
    await userEvent.click(await page.findByRole("button", { name: labels.newButton }));
    const name = await page.findByLabelText(labels.nameLabel);
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.type(name, "Work laptop");
    await expect(page.queryByLabelText(labels.currentPasswordLabel)).toBeNull();
    await userEvent.type(page.getByLabelText(twoFactorLabels.codeLabel), "654321");
    await expect(await page.findByText(twoFactorSettingsLabels.wrongCode)).toBeInTheDocument();
    await expect(page.getByText(twoFactorLabels.clockHint)).toBeInTheDocument();
  },
};

export const ConfirmRevoke: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await page.findByRole("button", { name: labels.moreOptions("Android contacts") }),
    );
    await userEvent.click(await page.findByRole("menuitem", { name: labels.removeButton }));
    await expect(await page.findByText(labels.removeTitle("Android contacts"))).toBeInTheDocument();
  },
};

/**
 * The table with every kind of access: the app icon and name, then muted "in Design" or
 * "in Personal" for one address book, or "No longer available" when the book is gone.
 */
export const AccessColumn: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect((await page.findAllByText(labels.accessIn("Design"))).length).toBeGreaterThan(0);
    await expect(page.getByText(labels.accessIn("Personal"))).toBeInTheDocument();
    await expect(page.getByText(labels.scopeUnavailable)).toBeInTheDocument();
    // Never "All apps": the apps themselves, by the suite's names.
    await expect(page.getAllByRole("img", { name: "Notes" }).length).toBeGreaterThan(0);
  },
};

/** The row menu: Revoke. */
export const RowMenu: Story = {
  render: story(() => createMockAppPasswordOperations(MOCK_APP_PASSWORDS)),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await page.findByRole("button", { name: labels.moreOptions("Mac Contacts") }),
    );
    await expect(
      await page.findByRole("menuitem", { name: labels.removeButton }),
    ).toBeInTheDocument();
  },
};

/** The Scope trigger: All Apps, one app, two apps (icons and names), more (icons only). One line each. */
export const ScopeTriggers: Story = {
  render: () => (
    <SettingsStoryScope>
      {[
        null,
        ["contacts"],
        ["contacts", "calendar"],
        ["contacts", "calendar", "tasks", "notes"],
      ].map((apps, index) => (
        <ScopeField
          key={index}
          value={apps as AppPasswordApp[] | null}
          onChange={() => undefined}
        />
      ))}
    </SettingsStoryScope>
  ),
  play: async ({ canvasElement }) => {
    const buttons = within(canvasElement).getAllByRole("button", { name: /Scope/ });
    await expect(buttons).toHaveLength(4);
    await expect(buttons[1]).toHaveTextContent("Contacts");
  },
};
