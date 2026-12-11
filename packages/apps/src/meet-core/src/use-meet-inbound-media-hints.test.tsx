/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { useMeetInboundMediaHints } from "@/meet-core/src/use-meet-inbound-media-hints";
import type { useMeetRtc } from "@/meet-core/src/use-meet-rtc";

type MeetRtc = ReturnType<typeof useMeetRtc>;

function createMeetRtcStub(): MeetRtc {
  return {
    getPeerIds: () => [],
    getPeerConnection: () => null,
  } as unknown as MeetRtc;
}

describe("useMeetInboundMediaHints", () => {
  it("does not re-run the disabled effect when callback identities change", () => {
    const refreshPeers = vi.fn();
    const meetRtc = createMeetRtcStub();

    const { rerender } = renderHook(
      ({ onEnterInCall }) => {
        const peerInboundSampleRef = useRef(new Map());
        const peerMediaHintRef = useRef(new Map());
        const peerDisclosedMediaRef = useRef(new Map());
        useMeetInboundMediaHints({
          enabled: false,
          meetRtc,
          refs: { peerInboundSampleRef, peerMediaHintRef, peerDisclosedMediaRef },
          refreshPeers,
          onEnterInCall,
        });
      },
      { initialProps: { onEnterInCall: () => {} } },
    );

    expect(refreshPeers).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 25; i++) {
      rerender({ onEnterInCall: () => {} });
    }

    expect(refreshPeers).toHaveBeenCalledTimes(1);
  });

  it("does not restart inbound polling when callback identities change while enabled", async () => {
    vi.useFakeTimers();
    const refreshPeers = vi.fn();
    const meetRtc = createMeetRtcStub();

    const { rerender } = renderHook(
      ({ onEnterInCall }) => {
        const peerInboundSampleRef = useRef(new Map());
        const peerMediaHintRef = useRef(new Map());
        const peerDisclosedMediaRef = useRef(new Map());
        useMeetInboundMediaHints({
          enabled: true,
          meetRtc,
          refs: { peerInboundSampleRef, peerMediaHintRef, peerDisclosedMediaRef },
          refreshPeers,
          onEnterInCall,
        });
      },
      { initialProps: { onEnterInCall: () => {} } },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(refreshPeers).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 25; i++) {
      rerender({ onEnterInCall: () => {} });
    }

    await act(async () => {
      vi.advanceTimersByTime(650 * 2);
      await Promise.resolve();
    });
    expect(refreshPeers).toHaveBeenCalledTimes(3);

    vi.useRealTimers();
  });

  it("does not read stats of a peer that announced its camera and mic", async () => {
    vi.useFakeTimers();
    const getStats = vi.fn(async () => new Map() as unknown as RTCStatsReport);
    const pcs = {
      told: { connectionState: "connected", getStats },
      quiet: { connectionState: "connected", getStats },
    } as unknown as Record<string, RTCPeerConnection>;
    const meetRtc = {
      getPeerIds: () => ["told", "quiet"],
      getPeerConnection: (id: string) => pcs[id] ?? null,
    } as unknown as MeetRtc;
    const hints = new Map([["told", { camera: false, mic: false }]]);

    renderHook(() => {
      const peerInboundSampleRef = useRef(new Map());
      const peerMediaHintRef = useRef(hints);
      const peerDisclosedMediaRef = useRef(new Map([["told", { camera: true, mic: true }]]));
      useMeetInboundMediaHints({
        enabled: true,
        meetRtc,
        refs: { peerInboundSampleRef, peerMediaHintRef, peerDisclosedMediaRef },
        refreshPeers: () => {},
        onEnterInCall: () => {},
      });
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(getStats).toHaveBeenCalledTimes(1);
    expect(hints.has("told")).toBe(false);

    vi.useRealTimers();
  });
});
