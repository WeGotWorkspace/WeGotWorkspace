let worker, seq = 0; const pending = new Map();
window.w = {
  start() { worker = new Worker("/sqlworker.mjs", { type: "module" }); worker.onmessage = (e) => { const p = pending.get(e.data.id); pending.delete(e.data.id); e.data.error ? p.rej(new Error(e.data.error)) : p.res(e.data.r); }; },
  call(cmd, ...args) { return new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); worker.postMessage({ id, cmd, args }); }); },
  async timed(cmd, ...args) { const t = performance.now(); const r = await w.call(cmd, ...args); return { ...(typeof r === "object" ? r : { r }), callMs: performance.now() - t }; },
};
window.inline = async () => { window.core = await import("/sqlcore.mjs"); return true; };
window.ready = true;
