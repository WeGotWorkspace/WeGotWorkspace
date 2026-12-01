import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import { defaultContactsLabels as labels } from "@/contacts-core/src/contacts-labels";
import { useContactsAppleContactsPassword } from "@/contacts-core/src/use-contacts-apple-contacts-password";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

const book = { id: "group-design", name: "Design" };

function source(overrides: Partial<ContactsAppleContactsSource> = {}): ContactsAppleContactsSource {
  return {
    username: "ada",
    serverUrl: "https://work.example",
    readTwoFactorOn: vi.fn().mockResolvedValue(false),
    listAppPasswords: vi.fn().mockResolvedValue([]),
    revokeAppPassword: vi.fn().mockResolvedValue(undefined),
    createAppPassword: vi.fn().mockResolvedValue({
      password: "abcdefghijklmnop",
      appPassword: { id: 1 },
    }),
    ...overrides,
  } as ContactsAppleContactsSource;
}

function setup(src: ContactsAppleContactsSource) {
  return renderHook(() => useContactsAppleContactsPassword(book, src, labels));
}

describe("useContactsAppleContactsPassword", () => {
  it("creates a scoped password with the account password", async () => {
    const src = source();
    const { result } = setup(src);
    await waitFor(() => expect(result.current.asksCode).toBe(false));
    act(() => result.current.setSecret("hunter2"));
    await act(() => result.current.submit());
    expect(src.createAppPassword).toHaveBeenCalledWith({
      name: "Design contacts",
      currentPassword: "hunter2",
      scope: { apps: ["contacts"], owner: "group-design" },
    });
    expect(result.current.created).toBe("abcdefghijklmnop");
    expect(result.current.secret).toBe("");
  });

  it("asks for a code when two-factor is on", async () => {
    const src = source({ readTwoFactorOn: vi.fn().mockResolvedValue(true) });
    const { result } = setup(src);
    await waitFor(() => expect(result.current.asksCode).toBe(true));
    act(() => result.current.setSecret("123 456"));
    await act(() => result.current.submit());
    expect(src.createAppPassword).toHaveBeenCalledWith(
      expect.objectContaining({ code: "123456", scope: expect.anything() }),
    );
  });

  it("does not call the server for an empty password or an incomplete code", async () => {
    const src = source();
    const { result } = setup(src);
    await waitFor(() => expect(result.current.asksCode).toBe(false));
    await act(() => result.current.submit());
    expect(result.current.failure?.message).toBe(labels.appleContactsPasswordRequired);

    const withCode = source({ readTwoFactorOn: vi.fn().mockResolvedValue(true) });
    const second = setup(withCode);
    await waitFor(() => expect(second.result.current.asksCode).toBe(true));
    act(() => second.result.current.setSecret("12"));
    await act(() => second.result.current.submit());
    expect(second.result.current.failure?.message).toBe(labels.appleContactsCodeRequired);
    expect(src.createAppPassword).not.toHaveBeenCalled();
    expect(withCode.createAppPassword).not.toHaveBeenCalled();
  });

  it("keeps the dialog on step 1 with a message under the field for a wrong password", async () => {
    const src = source({
      createAppPassword: vi
        .fn()
        .mockRejectedValue(new WgwRequestError("no", 403, "current_password_invalid")),
    });
    const { result } = setup(src);
    await waitFor(() => expect(result.current.asksCode).toBe(false));
    act(() => result.current.setSecret("wrong"));
    await act(() => result.current.submit());
    expect(result.current.created).toBeNull();
    expect(result.current.failure).toMatchObject({
      field: "secret",
      message: labels.appleContactsWrongPassword,
    });
    // Typing again clears it, so a new try starts clean.
    act(() => result.current.setSecret("wrong2"));
    expect(result.current.failure).toBeNull();
  });

  it("shows offline as a line in the dialog", async () => {
    const src = source({
      createAppPassword: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    });
    const { result } = setup(src);
    await waitFor(() => expect(result.current.asksCode).toBe(false));
    act(() => result.current.setSecret("pw"));
    await act(() => result.current.submit());
    expect(result.current.failure).toMatchObject({
      field: "form",
      message: labels.appleContactsOffline,
    });
  });

  it("reads two-factor again at submit when the first read failed", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(true);
    const src = source({ readTwoFactorOn: read });
    const { result } = setup(src);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(result.current.asksCode).toBeNull();
    act(() => result.current.setSecret("123456"));
    await act(() => result.current.submit());
    expect(read).toHaveBeenCalledTimes(2);
    expect(src.createAppPassword).toHaveBeenCalledWith(expect.objectContaining({ code: "123456" }));
  });
});
