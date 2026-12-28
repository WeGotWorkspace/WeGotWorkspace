/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { MeetPeerTile } from "@/meet-core/src/meet-peer-tile";
import { meetViewRegistry } from "@/meet-core/src/meet-view-registry";

const toastApi = {
  show: vi.fn(),
  showSuccess: vi.fn(),
  showError: vi.fn(),
  dismiss: vi.fn(),
};

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => toastApi,
}));

/** Stub `requestVideoFrameCallback` so a test decides when a frame is presented. */
function stubFrameCallbacks() {
  const pending: VideoFrameRequestCallback[] = [];
  const proto = HTMLVideoElement.prototype as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: VideoFrameRequestCallback) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  const request = proto.requestVideoFrameCallback;
  const cancel = proto.cancelVideoFrameCallback;
  proto.requestVideoFrameCallback = (cb) => pending.push(cb);
  proto.cancelVideoFrameCallback = () => undefined;
  return {
    present: () => {
      for (const frame of pending.splice(0)) frame(0, {} as VideoFrameCallbackMetadata);
    },
    restore: () => {
      proto.requestVideoFrameCallback = request;
      proto.cancelVideoFrameCallback = cancel;
    },
  };
}

function renderTile(props: Partial<ComponentProps<typeof MeetPeerTile>> = {}) {
  return render(
    <TooltipProvider>
      <MeetPeerTile name={props.name ?? "Admin"} stream={null} {...props} />
    </TooltipProvider>,
  );
}

