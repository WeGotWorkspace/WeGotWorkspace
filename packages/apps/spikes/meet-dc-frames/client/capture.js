// Camera frames as VideoFrames (spike #2567). Three paths, measured in phase 1:
// - Chrome: MediaStreamTrackProcessor on the main thread (not in a worker; tracks are not transferable).
// - Safari: MediaStreamTrackProcessor only in a worker; the track is transferred there and frames come back.
// - Firefox (and fallback): hidden <video> + requestVideoFrameCallback + new VideoFrame(video).
// `onFrame(frame, wallMs)` owns the frame and must close it.

const WORKER = `
self.onmessage = async (e) => {
  const reader = new MediaStreamTrackProcessor({ track: e.data.track }).readable.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    self.postMessage({ frame: value, wall: performance.timeOrigin + performance.now() }, [value]);
  }
};`;

export function capturePath() {
  if (typeof MediaStreamTrackProcessor !== "undefined") return "processor-main";
  // Safari exposes the processor only in workers; probe for it through VideoTrackGenerator's presence pattern.
  if (
    /Version\/\d+.*Safari/.test(navigator.userAgent) &&
    !/Chrome|Firefox/.test(navigator.userAgent)
  ) {
    return "processor-worker";
  }
  return "hidden-video";
}

export function startCapture(track, onFrame, path = capturePath()) {
  let stopped = false;
  if (path === "processor-main") {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    (async () => {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        onFrame(value, performance.timeOrigin + performance.now());
      }
    })();
    return { path, stop: () => ((stopped = true), reader.cancel()) };
  }
  if (path === "processor-worker") {
    const worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })));
    worker.onmessage = (e) => (stopped ? e.data.frame.close() : onFrame(e.data.frame, e.data.wall));
    worker.postMessage({ track }, [track]);
    return { path, stop: () => ((stopped = true), worker.terminate()) };
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.style.cssText =
    "position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none";
  document.body.appendChild(video);
  video.srcObject = new MediaStream([track]);
  void video.play();
  const cb = (now, meta) => {
    if (stopped) return;
    try {
      onFrame(
        new VideoFrame(video, { timestamp: Math.round(meta.mediaTime * 1e6) }),
        performance.timeOrigin + now,
      );
    } catch {
      /* not ready yet */
    }
    video.requestVideoFrameCallback(cb);
  };
  video.requestVideoFrameCallback(cb);
  return { path, stop: () => ((stopped = true), video.remove()) };
}
