import { useCallback, useEffect, useState } from "react";

/** Subscribe to remote MediaStream track mute/ended so peer tiles match camera + mic reality. */
export function usePeerStreamPresence(stream: MediaStream | null) {
  // The tracks' state as a string: setting an equal string re-renders nothing,
  // so the poll below costs a render only when camera or mic really changed.
  const [, setSignature] = useState(() => peerStreamPresenceSignature(stream));
  const onChange = useCallback(() => {
    setSignature(peerStreamPresenceSignature(stream));
  }, [stream]);

  useEffect(() => {
    if (!stream) return;

    const attach = (track: MediaStreamTrack) => {
      track.addEventListener("mute", onChange);
      track.addEventListener("unmute", onChange);
      track.addEventListener("ended", onChange);
    };

    const detach = (track: MediaStreamTrack) => {
      track.removeEventListener("mute", onChange);
      track.removeEventListener("unmute", onChange);
      track.removeEventListener("ended", onChange);
    };

    stream.getTracks().forEach(attach);

    const onAddTrack = (event: MediaStreamTrackEvent) => {
      attach(event.track);
      onChange();
    };

    const onRemoveTrack = (event: MediaStreamTrackEvent) => {
      detach(event.track);
      onChange();
    };

    stream.addEventListener("addtrack", onAddTrack);
    stream.addEventListener("removetrack", onRemoveTrack);

    return () => {
      stream.getTracks().forEach(detach);
      stream.removeEventListener("addtrack", onAddTrack);
      stream.removeEventListener("removetrack", onRemoveTrack);
    };
  }, [stream, onChange]);

  usePollStreamTrackSignals(stream, onChange);

  return peerStreamPresence(stream);
}

/** Whether the stream's first video track renders and its first audio track is live. */
export function peerStreamPresence(stream: MediaStream | null): {
  cameraRendering: boolean;
  micLive: boolean;
} {
  const videoTrack = stream?.getVideoTracks()[0] ?? null;
  const audioTrack = stream?.getAudioTracks()[0] ?? null;
  const cameraRendering = !!videoTrack && videoTrack.readyState === "live" && videoTrack.enabled;
  const micLive = !!audioTrack && audioTrack.readyState === "live" && !audioTrack.muted;
  return { cameraRendering, micLive };
}

/** Changes exactly when `peerStreamPresence` or the tracks it reads change. */
export function peerStreamPresenceSignature(stream: MediaStream | null): string {
  const { cameraRendering, micLive } = peerStreamPresence(stream);
  const video = stream?.getVideoTracks()[0]?.id ?? "";
  const audio = stream?.getAudioTracks()[0]?.id ?? "";
  return `${video}:${Number(cameraRendering)}|${audio}:${Number(micLive)}`;
}

function usePollStreamTrackSignals(stream: MediaStream | null, bump: () => void) {
  useEffect(() => {
    if (!stream) return;
    const id = window.setInterval(() => {
      bump();
    }, 600);
    return () => window.clearInterval(id);
  }, [stream, bump]);
}
