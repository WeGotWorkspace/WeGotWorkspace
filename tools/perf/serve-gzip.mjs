#!/usr/bin/env node
/**
 * Gzip front for the perf harness (#3276): serves `vite preview` the way a typical install does.
 *
 * `vite preview` compresses by itself, but an install does not run it: the Docker image enables
 * Apache's `mod_deflate` with Debian's stock types, and the shipped `.htaccess` sets no compression.
 * This front asks the upstream for identity bytes and gzips the same content types as Debian's
 * `deflate.conf`. Everything else (images, fonts, JSON, WebSocket upgrades) passes through as is.
 *
 * Usage: node tools/perf/serve-gzip.mjs <listen-port> <upstream-origin>
 */
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { constants, createGzip } from "node:zlib";

/** Debian's `/etc/apache2/mods-available/deflate.conf` plus `text/javascript` (Vite's JS type). */
export const DEFLATE_TYPES = Object.freeze([
  "text/html",
  "text/plain",
  "text/xml",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/xml",
  "application/rss+xml",
]);

/** Whether the front gzips a response with this `Content-Type` for a request with this `Accept-Encoding`. */
export function shouldGzip(contentType, acceptEncoding, contentEncoding) {
  if (contentEncoding && contentEncoding !== "identity") return false;
  if (!/\bgzip\b/.test(acceptEncoding ?? "")) return false;
  const type = String(contentType ?? "").split(";")[0].trim().toLowerCase();
  return DEFLATE_TYPES.includes(type);
}

export function startFront(port, upstream) {
  const target = new URL(upstream);
  const server = http.createServer((req, res) => {
    const headers = { ...req.headers, host: target.host, "accept-encoding": "identity" };
    const up = http.request(
      { hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers },
      (upRes) => {
        const out = { ...upRes.headers };
        if (shouldGzip(out["content-type"], req.headers["accept-encoding"], out["content-encoding"])) {
          delete out["content-length"];
          out["content-encoding"] = "gzip";
          out.vary = out.vary ? `${out.vary}, Accept-Encoding` : "Accept-Encoding";
          res.writeHead(upRes.statusCode ?? 502, out);
          // mod_deflate's default compression level is zlib's default (6).
          upRes.pipe(createGzip({ level: constants.Z_DEFAULT_COMPRESSION, flush: constants.Z_SYNC_FLUSH })).pipe(res);
          return;
        }
        res.writeHead(upRes.statusCode ?? 502, out);
        upRes.pipe(res);
      },
    );
    up.on("error", (e) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`perf front: upstream error ${e.message}`);
    });
    req.pipe(up);
  });
  // WebSocket and other upgrades: a raw TCP pipe to the upstream.
  server.on("upgrade", (req, socket, head) => {
    const up = net.connect(Number(target.port), target.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });
  server.keepAliveTimeout = 65_000;
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [port = "4180", upstream = "http://127.0.0.1:4173"] = process.argv.slice(2);
  await startFront(Number(port), upstream);
  console.log(`[perf-front] http://127.0.0.1:${port} → ${upstream} (gzip: ${DEFLATE_TYPES.join(" ")})`);
}
