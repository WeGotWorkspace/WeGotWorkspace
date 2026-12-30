import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { shouldGzip, startFront } from "./serve-gzip.mjs";

test("shouldGzip: Debian's mod_deflate types only, and only when the browser accepts gzip", () => {
  assert.equal(shouldGzip("text/javascript", "gzip, deflate, br"), true);
  assert.equal(shouldGzip("text/html; charset=utf-8", "gzip"), true);
  assert.equal(shouldGzip("application/json", "gzip"), false);
  assert.equal(shouldGzip("image/svg+xml", "gzip"), false);
  assert.equal(shouldGzip("text/css", "br"), false);
  assert.equal(shouldGzip("text/css", "gzip", "gzip"), false, "already encoded upstream");
});

test("front: gzips JS, passes JSON through, asks the upstream for identity bytes", async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push(req.headers["accept-encoding"]);
    if (req.url === "/app.js") {
      res.writeHead(200, { "content-type": "text/javascript", "content-length": "26" });
      res.end("console.log('hello perf');");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    }
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const front = await startFront(0, `http://127.0.0.1:${upstream.address().port}`);
  t.after(() => {
    front.close();
    upstream.close();
  });
  const base = `http://127.0.0.1:${front.address().port}`;
  const get = (p) =>
    new Promise((resolve, reject) => {
      http.get(`${base}${p}`, { headers: { "accept-encoding": "gzip, br" } }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
      }).on("error", reject);
    });
  const js = await get("/app.js");
  assert.equal(js.headers["content-encoding"], "gzip");
  assert.equal(js.headers["content-length"], undefined);
  assert.equal(gunzipSync(js.body).toString(), "console.log('hello perf');");
  const json = await get("/api/v1/health");
  assert.equal(json.headers["content-encoding"], undefined);
  assert.equal(json.body.toString(), '{"ok":true}');
  assert.deepEqual(seen, ["identity", "identity"]);
});
