import { useCallback, useEffect, useRef, useState } from "react";
import { partitionMeetMediaDevices } from "@/meet-core/src/meet-device-utils";

/**
 * Live `enumerateDevices()` lists for Meet device menus.
 * Microphones stay `audioinput`; speakers stay `audiooutput`.
 *
 * Callers must not await `refreshDeviceList` on a critical path: Firefox holds
 * `enumerateDevices()` until the page has focus. The lists fill in when it resolves.
 */
export function useMeetMediaDevices() {
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  // A held read can resolve after a newer one: only the latest read may write.
  const latestReadRef = useRef(0);

  const refreshDeviceList = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const read = ++latestReadRef.current;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (read !== latestReadRef.current) return;
      const partitioned = partitionMeetMediaDevices(devices);
      setAudioInputs(partitioned.audioInputs);
      setAudioOutputs(partitioned.audioOutputs);
      setVideoInputs(partitioned.videoInputs);
    } catch {
      // Ignore read failures from unsupported browsers.
    }
  }, []);

  useEffect(() => {
    void refreshDeviceList();
    const media = navigator.mediaDevices;
    if (!media) return;
    const onDeviceChange = () => void refreshDeviceList();
    media.addEventListener("devicechange", onDeviceChange);
    return () => media.removeEventListener("devicechange", onDeviceChange);
  }, [refreshDeviceList]);

  return { audioInputs, audioOutputs, videoInputs, refreshDeviceList };
}
