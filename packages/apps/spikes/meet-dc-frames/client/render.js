// Decoded frames -> a MediaStreamTrack a <video> can play (spike #2567). Paths from phase 1:
// - Chrome: MediaStreamTrackGenerator on the main thread.
// - Safari: VideoTrackGenerator only in a worker; frames are transferred there, its track comes back.
// - Firefox: draw into a canvas and use canvas.captureStream().

const VTG_WORKER = `
let writer;
self.onmessage = async (e) => {
  if (e.data.start) {
    const gen = new VideoTrackGenerator();
    writer = gen.writable.getWriter();
    self.postMessage({ track: gen.track }, [gen.track]);
    return;
  }
  const f = e.data.frame;
  try { await writer.write(f); } catch { f.close(); }
};`;

export function renderPath() {
  if (typeof MediaStreamTrackGenerator !== "undefined") return "generator-main";
  if (
    /Version\/\d+.*Safari/.test(navigator.userAgent) &&
    !/Chrome|Firefox/.test(navigator.userAgent)
  )
    return "generator-worker";
  return "canvas";
}

/** Returns { path, track: Promise<MediaStreamTrack>, write(frame) } — write takes ownership. */
export function makeRenderer(path = renderPath()) {
  if (path === "generator-main") {
    const gen = new MediaStreamTrackGenerator({ kind: "video" });
    const writer = gen.writable.getWriter();
    return {
      path,
      track: Promise.resolve(gen),
      write(frame) {
        writer.write(frame).catch(() => frame.close());
      },
    };
  }
  if (path === "generator-worker") {
    const worker = new Worker(
      URL.createObjectURL(new Blob([VTG_WORKER], { type: "text/javascript" })),
    );
    const track = new Promise((resolve) => {
      worker.onmessage = (e) => e.data.track && resolve(e.data.track);
    });
    worker.postMessage({ start: true });
    return { path, track, write: (frame) => worker.postMessage({ frame }, [frame]) };
  }
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 540;
  const g = canvas.getContext("2d");
  const track = canvas.captureStream(30).getVideoTracks()[0];
  return {
    path,
    track: Promise.resolve(track),
    write(frame) {
      if (canvas.width !== frame.displayWidth) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
      }
      g.drawImage(frame, 0, 0);
      frame.close();
    },
  };
}
