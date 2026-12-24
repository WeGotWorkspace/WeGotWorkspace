/** @vitest-environment jsdom */
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DOCS_FONTS, readDocsFonts } from "@/lib/docs-fonts";
import { readNotesFonts, writeNotesFonts } from "@/lib/notes-fonts";
import { SettingsNotesTypographyPane } from "@/settings-core/src/settings-default-collection-pane";
import {
  editSettingsField,
  waitForSettingsAutosave,
} from "@/settings-core/src/test-utils/settings-autosave";
import { notifySettingsSliceSaved } from "@/lib/settings-slice-saved";
import { useSettingsNotesFontsForm } from "@/settings-core/src/use-settings-notes-fonts-form";

vi.mock("@/lib/settings-slice-saved", async () => {
  const actual = await vi.importActual<typeof import("@/lib/settings-slice-saved")>(
    "@/lib/settings-slice-saved",
  );
  return { ...actual, notifySettingsSliceSaved: vi.fn() };
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("SettingsNotesTypographyPane", () => {
  it("shows the Typography section with the stored Notes choices", () => {
    writeNotesFonts({ headings: "we-got-serif", body: "jakarta", bodyLineHeight: "relaxed" });
    render(<SettingsNotesTypographyPane />);
    expect(screen.getByText("Typography")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Heading font" }).textContent).toBe("We Got Serif");
    expect(screen.getByRole("combobox", { name: "Body font" }).textContent).toBe(
      "Plus Jakarta Sans",
    );
    expect(screen.getByRole("combobox", { name: "Body line height" }).textContent).toBe("Relaxed");
    expect(screen.getByText("The face text reads in, in every note")).toBeTruthy();
  });
});

describe("useSettingsNotesFontsForm", () => {
  it("stores a change for Notes only, once the autosave pause has passed", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSettingsNotesFontsForm());
    await editSettingsField(result.current.form, "bodyFont", "we-got-sans");
    await editSettingsField(result.current.form, "bodyLineHeight", "compact");
    expect(readNotesFonts()).toEqual(DEFAULT_DOCS_FONTS);

    await waitForSettingsAutosave();
    expect(readNotesFonts()).toEqual({
      ...DEFAULT_DOCS_FONTS,
      body: "we-got-sans",
      bodyLineHeight: "compact",
    });
    expect(readDocsFonts()).toEqual(DEFAULT_DOCS_FONTS);
    expect(notifySettingsSliceSaved).toHaveBeenCalledWith({
      panelId: "notes",
      sliceId: "notes-typography",
    });
  });
});
