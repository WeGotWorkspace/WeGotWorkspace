/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { driveFilesFromUploadQueue } from "@/drive-core/src/drive-upload-files";
import {
  buildDriveUploadQueueModel,
  DriveUploadQueueProvider,
} from "@/drive-core/src/drive-upload-queue";
import {
  driveUploadStoryItemId,
  driveUploadStorySnapshot,
} from "@/drive-core/src/drive-upload-story-fixtures";
import { DriveUploadsPane } from "@/drive-core/src/drive-uploads-pane";
import type { DriveUploadQueueSnapshot } from "@/lib/offline/drive/upload/drive-upload-subscription";

afterEach(cleanup);

/** Open the row's ⋯ menu; its items render in a portal. */
function openMenu(row: HTMLElement) {
  fireEvent.keyDown(within(row).getByRole("button", { name: "More actions" }), { key: "Enter" });
}

function statusTag(row: HTMLElement): HTMLElement {
  return row.querySelector<HTMLElement>(".drive-uploads__status")!;
}

/** Hover the row's status tag: its explanation shows in a tooltip. */
async function statusTip(row: HTMLElement, text: RegExp) {
  fireEvent.focus(statusTag(row));
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
}

function renderPane(snapshot: DriveUploadQueueSnapshot) {
  const actions = {
    retry: vi.fn(),
    remove: vi.fn(),
    retryAllFailed: vi.fn(),
    resume: vi.fn(),
    chooseFolder: vi.fn(),
  };
  const onOpenFolder = vi.fn();
  const files = driveFilesFromUploadQueue(snapshot, "demo.user");
  const ui = (next: DriveUploadQueueSnapshot) => (
    <DriveUploadQueueProvider value={buildDriveUploadQueueModel(next, actions)}>
      <TooltipProvider>
        <DriveUploadsPane
          files={driveFilesFromUploadQueue(next, "demo.user")}
          searchActive={false}
          onOpenFolder={onOpenFolder}
        />
      </TooltipProvider>
    </DriveUploadQueueProvider>
  );
  const view = render(ui(snapshot));
  return {
    ...actions,
    onOpenFolder,
    files,
    rerender: (next: DriveUploadQueueSnapshot) => view.rerender(ui(next)),
  };
}

