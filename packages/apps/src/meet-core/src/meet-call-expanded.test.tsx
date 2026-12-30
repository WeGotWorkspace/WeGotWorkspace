/**
 * @vitest-environment jsdom
 */
import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { MeetCallExpanded } from "@/meet-core/src/meet-call-expanded";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { trackViewRegistrations } from "@/meet-core/src/test-utils/view-registry-harness";
import {
  createMeetStoryController,
  STORY_MEET_DEVICES,
  STORY_MEET_MICROPHONES,
  STORY_MEET_SPEAKERS,
} from "@/meet-core/stories/meet-pane-stories.fixtures";

function stream(): MediaStream {
  const tracks = (["audio", "video"] as const).map((kind) => ({
    kind,
    id: `${kind}-${Math.random().toString(36).slice(2)}`,
    readyState: "live",
    enabled: true,
    muted: false,
    getSettings: () => ({}),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((track) => track.kind === "audio"),
    getVideoTracks: () => tracks.filter((track) => track.kind === "video"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  } as unknown as MediaStream;
}

const PEERS = [
  { id: "peer-1", name: "Alex Morgan" },
  { id: "peer-2", name: "Jamie Lee" },
].map((peer) => ({
  ...peer,
  stream: stream(),
  connectionState: "connected" as const,
  remoteMedia: null,
  disclosedMedia: { camera: true, mic: true },
}));

function renderStage(
  options: {
    reportViews?: boolean;
    controller?: Partial<ReturnType<typeof createMeetStoryController>>;
  } = {},
) {
  const controller = createMeetStoryController(createRef<HTMLVideoElement>(), {
    peers: PEERS,
    videoOn: false,
    displayName: "Demo User",
    ...options.controller,
  });
  return render(
    <TooltipProvider>
      <MeetCallExpanded
        monitorSpeech={false}
        reportViews={options.reportViews}
        controller={controller}
        displayName="Demo User"
        hasSignedInIdentity
        participantCount={PEERS.length + 1}
        callExitLabel={meetLabels.leave}
        callExitTitle={meetLabels.leave}
        callExitDescription={meetLabels.leave}
        cameras={STORY_MEET_DEVICES}
        microphones={STORY_MEET_MICROPHONES}
        speakers={STORY_MEET_SPEAKERS}
        activeCamera={STORY_MEET_DEVICES[0]!.id}
        activeMic={STORY_MEET_MICROPHONES[0]!.id}
        activeSpeaker={STORY_MEET_SPEAKERS[0]!.id}
        onSpeakerChange={() => undefined}
        onCopyLink={() => undefined}
        onToastInfo={() => undefined}
        onToastError={() => undefined}
      />
    </TooltipProvider>,
  );
}

describe("MeetCallExpanded view report", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      addEventListener: vi.fn(),
      removeListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("only the featured copy of a pinned peer reports a view, with featured set", () => {
    const live = trackViewRegistrations(vi.spyOn);
    renderStage();
    expect(live()).toEqual([
      { remoteId: "peer-1", featured: false },
      { remoteId: "peer-2", featured: false },
    ]);

    fireEvent.click(screen.getByRole("button", { name: meetLabels.pinParticipant("Alex Morgan") }));
    // The filmstrip copy of Alex adds no link; the featured tile asks for its large size.
    const pinned = live().filter((entry) => entry.remoteId === "peer-1");
    expect(pinned).toEqual([{ remoteId: "peer-1", featured: true }]);
    expect(live().filter((entry) => entry.remoteId === "peer-2")).toEqual([
      { remoteId: "peer-2", featured: false },
    ]);

    fireEvent.click(
      screen.getAllByRole("button", { name: meetLabels.unpinParticipant("Alex Morgan") })[0]!,
    );
    expect(live().filter((entry) => entry.remoteId === "peer-1")).toEqual([
      { remoteId: "peer-1", featured: false },
    ]);
  });

  it("a parked stage reports no view", () => {
    const live = trackViewRegistrations(vi.spyOn);
    renderStage({ reportViews: false });
    expect(live()).toEqual([]);
  });

  it("our stopped camera shows a notice with a restart button (#2959)", () => {
    const restartCamera = vi.fn(async () => {});
    renderStage({ controller: { videoOn: true, cameraStopped: true, restartCamera } });
    const notices = screen.getByRole("region", { name: meetLabels.noticeBarLabel });
    expect(notices.textContent).toContain(meetLabels.cameraStopped);
    fireEvent.click(screen.getByRole("button", { name: meetLabels.restartCamera }));
    expect(restartCamera).toHaveBeenCalledTimes(1);
  });

  it("no notice while the camera runs", () => {
    renderStage({ controller: { videoOn: true } });
    expect(screen.queryByText(meetLabels.cameraStopped)).toBeNull();
  });
});
