// Draws incoming tiles to canvases off the main thread (bare lab, dev only).
// The page sends { type: "add", id, readable, canvas } (a VideoFrame stream
// from MediaStreamTrackProcessor and an OffscreenCanvas) or { type: "remove", id }.
// Every 500 ms it posts the frames drawn per tile.
const tiles = new Map();
const drawn = new Map();
onmessage = async (event) => {
  const { type, id } = event.data;
  if (type === "remove") {
    const tile = tiles.get(id);
    tiles.delete(id);
    await tile?.reader.cancel().catch(() => {});
    return;
  }
  if (type !== "add") return;
  const { readable, canvas } = event.data;
  const g = canvas.getContext("2d");
  const reader = readable.getReader();
  tiles.set(id, { reader });
  for (;;) {
    const { value: frame, done } = await reader.read().catch(() => ({ done: true }));
    if (done) break;
    if (canvas.width !== frame.displayWidth) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
    }
    g.drawImage(frame, 0, 0);
    frame.close();
    drawn.set(id, (drawn.get(id) ?? 0) + 1);
  }
};
setInterval(() => {
  if (!drawn.size) return;
  postMessage({ type: "drawn", counts: Object.fromEntries(drawn) });
  drawn.clear();
}, 500);