describe("MeetPeerTile mute", () => {
  beforeEach(() => {
    toastApi.show.mockClear();
  });

  it("toggles the local mic from the mute button", () => {
    const onToggleMic = vi.fn();
    const onMuteParticipant = vi.fn();
    renderTile({
      name: "You",
      micOn: true,
      onToggleMic,
      onMuteParticipant,
    });

    const mute = screen.getByRole("button", { name: meetLabels.mutePeer("You") });
    expect(mute.className).toContain("button--variant-outline");
    expect(mute.className).not.toContain("button--severity-danger");
    expect(mute.hasAttribute("aria-pressed")).toBe(false);
    fireEvent.click(mute);
    expect(onToggleMic).toHaveBeenCalledTimes(1);
    expect(onMuteParticipant).not.toHaveBeenCalled();
    expect(toastApi.show).toHaveBeenCalledWith(meetLabels.microphoneMuted, { severity: "info" });
    expect(screen.getByText("You").closest("button")).toBeNull();
  });

  it("unmutes the local mic from the mute button", () => {
    const onToggleMic = vi.fn();
    renderTile({
      name: "You",
      micOn: false,
      onToggleMic,
    });

    fireEvent.click(screen.getByRole("button", { name: meetLabels.unmutePeer("You") }));
    expect(onToggleMic).toHaveBeenCalledTimes(1);
    expect(toastApi.show).toHaveBeenCalledWith(meetLabels.microphoneUnmuted, { severity: "info" });
  });

  it("asks the host to mute a live participant from the mute button", () => {
    const onMuteParticipant = vi.fn();
    renderTile({
      name: "Admin",
      disclosedMedia: { camera: true, mic: true },
      onMuteParticipant,
    });

    fireEvent.click(screen.getByRole("button", { name: meetLabels.mutePeer("Admin") }));
    expect(onMuteParticipant).toHaveBeenCalledWith(true);
    expect(toastApi.show).not.toHaveBeenCalled();
  });

  it("asks the host to unmute a muted participant from the mute button", () => {
    const onMuteParticipant = vi.fn();
    renderTile({
      name: "Admin",
      disclosedMedia: { camera: true, mic: false },
      onMuteParticipant,
    });

    const mute = screen.getByRole("button", { name: meetLabels.unmutePeer("Admin") });
    expect(mute.className).toContain("button--variant-outline");
    expect(mute.className).not.toContain("button--severity-danger");
    expect(mute.className).toContain("meet-peer-tile__control--persistent");
    fireEvent.click(mute);
    expect(onMuteParticipant).toHaveBeenCalledWith(false);
  });

  it("shows a read-only mic indicator when the viewer cannot moderate", () => {
    renderTile({ name: "Admin", disclosedMedia: { camera: true, mic: true } });
    expect(screen.queryByRole("button", { name: meetLabels.mutePeer("Admin") })).toBeNull();
    expect(screen.queryByRole("button", { name: meetLabels.unmutePeer("Admin") })).toBeNull();
    const live = screen.getByRole("img", { name: meetLabels.micLive("Admin") });
    expect(live.className).toContain("meet-peer-tile__mic-state");
    expect(screen.getByText("Admin").closest("button")).toBeNull();
  });

  it("keeps a muted peer's indicator visible when the viewer cannot moderate", () => {
    renderTile({ name: "Admin", disclosedMedia: { camera: true, mic: false } });
    const muted = screen.getByRole("img", { name: meetLabels.micMuted("Admin") });
    expect(muted.className).toContain("meet-peer-tile__control--persistent");
    expect(screen.queryByRole("button", { name: meetLabels.unmutePeer("Admin") })).toBeNull();
  });

  it("pins and unpins the tile locally", () => {
    const onToggleMic = vi.fn();
    renderTile({ name: "Alex Morgan", micOn: true, onToggleMic });

    fireEvent.click(screen.getByRole("button", { name: meetLabels.pinParticipant("Alex Morgan") }));
    const pinned = screen.getByRole("button", {
      name: meetLabels.unpinParticipant("Alex Morgan"),
    });
    expect(pinned.getAttribute("aria-pressed")).toBe("true");
    expect(onToggleMic).not.toHaveBeenCalled();

    fireEvent.click(pinned);
    expect(
      screen
        .getByRole("button", { name: meetLabels.pinParticipant("Alex Morgan") })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("marks the active speaker with data-speaking, which shows the ring and the tag", () => {
    const { container } = renderTile({ name: "Alex Morgan", speaking: true, userId: "alex" });
    expect(screen.getByText(meetLabels.speaking)).toBeTruthy();
    const tile = container.querySelector(".meet-peer-tile");
    expect(tile?.hasAttribute("data-speaking")).toBe(true);
    expect(tile?.getAttribute("data-speech-id")).toBe("alex");
    expect(screen.getByText(meetLabels.speaking).closest(".tag")?.className).toContain(
      "meet-peer-tile__speaking",
    );
  });

  it("leaves data-speaking off a silent tile, so CSS hides its tag", () => {
    const { container } = renderTile({ name: "Alex Morgan", userId: "alex" });
    expect(container.querySelector(".meet-peer-tile")?.hasAttribute("data-speaking")).toBe(false);
  });

  it("keeps the camera-off initial visible when an audio stream is still attached", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const track = {
      kind: "audio",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const stream = {
      getTracks: () => [track],
      getVideoTracks: () => [],
      getAudioTracks: () => [track],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
    renderTile({
      name: "Admin",
      stream,
      disclosedMedia: { camera: false, mic: true },
      spotlight: true,
    });

    const mark = screen.getByRole("img", { name: "Admin avatar" });
    expect(mark.textContent).toBe("A");
    expect(mark.classList.contains("user-avatar__mark")).toBe(true);
    expect(mark.closest(".user-avatar--xl")).not.toBeNull();
    expect(mark.closest(".meet-peer-tile__fill")).not.toBeNull();
    expect(mark.closest(".sr-only")).toBeNull();
    expect(document.querySelector(".meet-peer-tile__display-name")).toBeNull();
  });
});

describe("MeetPeerTile view report", () => {
  function audioOnlyStream(): MediaStream {
    const track = {
      kind: "audio",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    return {
      getTracks: () => [track],
      getVideoTracks: () => [],
      getAudioTracks: () => [track],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
  }

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  });

  it("a tile registers its view before any frame arrives", () => {
    const register = vi.spyOn(meetViewRegistry, "register");
    const { unmount } = renderTile({
      name: "Ada",
      remoteId: "ada",
      stream: audioOnlyStream(),
      disclosedMedia: { camera: false, mic: true },
    });
    expect(register).toHaveBeenCalledWith("ada", expect.objectContaining({ featured: false }));
    const entry = register.mock.results[0]?.value as { unregister: () => void };
    const unregister = vi.spyOn(entry, "unregister");
    unmount();
    expect(unregister).toHaveBeenCalled();
    register.mockRestore();
  });

  it("registers no view for the filmstrip copy, the self tile or a tile without playback", () => {
    const register = vi.spyOn(meetViewRegistry, "register");
    renderTile({ name: "Ada", remoteId: "ada", stream: audioOnlyStream(), omitPlayback: true });
    renderTile({ name: "You", self: true, stream: audioOnlyStream() });
    renderTile({ name: "Bob", remoteId: "bob", stream: null });
    expect(register).not.toHaveBeenCalled();
    register.mockRestore();
  });

  it("shows video once the camera turns on for a tile that mounted camera-off", () => {
    const videoTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const audio = audioOnlyStream().getAudioTracks();
    const stream = {
      getTracks: () => [...audio, videoTrack],
      getVideoTracks: () => [videoTrack],
      getAudioTracks: () => audio,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
    const tile = (camera: boolean) => (
      <TooltipProvider>
        <MeetPeerTile
          name="Ada"
          remoteId="ada"
          stream={stream}
          disclosedMedia={{ camera, mic: true }}
        />
      </TooltipProvider>
    );
    const frames = stubFrameCallbacks();
    try {
      const { container, rerender } = render(tile(false));
      rerender(tile(true));
      expect(container.querySelector(".meet-peer-tile__fill")).not.toBeNull();
      act(() => frames.present());
      expect(container.querySelector(".meet-peer-tile__fill")).toBeNull();
    } finally {
      frames.restore();
    }
  });

  it("shows the picture when frames flow again before the camera-on announcement (#2801)", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const videoTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const stream = {
      getTracks: () => [videoTrack],
      getVideoTracks: () => [videoTrack],
      getAudioTracks: () => [],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
    const frames = stubFrameCallbacks();
    try {
      const { container } = renderTile({
        name: "Ada",
        remoteId: "ada",
        stream,
        disclosedMedia: { camera: false, mic: true },
      });
      const media = () => container.querySelector(".meet-peer-tile__media")!;
      // One frame (a disabled track's black frame pace) is not a camera that is back.
      act(() => frames.present());
      expect(media().classList.contains("sr-only")).toBe(true);
      // Frames at a camera's pace: the picture shows without waiting for the announcement.
      for (let i = 0; i < 3; i += 1) act(() => frames.present());
      expect(media().classList.contains("sr-only")).toBe(false);
      act(() => frames.present());
      expect(container.querySelector(".meet-peer-tile__fill")).toBeNull();
    } finally {
      frames.restore();
    }
  });

  it("hides the picture again when the frames stop before any announcement changed (#2801)", () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const videoTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const stream = {
      getTracks: () => [videoTrack],
      getVideoTracks: () => [videoTrack],
      getAudioTracks: () => [],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
    const frames = stubFrameCallbacks();
    try {
      const { container } = renderTile({
        name: "Ada",
        remoteId: "ada",
        stream,
        disclosedMedia: { camera: false, mic: true },
      });
      const media = () => container.querySelector(".meet-peer-tile__media")!;
      for (let i = 0; i < 4; i += 1) act(() => frames.present());
      expect(media().classList.contains("sr-only")).toBe(false);
      // On and off came in together: the announcement still says off, and the frames stop.
      act(() => {
        vi.advanceTimersByTime(2_500);
      });
      expect(media().classList.contains("sr-only")).toBe(true);
    } finally {
      frames.restore();
      vi.useRealTimers();
    }
  });

  it("hides the picture again when the camera is announced off after frames flowed (#2801)", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const videoTrack = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const stream = {
      getTracks: () => [videoTrack],
      getVideoTracks: () => [videoTrack],
      getAudioTracks: () => [],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
    const tile = (camera: boolean) => (
      <TooltipProvider>
        <MeetPeerTile
          name="Ada"
          remoteId="ada"
          stream={stream}
          disclosedMedia={{ camera, mic: true }}
        />
      </TooltipProvider>
    );
    const frames = stubFrameCallbacks();
    try {
      const { container, rerender } = render(tile(false));
      const media = () => container.querySelector(".meet-peer-tile__media")!;
      for (let i = 0; i < 4; i += 1) act(() => frames.present());
      expect(media().classList.contains("sr-only")).toBe(false);
      rerender(tile(true));
      expect(media().classList.contains("sr-only")).toBe(false);
      rerender(tile(false));
      expect(media().classList.contains("sr-only")).toBe(true);
    } finally {
      frames.restore();
    }
  });

  it("a tile with hideVideo registers no view", () => {
    const register = vi.spyOn(meetViewRegistry, "register");
    // Low data: the stream stays mounted so audio plays, but no picture is shown.
    const { container } = renderTile({
      name: "Ada",
      remoteId: "ada",
      stream: audioOnlyStream(),
      disclosedMedia: { camera: true, mic: true },
      hideVideo: true,
    });
    expect(container.querySelector("video")).not.toBeNull();
    expect(register).not.toHaveBeenCalled();
    register.mockRestore();
  });
});

describe("MeetPeerTile first frame", () => {
  it("shows the avatar until a frame is presented, not when the size is known", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const frames = stubFrameCallbacks();
    const width = vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    const height = vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(360);
    try {
      const track = {
        kind: "video",
        readyState: "live",
        enabled: true,
        muted: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      const stream = {
        getTracks: () => [track],
        getVideoTracks: () => [track],
        getAudioTracks: () => [],
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      } as unknown as MediaStream;
      const { container } = renderTile({
        name: "Eva",
        remoteId: "eva",
        stream,
        disclosedMedia: { camera: true, mic: true },
      });
      const video = container.querySelector("video")!;
      // A resumed link: the element knows its size and fires loadeddata, but no new frame yet.
      act(() => {
        video.dispatchEvent(new Event("loadeddata"));
      });
      expect(container.querySelector(".meet-peer-tile__fill")).not.toBeNull();
      act(() => frames.present());
      expect(container.querySelector(".meet-peer-tile__fill")).toBeNull();
    } finally {
      width.mockRestore();
      height.mockRestore();
      frames.restore();
    }
  });
});

describe("MeetPeerTile frozen video (#3027)", () => {
  function videoStream() {
    const track = {
      kind: "video",
      readyState: "live",
      enabled: true,
      muted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    return {
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as MediaStream;
  }

  function withPlayingVideo(run: (frames: ReturnType<typeof stubFrameCallbacks>) => void) {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const frames = stubFrameCallbacks();
    const width = vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    const height = vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(360);
    try {
      run(frames);
    } finally {
      width.mockRestore();
      height.mockRestore();
      frames.restore();
      vi.useRealTimers();
    }
  }

  const fill = (container: HTMLElement) => container.querySelector(".meet-peer-tile__fill");

  it("does not keep a stall from before the camera went off and on again", () => {
    withPlayingVideo((frames) => {
      const props = {
        name: "Eva",
        userId: "eva",
        remoteId: "eva",
        stream: videoStream(),
      };
      const tile = (disclosedMedia: { camera: boolean; mic: boolean }) => (
        <TooltipProvider>
          <MeetPeerTile {...props} disclosedMedia={disclosedMedia} />
        </TooltipProvider>
      );
      const { container, rerender } = render(tile({ camera: true, mic: true }));
      act(() => frames.present());
      act(() => {
        vi.advanceTimersByTime(3200);
      });
      expect(fill(container)?.querySelector(".user-avatar")).not.toBeNull();
      rerender(tile({ camera: false, mic: true }));
      rerender(tile({ camera: true, mic: true }));
      act(() => {
        frames.present();
        vi.advanceTimersByTime(33);
        frames.present();
      });
      expect(fill(container)).toBeNull();
    });
  });

  it("shows the camera-off avatar when frames stop, and the video when they come back", () => {
    withPlayingVideo((frames) => {
      const { container } = renderTile({
        name: "Eva",
        userId: "eva",
        remoteId: "eva",
        stream: videoStream(),
        disclosedMedia: { camera: true, mic: true },
      });
      act(() => frames.present());
      expect(fill(container)).toBeNull();
      // The phone locks: the track stays live, no frame comes.
      act(() => {
        vi.advanceTimersByTime(3200);
      });
      expect(fill(container)?.querySelector(".user-avatar")).not.toBeNull();
      // Unlocked: frames again.
      act(() => {
        frames.present();
        vi.advanceTimersByTime(33);
        frames.present();
      });
      expect(fill(container)).toBeNull();
    });
  });

  it("keeps a still screen share on screen", () => {
    withPlayingVideo((frames) => {
      const { container } = renderTile({
        name: "Eva",
        remoteId: "eva",
        stream: videoStream(),
        disclosedMedia: { camera: false, mic: true, screen: true },
      });
      act(() => frames.present());
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(fill(container)).toBeNull();
    });
  });

  it("never treats the self tile as frozen", () => {
    withPlayingVideo(() => {
      const { container } = renderTile({
        name: "Me",
        self: true,
        stream: videoStream(),
        disclosedMedia: { camera: true, mic: true },
      });
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(fill(container)).toBeNull();
    });
  });
});
