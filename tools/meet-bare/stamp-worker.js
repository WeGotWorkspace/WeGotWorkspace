// RTP latency stamps for the bare lab (RTCRtpScriptTransform). Dev only.
// Sender side: appends 12 bytes to every encoded video frame: a magic word
// and the send wall time (ms, on the lab server's clock). Receiver side:
// strips them again and reports receive time minus send time per peer, once
// a second, to the page.
const MAGIC = 0x5354414d; // "STAM"
const samples = new Map(); // peer id -> latency ms[]

onrtctransform = (event) => {
  const { side, id, offset = 0 } = event.transformer.options;
  const transform = new TransformStream({
    transform(frame, controller) {
      const data = new Uint8Array(frame.data);
      if (side === "send") {
        const out = new Uint8Array(data.length + 12);
        out.set(data);
        const view = new DataView(out.buffer);
        view.setUint32(data.length, MAGIC);
        view.setFloat64(data.length + 4, Date.now() + offset);
        frame.data = out.buffer;
      } else if (data.length > 12) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (view.getUint32(data.length - 12) === MAGIC) {
          const sent = view.getFloat64(data.length - 8);
          const list = samples.get(id) ?? [];
          list.push(Date.now() + offset - sent);
          samples.set(id, list);
          frame.data = data.slice(0, data.length - 12).buffer;
        }
      }
      controller.enqueue(frame);
    },
  });
  event.transformer.readable.pipeThrough(transform).pipeTo(event.transformer.writable).catch(() => {});
};

setInterval(() => {
  if (!samples.size) return;
  const out = {};
  for (const [id, list] of samples) out[id] = list;
  samples.clear();
  postMessage({ type: "latency", byPeer: out });
}, 1000);
