import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsentPage } from "@/consent-page/src/consent-page";
import { AssistantsDisabledPage } from "@/consent-page/src/assistants-disabled-page";
import {
  NativeAuthorizeConsent,
  NativeAuthorizeProblem,
} from "@/consent-page/src/native-authorize-consent";

describe("ConsentPage", () => {
  afterEach(() => {
    cleanup();
  });

  it("frames the page with the suite lockup, one title and the lead", () => {
    render(
      <ConsentPage title="Authorize WeGotDrive?" lead="The app wants your files.">
        <p>Body</p>
      </ConsentPage>,
    );
    expect(screen.getByLabelText("WeGotWorkspace")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Authorize WeGotDrive?" })).toBeTruthy();
    expect(screen.getByText("The app wants your files.")).toBeTruthy();
    expect(screen.getByText("Body")).toBeTruthy();
  });

  it("has a wide variant for long permission lists", () => {
    const { container } = render(
      <ConsentPage title="Connect assistant" wide>
        <p>Body</p>
      </ConsentPage>,
    );
    expect(container.querySelector(".consent-page__column--wide")).toBeTruthy();
  });
});

describe("NativeAuthorizeConsent", () => {
  afterEach(() => {
    cleanup();
  });

  const props = {
    app: "WeGotDrive",
    deviceLabel: "Bob’s MacBook",
    workspace: "Studio",
    username: "bob",
  };

  it("lists device, workspace and account as inline label rows", () => {
    const { container } = render(<NativeAuthorizeConsent {...props} />);
    const rows = container.querySelectorAll(".field-label-row--inline");
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByText("Device")).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText("Bob’s MacBook")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("Workspace")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("Studio")).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("Account")).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("bob")).toBeTruthy();
  });

  it("says in the lead what the device may do, with no status card or note", () => {
    const { container } = render(<NativeAuthorizeConsent {...props} />);
    expect(
      screen.getByText(
        /When authorized, the device reads and changes your files until you sign it out\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Did you start this yourself?")).toBeNull();
    expect(container.querySelector(".callout, .consent-note")).toBeNull();
  });

  it("answers Deny and Authorize, and offers another account as a link", () => {
    const onDecide = vi.fn();
    render(<NativeAuthorizeConsent {...props} onDecide={onDecide} otherAccountHref="/login" />);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    fireEvent.click(screen.getByRole("button", { name: "Authorize" }));
    expect(onDecide.mock.calls).toEqual([["deny"], ["allow"]]);
    const link = screen.getByRole("link", { name: "Use another account" });
    expect(link.getAttribute("href")).toBe("/login");
    expect(link.classList.contains("consent-link")).toBe(true);
  });
});

describe("NativeAuthorizeProblem", () => {
  afterEach(() => {
    cleanup();
  });

  it("says why the app cannot be authorized, as an alert, with no buttons", () => {
    render(<NativeAuthorizeProblem message="The request is not valid." />);
    expect(screen.getByRole("heading", { name: "This app cannot be authorized" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("The request is not valid.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("AssistantsDisabledPage", () => {
  afterEach(() => {
    cleanup();
  });

  it("tells the person an administrator turned assistants off", () => {
    render(<AssistantsDisabledPage />);
    expect(
      screen.getByRole("heading", { name: "Connected assistants are turned off" }),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Your administrator has disabled");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
