#!/usr/bin/env node
/**
 * A shared uplink for e2e: a TCP proxy whose connections all draw their
 * upstream bytes (client to server) from one token bucket, so everything a
 * tab sends through it together stays within one rate, with a queue that
 * builds up like a real uplink's. Downstream is not limited.
 *
 *   node e2e/tools/uplink-shaper.mjs <listen port> <target port> <bits per second>
 *
 * Used by meet-mesh-send-budget.spec.ts in front of a local TURN server.
 */
import net from "node:net";

const [listen, target, bps] = process.argv.slice(2).map(Number);
if (!listen || !target || !bps) {
  console.error("usage: uplink-shaper.mjs <listen port> <target port> <bits per second>");
  process.exit(2);
}
const rate = bps / 8;
const burst = rate / 10;
let tokens = burst;
const waiting = [];
setInterval(() => {
  tokens = Math.min(tokens + rate / 100, burst);
  while (waiting.length > 0 && tokens >= 1) {
    const job = waiting[0];
    const n = Math.min(job.buf.length, Math.floor(tokens));
    job.out.write(job.buf.subarray(0, n));
    job.buf = job.buf.subarray(n);
    tokens -= n;
    if (job.buf.length === 0) {
      waiting.shift();
      job.done();
    }
  }
}, 10);
let sent = 0;
setInterval(() => {
  process.stdout.write(`${new Date().toISOString()} up ${((sent * 8) / 1e6).toFixed(2)} Mbps\n`);
  sent = 0;
}, 5000);
net
  .createServer((client) => {
    const server = net.connect(target, "127.0.0.1");
    client.on("data", (buf) => {
      sent += buf.length;
      client.pause();
      waiting.push({ buf, out: server, done: () => client.resume() });
    });
    server.on("data", (buf) => client.write(buf));
    const end = () => {
      client.destroy();
      server.destroy();
    };
    for (const socket of [client, server]) {
      socket.on("error", end);
      socket.on("close", end);
    }
  })
  .listen(listen, "127.0.0.1");
