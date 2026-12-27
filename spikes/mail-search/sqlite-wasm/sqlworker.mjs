import * as core from "/sqlcore.mjs";
self.onmessage = async (e) => {
  const { id, cmd, args } = e.data;
  try {
    const r = cmd === "memory" ? core.memory() : await core[cmd](...(args ?? []));
    self.postMessage({ id, r });
  } catch (err) { self.postMessage({ id, error: String(err?.message ?? err) }); }
};
