// Worker wrapper around index-core.js.
importScripts("/node_modules/minisearch/dist/umd/index.js", "/node_modules/flexsearch/dist/flexsearch.bundle.min.js", "/index-core.js");
self.onmessage = async (e) => {
  const { id, cmd } = e.data;
  let r;
  if (cmd === "init") r = await initIndex(e.data.kind, e.data.n);
  else if (cmd === "persist") r = await persistIndex(e.data.n);
  else if (cmd === "spin") r = spinIndex();
  else if (cmd === "search") r = searchIndex(e.data.q);
  else if (cmd === "echo") r = { hits: 0 };
  self.postMessage({ id, ...r });
};