describe("DriveUploadsPane", () => {
  it("lists every file with its folder, status, and the actions that apply", async () => {
    const { retry, remove, retryAllFailed, onOpenFolder } = renderPane(driveUploadStorySnapshot());

    expect(screen.getByText("8 files")).toBeTruthy();
    expect(screen.getByText("2 failed")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(9);

    const failed = screen.getByText("Scan 0042.png").closest("tr")!;
    openMenu(failed);
    fireEvent.click(screen.getByRole("menuitem", { name: "Retry" }));
    expect(retry).toHaveBeenCalledWith(driveUploadStoryItemId("failed"));

    const gone = screen.getByText("Interview notes.txt").closest("tr")!;
    await statusTip(gone, /Add the file again/);
    openMenu(gone);
    expect(screen.queryByRole("menuitem", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(remove).toHaveBeenCalledWith(driveUploadStoryItemId("noLocalCopy"));

    const busy = screen.getByText("Launch video.mp4").closest("tr")!;
    expect(within(busy).queryByRole("button", { name: "More actions" })).toBeNull();
    // Uploading: the tag carries the percentage.
    expect(statusTag(busy).textContent).toBe("Uploading · 45%");
    // Failed: only the reason, no "Upload failed" line.
    expect(within(failed).queryByText(/^Upload failed/)).toBeNull();
    expect(within(failed).getByText("Server did not accept it")).toBeTruthy();

    const device = screen.getByText("Contract draft.docx").closest("tr")!;
    await statusTip(device, /won't survive/i);

    fireEvent.click(screen.getByRole("button", { name: "Retry all failed" }));
    expect(retryAllFailed).toHaveBeenCalled();

    fireEvent.click(
      within(failed).getByRole("button", { name: "Uploading to Personal / Projects" }),
    );
    expect(onOpenFolder).toHaveBeenCalledWith("My Drive/Projects");
  });

  it("says all uploads are done, without a single folder to go to", () => {
    const { rerender } = renderPane(driveUploadStorySnapshot({ cases: ["waiting"] }));
    rerender(driveUploadStorySnapshot({ cases: [], state: "idle" }));

    expect(screen.getByText("All uploads are done")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Go to / })).toBeNull();
  });

  it("sorts by the column headers, status first by default", () => {
    renderPane(driveUploadStorySnapshot());
    const names = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.querySelector(".font-medium")!.textContent);
    // Failed first, then waiting for an answer, then moving, then waiting.
    expect(names().slice(0, 2)).toEqual(["Interview notes.txt", "Scan 0042.png"].sort());
    fireEvent.click(screen.getByRole("button", { name: /^Name/ }));
    expect(names()).toEqual([...names()].sort((a, b) => a!.localeCompare(b!)));
    fireEvent.click(screen.getByRole("button", { name: /^Name/ }));
    expect(names()).toEqual([...names()].sort((a, b) => b!.localeCompare(a!)));
    expect(screen.getByRole("columnheader", { name: /Name/ }).getAttribute("aria-sort")).toBe(
      "descending",
    );
  });

  it("hides Retry all failed when no failed file can be retried", () => {
    renderPane(driveUploadStorySnapshot({ cases: ["waiting", "noLocalCopy"] }));
    expect(screen.queryByRole("button", { name: "Retry all failed" })).toBeNull();
  });

  describe("pause and error states (#1522)", () => {
    it("says the server is full, mentions the trash, and resumes on Retry", () => {
      const { resume } = renderPane(
        driveUploadStorySnapshot({ cases: ["serverFull", "waiting"], state: "paused_server_full" }),
      );
      expect(screen.getByText("Uploads are paused: the server is full")).toBeTruthy();
      expect(screen.getByText(/emptying the trash helps/)).toBeTruthy();
      expect(screen.getByText("Waiting for space on the server")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(resume).toHaveBeenCalledOnce();
    });

    it("has no pause notice while the queue runs", () => {
      renderPane(driveUploadStorySnapshot({ cases: ["waiting"] }));
      expect(screen.queryByText("Uploads are paused: the server is full")).toBeNull();
    });

    it("offers Choose another folder on a file whose folder is gone or not writable", async () => {
      const { chooseFolder } = renderPane(
        driveUploadStorySnapshot({ cases: ["targetMissing", "forbidden"], state: "idle" }),
      );
      openMenu(screen.getByText("Minutes.docx").closest("tr")!);
      fireEvent.click(screen.getByRole("menuitem", { name: "Choose another folder" }));
      expect(chooseFolder).toHaveBeenCalledWith(driveUploadStoryItemId("targetMissing"));
      await statusTip(
        screen.getByText("Floor plan.pdf").closest("tr")!,
        /Ask the owner to share the folder/,
      );
    });

    it("offers only Remove on a file that needs https, with the way to Admin", () => {
      renderPane(driveUploadStorySnapshot({ cases: ["insecureContext"], state: "idle" }));
      expect(screen.getByText("Large files need a secure connection (https)")).toBeTruthy();
      openMenu(screen.getByText("Backup.tar").closest("tr")!);
      expect(screen.queryByRole("menuitem", { name: "Retry" })).toBeNull();
      expect(screen.queryByRole("menuitem", { name: /Choose another folder/ })).toBeNull();
      expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
      expect(screen.getByRole("menuitem", { name: "Open Admin" })).toBeTruthy();
    });

    it("says Retry on a signed-out file goes through sign-in", async () => {
      renderPane(driveUploadStorySnapshot({ cases: ["auth"], state: "idle" }));
      await statusTip(screen.getByText("Logo.svg").closest("tr")!, /Retry takes you to sign in/);
      openMenu(screen.getByText("Logo.svg").closest("tr")!);
      expect(screen.getByRole("menuitem", { name: "Retry" })).toBeTruthy();
    });
  });
});
