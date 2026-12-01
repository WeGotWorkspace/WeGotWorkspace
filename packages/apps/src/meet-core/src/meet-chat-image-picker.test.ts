import { describe, expect, it } from "vitest";
import type { DriveFile } from "@/lib/files/drive-models";
import { meetChatImageFromDrive } from "@/meet-core/src/meet-chat-image-picker";

function driveFile(title: string, apiPath?: string): DriveFile {
  return { title, apiPath } as DriveFile;
}

describe("meetChatImageFromDrive", () => {
  it("reads the Drive file and keeps its name and type", async () => {
    const drive = { readFileBlob: async () => new Blob(["x"], { type: "image/png" }) };
    const file = await meetChatImageFromDrive(
      drive,
      driveFile("whiteboard.png", "/users/a/whiteboard.png"),
    );
    expect(file.name).toBe("whiteboard.png");
    expect(file.type).toBe("image/png");
  });

  it("types an untyped download from its extension", async () => {
    const drive = { readFileBlob: async () => new Blob(["x"]) };
    const file = await meetChatImageFromDrive(drive, driveFile("photo.JPG", "/users/a/photo.JPG"));
    expect(file.type).toBe("image/jpeg");
  });

  it("refuses a file without a path", async () => {
    const drive = { readFileBlob: async () => new Blob(["x"]) };
    await expect(meetChatImageFromDrive(drive, driveFile("x.png"))).rejects.toThrow();
  });
});
