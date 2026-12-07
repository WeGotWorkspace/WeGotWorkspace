// Local-only HTTPS front for the test API (:9090), so Apple Calendar can use CalDAV over TLS.
// Uses the mkcert certificate under docker/apache/certs (covers localhost and 127.0.0.1).
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

const LISTEN_PORT = Number(process.env.PORT ?? 9443);
const TARGET_PORT = Number(process.env.TARGET_PORT ?? 9090);
const CERT_DIR = new URL("../docker/apache/certs/", import.meta.url);
const PUBLIC_ORIGIN = `https://localhost:${LISTEN_PORT}`;
const UPSTREAM_ORIGINS = [`http://127.0.0.1:${TARGET_PORT}`, `http://localhost:${TARGET_PORT}`];

const server = https.createServer(
  {
    cert: readFileSync(new URL("wegotworkspace.localhost.pem", CERT_DIR)),
    key: readFileSync(new URL("wegotworkspace.localhost-key.pem", CERT_DIR)),
  },
  (req, res) => {
    const trace = /\/(inbox|outbox)\//.test(req.url ?? "") || process.env.TRACE_ALL === "1";
    const reqChunks = [];
    if (trace) req.on("data", (chunk) => reqChunks.push(chunk));
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: TARGET_PORT,
        method: req.method,
        path: req.url,
        headers: {
          ...req.headers,
          host: `127.0.0.1:${TARGET_PORT}`,
          "x-forwarded-proto": "https",
          "x-forwarded-host": req.headers.host ?? `localhost:${LISTEN_PORT}`,
        },
      },
      (up) => {
        const headers = { ...up.headers };
        if (typeof headers.location === "string") {
          for (const origin of UPSTREAM_ORIGINS) {
            if (headers.location.startsWith(origin)) {
              headers.location = PUBLIC_ORIGIN + headers.location.slice(origin.length);
            }
          }
        }
        res.writeHead(up.statusCode ?? 502, headers);
        const auth = req.headers.authorization ?? "";
        const user = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString("utf8").split(":")[0] : "-";
        const owner = /^\/(?:calendars|principals)\/([^/]+)\//.exec(req.url ?? "")?.[1];
        const foreign = owner && owner !== user && user !== "-" ? " [FOREIGN]" : "";
        console.log(`[${user}] ${req.method} ${req.url} -> ${up.statusCode}${foreign}`);
        if (trace) {
          const resChunks = [];
          up.on("data", (chunk) => resChunks.push(chunk));
          up.on("end", () => {
            console.log(`  >> ${Buffer.concat(reqChunks).toString("utf8").slice(0, 1500)}`);
            console.log(`  << ${Buffer.concat(resChunks).toString("utf8").slice(0, 2500)}`);
          });
        }
        up.pipe(res);
      },
    );
    upstream.on("error", (error) => {
      res.writeHead(502, { "content-type": "text/plain" });
      res.end(`proxy error: ${error.message}`);
    });
    req.pipe(upstream);
  },
);

server.listen(LISTEN_PORT, "127.0.0.1", () => {
  console.log(`DAV HTTPS proxy ${PUBLIC_ORIGIN} -> http://127.0.0.1:${TARGET_PORT}`);
});
